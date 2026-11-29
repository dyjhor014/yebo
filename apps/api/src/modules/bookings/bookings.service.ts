import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  ADULT_AGE,
  INFANT_MAX_AGE,
  PASSENGER_FIELD_NAME,
  ZONE_RULES,
  ageOn,
  maskTail,
  type Booking,
  type BookingItem,
  type BookingPassengerInput,
  type BookingSettings,
  type ConfirmBookingRequest,
  type CreateBookingRequest,
  type SaleView,
  type TicketSummary,
  type PassengerOptionalField,
  type ZoneKind,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { EffectiveModulesService } from '../access/effective-modules.service';
import { PermissionService } from '../access/permission.service';
import { CustomersService } from '../customers/customers.service';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryService, type HolderDemand } from '../inventory/inventory.service';
import { SalesService } from '../sales/sales.service';
import { TicketsService } from '../tickets/tickets.service';
import { BookingExpiryService } from './booking-expiry.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Reserva no encontrada', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const DEFAULT_TIMEZONE = 'America/Lima';
/** Alfabeto del código de la reserva: sin 0, O, 1 ni I (se confunden al dictarlo). */
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const IDEMPOTENCY_SCOPE = 'bookings.create';
const CONFIRM_SCOPE = 'bookings.confirm';
const CARE_PURPOSE = 'TRAVEL_HEALTH_CARE';

const BOOKING_INCLUDE = {
  channel: { select: { id: true, code: true, name: true, kind: true } },
  items: {
    orderBy: { createdAt: 'asc' },
    include: {
      infant: true,
      trip: { select: { id: true, code: true } },
      saleLines: { where: { status: 'ACTIVE' }, select: { discount: true } },
    },
  },
} as const satisfies Prisma.BookingInclude;
type BookingRow = Prisma.BookingGetPayload<{ include: typeof BOOKING_INCLUDE }>;
type Decorated = BookingRow & { saleView: SaleView | null; tickets: Map<string, TicketSummary> };

export type CreateBookingResult = { booking: Booking; replayed: boolean };

/** Lo que se sabe de cada pasajero tras validar, antes de escribir. */
type Planned = {
  id: string;
  input: BookingPassengerInput;
  age: number;
  infantAge: number | null;
  resourceCode: string | null;
  zoneCode: string | null;
  priceClassCode: string;
  fare: { id: string; amount: Prisma.Decimal };
  demand: HolderDemand;
};

/**
 * Reservas y retenciones (Fase 8.2; main-flows F2; capacity-and-inventory §5; F8-Q2 a F8-Q5 y F8-Q11 a F8-Q13). Capa
 * L3: usa el motor de inventario (7.4) y los clientes (8.1). Todo con `yebo_app` y el tenant del contexto (RLS).
 * - Crear: en UNA transacción, la clave de idempotencia, los clientes, la reserva, sus pasajeros y la ocupación de
 *   todos sus lugares (`BOOKING_ITEM`, retenida hasta el vencimiento). Si algo falla, no queda nada.
 * - El precio es el de la tarifa vigente del par y la clase en la fecha del viaje (salida de la parada de origen,
 *   calendario de la empresa), copiado: cambiar la tarifa después no cambia la reserva.
 * - Vencer: el job (cada minuto) y cada venta del viaje pasan a EXPIRED las retenciones vencidas y liberan su
 *   inventario en la misma transacción.
 * - Confirmar (8.3; F8-Q1): en UNA transacción con su clave de idempotencia, la venta con el pago completo (L2), la
 *   reserva y sus pasajeros CONFIRMED, sus lugares confirmados en el motor y un boleto por pasajero (F8-Q6).
 */
@Injectable()
export class BookingsService {
  constructor(
    private readonly db: TenantDbService,
    private readonly cls: ClsService<RequestContextStore>,
    private readonly ctx: FleetContext,
    private readonly inventory: InventoryService,
    private readonly customers: CustomersService,
    private readonly crypto: FieldEncryption,
    private readonly modules: EffectiveModulesService,
    private readonly expiry: BookingExpiryService,
    private readonly sales: SalesService,
    private readonly tickets: TicketsService,
    private readonly permissions: PermissionService,
  ) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Ajustes de la venta
  // ---------------------------------------------------------------------------------------------------------------

  async settings(): Promise<BookingSettings> {
    return this.db.transaction((tx) => this.loadSettings(tx));
  }

