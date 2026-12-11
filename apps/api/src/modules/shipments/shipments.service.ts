import { randomInt, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  BASES_WITH_DIMENSIONS,
  SENDER_DECLARATION,
  SHIPMENTS_LIMIT,
  SHIPMENT_CODE_BODY,
  maskTail,
  packageLabel,
  parseShipmentCode,
  shipmentCode,
  shipmentLabel,
  transferLabel,
  type CreateShipmentRequest,
  type PartyRole,
  type RateQuote,
  type RevealPartyRequest,
  type RevealPartyResponse,
  type SaleView,
  type Shipment,
  type ShipmentDesk,
  type ShipmentOptions,
  type ShipmentParty,
  type ShipmentPartyInput,
  type ShipmentQuoteRequest,
  type ShipmentSettings,
  type ShipmentSummary,
  type ShipmentsQuery,
} from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { stableJson } from '../../common/stable-json';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { GoodsCategoriesService } from '../rates/goods-categories.service';
import { RatesService } from '../rates/rates.service';
import { SalesChannelAccess } from '../sales/sales-channel-access.service';
import { SalesService } from '../sales/sales.service';
import { UserDirectoryService } from '../identity/user-directory.service';
import { TenantDirectoryService } from '../tenancy/tenant-directory.service';
import { DeliveryPinHasher } from './delivery-pin-hasher';
import { BRANCH_SELECT, toBranch } from './shipment-branch';
import { ShipmentPeople } from './shipment-people';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Encomienda no encontrada', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const SCOPE = 'shipments.create';
/** Clases de canal que reciben paquetes en mano. */
const RECEIVING_KINDS = ['COUNTER', 'EXTERNAL_AGENCY'] as const;

const SUMMARY = {
  origin: { select: BRANCH_SELECT },
  destination: { select: BRANCH_SELECT },
  parties: { select: { role: true, givenNames: true, lastNames: true } },
  saleLines: { where: { status: 'ACTIVE' }, select: { saleId: true } },
} as const satisfies Prisma.ShipmentInclude;
const FULL = {
  ...SUMMARY,
  parties: true,
  packages: {
    orderBy: { seq: 'asc' },
    include: {
      category: { select: { id: true, name: true } },
      warehouse: { select: { id: true, name: true } },
    },
  },
  secrets: {
    where: { status: { in: ['ACTIVE', 'LOCKED', 'CONSUMED', 'VOIDED'] } },
    select: { status: true, failedAttempts: true },
  },
  pickups: { orderBy: { createdAt: 'asc' } },
  deliveries: {
    orderBy: { deliveredAt: 'asc' },
    include: { branch: { select: { name: true } }, _count: { select: { packages: true } } },
  },
  incidents: {
    orderBy: { occurredAt: 'desc' },
    include: { package: { select: { seq: true } }, transfer: { select: { code: true } } },
  },
  evidence: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  cancellation: true,
  pickupChanges: {
    orderBy: { seq: 'asc' },
    select: {
      reason: true,
      changedAt: true,
      from: { select: { name: true } },
      to: { select: { name: true } },
    },
  },
  quote: {
    include: {
      version: {
        select: {
          rateTableId: true,
          version: true,
          chargeBasis: true,
          volumetricFactor: true,
          amountStep: true,
        },
      },
    },
  },
} as const satisfies Prisma.ShipmentInclude;
type SummaryRow = Prisma.ShipmentGetPayload<{ include: typeof SUMMARY }>;
type FullRow = Prisma.ShipmentGetPayload<{ include: typeof FULL }>;
type PartyRow = FullRow['parties'][number];

