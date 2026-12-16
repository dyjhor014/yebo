import { Injectable } from '@nestjs/common';
import { parseSaleCode, type BookingsResponse, type DeskSearchRequest } from '@yebo/contracts';
import type {
  DeskBoard,
  DeskBoardQuery,
  DeskCareConsent,
  DeskChannelsResponse,
  DeskCustomerRequest,
  DeskCustomerResponse,
  DeskTrip,
  DeskZone,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { CustomersService } from '../customers/customers.service';
import { InventoryService } from '../inventory/inventory.service';
import { instantToLocal, localToInstant } from '../trips/local-time';
import { BookingPlanner } from './booking-planner.service';
import { BookingsService } from './bookings.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Viaje no encontrado', 404);
const CARE_PURPOSE = 'TRAVEL_HEALTH_CARE';
const DEFAULT_TIMEZONE = 'America/Lima';

/**
 * Mostrador (Fase 8.6a): lecturas para quien vende (`bookings.manage`). Las mismas reglas que la venta, que sigue
 * comprobándolo todo: canal permitido, cierre a la hora de salida, lugares libres en todo el tramo y tarifa vigente.
 */
@Injectable()
export class BookingDeskService {
  constructor(
    private readonly db: TenantDbService,
    private readonly cls: ClsService<RequestContextStore>,
    private readonly bookings: BookingsService,
    private readonly planner: BookingPlanner,
    private readonly inventory: InventoryService,
    private readonly customers: CustomersService,
  ) {}