  async updateSettings(input: BookingSettings): Promise<BookingSettings> {
    return this.db.transaction(async (tx) => {
      await tx.tenantSetting.update({
        where: { tenantId: this.ctx.tenantId() },
        data: {
          bookingHoldMinutes: input.holdMinutes,
          passengerRequiredFields: input.requiredPassengerFields,
          infantFareAmount: new Prisma.Decimal(input.infantFareAmount),
          counterGraceMinutes: input.counterGraceMinutes,
        },
        select: { tenantId: true },
      });
      return this.loadSettings(tx);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Reservas
  // ---------------------------------------------------------------------------------------------------------------

  async list(tripId: string): Promise<Booking[]> {
    if (!UUID.safeParse(tripId).success) throw new AppError('NOT_FOUND', 'Recurso no encontrado', 404);
    const { rows, names } = await this.db.transaction(async (tx) => {
      const trip = await tx.trip.findFirst({ where: { id: tripId }, select: { id: true } });
      if (!trip) throw new AppError('NOT_FOUND', 'Recurso no encontrado', 404);
      const rows = await tx.booking.findMany({
        where: { items: { some: { tripId } } },
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: BOOKING_INCLUDE,
      });
      return { rows: await this.decorate(tx, rows), names: await this.stopNames(tx, [tripId]) };
    });
    return rows.map((r) => this.toBooking(r, names));
  }

  async get(id: string): Promise<Booking> {
    return this.db.transaction((tx) => this.view(tx, id));
  }

  /**
   * Retiene los lugares de los pasajeros. `key` es la `Idempotency-Key`: con la misma clave y los mismos datos devuelve
   * la reserva ya creada (`replayed`); con otros datos, 422.
   */
  async create(key: string, input: CreateBookingRequest): Promise<CreateBookingResult> {
    const hash = createHash('sha256').update(stableJson(input)).digest();
    const prior = await this.db.transaction((tx) => this.findKey(tx, key));
    if (prior) return this.replay(prior, hash);

    // Antes, en sus propias transacciones: cerrar las retenciones vencidas de este viaje y liberar las demás
    // ocupaciones vencidas (bloqueos) que estorban, como en el motor (ejemplo C).
    await this.expiry.expireDue(input.tripId);
    const personPools = await this.db.transaction((tx) =>
      tx.tripCapacityPool.findMany({
        where: { tripId: input.tripId, dimension: 'PERSONS' },
        select: { id: true },
      }),
    );
    await this.inventory.releaseExpired({
      tripId: input.tripId,
      resourceCodes: input.passengers.flatMap((p) =>
        'resourceCode' in p.place ? [p.place.resourceCode] : [],
      ),
      pools: personPools.map((p) => ({ poolId: p.id, quantity: 1 })),
    });

    const bookingId = randomUUID();
    try {
      const outcome = await this.db.transaction(async (tx) => {
        // La clave primero: un reintento simultáneo espera aquí a que esta transacción termine.
        const claimed = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO idempotency_keys (id, tenant_id, scope, key, request_hash, resource_id)
          VALUES (gen_random_uuid(), ${this.ctx.tenantId()}::uuid, ${IDEMPOTENCY_SCOPE}, ${key}, ${hash},
                  ${bookingId}::uuid)
          ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING id::text`;
        if (claimed.length === 0) return { prior: await this.findKey(tx, key) };
        await this.write(tx, bookingId, input);
        return { prior: null };
      });
      if (outcome.prior) return this.replay(outcome.prior, hash);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('No se pudo generar el código de la reserva: vuelve a intentarlo');
      }
      throw e;
    }
    return { booking: await this.get(bookingId), replayed: false };
  }

  /** Anula una retención antes del pago: libera sus lugares. Una confirmada se anula en la 8.4. */
  async cancel(id: string, reason: string): Promise<Booking> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ status: string; expired: boolean }[]>`
        SELECT status::text AS status, (status = 'HOLD' AND hold_expires_at <= ${this.ctx.now()}) AS expired
          FROM bookings WHERE id = ${id}::uuid FOR UPDATE`;
      if (!row) throw NOT_FOUND();
      if (row.status !== 'HOLD' || row.expired) {
        throw conflict(
          row.status === 'HOLD' || row.status === 'EXPIRED'
            ? 'La retención ya venció: sus lugares quedaron libres'
            : row.status === 'CANCELLED'
              ? 'La reserva ya está anulada'
              : 'Solo se anula aquí una retención sin pagar',
        );
      }
      const actor = this.ctx.actor();
      await tx.booking.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          cancelledAt: this.ctx.now(),
          cancelledByKind: actor.kind,
          cancelledById: actor.id,
          cancelReason: reason,
        },
        select: { id: true },
      });
      const items = await tx.bookingItem.findMany({ where: { bookingId: id }, select: { id: true } });
      await tx.bookingItem.updateMany({
        where: { bookingId: id, status: 'HELD' },
        data: { status: 'CANCELLED' },
      });
      await this.inventory.releaseIn(
        tx,
        items.map((i) => i.id),
        false,
      );
      return this.view(tx, id);
    });
  }

  /**
   * Confirma una retención vigente con el pago completo y emite sus boletos (8.3). `key` es la `Idempotency-Key`: con la
   * misma clave y los mismos datos devuelve la reserva ya confirmada (`replayed`); con otros, 422. Una reserva ya
   * confirmada con otra clave: 409 (no hay doble cobro ni doble emisión).
   */
  async confirm(id: string, key: string, input: ConfirmBookingRequest): Promise<CreateBookingResult> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const hash = createHash('sha256')
      .update(stableJson({ bookingId: id, ...input }))
      .digest();
    const prior = await this.db.transaction((tx) => this.findKey(tx, key, CONFIRM_SCOPE));
    if (prior) return this.replay(prior, hash);
    if (input.discounts.length > 0 && !(await this.permissions.current()).has('sales.discount')) {
      throw new AppError('FORBIDDEN', 'No tienes permiso para aplicar descuentos (sales.discount)', 403);
    }
    try {
      const outcome = await this.db.transaction(async (tx) => {
        const claimed = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO idempotency_keys (id, tenant_id, scope, key, request_hash, resource_id)
          VALUES (gen_random_uuid(), ${this.ctx.tenantId()}::uuid, ${CONFIRM_SCOPE}, ${key}, ${hash}, ${id}::uuid)
          ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING id::text`;
        if (claimed.length === 0) return { prior: await this.findKey(tx, key, CONFIRM_SCOPE) };
        await this.confirmIn(tx, id, input);
        return { prior: null };
      });
      if (outcome.prior) return this.replay(outcome.prior, hash);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict(
          'No se pudo registrar la venta (código repetido o pago ya registrado): vuelve a intentarlo',
        );
      }
      throw e;
    }
    return { booking: await this.get(id), replayed: false };
  }

  // ---------------------------------------------------------------------------------------------------------------

  /** Venta, confirmación, inventario y boletos de la reserva (en la transacción de `confirm`). */
  private async confirmIn(tx: Tx, id: string, input: ConfirmBookingRequest): Promise<void> {
    // La reserva primero (el mismo orden que el vencimiento y la anulación): dos confirmaciones se serializan aquí.
    const [row] = await tx.$queryRaw<{ status: string; expired: boolean; channel_id: string }[]>`
      SELECT status::text AS status, (status = 'HOLD' AND hold_expires_at <= ${this.ctx.now()}) AS expired,
             channel_id::text
        FROM bookings WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row) throw NOT_FOUND();
    if (row.status !== 'HOLD' || row.expired) {
      throw conflict(
        row.status === 'CONFIRMED'
          ? 'La reserva ya está confirmada'
          : row.status === 'CANCELLED'
            ? 'La reserva está anulada'
            : 'La retención ya venció: sus lugares quedaron libres',
      );
    }
    const channel = await tx.salesChannel.findFirst({
      where: { id: row.channel_id },
      select: { id: true, kind: true },
    });
    if (!channel) throw new Error('La reserva no tiene canal');
    for (const p of input.payments) {
      if (channel.kind === 'ONLINE' && p.method === 'CASH') {
        throw invalid('En la venta en línea no se cobra en efectivo');
      }
      if (channel.kind !== 'ONLINE' && p.method === 'GATEWAY') {
        throw invalid('La pasarela de pago es solo de la venta en línea');
      }
      if (p.method === 'GATEWAY') {
        const taken = await tx.payment.findFirst({
          where: { method: 'GATEWAY', provider: p.provider, reference: p.reference },
          select: { id: true },
        });
        if (taken) throw conflict(`El pago ${p.reference} de ${p.provider} ya está registrado`);
      }
    }
    if (input.discounts.length > 0 && channel.kind !== 'COUNTER') {
      throw invalid('El descuento manual es solo de la venta en el mostrador');
    }

    const items = await tx.bookingItem.findMany({
      where: { bookingId: id, status: 'HELD' },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        tripId: true,
        originSeq: true,
        destinationSeq: true,
        givenNames: true,
        lastNames: true,
        resourceCode: true,
        zoneCode: true,
        amount: true,
        trip: { select: { code: true } },
      },
    });
    await this.assertItemsBeforeDeparture(tx, channel.kind, items);
    const discountOf = new Map(input.discounts.map((d) => [d.itemId, d]));
    for (const d of input.discounts) {
      const item = items.find((i) => i.id === d.itemId);
      if (!item) throw invalid('El descuento es de un pasajero que no está en la reserva');
      if (new Prisma.Decimal(d.amount).greaterThan(item.amount)) {
        throw invalid(
          `El descuento de ${item.givenNames} ${item.lastNames} supera su precio (S/ ${item.amount.toFixed(2)})`,
        );
      }
    }
    const saleId = await this.sales.recordIn(tx, {
      channelId: channel.id,
      lines: items.map((i) => {
        const d = discountOf.get(i.id);
        return {
          concept: 'PASSENGER_FARE' as const,
          description: (
            `Pasaje ${i.trip.code} [${i.originSeq}-${i.destinationSeq}] ${i.resourceCode ?? i.zoneCode} · ` +
            `${i.givenNames} ${i.lastNames}`
          )
            .slice(0, 200)
            .trim(),
          unitPrice: i.amount,
          discount: d ? new Prisma.Decimal(d.amount) : new Prisma.Decimal(0),
          discountReason: d?.reason ?? null,
          bookingItemId: i.id,
        };
      }),
      payments: input.payments,
    });
    const actor = this.ctx.actor();
    await tx.booking.update({
      where: { id },
      data: {
        status: 'CONFIRMED',
        saleId,
        confirmedAt: this.ctx.now(),
        confirmedByKind: actor.kind,
        confirmedById: actor.id,
      },
      select: { id: true },
    });
    await tx.bookingItem.updateMany({
      where: { bookingId: id, status: 'HELD' },
      data: { status: 'CONFIRMED' },
    });
    await this.inventory.confirmIn(
      tx,
      items.map((i) => i.id),
    );
    await this.tickets.issueIn(tx, items);
  }

  /** Valida todo y escribe la reserva, sus pasajeros y su ocupación (en la transacción de `create`). */
  private async write(tx: Tx, bookingId: string, input: CreateBookingRequest): Promise<void> {
    const settings = await this.loadSettings(tx);
    const channel = await this.loadChannel(tx, input.channelId);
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
    this.assertBeforeDeparture(channel.kind, departureAt, origin.location.name, settings);
    const travelDate = this.localDate(departureAt);

    // Lugares del viaje: recursos vendibles de pasajeros y zonas por personas (con su clase de precio).
    const codes = input.passengers.flatMap((p) => ('resourceCode' in p.place ? [p.place.resourceCode] : []));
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
        zone_code: string | null;
        kind: string | null;
        service: string | null;
        price_class_code: string | null;
      }[]
    >`
      SELECT p.id::text, p.scope::text AS scope, p.zone_code, z.kind::text AS kind, z.service::text AS service,
             z.price_class_code
        FROM trip_capacity_pools p
        LEFT JOIN layout_zones z ON z.layout_version_id = ${trip.layoutVersionId}::uuid AND z.code = p.zone_code
       WHERE p.trip_id = ${trip.id}::uuid AND p.dimension = 'PERSONS'`;
    const vehiclePool = pools.find((p) => p.scope === 'VEHICLE');
    const zonePool = new Map(
      pools.filter((p) => p.scope === 'ZONE' && p.zone_code).map((p) => [p.zone_code as string, p]),
    );

    // Precio de cada clase pedida: la tarifa vigente del par en la fecha del viaje.
    const fares = new Map<string, { id: string; amount: Prisma.Decimal }>();
    const fareFor = async (priceClassCode: string) => {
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
      if (!fare) {
        throw conflict(
          `No hay tarifa ${priceClassCode} de ${origin.location.name} a ${destination.location.name} el ` +
            travelDate.split('-').reverse().join('/'),
        );
      }
      fares.set(priceClassCode, fare);
      return fare;
    };

    const planned: Planned[] = [];
    for (const p of input.passengers) {
      const who = `${p.person.givenNames} ${p.person.lastNames}`;
      this.requireFields(settings.requiredPassengerFields, p.person, who);
      const age = this.age(p.person.birthDate, p.age, travelDate, who);
      if (age < ADULT_AGE && p.minor === null) {
        throw invalid(`${who} es menor de edad: indica con quién viaja`);
      }
      if (age >= ADULT_AGE && p.minor !== null) throw invalid(`${who} es mayor de edad`);
      let infantAge: number | null = null;
      if (p.infant) {
        const infantName = `${p.infant.person.givenNames} ${p.infant.person.lastNames}`;
        if (age < ADULT_AGE) throw invalid(`Un infante en brazos viaja con un adulto, no con ${who}`);
        this.requireFields(
          settings.requiredPassengerFields.filter((f) => f === 'birthDate'),
          p.infant.person,
          infantName,
        );
        infantAge = this.age(p.infant.person.birthDate, p.infant.age, travelDate, infantName);
        if (infantAge >= INFANT_MAX_AGE) {
          throw invalid(`${infantName} tiene ${infantAge} años: desde los 5 viaja en su propio lugar`);
        }
      }
      let resourceCode: string | null = null;
      let zoneCode: string | null = null;
      let priceClassCode: string;
      const demand: HolderDemand = { holderId: randomUUID(), pools: [] };
      if ('resourceCode' in p.place) {
        const r = resourceByCode.get(p.place.resourceCode);
        if (!r) throw invalid(`El viaje no tiene ${p.place.resourceCode}`);
        if (!r.sellable || r.service !== 'PASSENGER') {
          throw invalid(`${p.place.resourceCode} no se vende a pasajeros`);
        }
        resourceCode = r.code;
        priceClassCode = r.price_class_code;
        demand.resourceCodes = [r.code];
      } else {
        const z = zonePool.get(p.place.zoneCode);
        if (!z || z.service !== 'PASSENGER') {
          throw invalid(`El viaje no tiene la zona ${p.place.zoneCode} para pasajeros`);
        }
        zoneCode = p.place.zoneCode;
        priceClassCode = z.price_class_code ?? ZONE_RULES[z.kind as ZoneKind].priceClass;
        demand.pools?.push({ poolId: z.id, quantity: 1 });
      }
      // Ejemplo H: toda persona (también el infante en brazos) cuenta en el aforo de la unidad.
      if (vehiclePool) demand.pools?.push({ poolId: vehiclePool.id, quantity: p.infant ? 2 : 1 });
      planned.push({
        id: demand.holderId,
        input: p,
        age,
        infantAge,
        resourceCode,
        zoneCode,
        priceClassCode,
        fare: await fareFor(priceClassCode),
        demand,
      });
    }

    // Clientes de la empresa (F8-Q4) y, si se declaró gestante, su consentimiento escrito (F8-Q12).
    const consentChannel =
      channel.kind === 'COUNTER' ? 'COUNTER' : channel.kind === 'EXTERNAL_AGENCY' ? 'AGENCY' : 'ONLINE';
    const infantAmount = new Prisma.Decimal(settings.infantFareAmount);
    const now = this.ctx.now();
    const holdExpiresAt = new Date(now.getTime() + settings.holdMinutes * 60_000);
    const total = planned.reduce(
      (sum, p) => sum.plus(p.fare.amount).plus(p.input.infant ? infantAmount : 0),
      new Prisma.Decimal(0),
    );
    const actor = this.ctx.actor();
    await tx.booking.create({
      data: {
        id: bookingId,
        tenantId: this.ctx.tenantId(),
        code: bookingCode(),
        channelId: channel.id,
        status: 'HOLD',
        holdExpiresAt,
        totalAmount: total,
        createdByKind: actor.kind,
        createdById: actor.id,
      },
      select: { id: true },
    });
    for (const p of planned) {
      const customerId = await this.customers.resolveIn(tx, p.input.person);
      const careConsentId = p.input.pregnancy
        ? await this.customers.consentIn(tx, customerId, {
            purposeCode: CARE_PURPOSE,
            textVersion: p.input.pregnancy.consentTextVersion,
            channel: consentChannel,
            writtenAcceptance: p.input.pregnancy.writtenAcceptance,
          })
        : null;
      const doc = this.crypto.encrypt(
        Buffer.from(p.input.person.docNumber, 'utf8'),
        `booking_items.doc_number:${p.id}`,
      );
      const care = p.input.pregnancy
        ? this.crypto.encrypt(
            Buffer.from(
              JSON.stringify({ pregnant: true, medicalCertificate: p.input.pregnancy.medicalCertificate }),
              'utf8',
            ),
            `booking_items.care:${p.id}`,
          ).ciphertext
        : null;
      const minor = p.input.minor;
      const itemInfant = p.input.infant ? infantAmount : new Prisma.Decimal(0);
      await tx.bookingItem.create({
        data: {
          id: p.id,
          tenantId: this.ctx.tenantId(),
          bookingId,
          tripId: trip.id,
          originSeq: input.fromSeq,
          destinationSeq: input.toSeq,
          customerId,
          givenNames: p.input.person.givenNames,
          lastNames: p.input.person.lastNames,
          docType: p.input.person.docType,
          docNumberCiphertext: new Uint8Array(doc.ciphertext),
          keyVersion: doc.keyVersion,
          nationality: p.input.person.nationality,
          sex: p.input.person.sex,
          birthDate: p.input.person.birthDate ? new Date(`${p.input.person.birthDate}T00:00:00Z`) : null,
          age: p.age,
          resourceCode: p.resourceCode,
          zoneCode: p.zoneCode,
          priceClassCode: p.priceClassCode,
          fareId: p.fare.id,
          fareAmount: p.fare.amount,
          infantAmount: itemInfant,
          amount: p.fare.amount.plus(itemInfant),
          companionRelationship: minor?.companionRelationship ?? null,
          companionName: minor?.companionName ?? null,
          authorizationKind: minor?.authorization?.kind ?? null,
          authorizationNumber: minor?.authorization?.number ?? null,
          authorizationIssuer: minor?.authorization?.issuer ?? null,
          authorizationDate: minor?.authorization ? new Date(`${minor.authorization.date}T00:00:00Z`) : null,
          careCiphertext: care ? new Uint8Array(care) : null,
          careConsentId,
        },
        select: { id: true },
      });
      if (p.input.infant && p.infantAge !== null) {
        const infant = p.input.infant;
        const infantId = randomUUID();
        const infantDoc = this.crypto.encrypt(
          Buffer.from(infant.person.docNumber, 'utf8'),
          `booking_item_infants.doc_number:${infantId}`,
        );
        await tx.bookingItemInfant.create({
          data: {
            id: infantId,
            tenantId: this.ctx.tenantId(),
            bookingItemId: p.id,
            customerId: await this.customers.resolveIn(tx, infant.person),
            givenNames: infant.person.givenNames,
            lastNames: infant.person.lastNames,
            docType: infant.person.docType,
            docNumberCiphertext: new Uint8Array(infantDoc.ciphertext),
            keyVersion: infantDoc.keyVersion,
            nationality: infant.person.nationality,
            sex: infant.person.sex,
            birthDate: infant.person.birthDate ? new Date(`${infant.person.birthDate}T00:00:00Z`) : null,
            age: p.infantAge,
            relationship: infant.relationship,
          },
          select: { id: true },
        });
      }
    }
    // Todos los lugares a la vez, retenidos hasta el vencimiento (el motor comprueba el viaje a la venta).
    await this.inventory.allocateBatchIn(tx, {
      tripId: trip.id,
      fromSeq: input.fromSeq,
      toSeq: input.toSeq,
      holderType: 'BOOKING_ITEM',
      holdExpiresAt,
      holders: planned.map((p) => p.demand),
    });
  }

  /**
   * La venta cierra a la salida programada de la parada de subida (P12); el mostrador, con el margen de la empresa.
   */
  private assertBeforeDeparture(
    channelKind: string,
    departureAt: Date,
    stopName: string,
    settings: BookingSettings,
  ): void {
    const graceMs = channelKind === 'COUNTER' ? settings.counterGraceMinutes * 60_000 : 0;
    if (this.ctx.now().getTime() >= departureAt.getTime() + graceMs) {
      throw conflict(`La venta desde ${stopName} cerró: ya pasó su hora de salida`);
    }
  }

  private async assertItemsBeforeDeparture(
    tx: Tx,
    channelKind: string,
    items: { tripId: string; originSeq: number }[],
  ): Promise<void> {
    const settings = await this.loadSettings(tx);
    const origins = new Map(items.map((i) => [`${i.tripId}|${i.originSeq}`, i]));
    for (const { tripId, originSeq } of origins.values()) {
      const stop = await tx.tripStop.findFirstOrThrow({
        where: { tripId, seq: originSeq },
        select: {
          plannedDepartureAt: true,
          location: { select: { name: true } },
          trip: { select: { plannedDepartureAt: true } },
        },
      });
      this.assertBeforeDeparture(
        channelKind,
        stop.plannedDepartureAt ?? stop.trip.plannedDepartureAt,
        stop.location.name,
        settings,
      );
    }
  }

  private requireFields(
    required: PassengerOptionalField[],
    person: BookingPassengerInput['person'],
    who: string,
  ): void {
    const missing = required.find((f) => person[f] === null);
    if (missing) throw invalid(`Falta ${PASSENGER_FIELD_NAME[missing]} de ${who}`);
  }

  /** Edad a la fecha del viaje: por la fecha de nacimiento si se da (y debe coincidir con la declarada) o la declarada. */
  private age(birthDate: string | null, declared: number | null, travelDate: string, who: string): number {
    if (birthDate === null) return declared as number;
    const age = ageOn(birthDate, travelDate);
    if (age < 0) throw invalid(`La fecha de nacimiento de ${who} es posterior al viaje`);
    if (declared !== null && declared !== age) {
      throw invalid(`La edad de ${who} no coincide con su fecha de nacimiento (${age} años al viajar)`);
    }
    return age;
  }

  /**
   * El canal de la venta (F8-Q2): activo; un mostrador, solo si la persona trabaja en su sucursal (F6-Q4); una agencia,
   * con el módulo AGENCIES y la agencia sin archivar.
   */
  private async loadChannel(tx: Tx, channelId: string) {
    const channel = await tx.salesChannel.findFirst({
      where: { id: channelId },
      select: {
        id: true,
        kind: true,
        isActive: true,
        branchId: true,
        agency: { select: { archivedAt: true } },
      },
    });
    if (!channel) throw invalid('Ese canal de venta no es de la empresa');
    if (!channel.isActive) throw conflict('Ese canal de venta está inactivo');
    if (channel.kind === 'EXTERNAL_AGENCY') {
      if (!(await this.modules.current()).has('AGENCIES')) {
        throw new AppError('MODULE_NOT_ENABLED', 'La empresa no tiene habilitado el módulo de agencias', 403);
      }
      if (!channel.agency || channel.agency.archivedAt)
        throw conflict('La agencia de ese canal está archivada');
    }
    const principal = this.cls.get('principal');
    if (channel.kind === 'COUNTER' && channel.branchId && principal) {
      const scopes = await tx.membershipBranchScope.findMany({
        where: { membershipId: principal.membershipId },
        select: { branchId: true },
      });
      if (scopes.length > 0 && !scopes.some((s) => s.branchId === channel.branchId)) {
        throw new AppError('FORBIDDEN', 'No vendes en la sucursal de ese mostrador', 403);
      }
    }
    return channel;
  }

  private async loadSettings(tx: Tx): Promise<BookingSettings> {
    const row = await tx.tenantSetting.findUnique({
      where: { tenantId: this.ctx.tenantId() },
      select: {
        bookingHoldMinutes: true,
        passengerRequiredFields: true,
        infantFareAmount: true,
        counterGraceMinutes: true,
      },
    });
    if (!row) throw new Error('La empresa no tiene ajustes');
    return {
      holdMinutes: row.bookingHoldMinutes,
      requiredPassengerFields: row.passengerRequiredFields as PassengerOptionalField[],
      infantFareAmount: row.infantFareAmount.toFixed(2),
      counterGraceMinutes: row.counterGraceMinutes,
    };
  }

  private async findKey(tx: Tx, key: string, scope = IDEMPOTENCY_SCOPE) {
    return tx.idempotencyKey.findUnique({
      where: { tenantId_scope_key: { tenantId: this.ctx.tenantId(), scope, key } },
      select: { requestHash: true, resourceId: true },
    });
  }

  private async replay(
    prior: { requestHash: Uint8Array; resourceId: string },
    hash: Buffer,
  ): Promise<CreateBookingResult> {
    if (!Buffer.from(prior.requestHash).equals(hash)) {
      throw new AppError(
        'IDEMPOTENCY_KEY_REUSED',
        'Esa Idempotency-Key ya se usó con otros datos: usa una clave nueva para otra operación',
        422,
      );
    }
    return { booking: await this.get(prior.resourceId), replayed: true };
  }

  private async view(tx: Tx, id: string): Promise<Booking> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const row = await tx.booking.findUnique({ where: { id }, include: BOOKING_INCLUDE });
    if (!row) throw NOT_FOUND();
    const names = await this.stopNames(tx, [...new Set(row.items.map((i) => i.tripId))]);
    const [decorated] = await this.decorate(tx, [row]);
    return this.toBooking(decorated as Decorated, names);
  }

  /** La venta y el boleto vigente de cada pasajero (8.3). */
  private async decorate(tx: Tx, rows: BookingRow[]): Promise<Decorated[]> {
    const sales = await this.sales.viewsIn(
      tx,
      rows.flatMap((r) => (r.saleId ? [r.saleId] : [])),
    );
    const tickets = await this.tickets.summariesIn(
      tx,
      rows.flatMap((r) => r.items.map((i) => i.id)),
    );
    return rows.map((r) => ({ ...r, saleView: r.saleId ? (sales.get(r.saleId) ?? null) : null, tickets }));
  }

  /** Nombre de cada parada y fecha local de salida, por viaje y orden. */
  private async stopNames(tx: Tx, tripIds: string[]) {
    const stops = await tx.tripStop.findMany({
      where: { tripId: { in: tripIds } },
      select: {
        tripId: true,
        seq: true,
        plannedDepartureAt: true,
        location: { select: { name: true } },
        trip: { select: { plannedDepartureAt: true } },
      },
    });
    return new Map(
      stops.map((s) => [
        `${s.tripId}|${s.seq}`,
        { name: s.location.name, date: this.localDate(s.plannedDepartureAt ?? s.trip.plannedDepartureAt) },
      ]),
    );
  }

  private toBooking(r: Decorated, names: Map<string, { name: string; date: string }>): Booking {
    const first = r.items[0];
    const expired = r.status === 'HOLD' && r.holdExpiresAt !== null && r.holdExpiresAt <= this.ctx.now();
    const at = (seq: number) => names.get(`${first?.tripId}|${seq}`);
    return {
      id: r.id,
      code: r.code,
      status: expired ? 'EXPIRED' : r.status,
      holdExpiresAt: r.holdExpiresAt?.toISOString() ?? null,
      channel: r.channel,
      trip: { id: first?.trip.id ?? '', code: first?.trip.code ?? '' },
      fromSeq: first?.originSeq ?? 0,
      toSeq: first?.destinationSeq ?? 0,
      origin: at(first?.originSeq ?? 0)?.name ?? '',
      destination: at(first?.destinationSeq ?? 0)?.name ?? '',
      travelDate: at(first?.originSeq ?? 0)?.date ?? '',
      currency: 'PEN',
      total: r.totalAmount.toFixed(2),
      items: r.items.map((i) => this.toItem(i, expired, r.tickets.get(i.id) ?? null)),
      createdAt: r.createdAt.toISOString(),
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
      cancelReason: r.cancelReason,
      confirmedAt: r.confirmedAt?.toISOString() ?? null,
      sale: r.saleView,
    };
  }

  private toItem(
    i: BookingRow['items'][number],
    expired: boolean,
    ticket: TicketSummary | null,
  ): BookingItem {
    const doc = (bytes: Uint8Array, keyVersion: number, aad: string) =>
      maskTail(this.crypto.decrypt({ ciphertext: Buffer.from(bytes), keyVersion }, aad).toString('utf8'));
    return {
      id: i.id,
      status: expired && i.status === 'HELD' ? 'EXPIRED' : i.status,
      passenger: {
        customerId: i.customerId,
        givenNames: i.givenNames,
        lastNames: i.lastNames,
        docType: i.docType,
        docNumberMasked: doc(i.docNumberCiphertext, i.keyVersion, `booking_items.doc_number:${i.id}`),
        nationality: i.nationality,
        sex: i.sex,
        age: i.age,
      },
      resourceCode: i.resourceCode,
      zoneCode: i.zoneCode,
      priceClassCode: i.priceClassCode,
      fareId: i.fareId,
      fareAmount: i.fareAmount.toFixed(2),
      infantAmount: i.infantAmount.toFixed(2),
      amount: i.amount.toFixed(2),
      minor: i.companionRelationship
        ? {
            companionRelationship: i.companionRelationship,
            companionName: i.companionName,
            authorization:
              i.authorizationKind && i.authorizationNumber && i.authorizationIssuer && i.authorizationDate
                ? {
                    kind: i.authorizationKind,
                    number: i.authorizationNumber,
                    issuer: i.authorizationIssuer,
                    date: i.authorizationDate.toISOString().slice(0, 10),
                  }
                : null,
          }
        : null,
      infant: i.infant
        ? {
            customerId: i.infant.customerId,
            givenNames: i.infant.givenNames,
            lastNames: i.infant.lastNames,
            docType: i.infant.docType,
            docNumberMasked: doc(
              i.infant.docNumberCiphertext,
              i.infant.keyVersion,
              `booking_item_infants.doc_number:${i.infant.id}`,
            ),
            nationality: i.infant.nationality,
            sex: i.infant.sex,
            age: i.infant.age,
            relationship: i.infant.relationship,
          }
        : null,
      discount: (i.saleLines[0]?.discount ?? new Prisma.Decimal(0)).toFixed(2),
      ticket,
    };
  }

  /** Fecha `AAAA-MM-DD` de un instante en el calendario de la empresa. */
  private localDate(d: Date): string {
    const timeZone = this.cls.get('tenant')?.timezone ?? DEFAULT_TIMEZONE;
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  }
}

function bookingCode(): string {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

/** JSON con las claves ordenadas: la misma petición da siempre el mismo hash. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
