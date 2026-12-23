import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  ManifestContentSchema,
  type IssueManifestRequest,
  type Manifest,
  type ManifestContent,
  type ManifestSummary,
} from '@yebo/contracts';
import { z } from 'zod';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { actorNames } from '../boarding/actor-names';
import { byStopAndName, minorOf } from '../boarding/boarding.service';
import { CustomersService } from '../customers/customers.service';
import { FleetContext } from '../fleet/fleet-context';
import { UserDirectoryService } from '../identity/user-directory.service';
import { TenantDirectoryService } from '../tenancy/tenant-directory.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Manifiesto no encontrado', 404);
const TRIP_NOT_FOUND = () => new AppError('NOT_FOUND', 'Viaje no encontrado', 404);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const aad = (id: string) => `manifests.content:${id}`;

const SUMMARY_SELECT = {
  id: true,
  tripId: true,
  stopSeq: true,
  version: true,
  passengerCount: true,
  issuedAt: true,
  issuedByKind: true,
  issuedById: true,
} as const satisfies Prisma.ManifestSelect;
type SummaryRow = Prisma.ManifestGetPayload<{ select: typeof SUMMARY_SELECT }>;

/**
 * Manifiesto de pasajeros (Fase 8.5; F8-Q9); el de carga (10.3c, tipo CARGO) está en el módulo de carga. Lista a quien viaja: los boletos vigentes de paradas que aún no salen y los
 * embarcados de las que ya salieron (ni no presentados ni denegados). El contenido, con los documentos completos, se
 * guarda cifrado y ligado a su fila; emitirlo o verlo deja una fila por pasajero en el registro de accesos.
 */
