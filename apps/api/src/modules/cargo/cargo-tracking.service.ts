import { Injectable } from '@nestjs/common';
import {
  CARGO_VEHICLE_LOAD_PHOTOS,
  CargoFitSchema,
  cargoLabel,
  parseCargoCode,
  publicCargoStatus,
  type CargoTracking,
  type PublicCargoTracking,
  type TripCargo,
  type TripCargoLine,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { tenantPhase } from '../access/tenant-operation';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryService } from '../inventory/inventory.service';
import { tightest } from './tightest';

const UUID = z.uuid();
const ORDER_NOT_FOUND = () => new AppError('NOT_FOUND', 'Pedido de carga no encontrado', 404);
const TRIP_NOT_FOUND = () => new AppError('NOT_FOUND', 'Viaje no encontrado', 404);
/** Un código mal escrito y uno que no existe responden igual. */
export const CARGO_TRACKING_NOT_FOUND = () =>
  new AppError('NOT_FOUND', 'No encontramos esa carga: revisa el código', 404);
const PHONES = z.array(z.string()).catch([]);

/**
 * Seguimiento interno de un pedido de carga y la carga de un viaje, parada por parada (Fase 10.3a; F10-Q15). Los
 * eventos los escriben los triggers de la base; aquí solo se leen.
 */
@Injectable()
export class CargoTrackingService {
  constructor(
    private readonly db: TenantDbService,
    private readonly cls: ClsService<RequestContextStore>,
    private readonly ctx: FleetContext,
    private readonly inventory: InventoryService,
  ) {}

  /**
   * Seguimiento público (10.3b; F10-Q15), solo con el código: el estado, las ciudades y qué tipo de unidades lleva. Ni
   * personas, ni descripción, ni placas, ni valor salen de la base.
   */
  async track(raw: string): Promise<PublicCargoTracking> {
    const tenant = this.cls.get('tenant');
    if (!tenant) throw new Error('TenantHostGuard no fijó el tenant');
    // Sigue con la empresa suspendida o en cierre (multitenancy §5); cerrada, no.
    if (tenantPhase(tenant, this.ctx.now()) === 'CANCELLED_CLOSED') throw CARGO_TRACKING_NOT_FOUND();
    const code = parseCargoCode(raw);
    if (!code) throw CARGO_TRACKING_NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const o = await tx.cargoOrder.findUnique({
        where: { tenantId_code: { tenantId: this.ctx.tenantId(), code } },
        select: {
          id: true,
          status: true,
          origin: { select: { location: { select: { name: true } } } },
          destination: {
            select: { name: true, address: true, phones: true, location: { select: { name: true } } },
          },
          items: { orderBy: { seq: 'asc' }, select: { kind: true, quantity: true } },
        },
      });
      if (!o) throw CARGO_TRACKING_NOT_FOUND();
      const rows = await tx.cargoTrackingEvent.findMany({
        where: { orderId: o.id, itemId: null, orderStatus: { not: null } },
        orderBy: { seq: 'asc' },
        select: { orderStatus: true, occurredAt: true, location: { select: { name: true } } },
      });
      // Registrado, cotizado y aprobado se ven como uno solo: el primero.
      const events: PublicCargoTracking['events'] = [];
      for (const e of rows) {
        if (!e.orderStatus) continue;
        const status = publicCargoStatus(e.orderStatus);
        if (events.at(-1)?.status === status) continue;
        events.push({ status, city: e.location?.name ?? null, at: e.occurredAt.toISOString() });
      }
      return {
        label: cargoLabel(code),
        companyName: tenant.tradeName,
        status: publicCargoStatus(o.status),
        originCity: o.origin.location.name,
        destinationCity: o.destination.location.name,
        units: o.items.map((i) => ({ kind: i.kind, quantity: i.quantity })),
        pickup:
          o.status === 'UNLOADED'
            ? {
                branchName: o.destination.name,
                address: o.destination.address,
                phones: PHONES.parse(o.destination.phones),
              }
            : null,
        events,
      };
    });
  }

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
    const cargo = await this.db.transaction(async (tx) => {
      const trip = await tx.trip.findUnique({
        where: { id: tripId },
        select: {
          id: true,
          code: true,
          status: true,
          plannedDepartureAt: true,
          vehicle: { select: { code: true } },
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
      const settings = await tx.tenantSetting.findUniqueOrThrow({
        where: { tenantId: this.ctx.tenantId() },
        select: { cargoVehiclePhotosOnLoad: true },
      });
      const rows = await tx.cargoAssignment.findMany({
        where: { tripId, status: { in: ['PLANNED', 'CONFIRMED'] } },
        orderBy: [{ fromSeq: 'asc' }, { toSeq: 'asc' }, { order: { code: 'asc' } }, { item: { seq: 'asc' } }],
        select: {
          id: true,
          zoneCode: true,
          slotCodes: true,
          fit: true,
          status: true,
          fromSeq: true,
          toSeq: true,
          loadedAt: true,
          unloadedAt: true,
          order: { select: { id: true, code: true } },
          item: {
            select: {
              seq: true,
              kind: true,
              description: true,
              quantity: true,
              unitWeightKg: true,
              plate: true,
              brand: true,
              model: true,
              color: true,
            },
          },
          evidence: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } },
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
        vehicle:
          r.item.plate === null
            ? null
            : { brand: r.item.brand ?? '', model: r.item.model ?? '', color: r.item.color ?? '' },
        totalWeightKg: r.item.unitWeightKg.mul(r.item.quantity).toFixed(3),
        zoneCode: r.zoneCode,
        zoneName: CargoFitSchema.parse(r.fit).zone.name,
        slotCodes: r.slotCodes,
        status: r.status as TripCargoLine['status'],
        fromSeq: r.fromSeq,
        toSeq: r.toSeq,
        loadedAt: r.loadedAt?.toISOString() ?? null,
        unloadedAt: r.unloadedAt?.toISOString() ?? null,
        photoIds: r.evidence.map((e) => e.id),
      }));
      return {
        trip: {
          id: trip.id,
          code: trip.code,
          status: trip.status,
          vehicleCode: trip.vehicle?.code ?? null,
          plannedDepartureAt: trip.plannedDepartureAt.toISOString(),
        },
        vehiclePhotos: settings.cargoVehiclePhotosOnLoad ? CARGO_VEHICLE_LOAD_PHOTOS : 0,
        zoneNames: new Map(lines.map((l) => [l.zoneCode, l.zoneName])),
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
    const { zoneNames, ...rest } = cargo;
    if (zoneNames.size === 0) return { ...rest, zones: [] };
    const { segments, pools } = await this.inventory.availability(tripId);
    const zones = [...zoneNames].flatMap(([code, name]) => {
      const pool = pools.find(
        (p) => p.scope === 'ZONE' && p.zoneCode === code && p.dimension === 'WEIGHT_KG',
      );
      if (!pool) return [];
      const full = tightest(segments, pool.used, 0, segments.length);
      return [{ code, name, capacityKg: pool.capacity, usedKg: full.used, tightest: full.segment }];
    });
    return { ...rest, zones };
  }
}
