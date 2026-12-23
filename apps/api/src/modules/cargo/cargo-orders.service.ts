import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  CARGO_ITEM_KIND_NAME,
  CARGO_ORDERS_LIMIT,
  SHIPMENT_CODE_BODY,
  cargoLabel,
  isVehicleKind,
  maskTail,
  moduleOfKind,
  parseCargoCode,
  shipmentCode,
  type AcceptCargoQuoteRequest,
  type CargoAssignment,
  type CargoFit,
  type CargoFareLine,
  type CargoOrder,
  type CargoOrderSummary,
  type CargoOrdersQuery,
  type CargoPricing,
  type CargoQuote,
  type CargoQuotePhase,
  type CargoQuoteRequest,
  type CargoSettings,
  type ContractCargoOrderRequest,
  type CreateCargoOrderRequest,
  type IssueCargoQuoteRequest,
  type PartyRole,
  type QuickCargoSaleRequest,
  type RateQuote,
  type SaleView,
  type ShipmentParty,
  type ShipmentPartyInput,
} from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { stableJson } from '../../common/stable-json';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { EffectiveModulesService } from '../access/effective-modules.service';
import { PermissionService } from '../access/permission.service';
import { actorNames } from '../boarding/actor-names';
import { FleetContext } from '../fleet/fleet-context';
import { UserDirectoryService } from '../identity/user-directory.service';
import { RatesService } from '../rates/rates.service';
import { SalesChannelAccess } from '../sales/sales-channel-access.service';
import { SalesService } from '../sales/sales.service';
import { BRANCH_SELECT, toBranch } from '../shipments/shipment-branch';
import { ShipmentPeople } from '../shipments/shipment-people';
import { CargoAssignmentsService } from './cargo-assignments.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Pedido de carga no encontrado', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const SCOPE = 'cargo.create';
const CONTRACT_SCOPE = 'cargo.contract';
const QUICK_SCOPE = 'cargo.quick_sale';
/** Canales que atienden en persona: el mostrador de una sucursal o una agencia externa. */
export const ATTENDING_KINDS = ['COUNTER', 'EXTERNAL_AGENCY'] as const;
const PARTIES_TABLE = 'cargo_order_parties';
const human = (d: string) => d.split('-').reverse().join('/');
const addDays = (d: string, days: number) => {
  const date = new Date(`${d}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const money = (cents: bigint) => {
  const s = cents.toString().padStart(3, '0');
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
};
const cents = (v: string) => BigInt(v.replace('.', ''));

const SUMMARY = {
  origin: { select: BRANCH_SELECT },
  destination: { select: BRANCH_SELECT },
  parties: { select: { role: true, givenNames: true, lastNames: true } },
  items: { select: { kind: true } },
  // Para el mostrador de entrega (10.5d): qué falta cobrar y desde cuándo espera.
  quotes: { where: { status: 'ACCEPTED' }, select: { status: true, total: true } },
  saleLines: { where: { status: 'ACTIVE' }, select: { saleId: true, status: true } },
  assignments: { where: { status: 'CONFIRMED' }, select: { unloadedAt: true } },
} as const satisfies Prisma.CargoOrderInclude;
const FULL = {
  ...SUMMARY,
  parties: true,
  items: { orderBy: { seq: 'asc' }, include: { category: { select: { id: true, name: true } } } },
  quotes: { orderBy: { version: 'desc' } },
  // La venta de la contratación (10.2a): la línea más reciente, activa o anulada.
  saleLines: { orderBy: { createdAt: 'desc' }, take: 1, select: { saleId: true, status: true } },
  // Las asignaciones a viajes (10.2b), de la más reciente a la más antigua.
  assignments: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: {
      item: { select: { seq: true } },
      trip: { select: { id: true, code: true, plannedDepartureAt: true } },
    },
  },
  // La entrega (10.3b): a quién más deja recoger el remitente, quién recogió y las fotos.
  pickupAuthorizations: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  delivery: true,
  evidence: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  // La anulación con devolución (10.3c).
  refund: { select: { paidAmount: true, refundAmount: true } },
} as const satisfies Prisma.CargoOrderInclude;
type SummaryRow = Prisma.CargoOrderGetPayload<{ include: typeof SUMMARY }>;
type FullRow = Prisma.CargoOrderGetPayload<{ include: typeof FULL }>;
type QuoteRow = FullRow['quotes'][number];
type AssignmentRow = FullRow['assignments'][number];
type PricedOrder = Prisma.CargoOrderGetPayload<{
  include: {
    origin: { select: typeof BRANCH_SELECT & { locationId: true } };
    destination: { select: typeof BRANCH_SELECT & { locationId: true } };
    items: true;
  };
}>;

/**
 * Pedidos de carga y su cotización (Fase 10.1, capa L3; main-flows F6; F10-Q1 a F10-Q5, Q8 y Q9). Todo con `yebo_app`
 * y el tenant del contexto (RLS).
 * - Registrar el pedido: en UNA transacción, la clave de idempotencia, el pedido, sus partes cifradas y sus renglones;
 *   la base comprueba al cierre que no falte nada. Cada renglón exige el módulo de su tipo (CARGO o VEHICLE_TRANSPORT).
 * - Cotizar: el servidor calcula con el tarifario de carga vigente hoy (la carga) y con la tarifa por unidad de la ruta
 *   (los vehículos). Una versión nueva reemplaza a la enviada. El total final puede ser otro, con permiso y motivo.
 * - Aceptar, rechazar y anular se hacen con el pedido bloqueado: dos aceptaciones a la vez dejan una sola.
 * - Contratar (10.2a, F10-Q7): con el pedido bloqueado, la cotización aceptada pasa a venta con su pago completo (o, si
 *   la empresa lo permite, queda para cobrarse en destino). Idempotente, como la recepción de encomiendas.
 */
@Injectable()
export class CargoOrdersService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly people: ShipmentPeople,
    private readonly rates: RatesService,
    private readonly channels: SalesChannelAccess,
    private readonly sales: SalesService,
    private readonly modules: EffectiveModulesService,
    private readonly permissions: PermissionService,
    private readonly assignments: CargoAssignmentsService,
    private readonly directory: UserDirectoryService,
  ) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Ajustes
  // ---------------------------------------------------------------------------------------------------------------

  async settings(): Promise<CargoSettings> {
    return this.db.transaction((tx) => this.settingsIn(tx));
  }

  async updateSettings(input: CargoSettings): Promise<CargoSettings> {
    return this.db.transaction(async (tx) => {
      await tx.tenantSetting.update({
        where: { tenantId: this.ctx.tenantId() },
        data: {
          cargoQuoteValidDays: input.quoteValidDays,
          cargoQuoteTerms: input.quoteTerms,
          cargoAllowPayAtDestination: input.allowPayAtDestination,
          cargoVehiclePhotosOnLoad: input.vehiclePhotosOnLoad,
        },
        select: { tenantId: true },
      });
      return this.settingsIn(tx);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Registrar y consultar
  // ---------------------------------------------------------------------------------------------------------------

  /** `key` es la `Idempotency-Key`: con los mismos datos devuelve el pedido ya registrado; con otros, 422. */
  async create(
    key: string,
    input: CreateCargoOrderRequest,
  ): Promise<{ order: CargoOrder; replayed: boolean }> {
    const tenantId = this.ctx.tenantId();
    const hash = createHash('sha256').update(stableJson(input)).digest();
    const prior = await this.db.transaction((tx) => this.findKey(tx, key));
    if (prior) return this.replay(prior, hash);
    await this.assertModules(input.items.map((i) => i.kind));

    const id = randomUUID();
    try {
      const outcome = await this.db.transaction(async (tx) => {
        const claimed = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO idempotency_keys (id, tenant_id, scope, key, request_hash, resource_id)
          VALUES (gen_random_uuid(), ${tenantId}::uuid, ${SCOPE}, ${key}, ${hash}, ${id}::uuid)
          ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING id::text`;
        if (claimed.length === 0) return { prior: await this.findKey(tx, key) };
        await this.write(tx, id, input);
        return { prior: null };
      });
      if (outcome.prior) return this.replay(outcome.prior, hash);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('No se pudo generar el código del pedido: vuelve a intentarlo');
      }
      throw e;
    }
    return { order: await this.get(id), replayed: false };
  }

  async get(id: string): Promise<CargoOrder> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const { row, sale, nameOf } = await this.db.transaction(async (tx) => {
      const row = await tx.cargoOrder.findUnique({ where: { id }, include: FULL });
      const saleId = row?.saleLines[0]?.saleId;
      const sale = saleId ? ((await this.sales.viewsIn(tx, [saleId])).get(saleId) ?? null) : null;
      const { delivery } = row ?? {};
      const by = delivery ? [{ kind: delivery.deliveredByKind, id: delivery.deliveredById }] : [];
      return { row, sale, nameOf: await actorNames(tx, this.directory, by) };
    });
    if (!row) throw NOT_FOUND();
    return this.toOrder(row, sale, nameOf);
  }

  async list(q: CargoOrdersQuery): Promise<CargoOrderSummary[]> {
    const where: Prisma.CargoOrderWhereInput = {};
    if (q.code !== undefined) {
      const code = parseCargoCode(q.code);
      if (!code) return []; // Mal escrito: el dígito verificador no coincide.
      where.code = code;
    }
    if (q.docType && q.docNumber) {
      where.parties = {
        some: { docType: q.docType, docNumberBidx: this.people.index(q.docType, q.docNumber) },
      };
    }
    if (q.status) where.status = q.status;
    if (q.destinationBranchId) where.destinationBranchId = q.destinationBranchId;
    const order = q.destinationBranchId ? 'asc' : 'desc';
    const rows = await this.db.transaction((tx) =>
      tx.cargoOrder.findMany({
        where,
        orderBy: [{ requestedAt: order }, { id: order }],
        take: CARGO_ORDERS_LIMIT,
        include: SUMMARY,
      }),
    );
    return rows.map((r) => this.toSummary(r));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Cotizar, aceptar, rechazar y anular
  // ---------------------------------------------------------------------------------------------------------------

  /** Calcula sin guardar, para mostrarlo antes de emitir. */
  async preview(id: string, req: CargoQuoteRequest): Promise<CargoPricing> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const order = await this.loadForPricing(tx, id);
      assertQuotable(order.status);
      return this.price(tx, order, req);
    });
  }

  /** Emite una versión nueva: la enviada anterior queda reemplazada. */
  async issue(id: string, req: IssueCargoQuoteRequest): Promise<CargoOrder> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    if (req.finalTotal !== null && !(await this.permissions.current()).has('cargo.quote.override')) {
      throw new AppError('FORBIDDEN', 'Cambiar el total calculado exige el permiso de ajuste de precio', 403);
    }
    await this.db.transaction(async (tx) => {
      await this.lockOrder(tx, id);
      await this.issueIn(tx, id, req);
    });
    return this.get(id);
  }

  /**
   * Emite dentro de la transacción del llamador, con el pedido ya bloqueado. En la venta rápida (F10-Q2) la cotización se
   * acepta enseguida: si la empresa no fijó la vigencia, vale solo hoy.
   */
  private async issueIn(tx: Tx, id: string, req: IssueCargoQuoteRequest, quick = false): Promise<void> {
    const actor = this.ctx.actor();
    const now = this.ctx.now();
    const order = await this.loadForPricing(tx, id);
    assertQuotable(order.status);
    await this.assertModules(order.items.map((i) => i.kind));
    const { quoteValidDays, quoteTerms } = await this.settingsIn(tx);
    if (quoteValidDays === null && !quick) {
      throw conflict('La empresa aún no fija cuántos días vale una cotización: configúralo antes de cotizar');
    }
    const pricing = await this.price(tx, order, req);
    if (pricing.computedTotal !== req.expectedComputedTotal) {
      throw conflict(
        `El precio calculado cambió: ahora es S/ ${pricing.computedTotal}. Revísalo antes de cotizar`,
      );
    }
    if (req.finalTotal !== null && req.finalTotal === pricing.computedTotal) {
      throw invalid('El total final es el mismo que el calculado: no hay ajuste que registrar');
    }
    const previous = await tx.cargoQuote.findFirst({
      where: { orderId: id },
      orderBy: { version: 'desc' },
      select: { id: true, version: true, status: true },
    });
    if (previous?.status === 'SENT') {
      await tx.cargoQuote.update({
        where: { id: previous.id },
        data: { status: 'SUPERSEDED', closedAt: now, closedByKind: actor.kind, closedById: actor.id },
        select: { id: true },
      });
    }
    await tx.cargoQuote.create({
      data: {
        tenantId: this.ctx.tenantId(),
        orderId: id,
        version: (previous?.version ?? 0) + 1,
        rateTableVersionId: pricing.rate?.versionId ?? null,
        routeId: pricing.routeId,
        pricing: pricing as unknown as Prisma.InputJsonValue,
        computedTotal: new Prisma.Decimal(pricing.computedTotal),
        total: new Prisma.Decimal(req.finalTotal ?? pricing.computedTotal),
        overrideReason: req.overrideReason,
        validUntil: new Date(`${addDays(this.ctx.today(), quoteValidDays ?? 0)}T00:00:00Z`),
        terms: quoteTerms,
        issuedByKind: actor.kind,
        issuedById: actor.id,
        issuedAt: now,
      },
      select: { id: true },
    });
    if (order.status === 'REQUESTED') await this.setStatus(tx, id, 'QUOTED');
  }

  /** Anota que el cliente aceptó esa versión: la vigente, no vencida y con el total que vio. */
  async accept(id: string, version: number, req: AcceptCargoQuoteRequest): Promise<CargoOrder> {
    return this.closeQuote(id, version, (tx, row, today) => this.acceptIn(tx, id, row, today, req));
  }

  private async acceptIn(
    tx: Tx,
    id: string,
    row: QuoteRow,
    today: string,
    req: AcceptCargoQuoteRequest,
  ): Promise<void> {
    if (row.validUntil && isoDate(row.validUntil) < today) {
      throw conflict(
        `La cotización ${row.version} venció el ${human(isoDate(row.validUntil))}: emite una nueva`,
      );
    }
    if (row.total.toFixed(2) !== req.expectedTotal) {
      throw conflict(
        `El total de la cotización ${row.version} es S/ ${row.total.toFixed(2)}, no el que se aceptó`,
      );
    }
    const actor = this.ctx.actor();
    const doc = this.people.encrypt('cargo_quotes', 'acceptor_doc', row.id, req.acceptedBy.docNumber);
    await tx.cargoQuote.update({
      where: { id: row.id },
      data: {
        status: 'ACCEPTED',
        acceptedVia: req.via,
        acceptorDocType: req.acceptedBy.docType,
        acceptorDocCiphertext: doc.ciphertext,
        acceptorDocBidx: this.people.index(req.acceptedBy.docType, req.acceptedBy.docNumber),
        acceptorGivenNames: req.acceptedBy.givenNames,
        acceptorLastNames: req.acceptedBy.lastNames,
        acceptorKeyVersion: doc.keyVersion,
        acceptedByKind: actor.kind,
        acceptedById: actor.id,
        acceptedAt: this.ctx.now(),
      },
      select: { id: true },
    });
    await this.setStatus(tx, id, 'APPROVED');
  }

  /** El cliente no la acepta: el pedido vuelve a esperar una cotización. */
  async reject(id: string, version: number, reason: string): Promise<CargoOrder> {
    return this.closeQuote(id, version, async (tx, row) => {
      const actor = this.ctx.actor();
      await tx.cargoQuote.update({
        where: { id: row.id },
        data: {
          status: 'REJECTED',
          closeReason: reason,
          closedAt: this.ctx.now(),
          closedByKind: actor.kind,
          closedById: actor.id,
        },
        select: { id: true },
      });
      await this.setStatus(tx, id, 'REQUESTED');
    });
  }

  /** Anula el pedido antes de contratarlo (sin venta todavía); la cotización enviada queda anulada. */
  async cancel(id: string, reason: string): Promise<CargoOrder> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const actor = this.ctx.actor();
    const now = this.ctx.now();
    await this.db.transaction(async (tx) => {
      const status = await this.lockOrder(tx, id);
      if (status === 'CANCELLED') throw conflict('El pedido ya está anulado');
      if (!['REQUESTED', 'QUOTED', 'APPROVED'].includes(status)) {
        throw conflict('El pedido ya está contratado: se anula con su devolución');
      }
      await tx.cargoQuote.updateMany({
        where: { orderId: id, status: 'SENT' },
        data: {
          status: 'CANCELLED',
          closeReason: reason,
          closedAt: now,
          closedByKind: actor.kind,
          closedById: actor.id,
        },
      });
      await tx.cargoOrder.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          cancelledAt: now,
          cancelReason: reason,
          cancelledByKind: actor.kind,
          cancelledById: actor.id,
        },
        select: { id: true },
      });
    });
    return this.get(id);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Contratar (10.2a)
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * Contrata el pedido aprobado por el total de su cotización aceptada (F10-Q7): con el pago completo, en un mostrador
   * de la sucursal de origen o en una agencia; o con el pago en destino, si la empresa lo permite. `key` es la
   * `Idempotency-Key`: con los mismos datos devuelve el pedido ya contratado; con otros, 422.
   */
  async contract(
    id: string,
    key: string,
    input: ContractCargoOrderRequest,
  ): Promise<{ order: CargoOrder; replayed: boolean }> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const tenantId = this.ctx.tenantId();
    const hash = createHash('sha256').update(stableJson({ id, input })).digest();
    const prior = await this.db.transaction((tx) => this.findKey(tx, key, CONTRACT_SCOPE));
    if (prior) return this.replay(prior, hash);
    const kinds = await this.db.transaction((tx) =>
      tx.cargoItem.findMany({ where: { orderId: id }, select: { kind: true } }),
    );
    if (kinds.length === 0) throw NOT_FOUND();
    await this.assertModules(kinds.map((i) => i.kind));
    for (const p of input.payments) {
      if (p.method === 'GATEWAY') throw invalid('La pasarela de pago es solo de la venta en línea');
    }

    try {
      const outcome = await this.db.transaction(async (tx) => {
        const claimed = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO idempotency_keys (id, tenant_id, scope, key, request_hash, resource_id)
          VALUES (gen_random_uuid(), ${tenantId}::uuid, ${CONTRACT_SCOPE}, ${key}, ${hash}, ${id}::uuid)
          ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING id::text`;
        if (claimed.length === 0) return { prior: await this.findKey(tx, key, CONTRACT_SCOPE) };
        await this.writeContract(tx, id, input);
        return { prior: null };
      });
      if (outcome.prior) return this.replay(outcome.prior, hash);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('No se pudo generar el código de la venta: vuelve a intentarlo');
      }
      throw e;
    }
    return { order: await this.get(id), replayed: false };
  }

  private async writeContract(tx: Tx, id: string, input: ContractCargoOrderRequest): Promise<void> {
    const status = await this.lockOrder(tx, id);
    if (status === 'CANCELLED') throw conflict('El pedido está anulado');
    if (status === 'REQUESTED' || status === 'QUOTED') {
      throw conflict(
        'El pedido aún no tiene una cotización aceptada: anota la aceptación antes de contratar',
      );
    }
    if (status !== 'APPROVED') throw conflict('El pedido ya está contratado');
    const order = await tx.cargoOrder.findUniqueOrThrow({
      where: { id },
      select: {
        code: true,
        originBranchId: true,
        origin: { select: { location: { select: { name: true } } } },
        destination: { select: { location: { select: { name: true } } } },
      },
    });
    const channel = await this.channels.load(tx, input.channelId);
    if (!ATTENDING_KINDS.some((k) => k === channel.kind)) {
      throw invalid('Un pedido de carga se contrata en un mostrador o en una agencia');
    }
    if (channel.kind === 'COUNTER' && channel.branchId !== order.originBranchId) {
      throw invalid('El mostrador contrata los pedidos que salen de su propia sucursal');
    }
    if (input.paymentMode === 'DESTINATION' && !(await this.settingsIn(tx)).allowPayAtDestination) {
      throw conflict('La empresa no permite contratar la carga con el pago en destino');
    }
    const quote = await tx.cargoQuote.findFirst({
      where: { orderId: id, status: 'ACCEPTED' },
      select: { version: true, total: true },
    });
    if (!quote) throw new Error('El pedido aprobado no tiene su cotización aceptada');
    if (quote.total.toFixed(2) !== input.expectedTotal) {
      throw conflict(
        `El total aceptado (cotización ${quote.version}) es S/ ${quote.total.toFixed(2)}, no el que se quiere cobrar`,
      );
    }
    const actor = this.ctx.actor();
    // Primero el pedido: la línea de venta de una carga solo se registra para un pedido ya contratado (base).
    await tx.cargoOrder.update({
      where: { id },
      data: {
        status: 'CONTRACTED',
        paymentMode: input.paymentMode,
        contractedAt: this.ctx.now(),
        contractedByKind: actor.kind,
        contractedById: actor.id,
      },
      select: { id: true },
    });
    if (input.paymentMode === 'ORIGIN') {
      await this.sales.recordIn(tx, {
        channelId: channel.id,
        lines: [
          {
            concept: 'CARGO_FREIGHT',
            description:
              `Carga ${cargoLabel(order.code)} · ${order.origin.location.name} → ${order.destination.location.name}`
                .slice(0, 200)
                .trim(),
            unitPrice: quote.total,
            discount: new Prisma.Decimal(0),
            discountReason: null,
            cargoOrderId: id,
          },
        ],
        payments: input.payments,
      });
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Venta rápida (10.2b, F10-Q2)
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * Cotiza con la tarifa de la ruta, anota la aceptación de quien está presente, contrata con el pago completo y asigna
   * al viaje, en UNA transacción: si algo falla (el precio cambió, no cabe, la zona exige aprobación), no queda nada. Solo
   * para un pedido recién registrado que trae solo vehículos. `key` es la `Idempotency-Key`.
   */
  async quickSale(
    id: string,
    key: string,
    input: QuickCargoSaleRequest,
  ): Promise<{ order: CargoOrder; replayed: boolean }> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const tenantId = this.ctx.tenantId();
    const hash = createHash('sha256').update(stableJson({ id, input })).digest();
    const prior = await this.db.transaction((tx) => this.findKey(tx, key, QUICK_SCOPE));
    if (prior) return this.replay(prior, hash);
    const granted = await this.permissions.current();
    for (const [code, what] of [
      ['cargo.contract', 'contratar'],
      ['cargo.assign', 'asignar a un viaje'],
    ] as const) {
      if (!granted.has(code)) {
        throw new AppError('FORBIDDEN', `La venta rápida exige también el permiso para ${what}`, 403);
      }
    }
    const kinds = await this.db.transaction((tx) =>
      tx.cargoItem.findMany({ where: { orderId: id }, select: { kind: true } }),
    );
    if (kinds.length === 0) throw NOT_FOUND();
    if (kinds.some((k) => !isVehicleKind(k.kind))) {
      throw conflict('La venta rápida es solo para vehículos: la carga se cotiza y se contrata aparte');
    }
    await this.assertModules(kinds.map((k) => k.kind));
    for (const p of input.payments) {
      if (p.method === 'GATEWAY') throw invalid('La pasarela de pago es solo de la venta en línea');
    }
    const assignment = { tripId: input.tripId, items: input.items };
    await this.assignments.releaseExpiredFor(assignment);

    try {
      const outcome = await this.db.transaction(async (tx) => {
        const claimed = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO idempotency_keys (id, tenant_id, scope, key, request_hash, resource_id)
          VALUES (gen_random_uuid(), ${tenantId}::uuid, ${QUICK_SCOPE}, ${key}, ${hash}, ${id}::uuid)
          ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING id::text`;
        if (claimed.length === 0) return { prior: await this.findKey(tx, key, QUICK_SCOPE) };
        // Mismo orden de candados que la asignación: el viaje y después el pedido.
        await this.assignments.lockTrip(tx, input.tripId);
        const status = await this.lockOrder(tx, id);
        if (status !== 'REQUESTED') {
          throw conflict(
            status === 'CANCELLED'
              ? 'El pedido está anulado'
              : 'La venta rápida es para un pedido recién registrado, aún sin cotizar',
          );
        }
        await this.issueIn(
          tx,
          id,
          {
            rateTableId: null,
            routeId: input.routeId,
            expectedComputedTotal: input.expectedTotal,
            finalTotal: null,
            overrideReason: null,
          },
          true,
        );
        const row = await tx.cargoQuote.findFirstOrThrow({ where: { orderId: id, status: 'SENT' } });
        await this.acceptIn(tx, id, row, this.ctx.today(), {
          via: 'IN_PERSON',
          acceptedBy: input.acceptedBy,
          expectedTotal: input.expectedTotal,
        });
        await this.writeContract(tx, id, {
          channelId: input.channelId,
          expectedTotal: input.expectedTotal,
          paymentMode: 'ORIGIN',
          payments: input.payments,
        });
        await this.assignments.assignIn(tx, id, assignment, { noApproval: true });
        return { prior: null };
      });
      if (outcome.prior) return this.replay(outcome.prior, hash);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('No se pudo generar el código de la venta: vuelve a intentarlo');
      }
      throw e;
    }
    return { order: await this.get(id), replayed: false };
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async settingsIn(tx: Tx): Promise<CargoSettings> {
    const s = await tx.tenantSetting.findUniqueOrThrow({
      where: { tenantId: this.ctx.tenantId() },
      select: {
        cargoQuoteValidDays: true,
        cargoQuoteTerms: true,
        cargoAllowPayAtDestination: true,
        cargoVehiclePhotosOnLoad: true,
      },
    });
    return {
      quoteValidDays: s.cargoQuoteValidDays,
      quoteTerms: s.cargoQuoteTerms,
      allowPayAtDestination: s.cargoAllowPayAtDestination,
      vehiclePhotosOnLoad: s.cargoVehiclePhotosOnLoad,
    };
  }

  /** F10-Q1: la carga exige el módulo CARGO; los vehículos, VEHICLE_TRANSPORT. */
  private async assertModules(kinds: readonly CargoOrder['lines'][number]['kind'][]): Promise<void> {
    const enabled = await this.modules.current();
    const missing = kinds.find((k) => !enabled.has(moduleOfKind(k)));
    if (missing) {
      throw new AppError(
        'MODULE_NOT_ENABLED',
        `La empresa no tiene habilitado el módulo para «${CARGO_ITEM_KIND_NAME[missing]}»`,
        403,
      );
    }
  }

  private async write(tx: Tx, id: string, input: CreateCargoOrderRequest): Promise<void> {
    const tenantId = this.ctx.tenantId();
    const channel = await this.channels.load(tx, input.channelId);
    if (!ATTENDING_KINDS.some((k) => k === channel.kind)) {
      throw invalid('Un pedido de carga se registra en un mostrador o en una agencia');
    }
    if (channel.kind === 'COUNTER' && channel.branchId !== input.originBranchId) {
      throw invalid('El mostrador registra pedidos que salen de su propia sucursal');
    }
    const rows = await tx.branch.findMany({
      where: { id: { in: [input.originBranchId, input.destinationBranchId] }, archivedAt: null },
      select: { ...BRANCH_SELECT, locationId: true, isReceptionPoint: true, isPickupPoint: true },
    });
    const origin = rows.find((b) => b.id === input.originBranchId);
    const destination = rows.find((b) => b.id === input.destinationBranchId);
    if (!origin || !destination) throw invalid('Una de las sucursales no es de la empresa o está archivada');
    if (!origin.isReceptionPoint) throw conflict(`${origin.name} no recibe carga`);
    if (!destination.isPickupPoint) throw conflict(`En ${destination.name} no se entrega carga`);
    if (origin.locationId === destination.locationId) {
      throw conflict(
        `${origin.name} y ${destination.name} están en el mismo lugar: no hay trayecto que cobrar`,
      );
    }
    const categoryIds = [
      ...new Set(input.items.flatMap((i) => (i.goodsCategoryId ? [i.goodsCategoryId] : []))),
    ];
    const categories = await tx.goodsCategory.findMany({
      where: { id: { in: categoryIds }, archivedAt: null },
      select: { id: true, name: true, accepted: true },
    });
    if (categories.length !== categoryIds.length) {
      throw invalid('Una de las categorías no es de la empresa o está archivada');
    }
    const refused = categories.find((c) => !c.accepted);
    if (refused) throw conflict(`La empresa no recibe «${refused.name}»`);

    const actor = this.ctx.actor();
    const code = shipmentCode(Array.from({ length: SHIPMENT_CODE_BODY }, () => randomInt(32)));
    await tx.cargoOrder.create({
      data: {
        id,
        tenantId,
        code,
        channelId: channel.id,
        originBranchId: origin.id,
        destinationBranchId: destination.id,
        itemCount: input.items.length,
        description: input.description,
        specialConditions: input.specialConditions,
        declaredValue: input.declaredValue,
        createdByKind: actor.kind,
        createdById: actor.id,
        requestedAt: this.ctx.now(),
      },
      select: { id: true },
    });
    await tx.cargoOrderParty.createMany({
      data: [this.partyRow(id, 'SENDER', input.sender), this.partyRow(id, 'RECIPIENT', input.recipient)],
    });
    await tx.cargoItem.createMany({
      data: input.items.map((it, i) => ({
        tenantId,
        orderId: id,
        seq: i + 1,
        kind: it.kind,
        description: it.description,
        quantity: it.quantity,
        unitWeightKg: it.unitWeightKg,
        lengthCm: it.dimensions?.lengthCm ?? null,
        widthCm: it.dimensions?.widthCm ?? null,
        heightCm: it.dimensions?.heightCm ?? null,
        goodsCategoryId: it.goodsCategoryId,
        priceClassCode: it.priceClassCode,
        plate: it.vehicle?.plate ?? null,
        brand: it.vehicle?.brand ?? null,
        model: it.vehicle?.model ?? null,
        color: it.vehicle?.color ?? null,
        vin: it.vehicle?.vin ?? null,
        ownershipCard: it.vehicle?.ownershipCard ?? null,
      })),
    });
  }

  private partyRow(orderId: string, role: PartyRole, p: ShipmentPartyInput) {
    const id = randomUUID();
    const doc = this.people.encrypt(PARTIES_TABLE, 'doc_number', id, p.docNumber);
    const phone = this.people.encrypt(PARTIES_TABLE, 'phone', id, p.phone);
    return {
      id,
      tenantId: this.ctx.tenantId(),
      orderId,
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

  private async loadForPricing(tx: Tx, id: string): Promise<PricedOrder> {
    const order = await tx.cargoOrder.findUnique({
      where: { id },
      include: {
        origin: { select: { ...BRANCH_SELECT, locationId: true } },
        destination: { select: { ...BRANCH_SELECT, locationId: true } },
        items: { orderBy: { seq: 'asc' } },
      },
    });
    if (!order) throw NOT_FOUND();
    return order;
  }

  /** El precio de hoy: el tarifario de carga para la carga y la tarifa de la ruta para cada vehículo. */
  private async price(tx: Tx, order: PricedOrder, req: CargoQuoteRequest): Promise<CargoPricing> {
    const goods = order.items.filter((i) => !isVehicleKind(i.kind));
    const vehicles = order.items.filter((i) => isVehicleKind(i.kind));
    const from = order.origin.location.name;
    const to = order.destination.location.name;
    if (goods.length > 0 && req.rateTableId === null) throw invalid('Elige el tarifario de carga');
    if (goods.length === 0 && req.rateTableId !== null) {
      throw invalid('El pedido solo trae vehículos: se cobran con la tarifa de la ruta, sin tarifario');
    }
    if (vehicles.length > 0 && req.routeId === null)
      throw invalid('Elige la ruta de la tarifa de los vehículos');
    if (vehicles.length === 0 && req.routeId !== null) {
      throw invalid('El pedido no trae vehículos: no hace falta la ruta');
    }

    let rate: RateQuote | null = null;
    if (req.rateTableId !== null) {
      try {
        rate = await this.rates.quoteIn(
          tx,
          req.rateTableId,
          {
            originLocationId: order.origin.locationId,
            destinationLocationId: order.destination.locationId,
            date: null,
            draft: false,
            packages: goods.map((i) => ({
              weightKg: i.unitWeightKg.toFixed(3),
              dimensions:
                i.lengthCm !== null && i.widthCm !== null && i.heightCm !== null
                  ? { lengthCm: i.lengthCm, widthCm: i.widthCm, heightCm: i.heightCm }
                  : null,
              goodsCategoryId: i.goodsCategoryId,
              quantity: i.quantity,
            })),
          },
          'CARGO',
        );
      } catch (e) {
        // El tarifario numera los bultos que recibe; aquí se nombra el renglón del pedido.
        const m = e instanceof AppError ? /renglón (\d+)/.exec(e.message) : null;
        const item = m ? goods[Number(m[1]) - 1] : undefined;
        if (e instanceof AppError && item) {
          throw invalid(e.message.replace(/renglón \d+/, `renglón ${item.seq}`));
        }
        throw e;
      }
    }

    const fares: CargoFareLine[] = [];
    if (req.routeId !== null) {
      if (!UUID.safeParse(req.routeId).success) throw invalid('Esa ruta no es de la empresa');
      const route = await tx.route.findFirst({ where: { id: req.routeId }, select: { id: true } });
      if (!route) throw invalid('Esa ruta no es de la empresa');
      const day = new Date(`${this.ctx.today()}T00:00:00Z`);
      for (const v of vehicles) {
        const priceClassCode = v.priceClassCode as string;
        const fare = await tx.fare.findFirst({
          where: {
            routeId: req.routeId,
            originLocationId: order.origin.locationId,
            destinationLocationId: order.destination.locationId,
            service: 'VEHICLE_TRANSPORT',
            priceClassCode,
            status: 'ACTIVE',
            validFrom: { lte: day },
            OR: [{ validTo: null }, { validTo: { gt: day } }],
          },
          select: { id: true, amount: true },
        });
        if (!fare) {
          throw conflict(
            `No hay tarifa ${priceClassCode} de transporte de vehículos de ${from} a ${to} hoy en esa ruta ` +
              `(renglón ${v.seq}, ${v.plate ?? ''})`.replace(', )', ')'),
          );
        }
        fares.push({
          itemSeq: v.seq,
          fareId: fare.id,
          priceClassCode,
          quantity: v.quantity,
          unitPrice: fare.amount.toFixed(2),
          amount: money(cents(fare.amount.toFixed(2)) * BigInt(v.quantity)),
        });
      }
    }
    const total = (rate ? cents(rate.total) : 0n) + fares.reduce((sum, f) => sum + cents(f.amount), 0n);
    return { rate, routeId: req.routeId, fares, computedTotal: money(total) };
  }

  /** Bloquea el pedido (todo lo que cambia su estado pasa por aquí, de uno en uno). */
  private async lockOrder(tx: Tx, id: string): Promise<string> {
    const [row] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status::text AS status FROM cargo_orders WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row) throw NOT_FOUND();
    return row.status;
  }

  private async setStatus(tx: Tx, id: string, status: 'REQUESTED' | 'QUOTED' | 'APPROVED'): Promise<void> {
    await tx.cargoOrder.update({ where: { id }, data: { status }, select: { id: true } });
  }

  /** Acepta o rechaza una versión: la enviada (no reemplazada, ni cerrada) de un pedido cotizado. */
  private async closeQuote(
    id: string,
    version: number,
    run: (tx: Tx, row: QuoteRow, today: string) => Promise<void>,
  ): Promise<CargoOrder> {
    if (!UUID.safeParse(id).success || version < 1 || version > 32_767) throw NOT_FOUND();
    await this.db.transaction(async (tx) => {
      const status = await this.lockOrder(tx, id);
      const row = await tx.cargoQuote.findFirst({ where: { orderId: id, version } });
      if (!row) throw NOT_FOUND();
      if (row.status !== 'SENT') {
        throw conflict(
          {
            ACCEPTED: `La cotización ${version} ya fue aceptada`,
            SUPERSEDED: `La cotización ${version} fue reemplazada por otra más reciente`,
            REJECTED: `La cotización ${version} ya fue rechazada`,
            CANCELLED: `La cotización ${version} está anulada`,
          }[row.status],
        );
      }
      if (status !== 'QUOTED') throw conflict('El pedido no está esperando respuesta a una cotización');
      await run(tx, row, this.ctx.today());
    });
    return this.get(id);
  }

  private findKey(tx: Tx, key: string, scope: string = SCOPE) {
    return tx.idempotencyKey.findUnique({
      where: { tenantId_scope_key: { tenantId: this.ctx.tenantId(), scope, key } },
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
    return { order: await this.get(prior.resourceId), replayed: true };
  }

  private toSummary(r: SummaryRow): CargoOrderSummary {
    const name = (role: PartyRole) => {
      const p = r.parties.find((x) => x.role === role);
      return [p?.givenNames, p?.lastNames].filter(Boolean).join(' ');
    };
    return {
      id: r.id,
      code: r.code,
      label: cargoLabel(r.code),
      status: r.status,
      origin: toBranch(r.origin),
      destination: toBranch(r.destination),
      senderName: name('SENDER'),
      recipientName: name('RECIPIENT'),
      items: r.itemCount,
      vehicles: r.items.filter((i) => isVehicleKind(i.kind)).length,
      requestedAt: r.requestedAt.toISOString(),
      toCollect:
        r.paymentMode === 'DESTINATION' &&
        r.status !== 'CANCELLED' &&
        !r.saleLines.some((l) => l.status === 'ACTIVE')
          ? (r.quotes.find((x) => x.status === 'ACCEPTED')?.total.toFixed(2) ?? null)
          : null,
      unloadedAt: r.status === 'UNLOADED' ? lastUnloading(r.assignments) : null,
    };
  }

  private toOrder(
    r: FullRow,
    sale: SaleView | null,
    nameOf: (actor: { kind: string; id: string }) => string | null,
  ): CargoOrder {
    const party = (role: PartyRole): ShipmentParty => {
      const p = r.parties.find((x) => x.role === role);
      if (!p) throw new Error('El pedido no tiene sus partes');
      const plain = (bytes: Uint8Array, column: string) =>
        this.people.decrypt(PARTIES_TABLE, column, p.id, bytes, p.keyVersion);
      return {
        docType: p.docType,
        docNumberMasked: maskTail(plain(p.docNumberCiphertext, 'doc_number')),
        givenNames: p.givenNames,
        lastNames: p.lastNames,
        phoneMasked: maskTail(plain(p.phoneCiphertext, 'phone')),
      };
    };
    const today = this.ctx.today();
    return {
      ...this.toSummary(r),
      sender: party('SENDER'),
      recipient: party('RECIPIENT'),
      description: r.description,
      specialConditions: r.specialConditions,
      declaredValue: r.declaredValue?.toFixed(2) ?? null,
      lines: r.items.map((i) => ({
        id: i.id,
        seq: i.seq,
        kind: i.kind,
        description: i.description,
        quantity: i.quantity,
        unitWeightKg: i.unitWeightKg.toFixed(3),
        dimensions:
          i.lengthCm !== null && i.widthCm !== null && i.heightCm !== null
            ? { lengthCm: i.lengthCm, widthCm: i.widthCm, heightCm: i.heightCm }
            : null,
        goodsCategory: i.category,
        priceClassCode: i.priceClassCode,
        vehicle:
          i.plate !== null
            ? {
                plate: i.plate,
                brand: i.brand ?? '',
                model: i.model ?? '',
                color: i.color ?? '',
                vin: i.vin,
                ownershipCard: i.ownershipCard,
              }
            : null,
      })),
      quotes: r.quotes.map((q) => this.toQuote(q, today)),
      contract:
        r.paymentMode && r.contractedAt
          ? { paymentMode: r.paymentMode, at: r.contractedAt.toISOString() }
          : null,
      sale,
      assignments: r.assignments.map((a) => toAssignment(a)),
      pickupAuthorizations: r.pickupAuthorizations.map((z) => ({
        id: z.id,
        docType: z.docType,
        docNumberMasked: this.people.maskedDoc('cargo_pickup_authorizations', z),
        givenNames: z.givenNames,
        lastNames: z.lastNames,
        revokedAt: z.revokedAt?.toISOString() ?? null,
      })),
      delivery: r.delivery
        ? {
            relationship: r.delivery.relationship === 'AUTHORIZED' ? 'AUTHORIZED' : 'RECIPIENT',
            docType: r.delivery.docType,
            docNumberMasked: this.people.maskedDoc('cargo_deliveries', r.delivery),
            givenNames: r.delivery.givenNames,
            lastNames: r.delivery.lastNames,
            notes: r.delivery.notes,
            at: r.delivery.deliveredAt.toISOString(),
            deliveredBy: nameOf({ kind: r.delivery.deliveredByKind, id: r.delivery.deliveredById }),
            // Se entrega siempre en la sucursal de destino (10.3b).
            branchName: r.destination.name,
          }
        : null,
      evidence: r.evidence.map((e) => ({
        id: e.id,
        assignmentId: e.assignmentId,
        deliveryId: e.deliveryId,
        at: e.createdAt.toISOString(),
      })),
      cancellation:
        r.cancelledAt && r.cancelReason
          ? {
              reason: r.cancelReason,
              at: r.cancelledAt.toISOString(),
              paidAmount: r.refund?.paidAmount.toFixed(2) ?? null,
              refundAmount: r.refund?.refundAmount.toFixed(2) ?? null,
            }
          : null,
    };
  }

  private toQuote(q: QuoteRow, today: string): CargoQuote {
    const validUntil = isoDate(q.validUntil);
    const phase: CargoQuotePhase = q.status === 'SENT' && validUntil < today ? 'EXPIRED' : q.status;
    const pricing = q.pricing as unknown as CargoPricing;
    return {
      ...pricing,
      id: q.id,
      version: q.version,
      phase,
      computedTotal: q.computedTotal.toFixed(2),
      total: q.total.toFixed(2),
      overrideReason: q.overrideReason,
      validUntil,
      terms: q.terms,
      issuedAt: q.issuedAt.toISOString(),
      accepted:
        q.status === 'ACCEPTED' &&
        q.acceptedVia &&
        q.acceptorDocType &&
        q.acceptorDocCiphertext &&
        q.acceptedAt
          ? {
              via: q.acceptedVia,
              docType: q.acceptorDocType,
              docNumberMasked: maskTail(
                this.people.decrypt(
                  'cargo_quotes',
                  'acceptor_doc',
                  q.id,
                  q.acceptorDocCiphertext,
                  q.acceptorKeyVersion ?? 1,
                ),
              ),
              givenNames: q.acceptorGivenNames ?? '',
              lastNames: q.acceptorLastNames,
              at: q.acceptedAt.toISOString(),
            }
          : null,
      closed: q.closedAt ? { reason: q.closeReason, at: q.closedAt.toISOString() } : null,
    };
  }
}

/** Cuándo se descargó lo último. */
function lastUnloading(rows: readonly { unloadedAt: Date | null }[]): string | null {
  const times = rows.flatMap((a) => (a.unloadedAt ? [a.unloadedAt.getTime()] : []));
  return times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
}

/** Se cotiza mientras el pedido espera precio o respuesta (no aprobado, contratado ni anulado). */
function assertQuotable(status: string): void {
  if (status === 'CANCELLED') throw conflict('El pedido está anulado');
  if (status !== 'REQUESTED' && status !== 'QUOTED') {
    throw conflict('El pedido ya tiene una cotización aceptada');
  }
}

function toAssignment(a: AssignmentRow): CargoAssignment {
  return {
    id: a.id,
    itemSeq: a.item.seq,
    trip: { id: a.trip.id, code: a.trip.code, plannedDepartureAt: a.trip.plannedDepartureAt.toISOString() },
    fromSeq: a.fromSeq,
    toSeq: a.toSeq,
    zoneCode: a.zoneCode,
    slotCodes: a.slotCodes,
    status: a.status,
    needsApproval: a.needsApproval,
    fit: a.fit as unknown as CargoFit,
    requestedAt: a.createdAt.toISOString(),
    decision: a.decidedAt
      ? { approved: a.status !== 'REJECTED', reason: a.decisionReason, at: a.decidedAt.toISOString() }
      : null,
    release:
      a.releasedAt && a.releaseReason ? { reason: a.releaseReason, at: a.releasedAt.toISOString() } : null,
    loadedAt: a.loadedAt?.toISOString() ?? null,
    unloadedAt: a.unloadedAt?.toISOString() ?? null,
  };
}
