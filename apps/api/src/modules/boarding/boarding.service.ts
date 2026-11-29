import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  BOARDING_OPENS_HOURS,
  maskTail,
  type BoardRequest,
  type BoardingPassenger,
  type BoardingSearchRequest,
  type BoardingView,
  type CareListResponse,
  type DenyBoardingRequest,
  type UndoBoardingRequest,
} from '@yebo/contracts';
import { z } from 'zod';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { CustomersService } from '../customers/customers.service';
import { FleetContext } from '../fleet/fleet-context';
import { TicketsService } from '../tickets/tickets.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Viaje no encontrado', 404);
const TICKET_NOT_FOUND = () => new AppError('NOT_FOUND', 'Boleto no encontrado', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);

const ITEM_SELECT = {
  id: true,
  customerId: true,
  givenNames: true,
  lastNames: true,
  docType: true,
  docNumberCiphertext: true,
  keyVersion: true,
  sex: true,
  age: true,
  originSeq: true,
  destinationSeq: true,
  resourceCode: true,
  zoneCode: true,
  companionRelationship: true,
  companionName: true,
  authorizationKind: true,
  authorizationNumber: true,
  authorizationIssuer: true,
  authorizationDate: true,
  booking: { select: { code: true } },
  infant: { select: { givenNames: true, lastNames: true, age: true } },
} as const satisfies Prisma.BookingItemSelect;
const TICKET_SELECT = {
  id: true,
  code: true,
  status: true,
  bookingItem: { select: ITEM_SELECT },
  boardingRecords: { orderBy: { seq: 'desc' }, take: 1 },
} as const satisfies Prisma.TicketSelect;
type TicketRow = Prisma.TicketGetPayload<{ select: typeof TICKET_SELECT }>;

type LockedTrip = { id: string; code: string; status: string };
type Stop = {
  seq: number;
  name: string;
  plannedDepartureAt: Date | null;
  actualArrivalAt: Date | null;
  actualDepartureAt: Date | null;
};

/**
 * Embarque en línea (Fase 8.5; F8-Q8) y horas reales por parada (F7-Q4). Orden de candados: el viaje (compartido al
 * embarcar, exclusivo al salir o llegar) y después los boletos en orden de id; confirmar, cambiar y anular también
 * toman el viaje antes que sus boletos. La base comprueba que cada estado del boleto tenga su registro.
 */
