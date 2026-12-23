import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  CARGO_EVIDENCE_PER_TARGET,
  cargoLabel,
  isVehicleKind,
  type AuthorizePickupRequest,
  type CargoDeliverRequest,
  type CollectRequest,
  type PartyDocument,
} from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { jpegPhoto } from '../../common/images/jpeg-photo';
import { stableJson } from '../../common/stable-json';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { ObjectStorage } from '../../infrastructure/storage/object-storage';
import { FleetContext } from '../fleet/fleet-context';
import { SalesChannelAccess } from '../sales/sales-channel-access.service';
import { SalesService } from '../sales/sales.service';
import { ShipmentPeople } from '../shipments/shipment-people';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Pedido de carga no encontrado', 404);
const EVIDENCE_NOT_FOUND = () => new AppError('NOT_FOUND', 'Foto no encontrada', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const COLLECT_SCOPE = 'cargo.collect';
const AUTHORIZATIONS_TABLE = 'cargo_pickup_authorizations';
const DELIVERIES_TABLE = 'cargo_deliveries';
const MAX_AUTHORIZED = 5;

type LockedOrder = { status: string; payment_mode: string | null };

/**
 * Entrega de la carga (Fase 10.3b, capa L3; F10-Q7, F10-Q9 y F10-Q13). Todo con `yebo_app` y el tenant del contexto.
 * - Entregar: un pedido descargado, una sola vez (el pedido bloqueado y una entrega por pedido en la base), al
 *   consignatario con su documento o a alguien que autorizó el remitente, con la placa de cada vehículo a la vista y,
 *   con pago en destino, ya cobrado.
 * - Cobrar en destino: idempotente, en el mostrador de la sucursal de destino, por el total aceptado.
 * - El remitente, con su documento, autoriza a otras personas (hasta 5) y las revoca.
 * - Fotos privadas (JPEG sin metadatos): del estado de un renglón al cargarlo y de la entrega.
 */
@Injectable()
export class CargoDeliveriesService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly people: ShipmentPeople,
    private readonly sales: SalesService,
    private readonly channels: SalesChannelAccess,
    private readonly storage: ObjectStorage,
  ) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Entregar
  // ---------------------------------------------------------------------------------------------------------------

  async deliver(orderId: string, input: CargoDeliverRequest): Promise<void> {
    if (!UUID.safeParse(orderId).success) throw NOT_FOUND();
    await this.db.transaction(async (tx) => {
      const locked = await this.lockOrder(tx, orderId);
      this.assertDeliverable(locked.status);
      const order = await tx.cargoOrder.findUniqueOrThrow({
        where: { id: orderId },
        select: {
          destinationBranchId: true,
          parties: { where: { role: 'RECIPIENT' }, select: { docType: true, docNumberBidx: true } },
          items: { orderBy: { seq: 'asc' }, select: { kind: true, plate: true } },
          quotes: { where: { status: 'ACCEPTED' }, select: { total: true } },
          saleLines: { where: { status: 'ACTIVE' }, select: { id: true } },
        },
      });
      if (locked.payment_mode === 'DESTINATION' && order.saleLines.length === 0) {
        const total = order.quotes[0]?.total.toFixed(2) ?? '';
        throw conflict(`Falta cobrar S/ ${total}: no se entrega sin el pago en destino`);
      }
      // Cada vehículo, con su placa a la vista; ninguna de más.
      const plates = order.items.filter((i) => isVehicleKind(i.kind)).map((i) => i.plate as string);
      const given = new Set(input.plates);
      const extra = input.plates.find((p) => !plates.includes(p));
      if (extra) throw conflict(`La placa ${extra} no es de este pedido`);
      const missing = plates.find((p) => !given.has(p));
      if (missing) throw conflict(`Verifica la placa ${missing} antes de entregar`);
      // El consignatario o alguien autorizado por el remitente (vigente).
      const recipient = order.parties[0];
      let relationship: 'RECIPIENT' | 'AUTHORIZED' = 'RECIPIENT';
      let pickupAuthorizationId: string | null = null;
      if (!recipient || !this.people.matches(recipient, input.receiver)) {
        const active = await tx.cargoPickupAuthorization.findMany({
          where: { orderId, revokedAt: null },
          select: { id: true, docType: true, docNumberBidx: true },
        });
        const found = active.find((a) => this.people.matches(a, input.receiver));
        if (!found) {
          throw conflict(
            'El documento no es el del consignatario ni el de alguien autorizado por el remitente',
          );
        }
        relationship = 'AUTHORIZED';
        pickupAuthorizationId = found.id;
      }
      const actor = this.ctx.actor();
      const id = randomUUID();
      await tx.cargoDelivery.create({
        data: {
          id,
          tenantId: this.ctx.tenantId(),
          orderId,
          relationship,
          pickupAuthorizationId,
          ...this.people.columns(DELIVERIES_TABLE, id, input.receiver),
          branchId: order.destinationBranchId,
          notes: input.notes,
          deliveredByKind: actor.kind,
          deliveredById: actor.id,
          deliveredAt: this.ctx.now(),
        },
        select: { id: true },
      });
      await tx.cargoOrder.update({
        where: { id: orderId },
        data: { status: 'DELIVERED' },
        select: { id: true },
      });
    });
  }

  private assertDeliverable(status: string): void {
    if (status === 'UNLOADED') return;
    if (status === 'DELIVERED') throw conflict('El pedido ya fue entregado');
    if (status === 'CANCELLED') throw conflict('El pedido está anulado');
    if (['REQUESTED', 'QUOTED', 'APPROVED'].includes(status))
      throw conflict('El pedido aún no está contratado');
    throw conflict('El pedido aún no llega: se entrega cuando todo está descargado');
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Cobrar en destino (F10-Q7)
  // ---------------------------------------------------------------------------------------------------------------

  /** Cobra el pago en destino. `key` es la `Idempotency-Key`. */
  async collect(orderId: string, key: string, input: CollectRequest): Promise<{ replayed: boolean }> {
    if (!UUID.safeParse(orderId).success) throw NOT_FOUND();
    if (input.payments.some((p) => p.method === 'GATEWAY')) {
      throw invalid('La pasarela de pago es solo de la venta en línea');
    }
    const tenantId = this.ctx.tenantId();
    const hash = createHash('sha256').update(stableJson({ orderId, input })).digest();
    return this.db.transaction(async (tx) => {
      const claimed = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO idempotency_keys (id, tenant_id, scope, key, request_hash, resource_id)
        VALUES (gen_random_uuid(), ${tenantId}::uuid, ${COLLECT_SCOPE}, ${key}, ${hash}, ${orderId}::uuid)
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
      const locked = await this.lockOrder(tx, orderId);
      if (locked.status === 'CANCELLED') throw conflict('El pedido está anulado');
      if (locked.status === 'DELIVERED') throw conflict('El pedido ya fue entregado');
      if (['REQUESTED', 'QUOTED', 'APPROVED'].includes(locked.status)) {
        throw conflict('El pedido aún no está contratado');
      }
      if (locked.payment_mode !== 'DESTINATION') throw conflict('El pedido se pagó al contratarlo');
      const order = await tx.cargoOrder.findUniqueOrThrow({
        where: { id: orderId },
        select: {
          code: true,
          destinationBranchId: true,
          origin: { select: { location: { select: { name: true } } } },
          destination: { select: { location: { select: { name: true } } } },
          quotes: { where: { status: 'ACCEPTED' }, select: { total: true } },
          saleLines: { where: { status: 'ACTIVE' }, select: { id: true } },
        },
      });
      if (order.saleLines.length > 0) throw conflict('El pedido ya está pagado');
      const channel = await this.channels.load(tx, input.channelId);
      if (channel.kind !== 'COUNTER' || channel.branchId !== order.destinationBranchId) {
        throw invalid('El pago en destino se cobra en el mostrador de la sucursal de destino');
      }
      const quote = order.quotes[0];
      if (!quote) throw new Error('Un pedido contratado tiene su cotización aceptada');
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
            cargoOrderId: orderId,
          },
        ],
        payments: input.payments,
      });
      return { replayed: false };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Lo que decide el remitente: a quién más deja recoger
  // ---------------------------------------------------------------------------------------------------------------

  async authorizePickup(orderId: string, input: AuthorizePickupRequest): Promise<void> {
    if (!UUID.safeParse(orderId).success) throw NOT_FOUND();
    await this.db.transaction(async (tx) => {
      const locked = await this.lockOrder(tx, orderId);
      this.assertOpen(locked.status);
      await this.assertSender(tx, orderId, input.sender);
      const active = await tx.cargoPickupAuthorization.findMany({
        where: { orderId, revokedAt: null },
        select: { docType: true, docNumberBidx: true },
      });
      if (active.some((a) => this.people.matches(a, input.person))) {
        throw conflict('Esa persona ya está autorizada');
      }
      if (active.length >= MAX_AUTHORIZED)
        throw conflict(`Hasta ${MAX_AUTHORIZED} personas autorizadas por pedido`);
      const actor = this.ctx.actor();
      const id = randomUUID();
      await tx.cargoPickupAuthorization.create({
        data: {
          id,
          tenantId: this.ctx.tenantId(),
          orderId,
          ...this.people.columns(AUTHORIZATIONS_TABLE, id, input.person),
          createdByKind: actor.kind,
          createdById: actor.id,
          createdAt: this.ctx.now(),
        },
        select: { id: true },
      });
    });
  }

  async revokePickup(orderId: string, authorizationId: string, sender: PartyDocument): Promise<void> {
    if (!UUID.safeParse(orderId).success || !UUID.safeParse(authorizationId).success) throw NOT_FOUND();
    await this.db.transaction(async (tx) => {
      const locked = await this.lockOrder(tx, orderId);
      this.assertOpen(locked.status);
      await this.assertSender(tx, orderId, sender);
      const actor = this.ctx.actor();
      const { count } = await tx.cargoPickupAuthorization.updateMany({
        where: { id: authorizationId, orderId, revokedAt: null },
        data: { revokedAt: this.ctx.now(), revokedByKind: actor.kind, revokedById: actor.id },
      });
      if (count === 0) throw conflict('Esa autorización no existe o ya está revocada');
    });
  }

  private assertOpen(status: string): void {
    if (status === 'DELIVERED') throw conflict('El pedido ya fue entregado');
    if (status === 'CANCELLED') throw conflict('El pedido está anulado');
  }

  /** Lo decide el remitente: su documento debe ser el registrado. */
  private async assertSender(tx: Tx, orderId: string, sender: PartyDocument): Promise<void> {
    const p = await tx.cargoOrderParty.findFirstOrThrow({
      where: { orderId, role: 'SENDER' },
      select: { docType: true, docNumberBidx: true },
    });
    if (!this.people.matches(p, sender)) {
      throw new AppError('FORBIDDEN', 'Solo el remitente, con su documento, decide quién más recoge', 403);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Fotos (F10-Q9 y F10-Q13)
  // ---------------------------------------------------------------------------------------------------------------

  /** Una foto del estado de un renglón al cargarlo (antes de que el viaje salga de su parada de origen). */
  async addLoadingPhoto(orderId: string, assignmentId: string, body: unknown): Promise<void> {
    await this.addPhoto(orderId, { assignmentId }, body);
  }

  /** Una foto de la entrega. */
  async addDeliveryPhoto(orderId: string, body: unknown): Promise<void> {
    await this.addPhoto(orderId, { delivery: true }, body);
  }

  private async addPhoto(
    orderId: string,
    target: { assignmentId: string } | { delivery: true },
    body: unknown,
  ): Promise<void> {
    if (!this.storage.enabled) {
      throw new AppError('SERVICE_UNAVAILABLE', 'El almacenamiento de archivos no está configurado', 503);
    }
    if (!UUID.safeParse(orderId).success) throw NOT_FOUND();
    if ('assignmentId' in target && !UUID.safeParse(target.assignmentId).success) throw NOT_FOUND();
    // Revisa antes de procesar la foto, y otra vez al guardarla.
    await this.db.transaction((tx) => this.photoTarget(tx, orderId, target));
    const photo = await jpegPhoto(body);
    const tenantId = this.ctx.tenantId();
    const actor = this.ctx.actor();
    const fileId = randomUUID();
    const storageKey = `tenants/${tenantId}/cargo/${orderId}/${fileId}.jpg`;
    await this.storage.put(storageKey, photo.data, 'image/jpeg');
    try {
      await this.db.transaction(async (tx) => {
        const column = await this.photoTarget(tx, orderId, target);
        await tx.fileAsset.create({
          data: {
            id: fileId,
            tenantId,
            kind: 'CARGO_EVIDENCE',
            visibility: 'PRIVATE',
            status: 'READY',
            storageKey,
            mime: 'image/jpeg',
            sizeBytes: photo.data.length,
            width: photo.width,
            height: photo.height,
            checksumSha256: createHash('sha256').update(photo.data).digest(),
            uploadedByKind: actor.kind,
            uploadedById: actor.id,
          },
        });
        await tx.cargoEvidence.create({
          data: {
            tenantId,
            orderId,
            ...column,
            fileAssetId: fileId,
            createdByKind: actor.kind,
            createdById: actor.id,
            createdAt: this.ctx.now(),
          },
          select: { id: true },
        });
      });
    } catch (error) {
      await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
  }

  /** El destino de la foto, con su cupo. Bloquea el pedido: el cupo no se pasa en paralelo. */
  private async photoTarget(
    tx: Tx,
    orderId: string,
    target: { assignmentId: string } | { delivery: true },
  ): Promise<{ assignmentId: string } | { deliveryId: string }> {
    const locked = await this.lockOrder(tx, orderId);
    let column: { assignmentId: string } | { deliveryId: string };
    if ('assignmentId' in target) {
      const a = await tx.cargoAssignment.findFirst({
        where: { id: target.assignmentId, orderId },
        select: { id: true, status: true, tripId: true, fromSeq: true },
      });
      if (!a) throw new AppError('NOT_FOUND', 'Asignación no encontrada', 404);
      if (a.status !== 'PLANNED' && a.status !== 'CONFIRMED')
        throw conflict('La asignación ya no está activa');
      const stop = await tx.tripStop.findFirstOrThrow({
        where: { tripId: a.tripId, seq: a.fromSeq },
        select: { actualDepartureAt: true, location: { select: { name: true } } },
      });
      if (stop.actualDepartureAt) throw conflict(`El viaje ya salió de ${stop.location.name}`);
      column = { assignmentId: a.id };
    } else {
      if (locked.status !== 'DELIVERED') throw conflict('El pedido aún no se entrega');
      const d = await tx.cargoDelivery.findFirstOrThrow({ where: { orderId }, select: { id: true } });
      column = { deliveryId: d.id };
    }
    if ((await tx.cargoEvidence.count({ where: column })) >= CARGO_EVIDENCE_PER_TARGET) {
      throw conflict(`Hasta ${CARGO_EVIDENCE_PER_TARGET} fotos`);
    }
    return column;
  }

  /** La foto, con sesión y permiso; nunca pública. */
  async photo(orderId: string, evidenceId: string): Promise<{ body: Buffer; filename: string }> {
    if (!UUID.safeParse(orderId).success || !UUID.safeParse(evidenceId).success) throw EVIDENCE_NOT_FOUND();
    const key = await this.db.transaction(async (tx) => {
      const row = await tx.cargoEvidence.findFirst({
        where: { id: evidenceId, orderId },
        select: { file: { select: { storageKey: true, status: true } } },
      });
      if (!row || row.file.status !== 'READY') throw EVIDENCE_NOT_FOUND();
      return row.file.storageKey;
    });
    const object = await this.storage.get(key);
    if (!object) throw EVIDENCE_NOT_FOUND();
    return { body: object.body, filename: `carga-${evidenceId}.jpg` };
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async lockOrder(tx: Tx, id: string): Promise<LockedOrder> {
    const [row] = await tx.$queryRaw<LockedOrder[]>`
      SELECT status::text AS status, payment_mode::text AS payment_mode
        FROM cargo_orders WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row) throw NOT_FOUND();
    return row;
  }
}
