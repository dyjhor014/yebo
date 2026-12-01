import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  APPROVAL_MINUTES,
  shipmentLabel,
  type AuthorizePickupRequest,
  type CollectRequest,
  type DeliverRequest,
  type DeliverySettings,
  type PartyDocument,
  type Receiver,
  type ResetPinRequest,
  type ShipmentAuthorization,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { stableJson } from '../../common/stable-json';
import { Prisma } from '../../generated/prisma/client';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { PermissionService } from '../access/permission.service';
import { FleetContext } from '../fleet/fleet-context';
import { SalesChannelAccess } from '../sales/sales-channel-access.service';
import { SalesService } from '../sales/sales.service';
import { DeliveryPinHasher } from './delivery-pin-hasher';
import { ShipmentPeople } from './shipment-people';
import { WarehousesService } from './warehouses.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Encomienda no encontrada', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const COLLECT_SCOPE = 'shipments.collect';
const LOCKED = () =>
  new AppError(
    'DELIVERY_PIN_LOCKED',
    'La clave está bloqueada por intentos: el remitente debe elegir otra',
    423,
  );

const SHIPMENT = {
  id: true,
  code: true,
  status: true,
  total: true,
  paymentMode: true,
  originBranchId: true,
  destinationBranchId: true,
  origin: { select: { location: { select: { name: true } } } },
  destination: { select: { name: true, location: { select: { name: true } } } },
  parties: { select: { role: true, docType: true, docNumberBidx: true } },
  saleLines: { where: { status: 'ACTIVE' }, select: { id: true } },
} as const satisfies Prisma.ShipmentSelect;
type ShipmentRow = Prisma.ShipmentGetPayload<{ select: typeof SHIPMENT }>;

/**
 * Entrega (Fase 9.4a, capa L3; main-flows F3; shipments.md §1; F9-Q4, Q5 y Q11). Orden de candados: el freno de la persona
 * (consultivo), el envío y su clave. Un intento fallido se confirma en la base aunque la respuesta sea un error: los
 * intentos en paralelo se cuentan todos.
 */
@Injectable()
export class DeliveriesService {
  constructor(
    private readonly db: TenantDbService,
    private readonly cls: ClsService<RequestContextStore>,
    private readonly ctx: FleetContext,
    private readonly people: ShipmentPeople,
    private readonly pins: DeliveryPinHasher,
    private readonly sales: SalesService,
    private readonly channels: SalesChannelAccess,
    private readonly warehouses: WarehousesService,
    private readonly permissions: PermissionService,
  ) {}

  async settings(): Promise<DeliverySettings> {
    return this.db.transaction((tx) => this.settingsIn(tx));
  }

