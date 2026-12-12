import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  CARGO_ITEM_KIND_NAME,
  CARGO_VEHICLE_LOAD_PHOTOS,
  isVehicleKind,
  LayoutDocumentSchema,
  fitCargo,
  moduleOfKind,
  slotSize,
  type AssignCargoRequest,
  type CargoAssignmentItem,
  type CargoFit,
  type CargoItemKind,
  type FitSlot,
} from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { EffectiveModulesService } from '../access/effective-modules.service';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryService, type HolderDemand } from '../inventory/inventory.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Pedido de carga no encontrado', 404);
const ASSIGNMENT_NOT_FOUND = () => new AppError('NOT_FOUND', 'Asignación no encontrada', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);

type Locked = {
  id: string;
  order_id: string;
  trip_id: string;
  item_seq: number;
  item_kind: CargoItemKind;
  from_seq: number;
  to_seq: number;
  status: 'PLANNED' | 'CONFIRMED' | 'REJECTED' | 'RELEASED';
  needs_approval: boolean;
  created_by_kind: string;
  created_by_id: string;
  loaded: boolean;
  unloaded: boolean;
};

type LoadingEvent = 'LOADED' | 'UNLOADED' | 'LOAD_REVERTED';
/** De contratado a descargado, el estado del pedido sale de sus renglones (cargo_order_progress, 10.3a). */
const IN_PROGRESS = ['CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED'];

/**
 * Asignación de la carga contratada a un viaje (Fase 10.2b, capa L3; capacity-and-inventory, ejemplo G; F10-Q10 y
 * F10-Q11). Todo con `yebo_app` y el tenant del contexto (RLS).
 * - Orden de los candados, en todas las operaciones: el viaje (compartido; la salida lo toma exclusivo), el pedido, la
 *   asignación y, al final, el motor de inventario (recursos y contadores en su orden global). Así una salida y una
 *   aprobación del mismo viaje no se interbloquean.
 * - Asignar: en UNA transacción, cada renglón pedido con su compatibilidad física (congelada) y su ocupación en el motor
 *   (espacios y cupos de su zona, por tramo): si uno no cabe, no se asigna ninguno.
 * - Aprobar o rechazar: otra persona que quien pidió (cuatro ojos), antes de que el viaje salga de la parada de origen.
 * - Liberar: deja de ocupar; el pedido vuelve a CONTRACTED. La salida libera las que siguen sin aprobar y las que no se
 *   cargaron.
 * - Cargar, deshacer la carga y descargar (10.3a): una fila en cargo_loadings; la base fija la carga o la descarga de la
 *   asignación y escribe el seguimiento. El estado del pedido sale de sus renglones (el más atrasado manda).
 */
