import { randomInt, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  TICKET_QR_VERSION,
  maskTail,
  type TicketFace,
  type TicketQrPayload,
  type TicketSigningKeysResponse,
  type TicketSummary,
  type TicketView,
  type VerifyTicketResponse,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { AppError } from '../../common/errors/app-error';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { TenantDirectoryService } from '../tenancy/tenant-directory.service';
import { instantToLocal } from '../trips/local-time';
import { TicketSigningService } from './ticket-signing.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Boleto no encontrado', 404);
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const DEFAULT_TIMEZONE = 'America/Lima';
/** Estados en los que el QR aún sirve para embarcar (los demás no lo muestran al pasajero). */
const SHOWS_QR: readonly TicketSummary['status'][] = ['ISSUED', 'CHECKED_IN', 'BOARDED'];

/** Razón social y RUC del operador: se leen antes de la transacción (otra conexión). */
type Company = Awaited<ReturnType<TenantDirectoryService['legalIdentity']>>;

/** Lo que hace falta de un pasajero confirmado para emitir su boleto. */
export interface IssuableItem {
  id: string;
  tripId: string;
  originSeq: number;
  destinationSeq: number;
}

/**
 * Boletos (Fase 8.3, capa L3; F8-Q6; ADR-011). Un boleto ISSUED por pasajero confirmado, con código legible y QR
 * firmado; uno vigente por pasajero (índice único parcial: aunque se reintente, no hay doble emisión). La vista del
 * boleto es la que se imprime (80 mm o A4, con las pantallas de la 8.6): sin el documento completo.
 */
@Injectable()
export class TicketsService {
  constructor(
    private readonly db: TenantDbService,
    private readonly cls: ClsService<RequestContextStore>,
    private readonly ctx: FleetContext,
    private readonly signing: TicketSigningService,
    private readonly crypto: FieldEncryption,
    private readonly tenants: TenantDirectoryService,
  ) {}

  /** Emite el boleto de cada pasajero (ya confirmado) en la transacción del llamador. */
  async issueIn(tx: Tx, items: IssuableItem[]): Promise<Map<string, string>> {
    const issued = new Map<string, string>();
    if (items.length === 0) return issued;
    const key = await this.signing.activeKeyIn(tx);
    const actor = this.ctx.actor();
    const now = this.ctx.now();
    const tenantId = this.ctx.tenantId();
    for (const item of items) {
      const id = randomUUID();
      const code = ticketCode();
      const { signature } = this.signing.signQr(key, {
        v: TICKET_QR_VERSION,
        t: tenantId,
        k: key.id,
        i: id,
        c: code,
        r: item.tripId,
        o: item.originSeq,
        d: item.destinationSeq,
      });
      await tx.ticket.create({
        data: {
          id,
          tenantId,
          bookingItemId: item.id,
          code,
          signingKeyId: key.id,
          qrPayloadVersion: TICKET_QR_VERSION,
          qrSignature: new Uint8Array(signature),
          issuedAt: now,
          issuedByKind: actor.kind,
          issuedById: actor.id,
        },
        select: { id: true },
      });
      issued.set(item.id, id);
    }
    return issued;
  }

  /** Anula los boletos vigentes de los pasajeros (8.4), ya anulados, en la transacción del llamador. */
  async cancelIn(tx: Tx, itemIds: string[], reason: string): Promise<void> {
    const actor = this.ctx.actor();
    const { count } = await tx.ticket.updateMany({
      where: { bookingItemId: { in: itemIds }, status: 'ISSUED' },
      data: {
        status: 'CANCELLED',
        closedAt: this.ctx.now(),
        closedByKind: actor.kind,
        closedById: actor.id,
        closeReason: reason,
      },
    });
    if (count !== itemIds.length) throw new AppError('CONFLICT', 'Un boleto ya no está vigente', 409);
  }