@Injectable()
export class BoardingService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly tickets: TicketsService,
    private readonly customers: CustomersService,
    private readonly crypto: FieldEncryption,
  ) {}

  /** Paradas con sus horas y conteos, y los pasajeros (todos o los que suben en una parada). */
  async view(tripId: string, stopSeq?: number): Promise<BoardingView> {
    if (!UUID.safeParse(tripId).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const trip = await tx.trip.findFirst({
        where: { id: tripId },
        select: {
          id: true,
          code: true,
          status: true,
          stops: { orderBy: { seq: 'asc' }, include: { location: { select: { name: true } } } },
          stopEvents: { orderBy: { seq: 'asc' } },
        },
      });
      if (!trip) throw NOT_FOUND();
      const rows = await this.rows(tx, tripId, {});
      const names = new Map(trip.stops.map((s) => [s.seq, s.location.name]));
      const situation = (t: TicketRow) =>
        t.status === 'BOARDED'
          ? 'boarded'
          : t.status === 'NO_SHOW'
            ? 'noShow'
            : t.boardingRecords[0]?.event === 'DENIED'
              ? 'denied'
              : 'pending';
      return {
        trip: { id: trip.id, code: trip.code, status: trip.status },
        stops: trip.stops.map((s) => {
          const here = rows.filter((t) => t.bookingItem.originSeq === s.seq).map(situation);
          const count = (x: string) => here.filter((h) => h === x).length;
          return {
            seq: s.seq,
            name: s.location.name,
            allowsBoarding: s.allowsBoarding,
            plannedArrivalAt: s.plannedArrivalAt?.toISOString() ?? null,
            plannedDepartureAt: s.plannedDepartureAt?.toISOString() ?? null,
            actualArrivalAt: s.actualArrivalAt?.toISOString() ?? null,
            actualDepartureAt: s.actualDepartureAt?.toISOString() ?? null,
            pending: count('pending'),
            boarded: count('boarded'),
            denied: count('denied'),
            noShow: count('noShow'),
          };
        }),
        timeEvents: trip.stopEvents.map((e) => ({
          stopSeq: e.stopSeq,
          event: e.event,
          reason: e.reason,
          at: e.occurredAt.toISOString(),
        })),
        passengers: rows
          .filter((t) => stopSeq === undefined || t.bookingItem.originSeq === stopSeq)
          .map((t) => this.toPassenger(t, names)),
      };
    });
  }

  /** Los pasajeros del viaje con ese documento (suyo o de su infante en brazos), por índice ciego. */
  async search(tripId: string, input: BoardingSearchRequest): Promise<BoardingPassenger[]> {
    if (!UUID.safeParse(tripId).success) throw NOT_FOUND();
    const ids = (await this.customers.search(input)).map((c) => c.id);
    return this.db.transaction(async (tx) => {
      if (!(await tx.trip.findFirst({ where: { id: tripId }, select: { id: true } }))) throw NOT_FOUND();
      if (ids.length === 0) return [];
      const rows = await this.rows(tx, tripId, {
        OR: [{ customerId: { in: ids } }, { infant: { customerId: { in: ids } } }],
      });
      const names = await this.stopNames(tx, tripId);
      return rows.map((t) => this.toPassenger(t, names));
    });
  }

  /** Embarca con el QR (firma y empresa verificadas) o por el boleto elegido en la lista. */
  async board(tripId: string, input: BoardRequest): Promise<BoardingPassenger> {
    let ticketId: string;
    if ('qr' in input.ticket) {
      const result = await this.tickets.verify(input.ticket.qr);
      if (!result.valid) throw conflict(result.message);
      ticketId = result.ticket.id;
    } else {
      ticketId = input.ticket.ticketId;
    }
    return this.record(tripId, ticketId, input.stopSeq, 'BOARDED', {
      method: 'qr' in input.ticket ? 'QR' : 'MANUAL',
      luggagePieces: input.luggage.pieces,
      luggageWeightKg:
        input.luggage.weightKg === null || input.luggage.pieces === 0
          ? null
          : new Prisma.Decimal(input.luggage.weightKg),
    });
  }

  /** No se le permite subir (con motivo). El boleto sigue emitido: puede embarcar después, antes de salir. */
  async deny(tripId: string, input: DenyBoardingRequest): Promise<BoardingPassenger> {
    return this.record(tripId, input.ticketId, input.stopSeq, 'DENIED', { reason: input.reason });
  }

  /** Deshace un embarque (con motivo), antes de salir de la parada. */
  async undo(tripId: string, input: UndoBoardingRequest): Promise<BoardingPassenger> {
    return this.record(tripId, input.ticketId, null, 'UNBOARDED', { reason: input.reason });
  }

  /** Llegada real a una parada; a la última, el viaje termina (ARRIVED). */
  async arrive(tripId: string, seq: number): Promise<BoardingView> {
    await this.db.transaction(async (tx) => {
      const trip = await this.lockTrip(tx, tripId, true);
      const stops = await this.stops(tx, tripId);
      const stop = this.stopOf(stops, seq);
      const last = stops.length - 1;
      if (seq === 0) throw conflict(`El viaje sale de ${stop.name}: no hay llegada que registrar`);
      if (stop.actualArrivalAt) throw conflict(`La llegada a ${stop.name} ya está registrada`);
      if (stop.actualDepartureAt) throw conflict(`El viaje ya salió de ${stop.name}`);
      this.assertPrevious(stops, seq);
      await tx.tripStop.updateMany({ where: { tripId, seq }, data: { actualArrivalAt: this.ctx.now() } });
      await this.logTime(tx, tripId, seq, 'ARRIVED', null);
      if (seq === last) {
        await this.setTripStatus(tx, trip.id, 'ARRIVED');
      }
    });
    return this.view(tripId);
  }

  /**
   * Salida real de una parada: cierra su venta y su embarque y marca no presentado a quien no embarcó (a quien se denegó,
   * no). La primera pone el viaje en viaje (DEPARTED).
   */
  async depart(tripId: string, seq: number): Promise<BoardingView> {
    await this.db.transaction(async (tx) => {
      const trip = await this.lockTrip(tx, tripId, true);
      const stops = await this.stops(tx, tripId);
      const stop = this.stopOf(stops, seq);
      if (seq === stops.length - 1) throw conflict(`${stop.name} es el destino: registra su llegada`);
      if (stop.actualDepartureAt) throw conflict(`La salida de ${stop.name} ya está registrada`);
      this.assertPrevious(stops, seq);
      this.assertOpenWindow(stop, `La salida de ${stop.name}`);
      const waiting = await tx.$queryRaw<{ id: string; denied: boolean }[]>`
        SELECT t.id::text,
               coalesce((SELECT r.event = 'DENIED' FROM boarding_records r
                          WHERE r.ticket_id = t.id ORDER BY r.seq DESC LIMIT 1), false) AS denied
          FROM tickets t JOIN booking_items i ON i.tenant_id = t.tenant_id AND i.id = t.booking_item_id
         WHERE i.trip_id = ${tripId}::uuid AND i.origin_seq = ${seq}::int AND t.status = 'ISSUED'
         ORDER BY t.id FOR UPDATE OF t`;
      const absent = waiting.filter((w) => !w.denied).map((w) => w.id);
      if (absent.length > 0) {
        await tx.boardingRecord.createMany({
          data: absent.map((ticketId) => this.row(tripId, ticketId, seq, 'NO_SHOW', {})),
        });
        await this.tickets.setBoardingIn(tx, absent, 'NO_SHOW');
      }
      await tx.tripStop.updateMany({ where: { tripId, seq }, data: { actualDepartureAt: this.ctx.now() } });
      await this.logTime(tx, tripId, seq, 'DEPARTED', null);
      if (seq === 0) {
        await this.setTripStatus(tx, trip.id, 'DEPARTED');
      }
    });
    return this.view(tripId);
  }

  /**
   * Revierte la última hora real registrada (P19). Una salida: reabre la parada y devuelve a emitidos a los que quedaron
   * no presentados por ella (los embarcados y los denegados siguen igual); la primera, además, el viaje a la venta. La
   * llegada a la última parada: el viaje vuelve a estar en viaje.
   */
  async revertLast(tripId: string, reason: string): Promise<BoardingView> {
    await this.db.transaction(async (tx) => {
      const trip = await this.lockTrip(tx, tripId, true, true);
      const stops = await this.stops(tx, tripId);
      const stop = [...stops].reverse().find((s) => s.actualDepartureAt ?? s.actualArrivalAt);
      if (!stop) throw conflict('El viaje no tiene horas registradas que revertir');
      const { seq } = stop;
      if (stop.actualDepartureAt) {
        await this.logTime(tx, tripId, seq, 'DEPARTURE_REVERTED', reason);
        await tx.tripStop.updateMany({ where: { tripId, seq }, data: { actualDepartureAt: null } });
        if (seq === 0) await this.setTripStatus(tx, trip.id, 'OPEN_FOR_SALE');
        const absent = await tx.$queryRaw<{ id: string }[]>`
          SELECT t.id::text FROM tickets t
            JOIN booking_items i ON i.tenant_id = t.tenant_id AND i.id = t.booking_item_id
           WHERE i.trip_id = ${tripId}::uuid AND i.origin_seq = ${seq}::int AND t.status = 'NO_SHOW'
           ORDER BY t.id FOR UPDATE OF t`;
        const ids = absent.map((r) => r.id);
        if (ids.length === 0) return;
        await tx.boardingRecord.createMany({
          data: ids.map((id) => this.row(tripId, id, seq, 'REINSTATED', {})),
        });
        await this.tickets.setBoardingIn(tx, ids, 'ISSUED');
        return;
      }
      await this.logTime(tx, tripId, seq, 'ARRIVAL_REVERTED', reason);
      await tx.tripStop.updateMany({ where: { tripId, seq }, data: { actualArrivalAt: null } });
      if (seq === stops.length - 1) await this.setTripStatus(tx, trip.id, 'DEPARTED');
    });
    return this.view(tripId);
  }

  /** Lista de atención (F8-Q12): solo con consentimiento vigente; cada consulta queda en el registro de accesos. */
  async careList(tripId: string): Promise<CareListResponse> {
    if (!UUID.safeParse(tripId).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      if (!(await tx.trip.findFirst({ where: { id: tripId }, select: { id: true } }))) throw NOT_FOUND();
      const rows = await tx.ticket.findMany({
        where: {
          status: { in: ['ISSUED', 'BOARDED'] },
          bookingItem: { tripId, careCiphertext: { not: null }, careConsent: { revokedAt: null } },
        },
        orderBy: [{ bookingItem: { originSeq: 'asc' } }, { bookingItem: { lastNames: 'asc' } }],
        select: {
          id: true,
          code: true,
          bookingItem: {
            select: {
              id: true,
              customerId: true,
              givenNames: true,
              lastNames: true,
              originSeq: true,
              destinationSeq: true,
              resourceCode: true,
              zoneCode: true,
              careCiphertext: true,
              keyVersion: true,
            },
          },
        },
      });
      if (rows.length > 0) {
        await this.customers.logAccessIn(
          tx,
          rows.map((r) => r.bookingItem.customerId),
          'CARE',
          'BOARDING',
        );
      }
      return {
        passengers: rows.map(({ id, code, bookingItem: i }) => {
          const care = JSON.parse(
            this.crypto
              .decrypt(
                { ciphertext: Buffer.from(i.careCiphertext as Uint8Array), keyVersion: i.keyVersion },
                `booking_items.care:${i.id}`,
              )
              .toString('utf8'),
          ) as { pregnant: boolean; medicalCertificate: boolean };
          return {
            ticketId: id,
            ticketCode: code,
            givenNames: i.givenNames,
            lastNames: i.lastNames,
            fromSeq: i.originSeq,
            toSeq: i.destinationSeq,
            resourceCode: i.resourceCode,
            zoneCode: i.zoneCode,
            pregnant: care.pregnant,
            medicalCertificate: care.medicalCertificate,
          };
        }),
      };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async record(
    tripId: string,
    ticketId: string,
    stopSeq: number | null,
    event: 'BOARDED' | 'DENIED' | 'UNBOARDED',
    extra: Extra,
  ): Promise<BoardingPassenger> {
    return this.db.transaction(async (tx) => {
      const trip = await this.lockTrip(tx, tripId, false);
      const ticket = await this.tickets.lockIn(tx, ticketId);
      const item = await tx.bookingItem.findFirst({
        where: { tickets: { some: { id: ticketId } } },
        select: { tripId: true, originSeq: true, trip: { select: { code: true } } },
      });
      if (!ticket || !item) throw TICKET_NOT_FOUND();
      if (item.tripId !== tripId)
        throw conflict(`El boleto es del viaje ${item.trip.code}, no del ${trip.code}`);
      const stops = await this.stops(tx, tripId);
      const stop = this.stopOf(stops, item.originSeq);
      if (stopSeq !== null && stopSeq !== item.originSeq) {
        throw conflict(`El pasajero sube en ${stop.name}, no en ${this.stopOf(stops, stopSeq).name}`);
      }
      if (stop.actualDepartureAt) throw conflict(`El embarque en ${stop.name} cerró: el viaje ya salió`);
      const expected = event === 'UNBOARDED' ? 'BOARDED' : 'ISSUED';
      if (ticket.status !== expected) {
        throw conflict(
          ticket.status === 'BOARDED'
            ? 'El pasajero ya embarcó'
            : ticket.status === 'ISSUED'
              ? 'El pasajero no ha embarcado'
              : 'El boleto ya no está vigente',
        );
      }
      if (event === 'BOARDED') this.assertOpenWindow(stop, `El embarque en ${stop.name}`);
      await tx.boardingRecord.create({
        data: this.row(tripId, ticketId, item.originSeq, event, extra),
        select: { id: true },
      });
      if (event === 'BOARDED') await this.tickets.setBoardingIn(tx, [ticketId], 'BOARDED');
      if (event === 'UNBOARDED') await this.tickets.setBoardingIn(tx, [ticketId], 'ISSUED');
      const row = await tx.ticket.findFirstOrThrow({ where: { id: ticketId }, select: TICKET_SELECT });
      return this.toPassenger(row, new Map(stops.map((s) => [s.seq, s.name])));
    });
  }

  private row(
    tripId: string,
    ticketId: string,
    stopSeq: number,
    event: 'BOARDED' | 'DENIED' | 'UNBOARDED' | 'NO_SHOW' | 'REINSTATED',
    extra: Extra,
  ) {
    const actor = this.ctx.actor();
    return {
      id: randomUUID(),
      tenantId: this.ctx.tenantId(),
      tripId,
      ticketId,
      stopSeq,
      event,
      recordedByKind: actor.kind,
      recordedById: actor.id,
      occurredAt: this.ctx.now(),
      ...extra,
    };
  }

  private async setTripStatus(
    tx: Tx,
    id: string,
    status: 'OPEN_FOR_SALE' | 'DEPARTED' | 'ARRIVED',
  ): Promise<void> {
    await tx.trip.update({ where: { id }, data: { status }, select: { id: true } });
  }

  private async logTime(
    tx: Tx,
    tripId: string,
    stopSeq: number,
    event: 'ARRIVED' | 'DEPARTED' | 'ARRIVAL_REVERTED' | 'DEPARTURE_REVERTED',
    reason: string | null,
  ): Promise<void> {
    const actor = this.ctx.actor();
    await tx.tripStopEvent.create({
      data: {
        tenantId: this.ctx.tenantId(),
        tripId,
        stopSeq,
        event,
        reason,
        recordedByKind: actor.kind,
        recordedById: actor.id,
        occurredAt: this.ctx.now(),
      },
      select: { id: true },
    });
  }

  /** El viaje a la venta o en viaje, bloqueado (compartido para embarcar; exclusivo para salir o llegar). */
  private async lockTrip(tx: Tx, id: string, exclusive: boolean, arrivedToo = false): Promise<LockedTrip> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const [trip] = exclusive
      ? await tx.$queryRaw<LockedTrip[]>`
          SELECT id::text, code, status::text AS status FROM trips WHERE id = ${id}::uuid FOR UPDATE`
      : await tx.$queryRaw<LockedTrip[]>`
          SELECT id::text, code, status::text AS status FROM trips WHERE id = ${id}::uuid FOR SHARE`;
    if (!trip) throw NOT_FOUND();
    if (arrivedToo && trip.status === 'ARRIVED') return trip;
    if (trip.status !== 'OPEN_FOR_SALE' && trip.status !== 'DEPARTED') {
      throw conflict(
        trip.status === 'ARRIVED'
          ? 'El viaje ya terminó'
          : trip.status === 'CANCELLED'
            ? 'El viaje está cancelado'
            : 'El viaje aún no está a la venta',
      );
    }
    return trip;
  }

  private async stops(tx: Tx, tripId: string): Promise<Stop[]> {
    const rows = await tx.tripStop.findMany({
      where: { tripId },
      orderBy: { seq: 'asc' },
      select: {
        seq: true,
        plannedDepartureAt: true,
        actualArrivalAt: true,
        actualDepartureAt: true,
        location: { select: { name: true } },
      },
    });
    return rows.map(({ location, ...s }) => ({ ...s, name: location.name }));
  }

  private async stopNames(tx: Tx, tripId: string): Promise<Map<number, string>> {
    return new Map((await this.stops(tx, tripId)).map((s) => [s.seq, s.name]));
  }

  private stopOf(stops: Stop[], seq: number): Stop {
    const stop = stops[seq];
    if (!stop) throw invalid('Esa parada no es del viaje');
    return stop;
  }

  private assertPrevious(stops: Stop[], seq: number): void {
    const previous = stops[seq - 1];
    if (previous && !previous.actualDepartureAt)
      throw conflict(`Antes registra la salida de ${previous.name}`);
  }

  private assertOpenWindow(stop: Stop, what: string): void {
    const planned = stop.plannedDepartureAt;
    if (planned && this.ctx.now().getTime() < planned.getTime() - BOARDING_OPENS_HOURS * 3_600_000) {
      throw conflict(`${what} se registra desde ${BOARDING_OPENS_HOURS} horas antes de la salida programada`);
    }
  }

  private rows(tx: Tx, tripId: string, item: Prisma.BookingItemWhereInput): Promise<TicketRow[]> {
    return tx.ticket.findMany({
      where: { status: { in: ['ISSUED', 'BOARDED', 'NO_SHOW'] }, bookingItem: { ...item, tripId } },
      orderBy: [
        { bookingItem: { originSeq: 'asc' } },
        { bookingItem: { lastNames: 'asc' } },
        { bookingItem: { givenNames: 'asc' } },
        { id: 'asc' },
      ],
      select: TICKET_SELECT,
    });
  }

  private toPassenger(t: TicketRow, names: Map<number, string>): BoardingPassenger {
    const i = t.bookingItem;
    const last = t.boardingRecords[0];
    const doc = this.crypto
      .decrypt(
        { ciphertext: Buffer.from(i.docNumberCiphertext), keyVersion: i.keyVersion },
        `booking_items.doc_number:${i.id}`,
      )
      .toString('utf8');
    return {
      ticketId: t.id,
      ticketCode: t.code,
      ticketStatus: t.status,
      bookingCode: i.booking.code,
      givenNames: i.givenNames,
      lastNames: i.lastNames,
      docType: i.docType,
      docNumberMasked: maskTail(doc),
      sex: i.sex,
      age: i.age,
      fromSeq: i.originSeq,
      toSeq: i.destinationSeq,
      origin: names.get(i.originSeq) ?? '',
      destination: names.get(i.destinationSeq) ?? '',
      resourceCode: i.resourceCode,
      zoneCode: i.zoneCode,
      minor: minorOf(i),
      infant: i.infant,
      lastEvent: last
        ? {
            event: last.event,
            method: last.method,
            reason: last.reason,
            at: last.occurredAt.toISOString(),
          }
        : null,
      luggage:
        t.status === 'BOARDED' && last
          ? { pieces: last.luggagePieces, weightKg: last.luggageWeightKg?.toFixed(2) ?? null }
          : null,
    };
  }
}

type Extra = {
  method?: 'QR' | 'MANUAL';
  reason?: string;
  luggagePieces?: number;
  luggageWeightKg?: Prisma.Decimal | null;
};

type MinorColumns = Pick<
  Prisma.BookingItemGetPayload<object>,
  | 'companionRelationship'
  | 'companionName'
  | 'authorizationKind'
  | 'authorizationNumber'
  | 'authorizationIssuer'
  | 'authorizationDate'
>;

/** Con quién viaja un menor y su autorización (F8-Q13); null si es adulto. */
export function minorOf(i: MinorColumns): BoardingPassenger['minor'] {
  if (!i.companionRelationship) return null;
  return {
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
  };
}
