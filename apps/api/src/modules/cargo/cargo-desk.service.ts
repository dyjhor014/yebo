import { Injectable } from '@nestjs/common';
import {
  BASES_WITH_DIMENSIONS,
  CARGO_DESK_TRIPS_LIMIT,
  CARGO_DIMENSIONS,
  CARGO_ITEM_KINDS,
  LayoutDocumentSchema,
  zoneTakesKind,
  type CapacityDimension,
  type CargoDesk,
  type CargoDeskBoard,
  type CargoDeskBranch,
  type CargoDeskLegQuery,
  type CargoDeskTrip,
} from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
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
  async trips(q: CargoDeskLegQuery): Promise<CargoDeskTrip[]> {
    return this.db.transaction(async (tx) => {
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
        select: TRIP,
      });
      return rows
        .flatMap((t) => toTrip(t, origin, destination) ?? [])
        .sort((a, b) => (a.departureAt ?? '').localeCompare(b.departureAt ?? ''));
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
    const { resources, pools } = await this.inventory.availability(tripId);
    const range = <T>(values: T[]) => values.slice(trip.fromSeq, trip.toSeq);
    const free = new Map(resources.map((r) => [r.code, range(r.free).every(Boolean)]));
    return {
      trip,
      modality,
      cellCm: document.cellCm,
      zones: document.zones
        .filter((zone) => CARGO_ITEM_KINDS.some((kind) => zoneTakesKind(kind, zone)))
        .map((zone) => ({
          code: zone.code,
          name: zone.name,
          kind: zone.kind,
          service: zone.service,
          constraints: zone.constraints,
          slots: document.elements
            .filter((e) => e.zoneCode === zone.code && e.kind === 'VEHICLE_SLOT')
            .map(({ code, x, y, w, h }) => ({ code, x, y, w, h, free: free.get(code) ?? false })),
          pools: pools
            .filter(
              (p) =>
                p.scope === 'ZONE' &&
                p.zoneCode === zone.code &&
                CARGO_DIMENSIONS.some((d) => d === p.dimension),
            )
            .map((p) => ({
              dimension: p.dimension as CapacityDimension,
              capacity: p.capacity,
              free: Math.max(0, Math.min(...range(p.free))),
            })),
        })),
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