  /** Cierra cada boleto vigente por el que lo reemplaza (8.4), en la transacción del llamador. */
  async replaceIn(tx: Tx, pairs: { itemId: string; newTicketId: string }[], reason: string): Promise<void> {
    const actor = this.ctx.actor();
    for (const p of pairs) {
      const { count } = await tx.ticket.updateMany({
        where: { bookingItemId: p.itemId, status: 'ISSUED' },
        data: {
          status: 'EXCHANGED',
          replacedByTicketId: p.newTicketId,
          closedAt: this.ctx.now(),
          closedByKind: actor.kind,
          closedById: actor.id,
          closeReason: reason,
        },
      });
      if (count !== 1) throw new AppError('CONFLICT', 'Un boleto ya no está vigente', 409);
    }
  }

  /** Bloquea el boleto y devuelve su estado (embarque, 8.5), en la transacción del llamador. */
  async lockIn(tx: Tx, id: string): Promise<{ status: TicketSummary['status'] } | null> {
    const [row] = await tx.$queryRaw<{ status: TicketSummary['status'] }[]>`
      SELECT status::text AS status FROM tickets WHERE id = ${id}::uuid FOR UPDATE`;
    return row ?? null;
  }

  /** Estado que da el embarque (8.5); la base exige su registro en la misma transacción. */
  async setBoardingIn(tx: Tx, ids: string[], status: 'ISSUED' | 'BOARDED' | 'NO_SHOW'): Promise<void> {
    await tx.ticket.updateMany({ where: { id: { in: ids } }, data: { status } });
  }

  /** El boleto de cada pasajero (el vigente o, si se anuló o cambió, el suyo), por id del pasajero. */
  async summariesIn(tx: Tx, itemIds: string[]): Promise<Map<string, TicketSummary>> {
    if (itemIds.length === 0) return new Map();
    const rows = await tx.ticket.findMany({
      where: { bookingItemId: { in: itemIds } },
      orderBy: { createdAt: 'asc' },
      include: {
        bookingItem: { select: { tripId: true, originSeq: true, destinationSeq: true } },
        replacedBy: { select: { id: true, code: true } },
      },
    });
    return new Map(rows.map((t) => [t.bookingItemId, this.summary(t)]));
  }

