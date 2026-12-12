import { Injectable } from '@nestjs/common';
import { cargoLabel, type CargoTracking, type TripCargo, type TripCargoLine } from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';

const UUID = z.uuid();
const ORDER_NOT_FOUND = () => new AppError('NOT_FOUND', 'Pedido de carga no encontrado', 404);
const TRIP_NOT_FOUND = () => new AppError('NOT_FOUND', 'Viaje no encontrado', 404);

/**
 * Seguimiento interno de un pedido de carga y la carga de un viaje, parada por parada (Fase 10.3a; F10-Q15). Los
 * eventos los escriben los triggers de la base; aquí solo se leen.
 */
@Injectable()
export class CargoTrackingService {
  constructor(private readonly db: TenantDbService) {}

  /** Los cambios de estado del pedido y las cargas y descargas de sus renglones, con sus notas. */
  async history(orderId: string): Promise<CargoTracking> {
    if (!UUID.safeParse(orderId).success) throw ORDER_NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const order = await tx.cargoOrder.findUnique({ where: { id: orderId }, select: { id: true } });
      if (!order) throw ORDER_NOT_FOUND();
      const [events, loadings] = await Promise.all([
        tx.cargoTrackingEvent.findMany({
          where: { orderId },
          orderBy: { seq: 'asc' },
          select: {
            seq: true,
            orderStatus: true,
            loadingEvent: true,
            occurredAt: true,
            item: { select: { seq: true } },
            trip: { select: { code: true } },
            location: { select: { name: true } },
          },
        }),
        tx.cargoLoading.findMany({
          where: { orderId },
          orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
          select: {
            tripId: true,
            stopSeq: true,
            event: true,
            notes: true,
            occurredAt: true,
            assignment: { select: { item: { select: { seq: true } } } },
            trip: { select: { code: true } },
          },
        }),
      ]);
      const stops = await tx.tripStop.findMany({
        where: { tripId: { in: [...new Set(loadings.map((l) => l.tripId))] } },
        select: { tripId: true, seq: true, location: { select: { name: true } } },
      });
      const stopName = (tripId: string, seq: number) =>
        stops.find((s) => s.tripId === tripId && s.seq === seq)?.location.name ?? '';
      return {
        events: events.map((e) => ({
          seq: e.seq,
          itemSeq: e.item?.seq ?? null,
          status: e.orderStatus,
          event: e.loadingEvent,
          tripCode: e.trip?.code ?? null,
          city: e.location?.name ?? null,
          at: e.occurredAt.toISOString(),
        })),
        loadings: loadings.map((l) => ({
          itemSeq: l.assignment.item.seq,
          event: l.event,
          tripCode: l.trip.code,
          stopName: stopName(l.tripId, l.stopSeq),
          notes: l.notes,
          at: l.occurredAt.toISOString(),
        })),
      };
    });
  }

  /** La carga activa del viaje (pendiente de aprobación o confirmada): qué se carga y qué se descarga en cada parada. */
  async trip(tripId: string): Promise<TripCargo> {
    if (!UUID.safeParse(tripId).success) throw TRIP_NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const trip = await tx.trip.findUnique({
        where: { id: tripId },
        select: {
          id: true,
          code: true,
          stops: {
            orderBy: { seq: 'asc' },
            select: {
              seq: true,
              actualArrivalAt: true,
              actualDepartureAt: true,
              location: { select: { name: true } },
            },
          },
        },
      });
      if (!trip) throw TRIP_NOT_FOUND();
      const rows = await tx.cargoAssignment.findMany({
        where: { tripId, status: { in: ['PLANNED', 'CONFIRMED'] } },
        orderBy: [{ fromSeq: 'asc' }, { toSeq: 'asc' }, { order: { code: 'asc' } }, { item: { seq: 'asc' } }],
        select: {
          id: true,
          zoneCode: true,
          slotCodes: true,
          status: true,
          fromSeq: true,
          toSeq: true,
          loadedAt: true,
          unloadedAt: true,
          order: { select: { id: true, code: true } },
          item: { select: { seq: true, kind: true, description: true, quantity: true, plate: true } },
        },
      });
      const lines: TripCargoLine[] = rows.map((r) => ({
        assignmentId: r.id,
        orderId: r.order.id,
        orderLabel: cargoLabel(r.order.code),
        itemSeq: r.item.seq,
        kind: r.item.kind,
        description: r.item.description,
        quantity: r.item.quantity,
        plate: r.item.plate,
        zoneCode: r.zoneCode,
        slotCodes: r.slotCodes,
        status: r.status as TripCargoLine['status'],
        fromSeq: r.fromSeq,
        toSeq: r.toSeq,
        loadedAt: r.loadedAt?.toISOString() ?? null,
        unloadedAt: r.unloadedAt?.toISOString() ?? null,
      }));
      return {
        trip: { id: trip.id, code: trip.code },
        stops: trip.stops.map((s) => ({
          seq: s.seq,
          name: s.location.name,
          arrivedAt: s.actualArrivalAt?.toISOString() ?? null,
          departedAt: s.actualDepartureAt?.toISOString() ?? null,
          load: lines.filter((l) => l.fromSeq === s.seq),
          unload: lines.filter((l) => l.toSeq === s.seq),
        })),
      };
    });
  }
}