@Injectable()
export class CargoAssignmentsService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly inventory: InventoryService,
    private readonly modules: EffectiveModulesService,
  ) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Asignar
  // ---------------------------------------------------------------------------------------------------------------

  async assign(orderId: string, req: AssignCargoRequest): Promise<void> {
    if (!UUID.safeParse(orderId).success) throw NOT_FOUND();
    const kinds = await this.db.transaction((tx) =>
      tx.cargoItem.findMany({
        where: { orderId, seq: { in: req.items.map((i) => i.itemSeq) } },
        select: { kind: true },
      }),
    );
    await this.assertModules(kinds.map((k) => k.kind));
    await this.releaseExpiredFor(req);
    await this.db.transaction(async (tx) => {
      await this.lockTrip(tx, req.tripId);
      await this.lockOrder(tx, orderId);
      await this.assignIn(tx, orderId, req);
    });
  }

  /**
   * Libera, en su propia transacción, las retenciones vencidas que estorban (como la venta de pasajes): los espacios
   * pedidos y los cupos de las zonas pedidas.
   */
  async releaseExpiredFor(req: AssignCargoRequest): Promise<void> {
    if (!UUID.safeParse(req.tripId).success) return;
    const pools = await this.db.transaction((tx) =>
      tx.tripCapacityPool.findMany({
        where: { tripId: req.tripId, scope: 'ZONE', zoneCode: { in: req.items.map((i) => i.zoneCode) } },
        select: { id: true },
      }),
    );
    await this.inventory.releaseExpired({
      tripId: req.tripId,
      resourceCodes: req.items.flatMap((i) => i.slotCodes),
      pools: pools.map((p) => ({ poolId: p.id, quantity: 0 })),
    });
  }

  /**
   * Asigna dentro de la transacción del llamador, que ya bloqueó el viaje (compartido) y el pedido. Con `noApproval`
   * (venta rápida, F10-Q2), una zona que exige aprobación es un error.
   */
  async assignIn(
    tx: Tx,
    orderId: string,
    req: AssignCargoRequest,
    opts: { noApproval?: boolean } = {},
  ): Promise<void> {
    const order = await tx.cargoOrder.findUnique({
      where: { id: orderId },
      select: {
        status: true,
        origin: { select: { location: { select: { id: true, name: true } } } },
        destination: { select: { location: { select: { id: true, name: true } } } },
        items: {
          orderBy: { seq: 'asc' },
          select: {
            id: true,
            seq: true,
            kind: true,
            quantity: true,
            unitWeightKg: true,
            lengthCm: true,
            widthCm: true,
            heightCm: true,
          },
        },
      },
    });
    if (!order) throw NOT_FOUND();
    if (order.status === 'CANCELLED') throw conflict('El pedido está anulado');
    if (['REQUESTED', 'QUOTED', 'APPROVED'].includes(order.status)) {
      throw conflict('El pedido aún no está contratado: contrátalo antes de asignarlo a un viaje');
    }
    if (order.status !== 'CONTRACTED' && order.status !== 'SCHEDULED') {
      throw conflict('El pedido ya está en camino: no se asigna de nuevo');
    }
    const trip = await tx.trip.findUniqueOrThrow({
      where: { id: req.tripId },
      select: {
        code: true,
        layoutVersionId: true,
        stops: {
          orderBy: { seq: 'asc' },
          select: {
            seq: true,
            locationId: true,
            allowsBoarding: true,
            allowsAlighting: true,
            actualDepartureAt: true,
            location: { select: { name: true } },
          },
        },
      },
    });
    const origin = order.origin.location;
    const destination = order.destination.location;
    const last = trip.stops.length - 1;
    const from = trip.stops.find((s) => s.locationId === origin.id && s.allowsBoarding && s.seq < last);
    const to = from
      ? trip.stops.find((s) => s.seq > from.seq && s.locationId === destination.id && s.allowsAlighting)
      : undefined;
    if (!from || !to) {
      throw conflict(`El viaje ${trip.code} no lleva carga de ${origin.name} a ${destination.name}`);
    }
    if (from.actualDepartureAt) throw conflict(`El viaje ya salió de ${from.location.name}`);
    if (!trip.layoutVersionId) {
      throw conflict(`El viaje ${trip.code} no tiene plano: no hay dónde llevar la carga`);
    }
    const version = await tx.layoutVersion.findUniqueOrThrow({
      where: { id: trip.layoutVersionId },
      select: { document: true },
    });
    const doc = LayoutDocumentSchema.parse(version.document);
    const pools = await tx.tripCapacityPool.findMany({
      where: { tripId: req.tripId, scope: 'ZONE' },
      select: { id: true, zoneCode: true, dimension: true },
    });

    const itemIds = req.items.map((r) => order.items.find((i) => i.seq === r.itemSeq)?.id);
    const missing = req.items.find((_, i) => itemIds[i] === undefined);
    if (missing) throw invalid(`El pedido no tiene el renglón ${missing.itemSeq}`);
    const active = await tx.cargoAssignment.findMany({
      where: { itemId: { in: itemIds as string[] }, status: { in: ['PLANNED', 'CONFIRMED'] } },
      select: { item: { select: { seq: true } }, trip: { select: { code: true } } },
      orderBy: { item: { seq: 'asc' } },
    });
    if (active[0]) {
      throw conflict(`El renglón ${active[0].item.seq} ya va en el viaje ${active[0].trip.code}`);
    }

    const actor = this.ctx.actor();
    const rows: Prisma.CargoAssignmentCreateManyInput[] = [];
    const holders: HolderDemand[] = [];
    for (const r of req.items) {
      const item = order.items.find((i) => i.seq === r.itemSeq) as (typeof order.items)[number];
      const { fit, needsApproval } = this.fit(doc, pools, item, r);
      if (needsApproval && opts.noApproval) {
        throw conflict(
          `La zona «${fit.zone.name}» exige aprobación: cotiza, contrata y asigna el renglón ${item.seq} por separado`,
        );
      }
      const id = randomUUID();
      holders.push({
        holderId: id,
        resourceCodes: r.slotCodes,
        pools: fit.occupies.map((o) => ({
          poolId: pools.find((p) => p.zoneCode === r.zoneCode && p.dimension === o.dimension)?.id as string,
          quantity: Number(o.quantity),
        })),
      });
      rows.push({
        id,
        tenantId: this.ctx.tenantId(),
        orderId,
        itemId: item.id,
        tripId: req.tripId,
        fromSeq: from.seq,
        toSeq: to.seq,
        zoneCode: r.zoneCode,
        slotCodes: r.slotCodes,
        status: needsApproval ? 'PLANNED' : 'CONFIRMED',
        needsApproval,
        fit: fit as unknown as Prisma.InputJsonValue,
        createdByKind: actor.kind,
        createdById: actor.id,
        createdAt: this.ctx.now(),
      });
    }
    // Todo o nada: los espacios y los cupos de todos los renglones en una sola asignación del motor.
    await this.inventory.allocateBatchIn(tx, {
      tripId: req.tripId,
      fromSeq: from.seq,
      toSeq: to.seq,
      holderType: 'CARGO_ASSIGNMENT',
      holdExpiresAt: null,
      holders,
    });
    await tx.cargoAssignment.createMany({ data: rows });
    await this.syncProgress(tx, [orderId]);
  }

  /** La zona del plano del viaje, sus espacios y la compatibilidad del renglón (o 409 con el motivo). */
  private fit(
    doc: z.infer<typeof LayoutDocumentSchema>,
    pools: { zoneCode: string | null; dimension: string }[],
    item: {
      seq: number;
      kind: CargoItemKind;
      quantity: number;
      unitWeightKg: Prisma.Decimal;
      lengthCm: number | null;
      widthCm: number | null;
      heightCm: number | null;
    },
    r: CargoAssignmentItem,
  ): { fit: CargoFit; needsApproval: boolean } {
    const zone = doc.zones.find((z) => z.code === r.zoneCode);
    if (!zone) throw invalid(`El viaje no tiene la zona ${r.zoneCode}`);
    const zoneSlots = doc.elements.filter((e) => e.zoneCode === zone.code && e.kind === 'VEHICLE_SLOT');
    const slots: FitSlot[] = r.slotCodes.map((code) => {
      const element = zoneSlots.find((e) => e.code === code);
      if (!element) throw invalid(`${code} no es un espacio de la zona «${zone.name}»`);
      return { code, ...slotSize(element, doc.cellCm) };
    });
    const result = fitCargo(
      {
        seq: item.seq,
        kind: item.kind,
        quantity: item.quantity,
        unitWeightKg: item.unitWeightKg.toFixed(3),
        lengthCm: item.lengthCm,
        widthCm: item.widthCm,
        heightCm: item.heightCm,
      },
      {
        code: zone.code,
        name: zone.name,
        kind: zone.kind,
        service: zone.service,
        constraints: zone.constraints,
        dimensions: pools
          .filter((p) => p.zoneCode === zone.code)
          .map((p) => p.dimension as CargoFit['occupies'][number]['dimension']),
        hasSlots: zoneSlots.length > 0,
      },
      slots,
    );
    if (!result.ok) throw conflict(result.message);
    return { fit: result.fit, needsApproval: zone.constraints?.manualApproval ?? false };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Aprobar, rechazar y liberar
  // ---------------------------------------------------------------------------------------------------------------

  /** Aprueba una asignación que espera aprobación: otra persona que quien la pidió (F10-Q11). */
  async approve(orderId: string, id: string): Promise<void> {
    await this.decide(orderId, id, async (tx, a) => {
      await tx.cargoAssignment.update({
        where: { id: a.id },
        data: { status: 'CONFIRMED', ...this.decidedBy() },
        select: { id: true },
      });
    });
  }

  /** La rechaza (con motivo): deja de ocupar y el pedido vuelve a esperar viaje. */
  async reject(orderId: string, id: string, reason: string): Promise<void> {
    await this.decide(orderId, id, async (tx, a) => {
      await this.inventory.releaseIn(tx, [a.id], false);
      await tx.cargoAssignment.update({
        where: { id: a.id },
        data: { status: 'REJECTED', ...this.decidedBy(), decisionReason: reason },
        select: { id: true },
      });
      await this.syncProgress(tx, [a.order_id]);
    });
  }

  /** Libera una asignación activa antes de que el viaje salga de la parada de origen. */
  async release(orderId: string, id: string, reason: string): Promise<void> {
    await this.withAssignment(orderId, id, async (tx, a) => {
      if (a.status === 'REJECTED') throw conflict('La asignación fue rechazada: ya no ocupa');
      if (a.status === 'RELEASED') throw conflict('La asignación ya está liberada');
      if (a.loaded) {
        throw conflict(
          a.unloaded
            ? `El renglón ${a.item_seq} ya se descargó: la asignación no se libera`
            : `El renglón ${a.item_seq} ya está cargado: deshaz la carga antes de liberarlo`,
        );
      }
      await this.assertNotDeparted(tx, a);
      await this.inventory.releaseIn(tx, [a.id], false);
      const actor = this.ctx.actor();
      await tx.cargoAssignment.update({
        where: { id: a.id },
        data: {
          status: 'RELEASED',
          releasedAt: this.ctx.now(),
          releasedByKind: actor.kind,
          releasedById: actor.id,
          releaseReason: reason,
        },
        select: { id: true },
      });
      await this.syncProgress(tx, [a.order_id]);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Cargar, deshacer la carga y descargar (10.3a)
  // ---------------------------------------------------------------------------------------------------------------

  /** Carga en la parada de origen: con el viaje ahí (ya llegó, salvo en la primera) y antes de que salga. */
  async load(orderId: string, id: string, notes: string | null): Promise<void> {
    await this.withAssignment(orderId, id, async (tx, a) => {
      this.assertLoadable(a);
      if (a.loaded) throw conflict(`El renglón ${a.item_seq} ya está cargado`);
      const stop = await this.stop(tx, a.trip_id, a.from_seq);
      if (stop.actualDepartureAt) throw conflict(`El viaje ya salió de ${stop.name}`);
      if (a.from_seq > 0 && !stop.actualArrivalAt) throw conflict(`El viaje aún no llega a ${stop.name}`);
      await this.assertVehiclePhotos(tx, a);
      await this.record(tx, a, 'LOADED', a.from_seq, notes);
    });
  }

  /** Deshace la carga (con motivo) antes de que el viaje salga: la asignación sigue y ocupa. */
  async revertLoad(orderId: string, id: string, reason: string): Promise<void> {
    await this.withAssignment(orderId, id, async (tx, a) => {
      this.assertLoadable(a);
      if (!a.loaded) throw conflict(`El renglón ${a.item_seq} no está cargado`);
      if (a.unloaded) throw conflict(`El renglón ${a.item_seq} ya se descargó`);
      const stop = await this.stop(tx, a.trip_id, a.from_seq);
      if (stop.actualDepartureAt)
        throw conflict(`El viaje ya salió de ${stop.name}: la carga ya no se deshace`);
      await this.record(tx, a, 'LOAD_REVERTED', a.from_seq, reason);
    });
  }

  /** Descarga en la parada de destino, con el viaje ya llegado. */
  async unload(orderId: string, id: string, notes: string | null): Promise<void> {
    await this.withAssignment(orderId, id, async (tx, a) => {
      this.assertLoadable(a);
      if (!a.loaded) throw conflict(`El renglón ${a.item_seq} no se cargó`);
      if (a.unloaded) throw conflict(`El renglón ${a.item_seq} ya está descargado`);
      const stop = await this.stop(tx, a.trip_id, a.to_seq);
      if (!stop.actualArrivalAt) throw conflict(`El viaje aún no llega a ${stop.name}`);
      await this.record(tx, a, 'UNLOADED', a.to_seq, notes);
    });
  }

  private assertLoadable(a: Locked): void {
    if (a.status === 'PLANNED') throw conflict('La asignación espera aprobación: aún no se carga');
    if (a.status === 'REJECTED') throw conflict('La asignación fue rechazada');
    if (a.status === 'RELEASED') throw conflict('La asignación está liberada');
  }

  private async stop(tx: Tx, tripId: string, seq: number) {
    const s = await tx.tripStop.findFirstOrThrow({
      where: { tripId, seq },
      select: { actualArrivalAt: true, actualDepartureAt: true, location: { select: { name: true } } },
    });
    return { ...s, name: s.location.name };
  }

  /** 10.3b (F10-Q9): si la empresa lo pide, un vehículo se carga después de tomarle sus fotos. */
  private async assertVehiclePhotos(tx: Tx, a: Locked): Promise<void> {
    if (!isVehicleKind(a.item_kind)) return;
    const settings = await tx.tenantSetting.findUniqueOrThrow({
      where: { tenantId: this.ctx.tenantId() },
      select: { cargoVehiclePhotosOnLoad: true },
    });
    if (!settings.cargoVehiclePhotosOnLoad) return;
    const photos = await tx.cargoEvidence.count({ where: { assignmentId: a.id } });
    if (photos < CARGO_VEHICLE_LOAD_PHOTOS) {
      throw conflict(
        `Toma las ${CARGO_VEHICLE_LOAD_PHOTOS} fotos del vehículo del renglón ${a.item_seq} antes de cargarlo (van ${photos})`,
      );
    }
  }

  private async record(
    tx: Tx,
    a: Locked,
    event: LoadingEvent,
    stopSeq: number,
    notes: string | null,
  ): Promise<void> {
    const actor = this.ctx.actor();
    await tx.cargoLoading.create({
      data: {
        tenantId: this.ctx.tenantId(),
        assignmentId: a.id,
        orderId: a.order_id,
        tripId: a.trip_id,
        stopSeq,
        event,
        notes,
        recordedByKind: actor.kind,
        recordedById: actor.id,
        occurredAt: this.ctx.now(),
      },
      select: { id: true },
    });
    await this.syncProgress(tx, [a.order_id]);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Horas reales del viaje (8.5)
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * Salida real de una parada (8.5), con el viaje ya bloqueado en exclusiva: las asignaciones que suben ahí y siguen sin
   * aprobar se liberan (F10-Q11: «sin aprobar al cerrar la venta del viaje»). Revertir la salida no las restituye.
   */
  async departIn(tx: Tx, tripId: string, seq: number, stopName: string): Promise<void> {
    // El pedido antes que la asignación (el orden de los candados); el viaje ya está bloqueado en exclusiva.
    const orderIds = await this.ordersAt(tx, tripId, seq);
    if (orderIds.length === 0) return;
    await tx.$queryRaw`SELECT 1 FROM cargo_orders WHERE id = ANY(${orderIds}::uuid[]) ORDER BY id FOR UPDATE`;
    const stale = await tx.$queryRaw<{ id: string; status: string }[]>`
      SELECT id::text, status::text AS status FROM cargo_assignments
       WHERE trip_id = ${tripId}::uuid AND from_seq = ${seq}::int
         AND (status = 'PLANNED' OR (status = 'CONFIRMED' AND loaded_at IS NULL))
       ORDER BY id FOR UPDATE`;
    if (stale.length > 0) {
      await this.inventory.releaseIn(
        tx,
        stale.map((r) => r.id),
        false,
      );
      const actor = this.ctx.actor();
      const reasons = {
        PLANNED: `El viaje salió de ${stopName} sin la aprobación`,
        CONFIRMED: `El viaje salió de ${stopName} sin cargarlo`,
      } as const;
      for (const status of ['PLANNED', 'CONFIRMED'] as const) {
        const ids = stale.filter((r) => r.status === status).map((r) => r.id);
        if (ids.length === 0) continue;
        await tx.cargoAssignment.updateMany({
          where: { id: { in: ids } },
          data: {
            status: 'RELEASED',
            releasedAt: this.ctx.now(),
            releasedByKind: actor.kind,
            releasedById: actor.id,
            releaseReason: reasons[status].slice(0, 300),
          },
        });
      }
    }
    await this.syncProgress(tx, orderIds);
  }

  /** Revertir la salida: lo cargado vuelve a «cargado». Lo que se liberó al salir no se restituye. */
  async revertDepartureIn(tx: Tx, tripId: string, seq: number): Promise<void> {
    const orderIds = await this.ordersAt(tx, tripId, seq);
    if (orderIds.length === 0) return;
    await tx.$queryRaw`SELECT 1 FROM cargo_orders WHERE id = ANY(${orderIds}::uuid[]) ORDER BY id FOR UPDATE`;
    await this.syncProgress(tx, orderIds);
  }

  /** Una llegada no se revierte si ya se cargó o se descargó carga en esa parada. */
  async revertArrivalIn(tx: Tx, tripId: string, seq: number, stopName: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ unloaded: boolean; loaded: boolean }[]>`
      SELECT bool_or(to_seq = ${seq}::int AND unloaded_at IS NOT NULL) AS unloaded,
             bool_or(from_seq = ${seq}::int AND loaded_at IS NOT NULL) AS loaded
        FROM cargo_assignments
       WHERE trip_id = ${tripId}::uuid AND status = 'CONFIRMED'
         AND (to_seq = ${seq}::int OR from_seq = ${seq}::int)`;
    if (row?.unloaded) throw conflict(`Ya se descargó carga en ${stopName}: la llegada no se revierte`);
    if (row?.loaded) throw conflict(`Ya se cargó carga en ${stopName}: la llegada no se revierte`);
  }

  /** Los pedidos con asignaciones activas que suben en esa parada del viaje. */
  private async ordersAt(tx: Tx, tripId: string, seq: number): Promise<string[]> {
    const rows = await tx.$queryRaw<{ order_id: string }[]>`
      SELECT DISTINCT order_id::text FROM cargo_assignments
       WHERE trip_id = ${tripId}::uuid AND from_seq = ${seq}::int AND status IN ('PLANNED', 'CONFIRMED')
       ORDER BY 1`;
    return rows.map((r) => r.order_id);
  }

  // ---------------------------------------------------------------------------------------------------------------

  private decidedBy() {
    const actor = this.ctx.actor();
    return { decidedAt: this.ctx.now(), decidedByKind: actor.kind, decidedById: actor.id };
  }

  private async decide(
    orderId: string,
    id: string,
    run: (tx: Tx, a: Locked) => Promise<void>,
  ): Promise<void> {
    await this.withAssignment(orderId, id, async (tx, a) => {
      if (a.status !== 'PLANNED') {
        throw conflict(
          {
            CONFIRMED: a.needs_approval
              ? 'La asignación ya está aprobada'
              : 'La asignación no necesita aprobación',
            REJECTED: 'La asignación ya fue rechazada',
            RELEASED: 'La asignación ya está liberada',
          }[a.status],
        );
      }
      const actor = this.ctx.actor();
      if (a.created_by_kind === actor.kind && a.created_by_id === actor.id) {
        throw new AppError(
          'FORBIDDEN',
          'La aprobación la da otra persona: quien pidió la asignación no la aprueba ni la rechaza',
          403,
        );
      }
      await this.assertNotDeparted(tx, a);
      await run(tx, a);
    });
  }

  /** El viaje (compartido), el pedido y la asignación, en ese orden. */
  private async withAssignment(
    orderId: string,
    id: string,
    run: (tx: Tx, a: Locked) => Promise<void>,
  ): Promise<void> {
    if (!UUID.safeParse(orderId).success || !UUID.safeParse(id).success) throw ASSIGNMENT_NOT_FOUND();
    const found = await this.db.transaction((tx) =>
      tx.cargoAssignment.findFirst({ where: { id, orderId }, select: { tripId: true } }),
    );
    if (!found) throw ASSIGNMENT_NOT_FOUND();
    await this.db.transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM trips WHERE id = ${found.tripId}::uuid FOR SHARE`;
      await this.lockOrder(tx, orderId);
      const [a] = await tx.$queryRaw<Locked[]>`
        SELECT a.id::text, a.order_id::text, a.trip_id::text, i.seq::int AS item_seq,
               i.kind::text AS item_kind, a.from_seq::int, a.to_seq::int,
               a.status::text AS status, a.needs_approval, a.created_by_kind::text AS created_by_kind,
               a.created_by_id::text AS created_by_id, a.loaded_at IS NOT NULL AS loaded,
               a.unloaded_at IS NOT NULL AS unloaded
          FROM cargo_assignments a JOIN cargo_items i ON i.tenant_id = a.tenant_id AND i.id = a.item_id
         WHERE a.id = ${id}::uuid FOR UPDATE OF a`;
      if (!a) throw ASSIGNMENT_NOT_FOUND();
      await run(tx, a);
    });
  }

  private async assertNotDeparted(tx: Tx, a: Locked): Promise<void> {
    const stop = await tx.tripStop.findFirst({
      where: { tripId: a.trip_id, seq: a.from_seq },
      select: { actualDepartureAt: true, location: { select: { name: true } } },
    });
    if (stop?.actualDepartureAt) throw conflict(`El viaje ya salió de ${stop.location.name}`);
  }

  /** El viaje, compartido: la salida (que lo toma exclusivo) espera, y la asignación no compite con ella. */
  async lockTrip(tx: Tx, tripId: string): Promise<void> {
    if (!UUID.safeParse(tripId).success) throw invalid('Ese viaje no es de la empresa');
    const [trip] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status::text AS status FROM trips WHERE id = ${tripId}::uuid FOR SHARE`;
    if (!trip) throw invalid('Ese viaje no es de la empresa');
  }

  private async lockOrder(tx: Tx, id: string): Promise<string> {
    const [row] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status::text AS status FROM cargo_orders WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row) throw NOT_FOUND();
    return row.status;
  }

  /**
   * De contratado a descargado, el estado del pedido es el de sus renglones (cargo_order_progress): sin viaje, programado,
   * cargado, en viaje o descargado; el más atrasado manda. Los pedidos ya están bloqueados.
   */
  async syncProgress(tx: Tx, orderIds: string[]): Promise<void> {
    if (orderIds.length === 0) return;
    await tx.$executeRaw`
      UPDATE cargo_orders SET status = cargo_order_progress(tenant_id, id), updated_at = now()
       WHERE id = ANY(${orderIds}::uuid[]) AND status::text = ANY(${IN_PROGRESS}::text[])
         AND status <> cargo_order_progress(tenant_id, id)`;
  }

  private async assertModules(kinds: CargoItemKind[]): Promise<void> {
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
}
