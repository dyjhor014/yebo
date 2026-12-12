import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  CARGO_ITEM_KIND_NAME,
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
  from_seq: number;
  status: 'PLANNED' | 'CONFIRMED' | 'REJECTED' | 'RELEASED';
  needs_approval: boolean;
  created_by_kind: string;
  created_by_id: string;
};

/**
 * Asignación de la carga contratada a un viaje (Fase 10.2b, capa L3; capacity-and-inventory, ejemplo G; F10-Q10 y
 * F10-Q11). Todo con `yebo_app` y el tenant del contexto (RLS).
 * - Orden de los candados, en todas las operaciones: el viaje (compartido; la salida lo toma exclusivo), el pedido, la
 *   asignación y, al final, el motor de inventario (recursos y contadores en su orden global). Así una salida y una
 *   aprobación del mismo viaje no se interbloquean.
 * - Asignar: en UNA transacción, cada renglón pedido con su compatibilidad física (congelada) y su ocupación en el motor
 *   (espacios y cupos de su zona, por tramo): si uno no cabe, no se asigna ninguno.
 * - Aprobar o rechazar: otra persona que quien pidió (cuatro ojos), antes de que el viaje salga de la parada de origen.
 * - Liberar: deja de ocupar; el pedido vuelve a CONTRACTED. La salida libera las que siguen sin aprobar.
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
    await this.syncSchedule(tx, orderId);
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
      await this.syncSchedule(tx, a.order_id);
    });
  }

  /** Libera una asignación activa antes de que el viaje salga de la parada de origen. */
  async release(orderId: string, id: string, reason: string): Promise<void> {
    await this.withAssignment(orderId, id, async (tx, a) => {
      if (a.status === 'REJECTED') throw conflict('La asignación fue rechazada: ya no ocupa');
      if (a.status === 'RELEASED') throw conflict('La asignación ya está liberada');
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
      await this.syncSchedule(tx, a.order_id);
    });
  }

  /**
   * Salida real de una parada (8.5), con el viaje ya bloqueado en exclusiva: las asignaciones que suben ahí y siguen sin
   * aprobar se liberan (F10-Q11: «sin aprobar al cerrar la venta del viaje»). Revertir la salida no las restituye.
   */
  async departIn(tx: Tx, tripId: string, seq: number, stopName: string): Promise<void> {
    const planned = await tx.$queryRaw<{ id: string; order_id: string }[]>`
      SELECT id::text, order_id::text FROM cargo_assignments
       WHERE trip_id = ${tripId}::uuid AND from_seq = ${seq}::int AND status = 'PLANNED'
       ORDER BY id FOR UPDATE`;
    if (planned.length === 0) return;
    const orderIds = [...new Set(planned.map((p) => p.order_id))].sort();
    await tx.$queryRaw`SELECT 1 FROM cargo_orders WHERE id = ANY(${orderIds}::uuid[]) ORDER BY id FOR UPDATE`;
    const ids = planned.map((p) => p.id);
    await this.inventory.releaseIn(tx, ids, false);
    const actor = this.ctx.actor();
    await tx.cargoAssignment.updateMany({
      where: { id: { in: ids } },
      data: {
        status: 'RELEASED',
        releasedAt: this.ctx.now(),
        releasedByKind: actor.kind,
        releasedById: actor.id,
        releaseReason: `El viaje salió de ${stopName} sin la aprobación`.slice(0, 300),
      },
    });
    for (const orderId of orderIds) await this.syncSchedule(tx, orderId);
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
        SELECT id::text, order_id::text, trip_id::text, from_seq::int, status::text AS status, needs_approval,
               created_by_kind::text AS created_by_kind, created_by_id::text AS created_by_id
          FROM cargo_assignments WHERE id = ${id}::uuid FOR UPDATE`;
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

  /** CONTRACTED ↔ SCHEDULED: programado cuando todos sus renglones tienen una asignación activa. */
  private async syncSchedule(tx: Tx, orderId: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ status: string; missing: number }[]>`
      SELECT o.status::text AS status,
             (SELECT count(*) FROM cargo_items i
               WHERE i.order_id = o.id AND NOT EXISTS (
                 SELECT 1 FROM cargo_assignments a
                  WHERE a.item_id = i.id AND a.status IN ('PLANNED', 'CONFIRMED')))::int AS missing
        FROM cargo_orders o WHERE o.id = ${orderId}::uuid`;
    if (!row) return;
    const next =
      row.status === 'CONTRACTED' && row.missing === 0
        ? 'SCHEDULED'
        : row.status === 'SCHEDULED' && row.missing > 0
          ? 'CONTRACTED'
          : null;
    if (next)
      await tx.cargoOrder.update({ where: { id: orderId }, data: { status: next }, select: { id: true } });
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
