import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ADULT_AGE, INFANT_MAX_AGE, ageOn, type Booking, type ExchangeBookingRequest } from '@yebo/contracts';
import { z } from 'zod';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { AppError } from '../../common/errors/app-error';
import { stableJson } from '../../common/stable-json';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { PermissionService } from '../access/permission.service';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryService, type HolderDemand } from '../inventory/inventory.service';
import { SalesService } from '../sales/sales.service';
import { TicketsService } from '../tickets/tickets.service';
import { BookingExpiryService } from './booking-expiry.service';
import { BookingPlanner, saleClosed, type PlannedPlace } from './booking-planner.service';
import { BookingsService, bookingCode, type CreateBookingResult } from './bookings.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Reserva no encontrada', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const EXCHANGE_SCOPE = 'bookings.exchange';
const departed = (stopName: string) => `Ya pasó la hora de salida desde ${stopName}: el boleto no cambia`;

const ITEM_INCLUDE = {
  infant: true,
  saleLines: { where: { status: 'ACTIVE' } },
  careConsent: { select: { revokedAt: true } },
  trip: { select: { code: true } },
} as const satisfies Prisma.BookingItemInclude;
type ItemRow = Prisma.BookingItemGetPayload<{ include: typeof ITEM_INCLUDE }>;

type Moved = { old: ItemRow; id: string; place: PlannedPlace; age: number; infantAge: number | null };

/**
 * Anulación y cambio de boletos pagados (Fase 8.4; F8-Q7), antes de la salida programada de la parada de subida (el
 * mostrador, con el margen de la empresa; P12). Cada operación es una transacción con la reserva bloqueada primero (el
 * mismo orden que confirmar, vencer y anular una retención).
 * - Anular un boleto o la reserva entera: libera sus lugares, cierra el boleto y su línea de venta; sin reembolso
 *   (Fase 11): los pagos no cambian.
 * - Cambiar de viaje, tramo o lugar: una reserva nueva de la misma venta, con un boleto nuevo por pasajero que reemplaza
 *   al anterior. Sin aumento de precio; el importe pagado se conserva. El inventario se reubica todo o nada.
 */