@Injectable()
export class ManifestsService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly crypto: FieldEncryption,
    private readonly customers: CustomersService,
    private readonly tenants: TenantDirectoryService,
    private readonly directory: UserDirectoryService,
  ) {}

  async issue(tripId: string, input: IssueManifestRequest): Promise<Manifest> {
    if (!UUID.safeParse(tripId).success) throw TRIP_NOT_FOUND();
    const company = await this.tenants.legalIdentity(this.ctx.tenantId());
    return this.db.transaction(async (tx) => {
      // El viaje, en exclusiva: las versiones son consecutivas y nadie embarca ni sale mientras se arma.
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text AS status FROM trips WHERE id = ${tripId}::uuid FOR UPDATE`;
      if (!locked) throw TRIP_NOT_FOUND();
      if (!['OPEN_FOR_SALE', 'DEPARTED', 'ARRIVED'].includes(locked.status)) {
        throw conflict(
          locked.status === 'CANCELLED' ? 'El viaje está cancelado' : 'El viaje aún no está a la venta',
        );
      }
      const { content, customerIds } = await this.build(tx, tripId, input, company);
      if (content.passengers.length === 0) throw conflict('No hay pasajeros que listar en el manifiesto');
      const last = await tx.manifest.findFirst({
        where: { tripId, type: 'PASSENGER', stopSeq: input.stopSeq },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      const id = randomUUID();
      const enc = this.crypto.encrypt(Buffer.from(JSON.stringify(content), 'utf8'), aad(id));
      const actor = this.ctx.actor();
      const row = await tx.manifest.create({
        data: {
          id,
          tenantId: this.ctx.tenantId(),
          type: 'PASSENGER',
          tripId,
          stopSeq: input.stopSeq,
          version: (last?.version ?? 0) + 1,
          passengerCount: content.passengers.length,
          contentCiphertext: new Uint8Array(enc.ciphertext),
          keyVersion: enc.keyVersion,
          issuedByKind: actor.kind,
          issuedById: actor.id,
          issuedAt: this.ctx.now(),
        },
        select: SUMMARY_SELECT,
      });
      await this.customers.logAccessIn(tx, customerIds, 'DOC_NUMBER', 'MANIFEST');
      const by = await this.issuers(tx, [row]);
      return { ...this.summary(row, true, by), content };
    });
  }

  /** Todas las versiones del viaje (sin su contenido), las más recientes primero. */
  async list(tripId: string): Promise<ManifestSummary[]> {
    if (!UUID.safeParse(tripId).success) throw TRIP_NOT_FOUND();
    return this.db.transaction(async (tx) => {
      if (!(await tx.trip.findFirst({ where: { id: tripId }, select: { id: true } }))) throw TRIP_NOT_FOUND();
      const rows = await tx.manifest.findMany({
        where: { tripId, type: 'PASSENGER' },
        orderBy: [{ issuedAt: 'desc' }, { version: 'desc' }],
        select: SUMMARY_SELECT,
      });
      const latest = new Map<number | null, number>();
      for (const r of rows) latest.set(r.stopSeq, Math.max(latest.get(r.stopSeq) ?? 0, r.version));
      const by = await this.issuers(tx, rows);
      return rows.map((r) => this.summary(r, latest.get(r.stopSeq) === r.version, by));
    });
  }

  async get(id: string): Promise<Manifest> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const row = await tx.manifest.findFirst({
        where: { id, type: 'PASSENGER' },
        select: { ...SUMMARY_SELECT, contentCiphertext: true, keyVersion: true },
      });
      if (!row) throw NOT_FOUND();
      const content = ManifestContentSchema.parse(
        JSON.parse(
          this.crypto
            .decrypt({ ciphertext: Buffer.from(row.contentCiphertext), keyVersion: row.keyVersion }, aad(id))
            .toString('utf8'),
        ),
      );
      const newer = await tx.manifest.count({
        where: { tripId: row.tripId, type: 'PASSENGER', stopSeq: row.stopSeq, version: { gt: row.version } },
      });
      // A quién corresponde cada boleto listado, para el registro de accesos (el contenido no lleva ids de clientes).
      const items = await tx.bookingItem.findMany({
        where: { tickets: { some: { code: { in: content.passengers.map((p) => p.ticketCode) } } } },
        select: { customerId: true, infant: { select: { customerId: true } } },
      });
      await this.customers.logAccessIn(tx, items.flatMap(customersOf), 'DOC_NUMBER', 'MANIFEST');
      const by = await this.issuers(tx, [row]);
      return { ...this.summary(row, newer === 0, by), content };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async build(
    tx: Tx,
    tripId: string,
    input: IssueManifestRequest,
    company: ManifestContent['company'],
  ): Promise<{ content: ManifestContent; customerIds: string[] }> {
    const trip = await tx.trip.findFirstOrThrow({
      where: { id: tripId },
      select: {
        code: true,
        plannedDepartureAt: true,
        route: { select: { name: true, modality: true } },
        vehicle: { select: { code: true, name: true, registrationId: true } },
        stops: { orderBy: { seq: 'asc' }, include: { location: { select: { name: true } } } },
      },
    });
    const stop = input.stopSeq === null ? null : trip.stops[input.stopSeq];
    if (stop === undefined) throw new AppError('VALIDATION_FAILED', 'Esa parada no es del viaje', 400);
    const name = (seq: number) => trip.stops[seq]?.location.name ?? '';
    const departed = trip.stops.filter((s) => s.actualDepartureAt !== null).map((s) => s.seq);
    const tickets = await tx.ticket.findMany({
      where: {
        bookingItem: { tripId, ...(input.stopSeq === null ? {} : { originSeq: input.stopSeq }) },
        OR: [{ status: 'BOARDED' }, { status: 'ISSUED', bookingItem: { originSeq: { notIn: departed } } }],
      },
      orderBy: { id: 'asc' },
      select: { code: true, status: true, bookingItem: { include: { infant: true } } },
    });
    tickets.sort((x, y) => byStopAndName(x.bookingItem, y.bookingItem));
    const doc = (bytes: Uint8Array, keyVersion: number, of: string) =>
      this.crypto.decrypt({ ciphertext: Buffer.from(bytes), keyVersion }, of).toString('utf8');
    const passengers = tickets.map(
      ({ code, status, bookingItem: i }): ManifestContent['passengers'][number] => ({
        ticketCode: code,
        givenNames: i.givenNames,
        lastNames: i.lastNames,
        docType: i.docType,
        docNumber: doc(i.docNumberCiphertext, i.keyVersion, `booking_items.doc_number:${i.id}`),
        nationality: i.nationality,
        sex: i.sex,
        age: i.age,
        origin: name(i.originSeq),
        destination: name(i.destinationSeq),
        place: i.resourceCode ?? i.zoneCode ?? '',
        boarded: status === 'BOARDED',
        minor: minorOf(i),
        infant: i.infant
          ? {
              givenNames: i.infant.givenNames,
              lastNames: i.infant.lastNames,
              docType: i.infant.docType,
              docNumber: doc(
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
      }),
    );
    return {
      content: {
        company,
        trip: {
          code: trip.code,
          route: trip.route.name,
          modality: trip.route.modality,
          plannedDepartureAt: (stop?.plannedDepartureAt ?? trip.plannedDepartureAt).toISOString(),
          stop: stop ? { seq: stop.seq, name: stop.location.name } : null,
        },
        vehicle: trip.vehicle
          ? { code: trip.vehicle.code, name: trip.vehicle.name, registration: trip.vehicle.registrationId }
          : null,
        crew: input.crew,
        passengers,
        persons: passengers.length + passengers.filter((p) => p.infant).length,
      },
      customerIds: tickets.flatMap((t) => customersOf(t.bookingItem)),
    };
  }

  private async issuers(tx: Tx, rows: SummaryRow[]): Promise<(row: SummaryRow) => string | null> {
    const actor = (r: SummaryRow) => ({ kind: r.issuedByKind, id: r.issuedById });
    const names = await actorNames(tx, this.directory, rows.map(actor));
    return (r) => names(actor(r));
  }

  private summary(r: SummaryRow, current: boolean, by: (row: SummaryRow) => string | null): ManifestSummary {
    return {
      id: r.id,
      tripId: r.tripId,
      stopSeq: r.stopSeq,
      version: r.version,
      current,
      passengerCount: r.passengerCount,
      issuedAt: r.issuedAt.toISOString(),
      issuedBy: by(r),
    };
  }
}

const customersOf = (i: { customerId: string; infant: { customerId: string } | null }): string[] =>
  i.infant ? [i.customerId, i.infant.customerId] : [i.customerId];
