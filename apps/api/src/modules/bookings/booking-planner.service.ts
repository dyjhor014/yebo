import { Injectable } from '@nestjs/common';
import {
  ZONE_RULES,
  type BookingPlace,
  type BookingSettings,
  type PassengerOptionalField,
  type ZoneKind,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const DEFAULT_TIMEZONE = 'America/Lima';

/** Un lugar del viaje con su clase de precio, su tarifa y los cupos que ocupa (sin el aforo de la unidad). */
export interface PlannedPlace {
  resourceCode: string | null;
  zoneCode: string | null;
  priceClassCode: string;
  pools: { poolId: string; quantity: number }[];
  fare: { id: string; amount: Prisma.Decimal };
}

export interface TripPlan {
  tripId: string;
  originName: string;
  departureAt: Date;
  /** Salida real de la parada de origen, si ya salió (8.5). */
  departedAt: Date | null;
  /** Fecha del viaje: la salida de la parada de origen en el calendario de la empresa. */
  travelDate: string;
  vehiclePoolId: string | null;
  place(place: BookingPlace): Promise<PlannedPlace>;
  /** La tarifa vigente de una clase en el tramo y la fecha del viaje; null si no hay. */
  fareOf(priceClassCode: string): Promise<PlannedPlace['fare'] | null>;
}

/**
 * Lo común de reservar (8.2) y cambiar un boleto (8.4): los ajustes de la venta, el viaje con su tramo, sus lugares
 * vendibles a pasajeros, la tarifa vigente a la fecha del viaje y el cierre a la hora de salida (P12).
 */
@Injectable()
export class BookingPlanner {
  constructor(
    private readonly cls: ClsService<RequestContextStore>,
    private readonly ctx: FleetContext,
  ) {}

  async settings(tx: Tx): Promise<BookingSettings> {
    const row = await tx.tenantSetting.findUnique({
      where: { tenantId: this.ctx.tenantId() },
      select: {
        bookingHoldMinutes: true,
        passengerRequiredFields: true,
        infantFareAmount: true,
        counterGraceMinutes: true,
        passengerWeightKg: true,
      },
    });
    if (!row) throw new Error('La empresa no tiene ajustes');
    return {
      holdMinutes: row.bookingHoldMinutes,
      requiredPassengerFields: row.passengerRequiredFields as PassengerOptionalField[],
      infantFareAmount: row.infantFareAmount.toFixed(2),
      counterGraceMinutes: row.counterGraceMinutes,
      passengerWeightKg: row.passengerWeightKg?.toFixed(3) ?? null,
    };
  }

  /**
   * Los cupos que puede ocupar un pasajero en esos lugares: los de personas y, en la tolva compartida (10.4), el de
   * peso de su zona. Para liberar antes las retenciones vencidas que estorban.
   */
  async poolsToFree(tx: Tx, tripId: string, places: BookingPlace[]): Promise<{ id: string }[]> {
    const zoneCodes = places.flatMap((p) => ('zoneCode' in p ? [p.zoneCode] : []));
    return tx.tripCapacityPool.findMany({
      where: {
        tripId,
        OR: [{ dimension: 'PERSONS' }, { dimension: 'WEIGHT_KG', zoneCode: { in: zoneCodes } }],
      },
      select: { id: true },
    });
  }

  /** El viaje y su tramo, con sus lugares y tarifas. `codes`: los recursos que se van a pedir. */
  async trip(
    tx: Tx,
    input: { tripId: string; fromSeq: number; toSeq: number },
    codes: string[],
  ): Promise<TripPlan> {
    await this.shareTrips(tx, [input.tripId]);
    const trip = await tx.trip.findFirst({
      where: { id: input.tripId },
      select: {
        id: true,
        routeId: true,
        layoutVersionId: true,
        plannedDepartureAt: true,
        stops: {
          orderBy: { seq: 'asc' },
          select: {
            seq: true,
            locationId: true,
            allowsBoarding: true,
            allowsAlighting: true,
            plannedDepartureAt: true,
            actualDepartureAt: true,
            location: { select: { name: true } },
          },
        },
      },
    });
    if (!trip) throw new AppError('NOT_FOUND', 'Viaje no encontrado', 404);
    const origin = trip.stops[input.fromSeq];
    const destination = trip.stops[input.toSeq];
    if (!origin || !destination) throw invalid('Ese tramo no es del viaje');
    if (!origin.allowsBoarding) throw invalid(`En ${origin.location.name} no se sube`);
    if (!destination.allowsAlighting) throw invalid(`En ${destination.location.name} no se baja`);
    const departureAt = origin.plannedDepartureAt ?? trip.plannedDepartureAt;
    const travelDate = this.localDate(departureAt);

    // Lugares del viaje: recursos vendibles de pasajeros y zonas por personas (con su clase de precio).
    const resources = await tx.$queryRaw<
      { code: string; price_class_code: string; sellable: boolean; service: string | null }[]
    >`
      SELECT r.code, r.price_class_code, (r.is_sellable OR r.sellable_as_unit) AS sellable, z.service::text AS service
        FROM trip_resources r
        LEFT JOIN layout_zones z ON z.layout_version_id = ${trip.layoutVersionId}::uuid AND z.code = r.zone_code
       WHERE r.trip_id = ${trip.id}::uuid AND r.code = ANY(${codes}::text[])`;
    const resourceByCode = new Map(resources.map((r) => [r.code, r]));
    const pools = await tx.$queryRaw<
      {
        id: string;
        scope: string;
        dimension: string;
        zone_code: string | null;
        kind: string | null;
        service: string | null;
        price_class_code: string | null;
      }[]
    >`
      SELECT p.id::text, p.scope::text AS scope, p.dimension::text AS dimension, p.zone_code, z.kind::text AS kind,
             z.service::text AS service, z.price_class_code
        FROM trip_capacity_pools p
        LEFT JOIN layout_zones z ON z.layout_version_id = ${trip.layoutVersionId}::uuid AND z.code = p.zone_code
       WHERE p.trip_id = ${trip.id}::uuid
         AND (p.dimension = 'PERSONS' OR (p.dimension = 'WEIGHT_KG' AND z.kind = 'TRUCK_BED'))`;
    const zonePools = (dimension: string) =>
      new Map(
        pools
          .filter((p) => p.scope === 'ZONE' && p.zone_code && p.dimension === dimension)
          .map((p) => [p.zone_code as string, p]),
      );
    const zonePool = zonePools('PERSONS');
    const weightPool = zonePools('WEIGHT_KG');
    // Tolva compartida (10.4): cada pasajero suma también el peso por persona de la empresa.
    const weightDemand = async (zoneCode: string): Promise<PlannedPlace['pools']> => {
      const pool = weightPool.get(zoneCode);
      if (!pool) return [];
      const { passengerWeightKg } = await this.settings(tx);
      if (passengerWeightKg === null) {
        throw conflict(
          `La zona ${zoneCode} comparte su peso con la carga: fija el peso por persona en los ajustes de venta`,
        );
      }
      return [{ poolId: pool.id, quantity: Number(passengerWeightKg) }];
    };

    // Precio de cada clase pedida: la tarifa vigente del par en la fecha del viaje.
    const fares = new Map<string, PlannedPlace['fare']>();
    const fareOf = async (priceClassCode: string): Promise<PlannedPlace['fare'] | null> => {
      const cached = fares.get(priceClassCode);
      if (cached) return cached;
      const day = new Date(`${travelDate}T00:00:00Z`);
      const fare = await tx.fare.findFirst({
        where: {
          routeId: trip.routeId,
          originLocationId: origin.locationId,
          destinationLocationId: destination.locationId,
          service: 'PASSENGER',
          priceClassCode,
          status: 'ACTIVE',
          validFrom: { lte: day },
          OR: [{ validTo: null }, { validTo: { gt: day } }],
        },
        select: { id: true, amount: true },
      });
      if (fare) fares.set(priceClassCode, fare);
      return fare;
    };
    const fareFor = async (priceClassCode: string) => {
      const fare = await fareOf(priceClassCode);
      if (!fare) {
        throw conflict(
          `No hay tarifa ${priceClassCode} de ${origin.location.name} a ${destination.location.name} el ` +
            travelDate.split('-').reverse().join('/'),
        );
      }
      return fare;
    };
    return {
      tripId: trip.id,
      originName: origin.location.name,
      departureAt,
      departedAt: origin.actualDepartureAt,
      travelDate,
      fareOf,
      vehiclePoolId: pools.find((p) => p.scope === 'VEHICLE')?.id ?? null,
      place: async (place) => {
        if ('resourceCode' in place) {
          const r = resourceByCode.get(place.resourceCode);
          if (!r) throw invalid(`El viaje no tiene ${place.resourceCode}`);
          if (!r.sellable || r.service !== 'PASSENGER') {
            throw invalid(`${place.resourceCode} no se vende a pasajeros`);
          }
          return {
            resourceCode: r.code,
            zoneCode: null,
            priceClassCode: r.price_class_code,
            pools: [],
            fare: await fareFor(r.price_class_code),
          };
        }
        const z = zonePool.get(place.zoneCode);
        if (!z || z.service !== 'PASSENGER') {
          throw invalid(`El viaje no tiene la zona ${place.zoneCode} para pasajeros`);
        }
        const priceClassCode = z.price_class_code ?? this.zonePriceClass(z.kind as ZoneKind);
        return {
          resourceCode: null,
          zoneCode: place.zoneCode,
          priceClassCode,
          pools: [{ poolId: z.id, quantity: 1 }, ...(await weightDemand(place.zoneCode))],
          fare: await fareFor(priceClassCode),
        };
      },
    };
  }

  /**
   * Vender, cambiar y anular cierran a la salida programada de la parada de subida (P12); el mostrador, con el margen
   * de la empresa. La salida real (8.5) cierra para todos.
   */
  assertBeforeDeparture(
    channelKind: string,
    { departureAt, departedAt }: { departureAt: Date; departedAt: Date | null },
    settings: BookingSettings,
    message: string,
  ): void {
    if (this.isClosed(channelKind, { departureAt, departedAt }, settings)) throw conflict(message);
  }

  isClosed(
    channelKind: string,
    { departureAt, departedAt }: { departureAt: Date; departedAt: Date | null },
    settings: BookingSettings,
  ): boolean {
    const graceMs = channelKind === 'COUNTER' ? settings.counterGraceMinutes * 60_000 : 0;
    return departedAt !== null || this.ctx.now().getTime() >= departureAt.getTime() + graceMs;
  }

  zonePriceClass(kind: ZoneKind): string {
    return ZONE_RULES[kind].priceClass;
  }

  /** Lo mismo, para pasajeros ya reservados (por su viaje y su parada de subida). */
  async assertItemsBeforeDeparture(
    tx: Tx,
    channelKind: string,
    items: { tripId: string; originSeq: number }[],
    message: (stopName: string) => string,
  ): Promise<void> {
    const settings = await this.settings(tx);
    await this.shareTrips(tx, [...new Set(items.map((i) => i.tripId))]);
    const origins = new Map(items.map((i) => [`${i.tripId}|${i.originSeq}`, i]));
    for (const { tripId, originSeq } of origins.values()) {
      const stop = await tx.tripStop.findFirstOrThrow({
        where: { tripId, seq: originSeq },
        select: {
          plannedDepartureAt: true,
          actualDepartureAt: true,
          location: { select: { name: true } },
          trip: { select: { plannedDepartureAt: true } },
        },
      });
      this.assertBeforeDeparture(
        channelKind,
        {
          departureAt: stop.plannedDepartureAt ?? stop.trip.plannedDepartureAt,
          departedAt: stop.actualDepartureAt,
        },
        settings,
        message(stop.location.name),
      );
    }
  }

  /** Los viajes en modo compartido: la salida real de una parada (8.5) espera a esta operación, o esta la ve. */
  private async shareTrips(tx: Tx, ids: string[]): Promise<void> {
    await tx.$queryRaw`SELECT 1 FROM trips WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR SHARE`;
  }

  localDate(d: Date): string {
    const timeZone = this.cls.get('tenant')?.timezone ?? DEFAULT_TIMEZONE;
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  }
}

export const saleClosed = (stopName: string): string =>
  `La venta desde ${stopName} cerró: ya pasó su hora de salida`;