@Injectable()
export class BookingChangesService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly bookings: BookingsService,
    private readonly planner: BookingPlanner,
    private readonly inventory: InventoryService,
    private readonly sales: SalesService,
    private readonly tickets: TicketsService,
    private readonly crypto: FieldEncryption,
    private readonly permissions: PermissionService,
    private readonly expiry: BookingExpiryService,
  ) {}

  /** Anula la reserva entera: una retención (8.2) o, con `tickets.cancel`, una confirmada con todos sus boletos. */
  async cancelBooking(id: string, reason: string): Promise<Booking> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const row = await this.db.transaction((tx) =>
      tx.booking.findFirst({ where: { id }, select: { status: true } }),
    );
    if (row?.status !== 'CONFIRMED') return this.bookings.cancel(id, reason);
    if (!(await this.permissions.current()).has('tickets.cancel')) {
      throw new AppError('FORBIDDEN', 'No tienes permiso para anular boletos pagados (tickets.cancel)', 403);
    }
    await this.db.transaction(async (tx) => {
      const booking = await this.lockConfirmed(tx, id);
      const items = await tx.bookingItem.findMany({
        where: { bookingId: id, status: 'CONFIRMED' },
        select: { id: true, tripId: true, originSeq: true },
      });
      await this.cancelItems(tx, booking, items, reason);
    });
    return this.bookings.get(id);
  }

  /** Anula un boleto; la reserva y la venta se anulan con el último. */
  async cancelTicket(ticketId: string, reason: string): Promise<Booking> {
    if (!UUID.safeParse(ticketId).success) throw new AppError('NOT_FOUND', 'Boleto no encontrado', 404);
    const bookingId = await this.db.transaction(async (tx) => {
      const ticket = await tx.ticket.findFirst({
        where: { id: ticketId },
        select: { bookingItem: { select: { id: true, bookingId: true, tripId: true, originSeq: true } } },
      });
      if (!ticket) throw new AppError('NOT_FOUND', 'Boleto no encontrado', 404);
      const item = ticket.bookingItem;
      const booking = await this.lockConfirmed(tx, item.bookingId, 'El boleto ya está anulado o cambiado');
      const current = await tx.ticket.findFirstOrThrow({
        where: { id: ticketId },
        select: { status: true },
      });
      if (current.status !== 'ISSUED') throw conflict('El boleto ya está anulado o cambiado');
      await this.cancelItems(tx, booking, [item], reason);
      return item.bookingId;
    });
    return this.bookings.get(bookingId);
  }

  /** Cambia los pasajeros indicados de viaje, tramo o lugar. Devuelve la reserva nueva. */
  async exchange(id: string, key: string, input: ExchangeBookingRequest): Promise<CreateBookingResult> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const hash = createHash('sha256')
      .update(stableJson({ bookingId: id, ...input }))
      .digest();
    const prior = await this.db.transaction((tx) => this.bookings.findKey(tx, key, EXCHANGE_SCOPE));
    if (prior) return this.bookings.replay(prior, hash);

    // Antes, en sus propias transacciones, como al reservar: cerrar lo vencido que estorba en el viaje nuevo.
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

    const newId = randomUUID();
    try {
      const outcome = await this.db.transaction(async (tx) => {
        const claimed = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO idempotency_keys (id, tenant_id, scope, key, request_hash, resource_id)
          VALUES (gen_random_uuid(), ${this.ctx.tenantId()}::uuid, ${EXCHANGE_SCOPE}, ${key}, ${hash}, ${newId}::uuid)
          ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING id::text`;
        if (claimed.length === 0) return { prior: await this.bookings.findKey(tx, key, EXCHANGE_SCOPE) };
        await this.exchangeIn(tx, id, newId, input);
        return { prior: null };
      });
      if (outcome.prior) return this.bookings.replay(outcome.prior, hash);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('No se pudo generar el código de la reserva o del boleto: vuelve a intentarlo');
      }
      throw e;
    }
    return { booking: await this.bookings.get(newId), replayed: false };
  }

  // ---------------------------------------------------------------------------------------------------------------

  /** La reserva confirmada, bloqueada: dos anulaciones o cambios se serializan aquí. */
  private async lockConfirmed(tx: Tx, id: string, otherwise?: string) {
    const [row] = await tx.$queryRaw<{ status: string; sale_id: string; channel_id: string; kind: string }[]>`
      SELECT b.status::text AS status, b.sale_id::text, b.channel_id::text, c.kind::text AS kind
        FROM bookings b JOIN sales_channels c ON c.tenant_id = b.tenant_id AND c.id = b.channel_id
       WHERE b.id = ${id}::uuid FOR UPDATE OF b`;
    if (!row) throw NOT_FOUND();
    if (row.status !== 'CONFIRMED') {
      throw conflict(
        otherwise ??
          (row.status === 'CANCELLED'
            ? 'La reserva ya está anulada'
            : 'La reserva no está confirmada: no tiene boletos que cambiar'),
      );
    }
    return { id, saleId: row.sale_id, channelId: row.channel_id, channelKind: row.kind };
  }

  private async cancelItems(
    tx: Tx,
    booking: { id: string; saleId: string; channelKind: string },
    items: { id: string; tripId: string; originSeq: number }[],
    reason: string,
  ): Promise<void> {
    await this.planner.assertItemsBeforeDeparture(tx, booking.channelKind, items, departed);
    const ids = items.map((i) => i.id);
    await this.closeItems(tx, booking.id, ids, reason);
    await this.inventory.releaseIn(tx, ids, false);
    await this.sales.cancelLinesIn(tx, booking.saleId, ids);
    await this.tickets.cancelIn(tx, ids, reason);
  }

  /** Pasajeros CONFIRMED → CANCELLED; sin ninguno confirmado, la reserva también. */
  private async closeItems(tx: Tx, bookingId: string, ids: string[], reason: string): Promise<void> {
    const { count } = await tx.bookingItem.updateMany({
      where: { id: { in: ids }, bookingId, status: 'CONFIRMED' },
      data: { status: 'CANCELLED' },
    });
    if (count !== ids.length) throw conflict('Un pasajero ya está anulado o cambiado');
    if ((await tx.bookingItem.count({ where: { bookingId, status: 'CONFIRMED' } })) > 0) return;
    const actor = this.ctx.actor();
    await tx.booking.update({
      where: { id: bookingId },
      data: {
        status: 'CANCELLED',
        cancelledAt: this.ctx.now(),
        cancelledByKind: actor.kind,
        cancelledById: actor.id,
        cancelReason: reason,
      },
      select: { id: true },
    });
  }

  private async exchangeIn(tx: Tx, id: string, newId: string, input: ExchangeBookingRequest): Promise<void> {
    const booking = await this.lockConfirmed(tx, id);
    const itemIds = input.passengers.map((p) => p.itemId);
    const rows = await tx.bookingItem.findMany({
      where: { bookingId: id, id: { in: itemIds } },
      include: ITEM_INCLUDE,
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    if (byId.size !== itemIds.length) throw invalid('Uno de los pasajeros no es de la reserva');
    if (rows.some((r) => r.status !== 'CONFIRMED')) throw conflict('Un pasajero ya está anulado o cambiado');
    await this.planner.assertItemsBeforeDeparture(tx, booking.channelKind, rows, departed);

    const plan = await this.planner.trip(
      tx,
      input,
      input.passengers.flatMap((p) => ('resourceCode' in p.place ? [p.place.resourceCode] : [])),
    );
    this.planner.assertBeforeDeparture(
      booking.channelKind,
      plan,
      await this.planner.settings(tx),
      saleClosed(plan.originName),
    );
    const moved: Moved[] = [];
    for (const p of input.passengers) {
      const old = byId.get(p.itemId) as ItemRow;
      const place = await plan.place(p.place);
      const line = old.saleLines[0];
      if (!line) throw new Error('Un pasajero confirmado no tiene su línea de venta');
      const price = place.fare.amount.plus(old.infantAmount);
      if (price.greaterThan(line.unitPrice)) {
        throw conflict(
          `El pasaje de ${old.givenNames} ${old.lastNames} pasa de S/ ${line.unitPrice.toFixed(2)} a ` +
            `S/ ${price.toFixed(2)}: todavía no se cambia con aumento de precio`,
        );
      }
      moved.push({ old, id: randomUUID(), place, ...this.agesOn(old, plan.travelDate) });
    }
    const same = moved.every(
      (m) =>
        m.old.tripId === plan.tripId &&
        m.old.originSeq === input.fromSeq &&
        m.old.destinationSeq === input.toSeq &&
        m.old.resourceCode === m.place.resourceCode &&
        m.old.zoneCode === m.place.zoneCode,
    );
    if (same) throw invalid('Es el mismo viaje, tramo y lugar: no hay nada que cambiar');

    const actor = this.ctx.actor();
    const now = this.ctx.now();
    const code = bookingCode();
    await tx.booking.create({
      data: {
        id: newId,
        tenantId: this.ctx.tenantId(),
        code,
        channelId: booking.channelId,
        status: 'CONFIRMED',
        totalAmount: moved.reduce(
          (sum, m) => sum.plus(m.place.fare.amount).plus(m.old.infantAmount),
          new Prisma.Decimal(0),
        ),
        createdByKind: actor.kind,
        createdById: actor.id,
        saleId: booking.saleId,
        confirmedAt: now,
        confirmedByKind: actor.kind,
        confirmedById: actor.id,
        replacesBookingId: id,
      },
      select: { id: true },
    });
    for (const m of moved) await this.copyItem(tx, newId, plan.tripId, input, m);
    await tx.bookingItem.updateMany({ where: { bookingId: newId }, data: { status: 'CONFIRMED' } });

    const demands = moved.map((m): HolderDemand => ({
      holderId: m.id,
      ...(m.place.resourceCode && { resourceCodes: [m.place.resourceCode] }),
      pools: [
        ...m.place.pools,
        ...(plan.vehiclePoolId ? [{ poolId: plan.vehiclePoolId, quantity: m.old.infant ? 2 : 1 }] : []),
      ],
    }));
    await this.inventory.relocateIn(tx, itemIds, {
      tripId: plan.tripId,
      fromSeq: input.fromSeq,
      toSeq: input.toSeq,
      holderType: 'BOOKING_ITEM',
      holders: demands,
    });
    await this.closeItems(tx, id, itemIds, `Cambio a la reserva ${code}: ${input.reason}`);
    const trip = await tx.trip.findFirstOrThrow({ where: { id: plan.tripId }, select: { code: true } });
    await this.sales.moveLinesIn(
      tx,
      booking.saleId,
      moved.map((m) => ({
        fromItemId: m.old.id,
        toItemId: m.id,
        description: (
          `Pasaje ${trip.code} [${input.fromSeq}-${input.toSeq}] ${m.place.resourceCode ?? m.place.zoneCode} · ` +
          `${m.old.givenNames} ${m.old.lastNames}`
        )
          .slice(0, 200)
          .trim(),
      })),
    );
    const issued = await this.tickets.issueIn(
      tx,
      moved.map((m) => ({
        id: m.id,
        tripId: plan.tripId,
        originSeq: input.fromSeq,
        destinationSeq: input.toSeq,
      })),
    );
    await this.tickets.replaceIn(
      tx,
      moved.map((m) => ({ itemId: m.old.id, newTicketId: issued.get(m.id) as string })),
      input.reason,
    );
  }

  /** Edades a la fecha del viaje nuevo: quien cambia de categoría (menor, infante) puede no poder viajar igual. */
  private agesOn(old: ItemRow, travelDate: string): { age: number; infantAge: number | null } {
    const at = (birthDate: Date | null, declared: number) =>
      birthDate ? ageOn(birthDate.toISOString().slice(0, 10), travelDate) : declared;
    const age = at(old.birthDate, old.age);
    const who = `${old.givenNames} ${old.lastNames}`;
    if (age < ADULT_AGE && old.companionRelationship === null) {
      throw conflict(`${who} es menor de edad en esa fecha: hace falta una venta nueva con su acompañante`);
    }
    if (!old.infant) return { age, infantAge: null };
    const infantAge = at(old.infant.birthDate, old.infant.age);
    if (infantAge < 0 || infantAge >= INFANT_MAX_AGE) {
      throw conflict(
        `${old.infant.givenNames} ${old.infant.lastNames} no viaja como infante en brazos en esa fecha`,
      );
    }
    return { age, infantAge };
  }

  /** El pasajero en la reserva nueva, con su copia de datos: lo cifrado se vuelve a cifrar ligado a su fila nueva. */
  private async copyItem(
    tx: Tx,
    bookingId: string,
    tripId: string,
    input: ExchangeBookingRequest,
    m: Moved,
  ): Promise<void> {
    const { old } = m;
    const tenantId = this.ctx.tenantId();
    const recrypt = (bytes: Uint8Array, keyVersion: number, from: string, to: string) =>
      this.crypto.encrypt(this.crypto.decrypt({ ciphertext: Buffer.from(bytes), keyVersion }, from), to);
    const doc = recrypt(
      old.docNumberCiphertext,
      old.keyVersion,
      `booking_items.doc_number:${old.id}`,
      `booking_items.doc_number:${m.id}`,
    );
    // La marca de gestante solo sigue con su consentimiento vigente (F8-Q12).
    const care =
      old.careCiphertext && old.careConsentId && old.careConsent?.revokedAt === null
        ? {
            consentId: old.careConsentId,
            ciphertext: recrypt(
              old.careCiphertext,
              old.keyVersion,
              `booking_items.care:${old.id}`,
              `booking_items.care:${m.id}`,
            ).ciphertext,
          }
        : null;
    const minor = m.age < ADULT_AGE;
    await tx.bookingItem.create({
      data: {
        id: m.id,
        tenantId,
        bookingId,
        tripId,
        originSeq: input.fromSeq,
        destinationSeq: input.toSeq,
        customerId: old.customerId,
        givenNames: old.givenNames,
        lastNames: old.lastNames,
        docType: old.docType,
        docNumberCiphertext: new Uint8Array(doc.ciphertext),
        keyVersion: doc.keyVersion,
        nationality: old.nationality,
        sex: old.sex,
        birthDate: old.birthDate,
        age: m.age,
        resourceCode: m.place.resourceCode,
        zoneCode: m.place.zoneCode,
        priceClassCode: m.place.priceClassCode,
        fareId: m.place.fare.id,
        fareAmount: m.place.fare.amount,
        infantAmount: old.infantAmount,
        amount: m.place.fare.amount.plus(old.infantAmount),
        companionRelationship: minor ? old.companionRelationship : null,
        companionName: minor ? old.companionName : null,
        authorizationKind: minor ? old.authorizationKind : null,
        authorizationNumber: minor ? old.authorizationNumber : null,
        authorizationIssuer: minor ? old.authorizationIssuer : null,
        authorizationDate: minor ? old.authorizationDate : null,
        careCiphertext: care ? new Uint8Array(care.ciphertext) : null,
        careConsentId: care?.consentId ?? null,
      },
      select: { id: true },
    });
    if (!old.infant || m.infantAge === null) return;
    const infantId = randomUUID();
    const infantDoc = recrypt(
      old.infant.docNumberCiphertext,
      old.infant.keyVersion,
      `booking_item_infants.doc_number:${old.infant.id}`,
      `booking_item_infants.doc_number:${infantId}`,
    );
    await tx.bookingItemInfant.create({
      data: {
        id: infantId,
        tenantId,
        bookingItemId: m.id,
        customerId: old.infant.customerId,
        givenNames: old.infant.givenNames,
        lastNames: old.infant.lastNames,
        docType: old.infant.docType,
        docNumberCiphertext: new Uint8Array(infantDoc.ciphertext),
        keyVersion: infantDoc.keyVersion,
        nationality: old.infant.nationality,
        sex: old.infant.sex,
        birthDate: old.infant.birthDate,
        age: m.infantAge,
        relationship: old.infant.relationship,
      },
      select: { id: true },
    });
  }
}