  async view(id: string): Promise<TicketView> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const company = await this.company();
    return this.db.transaction((tx) => this.viewIn(tx, id, company));
  }

  /**
   * Verifica un QR (para el embarque, 8.5): formato, empresa, clave, firma y que el boleto exista con los mismos datos.
   * Responde siempre 200 con `valid` y, si no vale, el motivo.
   */
  async verify(qr: string): Promise<VerifyTicketResponse> {
    const reject = (reason: Exclude<VerifyTicketResponse, { valid: true }>['reason'], message: string) =>
      ({ valid: false, reason, message }) as const;
    const parsed = this.signing.parse(qr);
    if (!parsed.ok) return reject('MALFORMED', 'No es un QR de boleto válido');
    const p = parsed.payload;
    if (p.t !== this.ctx.tenantId()) return reject('OTHER_COMPANY', 'El boleto es de otra empresa');
    const company = await this.company();
    return this.db.transaction(async (tx) => {
      const key = await tx.ticketSigningKey.findFirst({ where: { id: p.k }, select: { publicKey: true } });
      if (!key) return reject('UNKNOWN_KEY', 'El QR está firmado con una clave que la empresa no tiene');
      if (!this.signing.verifySignature(key.publicKey, parsed.signed, parsed.signature)) {
        return reject('BAD_SIGNATURE', 'La firma del QR no es válida: el boleto fue alterado');
      }
      const ticket = await tx.ticket.findFirst({
        where: { id: p.i },
        include: {
          bookingItem: { select: { tripId: true, originSeq: true, destinationSeq: true } },
          replacedBy: { select: { code: true } },
        },
      });
      if (
        !ticket ||
        ticket.code !== p.c ||
        ticket.signingKeyId !== p.k ||
        ticket.bookingItem.tripId !== p.r ||
        ticket.bookingItem.originSeq !== p.o ||
        ticket.bookingItem.destinationSeq !== p.d
      ) {
        return reject('NOT_FOUND', 'El boleto del QR no existe o no coincide con sus datos');
      }
      if (ticket.status === 'CANCELLED' || ticket.status === 'REFUNDED') {
        return reject('CANCELLED', 'El boleto está anulado');
      }
      if (ticket.status === 'EXCHANGED') {
        return reject('EXCHANGED', `El boleto se cambió por el ${ticket.replacedBy?.code}`);
      }
      return { valid: true as const, ticket: await this.viewIn(tx, ticket.id, company) };
    });
  }

  async keys(): Promise<TicketSigningKeysResponse> {
    return this.db.transaction((tx) => this.signing.keysIn(tx));
  }

  // ---------------------------------------------------------------------------------------------------------------

  company(): Promise<Company> {
    return this.tenants.legalIdentity(this.ctx.tenantId());
  }

  private summary(t: {
    id: string;
    code: string;
    status: TicketSummary['status'];
    issuedAt: Date;
    signingKeyId: string;
    qrSignature: Uint8Array;
    closedAt: Date | null;
    closeReason: string | null;
    replacedBy: { id: string; code: string } | null;
    bookingItem: { tripId: string; originSeq: number; destinationSeq: number };
  }): TicketSummary {
    const payload: TicketQrPayload = {
      v: TICKET_QR_VERSION,
      t: this.ctx.tenantId(),
      k: t.signingKeyId,
      i: t.id,
      c: t.code,
      r: t.bookingItem.tripId,
      o: t.bookingItem.originSeq,
      d: t.bookingItem.destinationSeq,
    };
    return {
      id: t.id,
      code: t.code,
      status: t.status,
      issuedAt: t.issuedAt.toISOString(),
      qr: this.signing.qrOf(payload, t.qrSignature),
      closedAt: t.closedAt?.toISOString() ?? null,
      closeReason: t.closeReason,
      replacedBy: t.replacedBy,
    };
  }

  /** La vista del boleto, en la transacción del llamador. */
  async viewIn(tx: Tx, id: string, company: Company): Promise<TicketView> {
    const t = await tx.ticket.findFirst({
      where: { id },
      include: {
        replacedBy: { select: { id: true, code: true } },
        bookingItem: {
          include: {
            infant: { select: { givenNames: true, lastNames: true, age: true } },
            booking: { select: { id: true, code: true, channel: { select: { name: true } } } },
            trip: {
              select: {
                id: true,
                code: true,
                status: true,
                plannedDepartureAt: true,
                layoutVersionId: true,
                route: { select: { modality: true } },
                vehicle: { select: { name: true, registrationId: true } },
              },
            },
            saleLines: { select: { lineTotal: true } },
          },
        },
      },
    });
    if (!t) throw NOT_FOUND();
    const item = t.bookingItem;
    const stops = await tx.tripStop.findMany({
      where: { tripId: item.tripId, seq: { gte: item.originSeq, lte: item.destinationSeq } },
      orderBy: { seq: 'asc' },
      select: {
        seq: true,
        plannedArrivalAt: true,
        plannedDepartureAt: true,
        location: { select: { name: true } },
      },
    });
    const origin = stops.find((s) => s.seq === item.originSeq);
    const destination = stops.find((s) => s.seq === item.destinationSeq);
    const departureAt = origin?.plannedDepartureAt ?? item.trip.plannedDepartureAt;
    const doc = this.crypto
      .decrypt(
        { ciphertext: Buffer.from(item.docNumberCiphertext), keyVersion: item.keyVersion },
        `booking_items.doc_number:${item.id}`,
      )
      .toString('utf8');
    const arrivalAt = destination?.plannedArrivalAt ?? null;
    const summary = this.summary(t);
    const local = (d: Date | null) => (d === null ? null : instantToLocal(d, this.timeZone()));
    const amount = (item.saleLines[0]?.lineTotal ?? item.amount).toFixed(2);
    const docNumberMasked = maskTail(doc);
    const face: TicketFace = {
      code: t.code,
      status: t.status,
      qr: SHOWS_QR.includes(t.status) && item.trip.status !== 'CANCELLED' ? summary.qr : null,
      company,
      modality: item.trip.route.modality,
      vehicle: item.trip.vehicle && {
        name: item.trip.vehicle.name,
        registration: item.trip.vehicle.registrationId || null,
      },
      bookingCode: item.booking.code,
      tripCode: item.trip.code,
      tripCancelled: item.trip.status === 'CANCELLED',
      origin: origin?.location.name ?? '',
      destination: destination?.location.name ?? '',
      departureLocal: instantToLocal(departureAt, this.timeZone()),
      arrivalLocal: local(arrivalAt),
      durationMinutes: arrivalAt && Math.round((arrivalAt.getTime() - departureAt.getTime()) / 60_000),
      // En la subida no importa la llegada ni, en la bajada, la salida.
      stops: stops.map((s) => ({
        seq: s.seq,
        name: s.location.name,
        arrivalLocal: s.seq === item.originSeq ? null : local(s.plannedArrivalAt),
        departureLocal:
          s.seq === item.destinationSeq
            ? null
            : s === origin
              ? local(departureAt)
              : local(s.plannedDepartureAt),
      })),
      passenger: {
        givenNames: item.givenNames,
        lastNames: item.lastNames,
        docType: item.docType,
        docNumberMasked,
      },
      infant: item.infant && { givenNames: item.infant.givenNames, age: item.infant.age },
      place: await this.placeName(tx, item, item.trip.layoutVersionId),
      currency: 'PEN',
      amount,
      channelName: item.booking.channel.name,
      issuedLocal: instantToLocal(t.issuedAt, this.timeZone()),
    };
    return {
      ...summary,
      face,
      company: { tradeName: this.cls.get('tenant')?.tradeName ?? '' },
      booking: { id: item.booking.id, code: item.booking.code },
      trip: { id: item.trip.id, code: item.trip.code },
      fromSeq: item.originSeq,
      toSeq: item.destinationSeq,
      origin: origin?.location.name ?? '',
      destination: destination?.location.name ?? '',
      departureAt: departureAt.toISOString(),
      travelDate: this.localDate(departureAt),
      passenger: {
        givenNames: item.givenNames,
        lastNames: item.lastNames,
        docType: item.docType,
        docNumberMasked,
        age: item.age,
      },
      infant: item.infant,
      resourceCode: item.resourceCode,
      zoneCode: item.zoneCode,
      priceClassCode: item.priceClassCode,
      currency: 'PEN',
      amount,
      channel: { name: item.booking.channel.name },
    };
  }

  /** «Asiento 2C», «Cama C1-1», «Camarote C1» o el nombre de la zona por personas. */
  private async placeName(
    tx: Tx,
    item: { tripId: string; resourceCode: string | null; zoneCode: string | null },
    layoutVersionId: string | null,
  ): Promise<string> {
    if (item.resourceCode !== null) {
      const resource = await tx.tripResource.findFirst({
        where: { tripId: item.tripId, code: item.resourceCode },
        select: { kind: true },
      });
      const kind = resource?.kind;
      const noun =
        kind === 'SEAT' ? 'Asiento ' : kind === 'BED' ? 'Cama ' : kind === 'CABIN' ? 'Camarote ' : '';
      return `${noun}${item.resourceCode}`;
    }
    const zone = layoutVersionId
      ? await tx.layoutZone.findFirst({
          where: { layoutVersionId, code: item.zoneCode ?? '' },
          select: { name: true },
        })
      : null;
    return zone?.name ?? item.zoneCode ?? '';
  }

  private timeZone(): string {
    return this.cls.get('tenant')?.timezone ?? DEFAULT_TIMEZONE;
  }

  private localDate(d: Date): string {
    return instantToLocal(d, this.timeZone()).slice(0, 10);
  }
}

function ticketCode(): string {
  return Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}
