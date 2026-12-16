import { Injectable } from '@nestjs/common';
import {
  BASES_WITH_DIMENSIONS,
  CARGO_APPROVALS_LIMIT,
  CARGO_DESK_TRIPS_LIMIT,
  CARGO_DIMENSIONS,
  CARGO_ITEM_KINDS,
  CargoFitSchema,
  LayoutDocumentSchema,
  cargoLabel,
  zoneTakesKind,
  type CapacityDimension,
  type CargoApprovalsResponse,
  type CargoDesk,
  type CargoDeskBoard,
  type CargoDeskBranch,
  type CargoDeskLegQuery,
  type CargoDeskTrip,
  type CargoDeskTripOffer,
} from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { UserDirectoryService } from '../identity/user-directory.service';
import { InventoryService } from '../inventory/inventory.service';
import { GoodsCategoriesService } from '../rates/goods-categories.service';
import { RatesService } from '../rates/rates.service';
import { SalesChannelAccess } from '../sales/sales-channel-access.service';
import { BRANCH_SELECT, toBranch } from '../shipments/shipment-branch';
import { TenantDirectoryService } from '../tenancy/tenant-directory.service';
import { cargoLeg } from './cargo-leg';
import { ATTENDING_KINDS, CargoOrdersService } from './cargo-orders.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Viaje no encontrado', 404);
/** Un viaje demorado sigue en la lista hasta un día después de su hora, si no ha salido. */
const LATE_MS = 24 * 3_600_000;

const TRIP = {
  id: true,
  code: true,
  routeId: true,
  vehicle: { select: { code: true, name: true } },
  stops: {
    orderBy: { seq: 'asc' },
    select: {
      seq: true,
      locationId: true,
      allowsBoarding: true,
      allowsAlighting: true,
      plannedArrivalAt: true,
      plannedDepartureAt: true,
      actualDepartureAt: true,
    },
  },
} as const satisfies Prisma.TripSelect;
/** Las zonas que pueden llevar carga o vehículos. */
const takesCargo = (zone: { kind: Parameters<typeof zoneTakesKind>[1]['kind']; service: string }) =>
  CARGO_ITEM_KINDS.some((kind) => zoneTakesKind(kind, zone));
const isCargoDimension = (d: string) => CARGO_DIMENSIONS.some((x) => x === d);
/** El tramo más lleno de un cupo entre dos paradas: lo ocupado ahí, y de dónde a dónde. */
function tightest(
  segments: readonly { seq: number; from: string; to: string }[],
  used: readonly number[],
  from: number,
  to: number,
) {
  let at = from;
  for (let i = from; i < to; i++) if ((used[i] ?? 0) > (used[at] ?? 0)) at = i;
  return { used: used[at] ?? 0, segment: { from: segments[at]?.from ?? '', to: segments[at]?.to ?? '' } };
}

type TripRow = Prisma.TripGetPayload<{ select: typeof TRIP }>;

/**
 * Lecturas de las pantallas de carga (Fase 10.5a; P125), con `yebo_app` y el tenant del contexto (RLS): lo que necesita
 * quien atiende para registrar, cotizar, contratar y elegir un viaje, sin permisos de configuración. No deciden nada:
 * cotizar, contratar y asignar vuelven a comprobarlo todo.
 */