  /** Los canales del panel (mostrador y agencias) en los que la venta aceptaría a esta persona. */
  async channels(): Promise<DeskChannelsResponse> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.salesChannel.findMany({
        where: { isActive: true, kind: { in: ['COUNTER', 'EXTERNAL_AGENCY'] } },
        orderBy: [{ kind: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, kind: true },
      });
      const channels: DeskChannelsResponse['channels'] = [];
      for (const row of rows) {
        try {
          await this.bookings.loadChannel(tx, row.id);
          channels.push(row);
        } catch (e) {
          if (!(e instanceof AppError)) throw e;
        }
      }
      return { channels };
    });
  }

  /** Viajes con una parada de subida que sale ese día (en el calendario de la empresa), por hora. */
  async trips(channelId: string, date: string): Promise<DeskTrip[]> {
    const tz = this.tz();
    const from = localToInstant(`${date}T00:00`, tz);
    const to = new Date(localToInstant(`${date}T23:59`, tz).getTime() + 60_000);
    return this.db.transaction(async (tx) => {
      const channel = await this.bookings.loadChannel(tx, channelId);
      const settings = await this.planner.settings(tx);
      const rows = await tx.trip.findMany({
        where: {
          status: { in: ['OPEN_FOR_SALE', 'DEPARTED'] },
          stops: { some: { allowsBoarding: true, plannedDepartureAt: { gte: from, lt: to } } },
        },
        orderBy: [{ plannedDepartureAt: 'asc' }, { code: 'asc' }],
        select: {
          id: true,
          code: true,
          status: true,
          plannedDepartureAt: true,
          route: { select: { name: true, modality: true } },
          vehicle: { select: { code: true, name: true } },
          stops: { orderBy: { seq: 'asc' }, include: { location: { select: { name: true } } } },
        },
      });
      const local = (d: Date | null) => (d === null ? null : instantToLocal(d, tz));
      return rows.map((t) => ({
        id: t.id,
        code: t.code,
        status: t.status,
        routeName: t.route.name,
        modality: t.route.modality,
        vehicle: t.vehicle,
        stops: t.stops.map((s) => ({
          seq: s.seq,
          name: s.location.name,
          allowsBoarding: s.allowsBoarding,
          allowsAlighting: s.allowsAlighting,
          arrivalLocal: local(s.plannedArrivalAt),
          departureLocal: local(s.plannedDepartureAt),
          closed: this.planner.isClosed(
            channel.kind,
            {
              departureAt: s.plannedDepartureAt ?? t.plannedDepartureAt,
              departedAt: s.actualDepartureAt,
            },
            settings,
          ),
        })),
      }));
    });
  }

  /** Lugares y cupos de pasajeros del viaje en un tramo: libres en todo el tramo y con su precio. */
  async board(tripId: string, q: DeskBoardQuery): Promise<DeskBoard> {
    if (!UUID.safeParse(tripId).success) throw NOT_FOUND();
    const availability = await this.inventory.availability(tripId);
    return this.db.transaction(async (tx) => {
      await this.bookings.loadChannel(tx, q.channelId);
      const plan = await this.planner.trip(tx, { tripId, fromSeq: q.fromSeq, toSeq: q.toSeq }, []);
      const { zones, resources } = await this.layout(tx, tripId);
      const range = <T>(values: T[]) => values.slice(q.fromSeq, q.toSeq);
      const freeOf = new Map(availability.resources.map((r) => [r.code, range(r.free).every(Boolean)]));
      const pool = (zoneCode: string | null, dimension = 'PERSONS') =>
        availability.pools.find(
          (p) =>
            p.dimension === dimension &&
            p.zoneCode === zoneCode &&
            (p.scope === 'ZONE') === (zoneCode !== null),
        );
      const { passengerWeightKg } = await this.planner.settings(tx);
      // Tolva compartida (10.4): caben las personas que admiten a la vez su cupo y los kilos que deja la carga. Sin el
      // peso por persona de la empresa no se vende. En gramos: sin restos de coma flotante.
      const grams = (kg: number) => Math.round(kg * 1000);
      const freePersons = (zone: { code: string; kind: string }, persons: number[]): number => {
        const limits = [Math.floor(Math.min(...range(persons)))];
        if (zone.kind === 'TRUCK_BED') {
          const kg = pool(zone.code, 'WEIGHT_KG');
          limits.push(
            kg && passengerWeightKg !== null
              ? Math.floor(grams(Math.min(...range(kg.free))) / grams(Number(passengerWeightKg)))
              : 0,
          );
        }
        return Math.max(0, Math.min(...limits));
      };
      /** Lo que queda en la tolva y en qué se fueron sus kilos, en el tramo con más peso (10.5b). */
      const bedOf = async (zone: { code: string; kind: string }): Promise<DeskZone['bed']> => {
        const people = pool(zone.code);
        const kg = pool(zone.code, 'WEIGHT_KG');
        if (zone.kind !== 'TRUCK_BED' || !people || !kg) return null;
        let seq = q.fromSeq;
        for (let i = q.fromSeq; i < q.toSeq; i++) if ((kg.used[i] ?? 0) > (kg.used[seq] ?? 0)) seq = i;
        const use = await this.inventory.poolUse(kg.id, seq);
        const sum = (a = 0, b = 0) => (grams(a) + grams(b)) / 1000;
        return {
          persons: { capacity: people.capacity, free: Math.max(0, Math.min(...range(people.free))) },
          weight: { capacity: kg.capacity, free: Math.max(0, grams(Math.min(...range(kg.free))) / 1000) },
          passengerKg: passengerWeightKg === null ? null : Number(passengerWeightKg),
          usedKg: {
            passengers: sum(use.BOOKING_ITEM),
            cargo: sum(use.CARGO_ASSIGNMENT, use.TRANSFER),
            blocked: sum(use.BLOCK),
          },
        };
      };
      const priceOf = async (priceClass: string) =>
        (await plan.fareOf(priceClass))?.amount.toFixed(2) ?? null;
      const out: DeskZone[] = [];
      for (const zone of zones) {
        const p = pool(zone.code);
        const places: DeskZone['places'] = [];
        for (const r of resources.filter((x) => x.zoneCode === zone.code)) {
          places.push({
            code: r.code,
            kind: r.kind,
            parentCode: r.parent?.code ?? null,
            asUnit: r.sellableAsUnit,
            priceClassCode: r.priceClassCode,
            price: await priceOf(r.priceClassCode),
            free: freeOf.get(r.code) ?? false,
            x: r.element.x,
            y: r.element.y,
            w: r.element.w,
            h: r.element.h,
          });
        }
        const priceClassCode = zone.priceClassCode ?? zone.defaultPriceClass;
        if (places.length === 0 && !p) continue;
        out.push({
          code: zone.code,
          name: zone.name,
          deck: zone.deck,
          places,
          pooled: p
            ? {
                free: freePersons(zone, p.free),
                priceClassCode,
                price: await priceOf(priceClassCode),
              }
            : null,
          bed: await bedOf(zone),
        });
      }
      const unit = pool(null);
      return {
        tripId,
        fromSeq: q.fromSeq,
        toSeq: q.toSeq,
        travelDate: plan.travelDate,
        personsFree: unit ? Math.max(0, Math.floor(Math.min(...range(unit.free)))) : null,
        zones: out,
      };
    });
  }

  /** Lo que se propone al escribir un documento ya registrado. Sin teléfonos ni correo. */
  async customer(input: DeskCustomerRequest): Promise<DeskCustomerResponse> {
    const [found] = await this.customers.search(input);
    return {
      customer: found
        ? {
            givenNames: found.givenNames,
            lastNames: found.lastNames,
            nationality: found.nationality,
            sex: found.sex,
            birthDate: found.birthDate,
          }
        : null,
    };
  }

  /** Reservas por el código del boleto o de la reserva, o por el documento de un pasajero o infante (8.6b; P25). */
  async search(input: DeskSearchRequest): Promise<BookingsResponse> {
    if ('code' in input) {
      const parsed = parseSaleCode(input.code);
      if (!parsed) {
        throw new AppError(
          'VALIDATION_FAILED',
          'Escribe el código del boleto (YB-XXXXX-XXXXX) o el de la reserva (8 letras y números)',
          400,
        );
      }
      return { bookings: await this.bookings.find(parsed) };
    }
    const [customer] = await this.customers.search(input);
    return { bookings: customer ? await this.bookings.find({ kind: 'CUSTOMER', id: customer.id }) : [] };
  }

  async careConsent(): Promise<DeskCareConsent> {
    const purpose = (await this.customers.purposes()).find((p) => p.code === CARE_PURPOSE);
    if (!purpose) throw new AppError('NOT_FOUND', 'Finalidad no encontrada', 404);
    return {
      name: purpose.name,
      consentText: purpose.consentText,
      consentTextVersion: purpose.consentTextVersion,
    };
  }

  // ---------------------------------------------------------------------------------------------------------------

  /** Zonas de pasajeros del plano del viaje y sus lugares vendibles, con su posición. */
  private async layout(tx: Tx, tripId: string) {
    const trip = await tx.trip.findFirst({ where: { id: tripId }, select: { layoutVersionId: true } });
    if (!trip?.layoutVersionId) throw NOT_FOUND();
    const zones = await tx.layoutZone.findMany({
      where: { layoutVersionId: trip.layoutVersionId, service: 'PASSENGER' },
      orderBy: [{ deck: 'asc' }, { code: 'asc' }],
      select: { code: true, name: true, deck: true, kind: true, priceClassCode: true },
    });
    const resources = await tx.tripResource.findMany({
      where: { tripId, OR: [{ isSellable: true }, { sellableAsUnit: true }] },
      orderBy: { code: 'asc' },
      select: {
        code: true,
        kind: true,
        zoneCode: true,
        priceClassCode: true,
        sellableAsUnit: true,
        parent: { select: { code: true } },
        element: { select: { x: true, y: true, w: true, h: true } },
      },
    });
    return {
      zones: zones.map((z) => ({ ...z, defaultPriceClass: this.planner.zonePriceClass(z.kind) })),
      resources,
    };
  }

  private tz(): string {
    return this.cls.get('tenant')?.timezone ?? DEFAULT_TIMEZONE;
  }
}