  async updateSettings(input: DeliverySettings): Promise<DeliverySettings> {
    return this.db.transaction(async (tx) => {
      await tx.tenantSetting.update({
        where: { tenantId: this.ctx.tenantId() },
        data: input,
        select: { tenantId: true },
      });
      return this.settingsIn(tx);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Entregar
  // ---------------------------------------------------------------------------------------------------------------

  async deliver(id: string, input: DeliverRequest, ip: string | null): Promise<void> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const failure = await this.db.transaction(async (tx) => {
      const actor = this.ctx.actor();
      // Dos intentos de la misma persona, en fila: no se escapan del freno por ir a la vez.
      if (input.pin !== null) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pin:${actor.id}`}, 0))`;
      }
      const s = await this.lock(tx, id);
      const settings = await this.settingsIn(tx);
      const packageIds = await this.deliverable(tx, s);
      if (s.saleLines.length === 0) {
        throw conflict(`Falta cobrar S/ ${s.total.toFixed(2)}: no se entrega sin el pago en destino`);
      }
      const who = await this.identify(tx, s, input.receiver);
      const now = this.ctx.now();
      const secret = await this.currentSecret(tx, id);
      if (!secret) {
        if (input.pin !== null) {
          throw new AppError('DELIVERY_PIN_NOT_ALLOWED', 'Esta encomienda no lleva clave: quítala', 422);
        }
        if (!who) {
          throw conflict(
            'El documento no es el del destinatario ni el de alguien autorizado por el remitente',
          );
        }
      } else {
        if (input.pin === null) {
          throw new AppError('DELIVERY_PIN_REQUIRED', 'Esta encomienda se entrega con su clave', 422);
        }
        // La empresa (RUC) no se presenta: recoge una persona, con la clave.
        const recipientIsCompany = s.parties.some((p) => p.role === 'RECIPIENT' && p.docType === 'RUC');
        if (!who && settings.requireRecipientIdOnDelivery && !recipientIsCompany) {
          throw conflict(
            'El documento no es el del destinatario ni el de alguien autorizado por el remitente',
          );
        }
        if (secret.status === 'LOCKED') throw LOCKED();
        await this.assertOperatorNotBraked(tx, settings.deliveryPinOperatorLimit, now);
        const tenantId = this.ctx.tenantId();
        const success = await this.pins.verify(
          { hash: secret.pinHash, pepperVersion: secret.pepperVersion },
          tenantId,
          id,
          input.pin,
        );
        await tx.deliveryPinAttempt.create({
          data: {
            tenantId,
            shipmentId: id,
            secretId: secret.id,
            actorKind: actor.kind,
            actorId: actor.id,
            ip,
            success,
            occurredAt: now,
          },
          select: { id: true },
        });
        if (!success) {
          const { deliveryPinMaxAttempts: max } = await tx.tenantSetting.findUniqueOrThrow({
            where: { tenantId },
            select: { deliveryPinMaxAttempts: true },
          });
          const failed = secret.failedAttempts + 1;
          const locked = failed >= max;
          await tx.shipmentDeliverySecret.update({
            where: { id: secret.id },
            data: { failedAttempts: failed, ...(locked && { status: 'LOCKED', lockedAt: now }) },
            select: { id: true },
          });
          // Se devuelve (no se lanza): el intento queda confirmado.
          return locked
            ? LOCKED()
            : new AppError(
                'DELIVERY_PIN_INVALID',
                `Clave incorrecta. Intentos restantes: ${max - failed}`,
                422,
              );
        }
        await tx.shipmentDeliverySecret.update({
          where: { id: secret.id },
          data: { status: 'CONSUMED' },
          select: { id: true },
        });
      }
      const deliveryId = randomUUID();
      await tx.deliveryConfirmation.create({
        data: {
          id: deliveryId,
          tenantId: this.ctx.tenantId(),
          shipmentId: id,
          method: secret ? 'PIN' : 'STANDARD',
          relationship: who?.relationship ?? 'KEY_HOLDER',
          pickupAuthorizationId: who?.authorizationId ?? null,
          ...this.people.columns('delivery_confirmations', deliveryId, input.receiver),
          branchId: s.destinationBranchId,
          notes: input.notes,
          deliveredByKind: actor.kind,
          deliveredById: actor.id,
          deliveredAt: now,
        },
        select: { id: true },
      });
      await tx.shipmentPackage.updateMany({
        where: { id: { in: packageIds } },
        data: { status: 'DELIVERED', currentWarehouseId: null, deliveryId },
      });
      return null;
    });
    if (failure) throw failure;
  }

  /** Cobra el pago en destino. `key` es la `Idempotency-Key`. */
  async collect(id: string, key: string, input: CollectRequest): Promise<{ replayed: boolean }> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const tenantId = this.ctx.tenantId();
    const hash = this.pins.requestFingerprint(tenantId, stableJson({ shipmentId: id, ...input }));
    return this.db.transaction(async (tx) => {
      const claimed = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO idempotency_keys (id, tenant_id, scope, key, request_hash, resource_id)
        VALUES (gen_random_uuid(), ${tenantId}::uuid, ${COLLECT_SCOPE}, ${key}, ${hash}, ${id}::uuid)
        ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING id::text`;
      if (claimed.length === 0) {
        const prior = await tx.idempotencyKey.findUnique({
          where: { tenantId_scope_key: { tenantId, scope: COLLECT_SCOPE, key } },
          select: { requestHash: true },
        });
        if (!prior || !Buffer.from(prior.requestHash).equals(hash)) {
          throw new AppError(
            'IDEMPOTENCY_KEY_REUSED',
            'Esa Idempotency-Key ya se usó con otros datos: usa una clave nueva para otra operación',
            422,
          );
        }
        return { replayed: true };
      }
      const s = await this.lock(tx, id);
      if (s.saleLines.length > 0) throw conflict('La encomienda ya está pagada');
      const channel = await this.channels.load(tx, input.channelId);
      if (
        channel.kind !== 'COUNTER' ||
        (channel.branchId !== s.destinationBranchId && channel.branchId !== s.originBranchId)
      ) {
        throw invalid('Se cobra en el mostrador de su sucursal de origen o de destino');
      }
      if (input.payments.some((p) => p.method === 'GATEWAY')) {
        throw invalid('La pasarela de pago es solo de la venta en línea');
      }
      await this.sales.recordIn(tx, {
        channelId: channel.id,
        lines: [
          {
            concept: 'PARCEL_FREIGHT',
            description:
              `Encomienda ${shipmentLabel(s.code)} · ${s.origin.location.name} → ${s.destination.location.name}`
                .slice(0, 200)
                .trim(),
            unitPrice: s.total,
            discount: new Prisma.Decimal(0),
            discountReason: null,
            shipmentId: id,
          },
        ],
        payments: input.payments,
      });
      return { replayed: false };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Lo que decide el remitente: a quién autoriza y su clave
  // ---------------------------------------------------------------------------------------------------------------

  async authorizePickup(id: string, input: AuthorizePickupRequest): Promise<void> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const actor = this.ctx.actor();
    await this.db.transaction(async (tx) => {
      const s = await this.lock(tx, id);
      this.assertOpen(s);
      this.assertSender(s, input.sender);
      const active = await tx.shipmentPickupAuthorization.findMany({
        where: { shipmentId: id, revokedAt: null },
        select: { docType: true, docNumberBidx: true },
      });
      if (active.some((a) => this.people.matches(a, input.person))) {
        throw conflict('Esa persona ya está autorizada');
      }
      if (active.length >= 5) throw conflict('Hasta 5 personas autorizadas por encomienda');
      const rowId = randomUUID();
      await tx.shipmentPickupAuthorization.create({
        data: {
          id: rowId,
          tenantId: this.ctx.tenantId(),
          shipmentId: id,
          ...this.people.columns('shipment_pickup_authorizations', rowId, input.person),
          createdByKind: actor.kind,
          createdById: actor.id,
          createdAt: this.ctx.now(),
        },
        select: { id: true },
      });
    });
  }

  async revokePickup(id: string, authorizationId: string, sender: PartyDocument): Promise<void> {
    if (!UUID.safeParse(id).success || !UUID.safeParse(authorizationId).success) throw NOT_FOUND();
    const actor = this.ctx.actor();
    await this.db.transaction(async (tx) => {
      const s = await this.lock(tx, id);
      this.assertSender(s, sender);
      const { count } = await tx.shipmentPickupAuthorization.updateMany({
        where: { id: authorizationId, shipmentId: id, revokedAt: null },
        data: { revokedAt: this.ctx.now(), revokedByKind: actor.kind, revokedById: actor.id },
      });
      if (count === 0) throw conflict('Esa autorización no existe o ya está revocada');
    });
  }

  /** Pide que otra persona apruebe el reemplazo de la clave (cuatro ojos). */
  async requestReset(id: string, reason: string): Promise<ShipmentAuthorization> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const { membershipId, userId } = this.member();
    return this.db.transaction(async (tx) => {
      const s = await this.lock(tx, id);
      this.assertOpen(s);
      if (!(await this.currentSecret(tx, id))) throw conflict('Esta encomienda no lleva clave');
      const { id: rowId } = await tx.shipmentAuthorization.create({
        data: {
          tenantId: this.ctx.tenantId(),
          shipmentId: id,
          kind: 'PIN_RESET',
          reason,
          requestedByMembershipId: membershipId,
          requestedByUserId: userId,
          requestedAt: this.ctx.now(),
        },
        select: { id: true },
      });
      return this.authorizationView(tx, rowId);
    });
  }

  /** La aprueba otra persona, en su propia sesión (`shipments.pin.reset`). Vale 15 minutos. */
  async approve(authorizationId: string): Promise<ShipmentAuthorization> {
    if (!UUID.safeParse(authorizationId).success) throw NOT_FOUND();
    const { membershipId, userId } = this.member();
    return this.db.transaction(async (tx) => {
      const a = await this.lockAuthorization(tx, authorizationId);
      if (a.consumedAt) throw conflict('Ese pedido ya se usó');
      if (a.requestedByUserId === userId || a.requestedByMembershipId === membershipId) {
        throw new AppError('FORBIDDEN', 'La aprueba otra persona, no quien la pidió', 403);
      }
      const now = this.ctx.now();
      await tx.shipmentApproval.create({
        data: {
          tenantId: this.ctx.tenantId(),
          authorizationId,
          level: 1,
          approverMembershipId: membershipId,
          approverUserId: userId,
          approvedAt: now,
          expiresAt: new Date(now.getTime() + APPROVAL_MINUTES * 60_000),
        },
        select: { id: true },
      });
      return this.authorizationView(tx, authorizationId);
    });
  }

  /** El remitente, con su documento, elige una clave nueva: la anterior deja de valer y los intentos empiezan de cero. */
  async resetPin(id: string, input: ResetPinRequest): Promise<void> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const tenantId = this.ctx.tenantId();
    const actor = this.ctx.actor();
    const canReset = (await this.permissions.current()).has('shipments.pin.reset');
    const { hash, pepperVersion } = await this.pins.hash(tenantId, id, input.pin);
    await this.db.transaction(async (tx) => {
      const s = await this.lock(tx, id);
      this.assertOpen(s);
      const { pinResetFourEyes } = await this.settingsIn(tx);
      const secret = await this.currentSecret(tx, id);
      if (!secret) throw conflict('Esta encomienda no lleva clave');
      this.assertSender(s, input.sender);
      const now = this.ctx.now();
      if (pinResetFourEyes) {
        if (!input.authorizationId) throw conflict('El reemplazo lo aprueba otra persona: pídelo antes');
        const a = await this.lockAuthorization(tx, input.authorizationId);
        if (a.shipmentId !== id || a.kind !== 'PIN_RESET') throw NOT_FOUND();
        if (a.consumedAt) throw conflict('Esa aprobación ya se usó');
        const approved = await tx.shipmentApproval.findFirst({
          where: { authorizationId: a.id, expiresAt: { gt: now } },
          select: { id: true },
        });
        if (!approved) throw conflict('Falta la aprobación de otra persona, o ya venció');
        await tx.shipmentAuthorization.update({
          where: { id: a.id },
          data: { consumedAt: now },
          select: { id: true },
        });
      } else if (input.authorizationId) {
        throw invalid('La empresa no exige la aprobación de otra persona');
      } else if (!canReset) {
        throw new AppError('FORBIDDEN', 'No tienes permiso para reemplazar la clave', 403);
      }
      await tx.shipmentDeliverySecret.update({
        where: { id: secret.id },
        data: { status: 'REPLACED' },
        select: { id: true },
      });
      const newId = randomUUID();
      await tx.shipmentDeliverySecret.create({
        data: {
          id: newId,
          tenantId,
          shipmentId: id,
          pinHash: hash,
          pepperVersion,
          setByKind: actor.kind,
          setById: actor.id,
        },
        select: { id: true },
      });
      await tx.deliveryPinReset.create({
        data: {
          tenantId,
          shipmentId: id,
          oldSecretId: secret.id,
          newSecretId: newId,
          authorizationId: input.authorizationId,
          reason: input.reason,
          performedByKind: actor.kind,
          performedById: actor.id,
          occurredAt: now,
        },
        select: { id: true },
      });
    });
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async settingsIn(tx: Tx): Promise<DeliverySettings> {
    return tx.tenantSetting.findUniqueOrThrow({
      where: { tenantId: this.ctx.tenantId() },
      select: {
        requireRecipientIdOnDelivery: true,
        deliveryPinOperatorLimit: true,
        pinResetFourEyes: true,
      },
    });
  }

  private async lock(tx: Tx, id: string): Promise<ShipmentRow> {
    await tx.$queryRaw`SELECT 1 FROM shipments WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.shipment.findUnique({ where: { id }, select: SHIPMENT });
    if (!row) throw NOT_FOUND();
    return row;
  }

  private assertOpen(s: ShipmentRow): void {
    if (['DELIVERED', 'RETURNED', 'CANCELLED'].includes(s.status)) {
      throw conflict('La encomienda ya está cerrada');
    }
  }

  private assertSender(s: ShipmentRow, given: PartyDocument): void {
    const sender = s.parties.find((p) => p.role === 'SENDER');
    if (!sender || !this.people.matches(sender, given)) {
      throw conflict('El documento no es el del remitente');
    }
  }

  /** Los bultos por entregar: todos en la sucursal de destino, libres; lo confirmado perdido no lo impide. */
  private async deliverable(tx: Tx, s: ShipmentRow): Promise<string[]> {
    const rows = await tx.shipmentPackage.findMany({
      where: { shipmentId: s.id },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        status: true,
        warehouse: { select: { name: true, branchId: true } },
        transferItems: { where: { closedAt: null }, select: { id: true } },
      },
    });
    const pending = rows.filter((p) => p.status !== 'DELIVERED' && p.status !== 'LOST');
    if (pending.length === 0) throw conflict('La encomienda ya se entregó');
    if (pending.some((p) => p.warehouse?.branchId !== s.destinationBranchId)) {
      throw conflict(`La encomienda no está completa en ${s.destination.name}`);
    }
    if (pending.some((p) => p.transferItems.length > 0)) {
      throw conflict('Un bulto está en la carga de un traslado: quítalo antes de entregar');
    }
    await this.warehouses.assertOperates(tx, {
      name: s.destination.name,
      branchId: s.destinationBranchId,
    });
    return pending.map((p) => p.id);
  }

  /** El destinatario, alguien autorizado por el remitente, o nadie conocido. */
  private async identify(
    tx: Tx,
    s: ShipmentRow,
    receiver: Receiver,
  ): Promise<{ relationship: 'RECIPIENT' | 'AUTHORIZED'; authorizationId: string | null } | null> {
    const recipient = s.parties.find((p) => p.role === 'RECIPIENT');
    if (recipient && this.people.matches(recipient, receiver)) {
      return { relationship: 'RECIPIENT', authorizationId: null };
    }
    const active = await tx.shipmentPickupAuthorization.findMany({
      where: { shipmentId: s.id, revokedAt: null },
      select: { id: true, docType: true, docNumberBidx: true },
    });
    const found = active.find((a) => this.people.matches(a, receiver));
    return found ? { relationship: 'AUTHORIZED', authorizationId: found.id } : null;
  }

  /** La clave vigente (activa o bloqueada), ya con el envío bloqueado. */
  private currentSecret(tx: Tx, shipmentId: string) {
    return tx.shipmentDeliverySecret.findFirst({
      where: { shipmentId, status: { in: ['ACTIVE', 'LOCKED'] } },
      select: { id: true, status: true, pinHash: true, pepperVersion: true, failedAttempts: true },
    });
  }

  private async assertOperatorNotBraked(tx: Tx, limit: number, now: Date): Promise<void> {
    const failures = await tx.deliveryPinAttempt.count({
      where: {
        actorId: this.ctx.actor().id,
        success: false,
        occurredAt: { gt: new Date(now.getTime() - 3_600_000) },
      },
    });
    if (failures >= limit) {
      throw new AppError(
        'RATE_LIMITED',
        'Demasiadas claves erróneas en la última hora: avisa a tu supervisor',
        429,
      );
    }
  }

  private member(): { membershipId: string; userId: string } {
    const principal = this.cls.get('principal');
    if (!principal) throw new AppError('FORBIDDEN', 'Solo una persona de la empresa puede hacerlo', 403);
    return principal;
  }

  private async lockAuthorization(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT 1 FROM shipment_authorizations WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.shipmentAuthorization.findUnique({ where: { id } });
    if (!row) throw new AppError('NOT_FOUND', 'Pedido de aprobación no encontrado', 404);
    return row;
  }

  private async authorizationView(tx: Tx, id: string): Promise<ShipmentAuthorization> {
    const a = await tx.shipmentAuthorization.findUniqueOrThrow({
      where: { id },
      include: { approvals: { orderBy: { approvedAt: 'asc' } } },
    });
    return {
      id: a.id,
      kind: a.kind,
      reason: a.reason,
      requestedAt: a.requestedAt.toISOString(),
      approvals: a.approvals.map((p) => ({
        level: p.level,
        approvedAt: p.approvedAt.toISOString(),
        expiresAt: p.expiresAt.toISOString(),
      })),
      consumedAt: a.consumedAt?.toISOString() ?? null,
    };
  }
}