/**
 * Recepción de encomiendas (Fase 9.2, capa L3; main-flows F3; shipments.md §1; F9-Q4 a F9-Q9). Todo con `yebo_app` y el
 * tenant del contexto (RLS).
 * - Recibir: en UNA transacción, la clave de idempotencia, el envío, sus partes cifradas, sus bultos, la cotización
 *   congelada, la clave de entrega (si la regla la exige) y, con pago en origen, la venta con el pago completo. La base
 *   comprueba al cierre que no falte nada.
 * - El precio lo calcula el servidor con la versión vigente hoy; si no es el que se mostró, 409.
 * - El PIN no se genera, no se devuelve y no se guarda: solo su hash (`DeliveryPinHasher`).
 */
@Injectable()
export class ShipmentsService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly people: ShipmentPeople,
    private readonly rates: RatesService,
    private readonly categories: GoodsCategoriesService,
    private readonly sales: SalesService,
    private readonly channels: SalesChannelAccess,
    private readonly pins: DeliveryPinHasher,
    private readonly directory: TenantDirectoryService,
    private readonly users: UserDirectoryService,
  ) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Ajustes y mostrador
  // ---------------------------------------------------------------------------------------------------------------

  async settings(): Promise<ShipmentSettings> {
    return this.db.transaction((tx) => this.settingsIn(tx));
  }

  async updateSettings(input: ShipmentSettings): Promise<ShipmentSettings> {
    return this.db.transaction(async (tx) => {
      await tx.tenantSetting.update({
        where: { tenantId: this.ctx.tenantId() },
        data: input,
        select: { tenantId: true },
      });
      return this.settingsIn(tx);
    });
  }

  async desk(): Promise<ShipmentDesk> {
    const categories = await this.categories.list();
    const tables = await this.rates.list('PARCEL');
    return this.db.transaction(async (tx) => {
      const settings = await this.settingsIn(tx);
      const rows = await tx.salesChannel.findMany({
        where: { isActive: true, kind: { in: [...RECEIVING_KINDS] } },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      });
      const channels: ShipmentDesk['channels'] = [];
      for (const row of rows) {
        try {
          const c = await this.channels.load(tx, row.id);
          channels.push({ id: row.id, name: row.name, kind: c.kind, branchId: c.branchId });
        } catch (e) {
          if (!(e instanceof AppError)) throw e; // Un canal que esta persona no usa no se ofrece.
        }
      }
      const branches = await tx.branch.findMany({
        where: { archivedAt: null, location: { archivedAt: null } },
        orderBy: { name: 'asc' },
        select: { ...BRANCH_SELECT, isReceptionPoint: true, isPickupPoint: true },
      });
      return {
        settings,
        declaration: { ...SENDER_DECLARATION },
        channels,
        origins: branches.filter((b) => b.isReceptionPoint).map(toBranch),
        destinations: branches.filter((b) => b.isPickupPoint).map(toBranch),
        rateTables: tables.flatMap((t) => {
          const current = t.archived ? undefined : t.versions.find((v) => v.phase === 'CURRENT');
          return current
            ? [
                {
                  id: t.id,
                  name: t.name,
                  chargeBasis: current.chargeBasis,
                  needsDimensions: BASES_WITH_DIMENSIONS.includes(current.chargeBasis),
                },
              ]
            : [];
        }),
        categories: categories.filter((c) => !c.archived),
      };
    });
  }

  /** Para quien consulta (9.6b): sus filtros, si el cambio de clave se aprueba y los datos de los impresos. */
  async options(): Promise<ShipmentOptions> {
    const company = await this.directory.legalIdentity(this.ctx.tenantId());
    return this.db.transaction(async (tx) => {
      const { pinResetFourEyes } = await tx.tenantSetting.findUniqueOrThrow({
        where: { tenantId: this.ctx.tenantId() },
        select: { pinResetFourEyes: true },
      });
      const branches = await tx.branch.findMany({
        where: { archivedAt: null },
        orderBy: { name: 'asc' },
        select: BRANCH_SELECT,
      });
      return { branches: branches.map(toBranch), pinResetFourEyes, company };
    });
  }

  async quote(q: ShipmentQuoteRequest): Promise<RateQuote> {
    return this.db.transaction(async (tx) => (await this.price(tx, q)).quote);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Recibir y consultar
  // ---------------------------------------------------------------------------------------------------------------

  /** `key` es la `Idempotency-Key`: con los mismos datos devuelve el envío ya recibido; con otros (u otro PIN), 422. */
  async create(
    key: string,
    input: CreateShipmentRequest,
  ): Promise<{ shipment: Shipment; replayed: boolean }> {
    const tenantId = this.ctx.tenantId();
    const hash = this.pins.requestFingerprint(tenantId, stableJson(input));
    const { prior, settings } = await this.db.transaction(async (tx) => ({
      prior: await this.findKey(tx, key),
      settings: await this.settingsIn(tx),
    }));
    if (prior) return this.replay(prior, hash);
    assertPinRule(settings, input.pin);

    const id = randomUUID();
    // Argon2id, antes de abrir la transacción: no retiene una conexión mientras calcula.
    const secret = input.pin === null ? null : await this.pins.hash(tenantId, id, input.pin);
    try {
      const outcome = await this.db.transaction(async (tx) => {
        const claimed = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO idempotency_keys (id, tenant_id, scope, key, request_hash, resource_id)
          VALUES (gen_random_uuid(), ${tenantId}::uuid, ${SCOPE}, ${key}, ${hash}, ${id}::uuid)
          ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING id::text`;
        if (claimed.length === 0) return { prior: await this.findKey(tx, key) };
        await this.write(tx, id, input, secret);
        return { prior: null };
      });
      if (outcome.prior) return this.replay(outcome.prior, hash);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('No se pudo generar el código de la encomienda: vuelve a intentarlo');
      }
      throw e;
    }
    return { shipment: await this.get(id), replayed: false };
  }

  async get(id: string): Promise<Shipment> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const { row, sale, cancelledCode, members } = await this.db.transaction(async (tx) => {
      const row = await tx.shipment.findUnique({ where: { id }, include: FULL });
      if (!row) throw NOT_FOUND();
      const saleId = row.saleLines[0]?.saleId;
      const sale = saleId ? ((await this.sales.viewsIn(tx, [saleId])).get(saleId) ?? null) : null;
      const cancelled = row.cancellation
        ? await tx.saleLine.findFirst({
            where: { shipmentId: id, status: 'CANCELLED' },
            select: { sale: { select: { code: true } } },
          })
        : null;
      const members = await tx.tenantMembership.findMany({
        where: {
          id: {
            in: row.deliveries.filter((d) => d.deliveredByKind === 'MEMBERSHIP').map((d) => d.deliveredById),
          },
        },
        select: { id: true, userId: true },
      });
      return { row, sale, cancelledCode: cancelled?.sale.code ?? null, members };
    });
    // Quién entregó (9.6d): el nombre está en la identidad, fuera de la transacción de la empresa.
    const people = await this.users.describe(members.map((m) => m.userId));
    const names = new Map(members.map((m) => [m.id, people.get(m.userId)?.fullName ?? null]));
    return this.toShipment(row, sale, cancelledCode, names);
  }

  async list(q: ShipmentsQuery): Promise<ShipmentSummary[]> {
    const where: Prisma.ShipmentWhereInput = {};
    if (q.code !== undefined) {
      const code = parseShipmentCode(q.code);
      if (!code) return []; // Mal escrito: el dígito verificador no coincide.
      where.code = code;
    }
    if (q.docType && q.docNumber) {
      where.parties = {
        some: {
          docType: q.docType,
          docNumberBidx: this.people.index(q.docType, q.docNumber),
        },
      };
    }
    if (q.originBranchId) where.originBranchId = q.originBranchId;
    if (q.destinationBranchId) where.destinationBranchId = q.destinationBranchId;
    if (q.status) where.status = q.status;
    const rows = await this.db.transaction((tx) =>
      tx.shipment.findMany({
        where,
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
        take: SHIPMENTS_LIMIT,
        include: SUMMARY,
      }),
    );
    return rows.map((r) => this.toSummary(r, r.packageCount));
  }

  /** Datos completos del remitente o del destinatario, con una fila del registro de accesos por campo. */
  async reveal(id: string, role: PartyRole, req: RevealPartyRequest): Promise<RevealPartyResponse> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const actor = this.ctx.actor();
    return this.db.transaction(async (tx) => {
      const party = await tx.shipmentParty.findFirst({ where: { shipmentId: id, role } });
      if (!party) throw NOT_FOUND();
      await tx.personalDataAccessLog.createMany({
        data: req.fields.map((f) => ({
          tenantId: party.tenantId,
          shipmentPartyId: party.id,
          field: f === 'docNumber' ? ('DOC_NUMBER' as const) : ('PHONE' as const),
          purpose: req.purpose,
          actorKind: actor.kind,
          actorId: actor.id,
        })),
      });
      const out: RevealPartyResponse = {};
      for (const f of req.fields) out[f] = this.plain(party, f);
      return out;
    });
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async settingsIn(tx: Tx): Promise<ShipmentSettings> {
    return tx.tenantSetting.findUniqueOrThrow({
      where: { tenantId: this.ctx.tenantId() },
      select: { requireDeliveryPin: true, deliveryPinMaxAttempts: true, allowPayAtDestination: true },
    });
  }

  /** Canal, sucursales y precio de hoy. */
  private async price(tx: Tx, q: ShipmentQuoteRequest) {
    const channel = await this.channels.load(tx, q.channelId);
    if (!RECEIVING_KINDS.some((k) => k === channel.kind)) {
      throw invalid('Una encomienda se recibe en un mostrador o en una agencia');
    }
    if (channel.kind === 'COUNTER' && channel.branchId !== q.originBranchId) {
      throw invalid('El mostrador recibe en su propia sucursal');
    }
    if (q.originBranchId === q.destinationBranchId) throw invalid('El origen y el destino son distintos');
    const rows = await tx.branch.findMany({
      where: { id: { in: [q.originBranchId, q.destinationBranchId] }, archivedAt: null },
      select: { ...BRANCH_SELECT, locationId: true, isReceptionPoint: true, isPickupPoint: true },
    });
    const origin = rows.find((b) => b.id === q.originBranchId);
    const destination = rows.find((b) => b.id === q.destinationBranchId);
    if (!origin || !destination) throw invalid('Una de las sucursales no es de la empresa o está archivada');
    if (!origin.isReceptionPoint) throw conflict(`${origin.name} no recibe encomiendas`);
    if (!destination.isPickupPoint) throw conflict(`En ${destination.name} no se recogen encomiendas`);
    if (origin.locationId === destination.locationId) {
      throw conflict(
        `${origin.name} y ${destination.name} están en el mismo lugar: no hay trayecto que cobrar`,
      );
    }
    const quote = await this.rates.quoteIn(
      tx,
      q.rateTableId,
      {
        originLocationId: origin.locationId,
        destinationLocationId: destination.locationId,
        date: null,
        draft: false,
        packages: q.packages.map(({ weightKg, dimensions, goodsCategoryId }) => ({
          weightKg,
          dimensions,
          goodsCategoryId,
        })),
      },
      'PARCEL',
    );
    return { channel, origin, destination, quote };
  }

  private async write(
    tx: Tx,
    id: string,
    input: CreateShipmentRequest,
    secret: { hash: string; pepperVersion: number } | null,
  ): Promise<void> {
    const tenantId = this.ctx.tenantId();
    const settings = await this.settingsIn(tx);
    // Otra vez, dentro de la transacción: la regla pudo cambiar mientras se calculaba el hash.
    assertPinRule(settings, input.pin);
    if (input.paymentMode === 'DESTINATION' && !settings.allowPayAtDestination) {
      throw conflict('La empresa no permite el pago en destino');
    }
    if (input.declarationVersion !== SENDER_DECLARATION.version) {
      throw conflict('El texto de la declaración cambió: vuelve a mostrarlo al remitente');
    }
    for (const p of input.payments) {
      if (p.method === 'GATEWAY') throw invalid('La pasarela de pago es solo de la venta en línea');
    }
    const { channel, origin, destination, quote } = await this.price(tx, input);
    if (quote.total !== input.expectedTotal) {
      throw conflict(`El precio cambió: ahora es S/ ${quote.total}. Vuelve a mostrarlo al remitente`);
    }
    const actor = this.ctx.actor();
    const now = this.ctx.now();
    const total = new Prisma.Decimal(quote.total);
    const code = shipmentCode(Array.from({ length: SHIPMENT_CODE_BODY }, () => randomInt(32)));
    await tx.shipment.create({
      data: {
        id,
        tenantId,
        code,
        channelId: channel.id,
        originBranchId: origin.id,
        destinationBranchId: destination.id,
        paymentMode: input.paymentMode,
        total,
        packageCount: input.packages.length,
        description: input.description,
        observations: input.observations,
        declaredValue: input.declaredValue,
        declarationVersion: input.declarationVersion,
        requirePinSnapshot: settings.requireDeliveryPin,
        createdByKind: actor.kind,
        createdById: actor.id,
        receivedAt: now,
      },
      select: { id: true },
    });
    await tx.shipmentParty.createMany({
      data: [this.partyRow(id, 'SENDER', input.sender), this.partyRow(id, 'RECIPIENT', input.recipient)],
    });
    // Entra al almacén de la sucursal que recibe (9.3).
    // Los dos almacenes, bloqueados en modo compartido: sus sucursales no se archivan mientras tanto.
    const places = await tx.$queryRaw<{ id: string; branch_id: string; archived: boolean }[]>`
      SELECT id::text, branch_id::text, archived_at IS NOT NULL AS archived FROM warehouses
       WHERE branch_id = ANY(${[origin.id, destination.id]}::uuid[]) AND kind = 'AGENCY' ORDER BY id FOR SHARE`;
    const warehouse = places.find((w) => w.branch_id === origin.id);
    if (!warehouse) throw new Error('La sucursal no tiene su almacén');
    if (places.some((w) => w.archived)) throw conflict('Una de las sucursales se acaba de archivar');
    await tx.shipmentPackage.createMany({
      data: input.packages.map((p, i) => ({
        tenantId,
        shipmentId: id,
        seq: i + 1,
        description: p.description,
        weightKg: p.weightKg,
        lengthCm: p.dimensions?.lengthCm ?? null,
        widthCm: p.dimensions?.widthCm ?? null,
        heightCm: p.dimensions?.heightCm ?? null,
        goodsCategoryId: p.goodsCategoryId,
        currentWarehouseId: warehouse.id,
      })),
    });
    const { lines, subtotal, minApplied } = quote;
    await tx.shipmentQuote.create({
      data: {
        tenantId,
        shipmentId: id,
        versionId: quote.versionId,
        inputs: {
          date: this.ctx.today(),
          origin: { locationId: origin.locationId, name: origin.location.name },
          destination: { locationId: destination.locationId, name: destination.location.name },
          packages: input.packages.map(({ weightKg, dimensions, goodsCategoryId }) => ({
            weightKg,
            dimensions,
            goodsCategoryId,
          })),
        },
        breakdown: { lines: lines.map((l) => ({ ...l })), subtotal, minApplied },
        total,
        computedAt: now,
      },
      select: { id: true },
    });
    if (secret) {
      // createMany: sin RETURNING (yebo_app no puede leer el hash).
      await tx.shipmentDeliverySecret.createMany({
        data: [
          {
            tenantId,
            shipmentId: id,
            pinHash: secret.hash,
            pepperVersion: secret.pepperVersion,
            setByKind: actor.kind,
            setById: actor.id,
          },
        ],
      });
    }
    if (input.paymentMode === 'ORIGIN') {
      await this.sales.recordIn(tx, {
        channelId: channel.id,
        lines: [
          {
            concept: 'PARCEL_FREIGHT',
            description:
              `Encomienda ${shipmentLabel(code)} · ${origin.location.name} → ${destination.location.name}`
                .slice(0, 200)
                .trim(),
            unitPrice: total,
            discount: new Prisma.Decimal(0),
            discountReason: null,
            shipmentId: id,
          },
        ],
        payments: input.payments,
      });
    }
  }

  private partyRow(shipmentId: string, role: PartyRole, p: ShipmentPartyInput) {
    const id = randomUUID();
    const tenantId = this.ctx.tenantId();
    const doc = this.people.encrypt('shipment_parties', 'doc_number', id, p.docNumber);
    const phone = this.people.encrypt('shipment_parties', 'phone', id, p.phone);
    return {
      id,
      tenantId,
      shipmentId,
      role,
      docType: p.docType,
      docNumberCiphertext: doc.ciphertext,
      docNumberBidx: this.people.index(p.docType, p.docNumber),
      givenNames: p.givenNames,
      lastNames: p.lastNames,
      phoneCiphertext: phone.ciphertext,
      keyVersion: doc.keyVersion,
    };
  }

  private plain(party: PartyRow, field: 'docNumber' | 'phone'): string {
    const [bytes, column] =
      field === 'docNumber'
        ? ([party.docNumberCiphertext, 'doc_number'] as const)
        : ([party.phoneCiphertext, 'phone'] as const);
    return this.people.decrypt('shipment_parties', column, party.id, bytes, party.keyVersion);
  }

  private findKey(tx: Tx, key: string) {
    return tx.idempotencyKey.findUnique({
      where: { tenantId_scope_key: { tenantId: this.ctx.tenantId(), scope: SCOPE, key } },
      select: { requestHash: true, resourceId: true },
    });
  }

  private async replay(prior: { requestHash: Uint8Array; resourceId: string }, hash: Buffer) {
    if (!Buffer.from(prior.requestHash).equals(hash)) {
      throw new AppError(
        'IDEMPOTENCY_KEY_REUSED',
        'Esa Idempotency-Key ya se usó con otros datos: usa una clave nueva para otra operación',
        422,
      );
    }
    return { shipment: await this.get(prior.resourceId), replayed: true };
  }

  private toSummary(r: SummaryRow, packages: number): ShipmentSummary {
    const name = (role: PartyRole) => {
      const p = r.parties.find((x) => x.role === role);
      return [p?.givenNames, p?.lastNames].filter(Boolean).join(' ');
    };
    return {
      id: r.id,
      code: r.code,
      label: shipmentLabel(r.code),
      status: r.status,
      origin: toBranch(r.origin),
      destination: toBranch(r.destination),
      senderName: name('SENDER'),
      recipientName: name('RECIPIENT'),
      packages,
      total: r.total.toFixed(2),
      paymentMode: r.paymentMode,
      paid: r.saleLines.length > 0,
      requiresPin: r.requirePinSnapshot,
      receivedAt: r.receivedAt.toISOString(),
    };
  }

  private toShipment(
    r: FullRow,
    sale: SaleView | null,
    cancelledSaleCode: string | null,
    deliveredBy: Map<string, string | null>,
  ): Shipment {
    const party = (role: PartyRole): ShipmentParty => {
      const p = r.parties.find((x) => x.role === role);
      if (!p) throw new Error('El envío no tiene sus partes');
      return {
        docType: p.docType,
        docNumberMasked: maskTail(this.plain(p, 'docNumber')),
        givenNames: p.givenNames,
        lastNames: p.lastNames,
        phoneMasked: maskTail(this.plain(p, 'phone')),
      };
    };
    if (!r.quote) throw new Error('El envío no tiene su cotización');
    const { version } = r.quote;
    const key = r.secrets[0];
    return {
      ...this.toSummary(r, r.packageCount),
      packages: r.packages.map((p) => ({
        id: p.id,
        seq: p.seq,
        label: packageLabel(r.code, p.seq),
        description: p.description,
        weightKg: p.weightKg.toFixed(3),
        dimensions:
          p.lengthCm !== null && p.widthCm !== null && p.heightCm !== null
            ? { lengthCm: p.lengthCm, widthCm: p.widthCm, heightCm: p.heightCm }
            : null,
        goodsCategory: p.category,
        status: p.status,
        warehouse: p.warehouse,
      })),
      sender: party('SENDER'),
      recipient: party('RECIPIENT'),
      description: r.description,
      observations: r.observations,
      declaredValue: r.declaredValue?.toFixed(2) ?? null,
      declarationVersion: r.declarationVersion,
      quote: {
        rateTableId: version.rateTableId,
        versionId: r.quote.versionId,
        version: version.version,
        chargeBasis: version.chargeBasis,
        currency: r.quote.currency,
        volumetricFactor: version.volumetricFactor,
        amountStep: version.amountStep.toFixed(2) as RateQuote['amountStep'],
        total: r.quote.total.toFixed(2),
        ...(r.quote.breakdown as unknown as Pick<RateQuote, 'lines' | 'subtotal' | 'minApplied'>),
      },
      sale,
      incidents: r.incidents.map((i) => ({
        id: i.id,
        kind: i.kind,
        packageLabel: packageLabel(r.code, i.package.seq),
        transferLabel: transferLabel(i.transfer.code),
        notes: i.notes,
        occurredAt: i.occurredAt.toISOString(),
      })),
      keyStatus:
        key && key.status !== 'REPLACED' ? { status: key.status, failedAttempts: key.failedAttempts } : null,
      pickupAuthorizations: r.pickups.map((p) => ({
        id: p.id,
        docType: p.docType,
        docNumberMasked: this.people.maskedDoc('shipment_pickup_authorizations', p),
        givenNames: p.givenNames,
        lastNames: p.lastNames,
        revoked: p.revokedAt !== null,
      })),
      deliveries: r.deliveries.map((d) => ({
        id: d.id,
        method: d.method,
        relationship: d.relationship,
        authorizationId: d.authorizationId,
        receiver: {
          docType: d.docType,
          docNumberMasked: this.people.maskedDoc('delivery_confirmations', d),
          givenNames: d.givenNames,
          lastNames: d.lastNames,
        },
        branchName: d.branch.name,
        deliveredBy: deliveredBy.get(d.deliveredById) ?? null,
        packages: d._count.packages,
        notes: d.notes,
        deliveredAt: d.deliveredAt.toISOString(),
      })),
      evidence: r.evidence.map((e) => {
        const [target, targetId] = e.deliveryId
          ? (['DELIVERY', e.deliveryId] as const)
          : e.incidentId
            ? (['INCIDENT', e.incidentId] as const)
            : (['AUTHORIZATION', e.authorizationId as string] as const);
        return { id: e.id, kind: e.kind, target, targetId, createdAt: e.createdAt.toISOString() };
      }),
      cancellation: r.cancellation && {
        reason: r.cancellation.reason,
        saleCode: cancelledSaleCode,
        cancelledAt: r.cancellation.cancelledAt.toISOString(),
      },
      pickupChanges: r.pickupChanges.map((c) => ({
        from: c.from.name,
        to: c.to.name,
        reason: c.reason,
        changedAt: c.changedAt.toISOString(),
      })),
    };
  }
}

/** shipments.md §1.1: con la regla activa, obligatorio; sin ella, se rechaza (el remitente creería estar protegido). */
function assertPinRule(settings: ShipmentSettings, pin: string | null): void {
  if (settings.requireDeliveryPin && pin === null) {
    throw new AppError('DELIVERY_PIN_REQUIRED', 'El remitente debe elegir una clave de 4 dígitos', 422);
  }
  if (!settings.requireDeliveryPin && pin !== null) {
    throw new AppError('DELIVERY_PIN_NOT_ALLOWED', 'La empresa no usa clave de entrega: quítala', 422);
  }
}