@Injectable()
export class CargoDeskService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly orders: CargoOrdersService,
    private readonly channels: SalesChannelAccess,
    private readonly rates: RatesService,
    private readonly categories: GoodsCategoriesService,
    private readonly inventory: InventoryService,
    private readonly directory: TenantDirectoryService,
    private readonly people: UserDirectoryService,
  ) {}

  async desk(): Promise<CargoDesk> {
    const settings = await this.orders.settings();
    const categories = await this.categories.list();
    const tables = await this.rates.list('CARGO');
    const company = await this.directory.legalIdentity(this.ctx.tenantId());
    const day = new Date(`${this.ctx.today()}T00:00:00Z`);
    return this.db.transaction(async (tx) => {
      const channels = await this.channels.usable(tx, ATTENDING_KINDS);
      const rows = await tx.branch.findMany({
        where: { archivedAt: null, location: { archivedAt: null } },
        orderBy: { name: 'asc' },
        select: { ...BRANCH_SELECT, locationId: true, isReceptionPoint: true, isPickupPoint: true },
      });
      const branch = (b: (typeof rows)[number]): CargoDeskBranch => ({
        ...toBranch(b),
        locationId: b.locationId,
      });
      // Las mismas que usa la cotización: activas y vigentes hoy.
      const fares = await tx.fare.findMany({
        where: {
          service: 'VEHICLE_TRANSPORT',
          status: 'ACTIVE',
          validFrom: { lte: day },
          OR: [{ validTo: null }, { validTo: { gt: day } }],
          route: { archivedAt: null },
        },
        orderBy: [{ route: { name: 'asc' } }, { priceClassCode: 'asc' }, { id: 'asc' }],
        select: {
          routeId: true,
          originLocationId: true,
          destinationLocationId: true,
          priceClassCode: true,
          amount: true,
          route: { select: { code: true, name: true } },
        },
      });
      return {
        settings,
        channels,
        origins: rows.filter((b) => b.isReceptionPoint).map(branch),
        destinations: rows.filter((b) => b.isPickupPoint).map(branch),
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
        vehicleFares: fares.map((f) => ({
          routeId: f.routeId,
          routeCode: f.route.code,
          routeName: f.route.name,
          originLocationId: f.originLocationId,
          destinationLocationId: f.destinationLocationId,
          priceClassCode: f.priceClassCode,
          amount: f.amount.toFixed(2),
        })),
        company,
      };
    });
  }

  /** Los viajes que hacen el trayecto y aún no salen del origen, por hora de salida de ahí. */
  async trips(q: CargoDeskLegQuery): Promise<CargoDeskTripOffer[]> {
    const { trips, zones } = await this.db.transaction(async (tx) => {
      const { origin, destination } = await this.leg(tx, q);
      const rows = await tx.trip.findMany({
        where: {
          status: { in: ['OPEN_FOR_SALE', 'DEPARTED'] },
          layoutVersionId: { not: null },
          AND: [
            {
              stops: {
                some: {
                  locationId: origin,
                  allowsBoarding: true,
                  actualDepartureAt: null,
                  plannedDepartureAt: { gte: new Date(this.ctx.now().getTime() - LATE_MS) },
                },
              },
            },
            { stops: { some: { locationId: destination, allowsAlighting: true } } },
          ],
        },
        orderBy: [{ plannedDepartureAt: 'asc' }, { code: 'asc' }],
        take: CARGO_DESK_TRIPS_LIMIT,
        select: { ...TRIP, layoutVersionId: true },
      });
      const zones = await tx.layoutZone.findMany({
        where: { layoutVersionId: { in: rows.flatMap((t) => t.layoutVersionId ?? []) } },
        orderBy: [{ deck: 'asc' }, { code: 'asc' }],
        select: { layoutVersionId: true, code: true, name: true, kind: true, service: true },
      });
      const trips = rows
        .flatMap((t) => {
          const trip = toTrip(t, origin, destination);
          return trip ? [{ trip, layout: t.layoutVersionId }] : [];
        })
        .sort((a, b) => (a.trip.departureAt ?? '').localeCompare(b.trip.departureAt ?? ''));
      return { trips, zones };
    });
    const space = await this.inventory.legSpace(
      trips.map(({ trip }) => ({ tripId: trip.id, fromSeq: trip.fromSeq, toSeq: trip.toSeq })),
    );
    return trips.map(({ trip, layout }) => {
      const free = space.find((s) => s.tripId === trip.id);
      return {
        ...trip,
        space: zones
          .filter((z) => z.layoutVersionId === layout && takesCargo(z))
          .map(({ code, name, kind, service }) => {
            const slots = free?.slots.find((s) => s.zoneCode === code);
            const weight = free?.pools.find((p) => p.zoneCode === code && p.dimension === 'WEIGHT_KG');
            return {
              code,
              name,
              kind,
              service,
              slots: slots ? { free: slots.free, total: slots.total } : null,
              weight: weight ? { free: weight.free, capacity: weight.capacity } : null,
            };
          }),
      };
    });
  }

  /** Las zonas de carga y de vehículos del viaje, con lo que queda libre en todo el tramo. */
  async board(tripId: string, q: CargoDeskLegQuery): Promise<CargoDeskBoard> {
    if (!UUID.safeParse(tripId).success) throw NOT_FOUND();
    const { trip, modality, document } = await this.db.transaction(async (tx) => {
      const { origin, destination } = await this.leg(tx, q);
      const row = await tx.trip.findFirst({
        where: { id: tripId, status: { in: ['OPEN_FOR_SALE', 'DEPARTED'] } },
        select: {
          ...TRIP,
          route: { select: { modality: true } },
          version: { select: { document: true } },
        },
      });
      const trip = row && toTrip(row, origin, destination);
      if (!trip || !row.version) throw NOT_FOUND();
      return {
        trip,
        modality: row.route.modality,
        document: LayoutDocumentSchema.parse(row.version.document),
      };
    });
    const { segments, resources, pools } = await this.inventory.availability(tripId);
    const range = <T>(values: T[]) => values.slice(trip.fromSeq, trip.toSeq);
    const free = new Map(resources.map((r) => [r.code, range(r.free).every(Boolean)]));
    return {
      trip,
      modality,
      cellCm: document.cellCm,
      zones: document.zones.filter(takesCargo).map((zone) => ({
        code: zone.code,
        name: zone.name,
        kind: zone.kind,
        service: zone.service,
        constraints: zone.constraints,
        slots: document.elements
          .filter((e) => e.zoneCode === zone.code && e.kind === 'VEHICLE_SLOT')
          .map(({ code, x, y, w, h }) => ({ code, x, y, w, h, free: free.get(code) ?? false })),
        pools: pools
          .filter((p) => p.scope === 'ZONE' && p.zoneCode === zone.code && isCargoDimension(p.dimension))
          .map((p) => {
            const full = tightest(segments, p.used, trip.fromSeq, trip.toSeq);
            return {
              dimension: p.dimension as CapacityDimension,
              capacity: p.capacity,
              free: Math.max(0, Math.round((p.capacity - full.used) * 1000) / 1000),
              tightest: full.segment,
            };
          }),
      })),
    };
  }

  /**
   * Lo que espera la decisión de otra persona (F10-Q11; P125), por la salida del viaje del origen. Lo que no se aprueba
   * antes se libera al salir, así que aquí solo hay viajes por salir.
   */
  async approvals(): Promise<CargoApprovalsResponse> {
    const actor = this.ctx.actor();
    const { total, rows, members } = await this.db.transaction(async (tx) => {
      const where = { status: 'PLANNED' } as const;
      const total = await tx.cargoAssignment.count({ where });
      const rows = await tx.cargoAssignment.findMany({
        where,
        orderBy: [{ trip: { plannedDepartureAt: 'asc' } }, { createdAt: 'asc' }, { id: 'asc' }],
        take: CARGO_APPROVALS_LIMIT,
        select: {
          id: true,
          fromSeq: true,
          toSeq: true,
          zoneCode: true,
          slotCodes: true,
          fit: true,
          createdAt: true,
          createdByKind: true,
          createdById: true,
          order: {
            select: {
              id: true,
              code: true,
              specialConditions: true,
              parties: { where: { role: 'SENDER' }, select: { givenNames: true, lastNames: true } },
            },
          },
          item: {
            select: {
              seq: true,
              kind: true,
              description: true,
              quantity: true,
              unitWeightKg: true,
              lengthCm: true,
              widthCm: true,
              heightCm: true,
              plate: true,
            },
          },
          trip: {
            select: {
              id: true,
              code: true,
              vehicle: { select: { code: true } },
              stops: {
                orderBy: { seq: 'asc' },
                select: { seq: true, plannedDepartureAt: true, location: { select: { name: true } } },
              },
            },
          },
        },
      });
      const ids = rows.filter((r) => r.createdByKind === 'MEMBERSHIP').map((r) => r.createdById);
      const members = await tx.tenantMembership.findMany({
        where: { id: { in: [...new Set(ids)] } },
        select: { id: true, userId: true },
      });
      return { total, rows, members };
    });
    const people = await this.people.describe(members.map((m) => m.userId));
    const nameOf = (kind: string, id: string) =>
      kind === 'PLATFORM_USER'
        ? 'Soporte de YEBO'
        : (people.get(members.find((m) => m.id === id)?.userId ?? '')?.fullName ?? null);
    const inventory = new Map<string, Awaited<ReturnType<InventoryService['availability']>>>();
    for (const id of new Set(rows.map((r) => r.trip.id))) {
      inventory.set(id, await this.inventory.availability(id));
    }
    const approvals = rows.map((r) => {
      const fit = CargoFitSchema.parse(r.fit);
      const from = r.trip.stops.find((s) => s.seq === r.fromSeq);
      const to = r.trip.stops.find((s) => s.seq === r.toSeq);
      const { lengthCm, widthCm, heightCm } = r.item;
      const [sender] = r.order.parties;
      const trip = inventory.get(r.trip.id);
      return {
        id: r.id,
        order: {
          id: r.order.id,
          label: cargoLabel(r.order.code),
          senderName: [sender?.givenNames, sender?.lastNames].filter(Boolean).join(' '),
          specialConditions: r.order.specialConditions,
        },
        item: {
          seq: r.item.seq,
          kind: r.item.kind,
          description: r.item.description,
          quantity: r.item.quantity,
          unitWeightKg: r.item.unitWeightKg.toFixed(3),
          dimensions: lengthCm && widthCm && heightCm ? { lengthCm, widthCm, heightCm } : null,
          plate: r.item.plate,
        },
        requestedBy: {
          name: nameOf(r.createdByKind, r.createdById),
          mine: r.createdByKind === actor.kind && r.createdById === actor.id,
        },
        requestedAt: r.createdAt.toISOString(),
        trip: {
          id: r.trip.id,
          code: r.trip.code,
          vehicleCode: r.trip.vehicle?.code ?? null,
          departureAt: from?.plannedDepartureAt?.toISOString() ?? null,
          originName: from?.location.name ?? '',
          destinationName: to?.location.name ?? '',
        },
        zoneName: fit.zone.name,
        slotCodes: r.slotCodes,
        pools: (trip?.pools ?? [])
          .filter((p) => p.scope === 'ZONE' && p.zoneCode === r.zoneCode && isCargoDimension(p.dimension))
          .map((p) => {
            const full = tightest(trip?.segments ?? [], p.used, r.fromSeq, r.toSeq);
            return {
              dimension: p.dimension as CapacityDimension,
              capacity: p.capacity,
              used: full.used,
              own: Number(fit.occupies.find((o) => o.dimension === p.dimension)?.quantity ?? 0),
              tightest: full.segment,
            };
          }),
      };
    });
    return {
      total,
      approvals: approvals.sort((a, b) => (a.trip.departureAt ?? '').localeCompare(b.trip.departureAt ?? '')),
    };
  }

  private async leg(tx: Tx, q: CargoDeskLegQuery) {
    const rows = await tx.branch.findMany({
      where: { id: { in: [q.originBranchId, q.destinationBranchId] } },
      select: { id: true, locationId: true },
    });
    const origin = rows.find((b) => b.id === q.originBranchId)?.locationId;
    const destination = rows.find((b) => b.id === q.destinationBranchId)?.locationId;
    if (!origin || !destination) {
      throw new AppError('VALIDATION_FAILED', 'Una de las sucursales no es de la empresa', 400);
    }
    return { origin, destination };
  }
}

/** Null: no hace el trayecto, o ya salió del origen. */
function toTrip(t: TripRow, origin: string, destination: string): CargoDeskTrip | null {
  const leg = cargoLeg(t.stops, origin, destination);
  if (!leg || leg.from.actualDepartureAt) return null;
  return {
    id: t.id,
    code: t.code,
    routeId: t.routeId,
    vehicle: t.vehicle,
    fromSeq: leg.from.seq,
    toSeq: leg.to.seq,
    departureAt: leg.from.plannedDepartureAt?.toISOString() ?? null,
    arrivalAt: leg.to.plannedArrivalAt?.toISOString() ?? null,
  };
}
