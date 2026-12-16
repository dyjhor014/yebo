import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  CargoFitSchema,
  CargoManifestContentSchema,
  cargoLabel,
  isVehicleKind,
  parseCargoCode,
  type CargoManifest,
  type CargoManifestContent,
  type CargoManifestSummary,
  type IssueCargoManifestRequest,
} from '@yebo/contracts';
import { z } from 'zod';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { actorNames } from '../boarding/actor-names';
import { FleetContext } from '../fleet/fleet-context';
import { UserDirectoryService } from '../identity/user-directory.service';
import { ShipmentPeople } from '../shipments/shipment-people';
import { TenantDirectoryService } from '../tenancy/tenant-directory.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Manifiesto no encontrado', 404);
const TRIP_NOT_FOUND = () => new AppError('NOT_FOUND', 'Viaje no encontrado', 404);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const aad = (id: string) => `manifests.content:${id}`;
const PARTIES = 'cargo_order_parties';

const SUMMARY_SELECT = {
  id: true,
  tripId: true,
  stopSeq: true,
  version: true,
  cargoLineCount: true,
  issuedAt: true,
  issuedByKind: true,
  issuedById: true,
} as const satisfies Prisma.ManifestSelect;
type SummaryRow = Prisma.ManifestGetPayload<{ select: typeof SUMMARY_SELECT }>;

/**
 * Manifiesto de carga y de vehículos (Fase 10.3c; F10-Q15), con el mismo manejo que el de pasajeros (8.5): por viaje o
 * parada, versiones consecutivas, contenido cifrado y ligado a su fila. Lista lo confirmado de cada viaje (lo que no se
 * cargó a tiempo ya se liberó al salir): lo que aún sube y lo que ya va o fue cargado. Emitirlo o verlo deja una fila por
 * remitente y consignatario listado en el registro de accesos (sus documentos van completos).
 */
@Injectable()
export class CargoManifestsService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly crypto: FieldEncryption,
    private readonly people: ShipmentPeople,
    private readonly tenants: TenantDirectoryService,
    private readonly directory: UserDirectoryService,
  ) {}

  async issue(tripId: string, input: IssueCargoManifestRequest): Promise<CargoManifest> {
    if (!UUID.safeParse(tripId).success) throw TRIP_NOT_FOUND();
    const company = await this.tenants.legalIdentity(this.ctx.tenantId());
    return this.db.transaction(async (tx) => {
      // El viaje, en exclusiva: las versiones son consecutivas y nadie carga, asigna ni sale mientras se arma.
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text AS status FROM trips WHERE id = ${tripId}::uuid FOR UPDATE`;
      if (!locked) throw TRIP_NOT_FOUND();
      if (!['OPEN_FOR_SALE', 'DEPARTED', 'ARRIVED'].includes(locked.status)) {
        throw conflict(
          locked.status === 'CANCELLED' ? 'El viaje está cancelado' : 'El viaje aún no está a la venta',
        );
      }
      const { content, partyIds } = await this.build(tx, tripId, input, company);
      if (content.lines.length === 0) throw conflict('No hay carga ni vehículos que listar en el manifiesto');
      const last = await tx.manifest.findFirst({
        where: { tripId, type: 'CARGO', stopSeq: input.stopSeq },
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
          type: 'CARGO',
          tripId,
          stopSeq: input.stopSeq,
          version: (last?.version ?? 0) + 1,
          passengerCount: 0,
          cargoLineCount: content.lines.length,
          contentCiphertext: new Uint8Array(enc.ciphertext),
          keyVersion: enc.keyVersion,
          issuedByKind: actor.kind,
          issuedById: actor.id,
          issuedAt: this.ctx.now(),
        },
        select: SUMMARY_SELECT,
      });
      await this.logAccess(tx, partyIds);
      const by = await this.issuers(tx, [row]);
      return { ...this.summary(row, true, by), content };
    });
  }

  /** Todas las versiones del viaje (sin su contenido), las más recientes primero. */
  async list(tripId: string): Promise<CargoManifestSummary[]> {
    if (!UUID.safeParse(tripId).success) throw TRIP_NOT_FOUND();
    return this.db.transaction(async (tx) => {
      if (!(await tx.trip.findFirst({ where: { id: tripId }, select: { id: true } }))) throw TRIP_NOT_FOUND();
      const rows = await tx.manifest.findMany({
        where: { tripId, type: 'CARGO' },
        orderBy: [{ issuedAt: 'desc' }, { version: 'desc' }],
        select: SUMMARY_SELECT,
      });
      const latest = new Map<number | null, number>();
      for (const r of rows) latest.set(r.stopSeq, Math.max(latest.get(r.stopSeq) ?? 0, r.version));
      const by = await this.issuers(tx, rows);
      return rows.map((r) => this.summary(r, latest.get(r.stopSeq) === r.version, by));
    });
  }

  async get(id: string): Promise<CargoManifest> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const row = await tx.manifest.findFirst({
        where: { id, type: 'CARGO' },
        select: { ...SUMMARY_SELECT, contentCiphertext: true, keyVersion: true },
      });
      if (!row) throw NOT_FOUND();
      const content = CargoManifestContentSchema.parse(
        JSON.parse(
          this.crypto
            .decrypt({ ciphertext: Buffer.from(row.contentCiphertext), keyVersion: row.keyVersion }, aad(id))
            .toString('utf8'),
        ),
      );
      const newer = await tx.manifest.count({
        where: { tripId: row.tripId, type: 'CARGO', stopSeq: row.stopSeq, version: { gt: row.version } },
      });
      // A quién corresponde cada pedido listado, para el registro de accesos (el contenido no lleva ids).
      const codes = [...new Set(content.lines.map((l) => parseCargoCode(l.orderLabel) ?? ''))];
      const parties = await tx.cargoOrderParty.findMany({
        where: { order: { code: { in: codes } } },
        select: { id: true },
      });
      await this.logAccess(
        tx,
        parties.map((p) => p.id),
      );
      const by = await this.issuers(tx, [row]);
      return { ...this.summary(row, newer === 0, by), content };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async build(
    tx: Tx,
    tripId: string,
    input: IssueCargoManifestRequest,
    company: CargoManifestContent['company'],
  ): Promise<{ content: CargoManifestContent; partyIds: string[] }> {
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
    const assignments = await tx.cargoAssignment.findMany({
      where: { tripId, status: 'CONFIRMED', ...(input.stopSeq === null ? {} : { fromSeq: input.stopSeq }) },
      select: {
        fromSeq: true,
        toSeq: true,
        fit: true,
        slotCodes: true,
        loadedAt: true,
        unloadedAt: true,
        item: true,
        order: { select: { code: true, parties: true } },
      },
    });
    assignments.sort(
      (x, y) => x.fromSeq - y.fromSeq || x.order.code.localeCompare(y.order.code) || x.item.seq - y.item.seq,
    );
    const party = (o: (typeof assignments)[number]['order'], role: 'SENDER' | 'RECIPIENT') => {
      const p = o.parties.find((x) => x.role === role);
      if (!p) throw new Error('Un pedido de carga tiene remitente y consignatario');
      return {
        docType: p.docType,
        docNumber: this.people.decrypt(PARTIES, 'doc_number', p.id, p.docNumberCiphertext, p.keyVersion),
        givenNames: p.givenNames,
        lastNames: p.lastNames,
      };
    };
    let weight = new Prisma.Decimal(0);
    const lines = assignments.map((a): CargoManifestContent['lines'][number] => {
      const i = a.item;
      const total = i.unitWeightKg.mul(i.quantity);
      weight = weight.add(total);
      return {
        orderLabel: cargoLabel(a.order.code),
        itemSeq: i.seq,
        kind: i.kind,
        description: i.description,
        quantity: i.quantity,
        unitWeightKg: i.unitWeightKg.toFixed(3),
        totalWeightKg: total.toFixed(3),
        lengthCm: i.lengthCm,
        widthCm: i.widthCm,
        heightCm: i.heightCm,
        vehicle:
          isVehicleKind(i.kind) && i.plate
            ? {
                plate: i.plate,
                brand: i.brand ?? '',
                model: i.model ?? '',
                color: i.color ?? '',
                vin: i.vin,
                ownershipCard: i.ownershipCard,
              }
            : null,
        sender: party(a.order, 'SENDER'),
        recipient: party(a.order, 'RECIPIENT'),
        origin: name(a.fromSeq),
        destination: name(a.toSeq),
        // El nombre de la zona, como lo lee quien revisa la carga (10.5c).
        zone: CargoFitSchema.parse(a.fit).zone.name,
        slots: a.slotCodes,
        loaded: a.loadedAt !== null,
        unloaded: a.unloadedAt !== null,
      };
    });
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
        lines,
        totals: {
          lines: lines.length,
          units: lines.reduce((n, l) => n + l.quantity, 0),
          vehicles: lines.filter((l) => l.vehicle !== null).length,
          weightKg: weight.toFixed(3),
        },
      },
      partyIds: [...new Set(assignments.flatMap((a) => a.order.parties.map((p) => p.id)))],
    };
  }

  /** Una fila por persona listada: su documento completo va en el manifiesto. */
  private async logAccess(tx: Tx, partyIds: string[]): Promise<void> {
    if (partyIds.length === 0) return;
    const actor = this.ctx.actor();
    await tx.personalDataAccessLog.createMany({
      data: partyIds.map((id) => ({
        tenantId: this.ctx.tenantId(),
        cargoOrderPartyId: id,
        field: 'DOC_NUMBER' as const,
        purpose: 'MANIFEST' as const,
        actorKind: actor.kind,
        actorId: actor.id,
      })),
    });
  }

  private async issuers(tx: Tx, rows: SummaryRow[]): Promise<(row: SummaryRow) => string | null> {
    const actor = (r: SummaryRow) => ({ kind: r.issuedByKind, id: r.issuedById });
    const names = await actorNames(tx, this.directory, rows.map(actor));
    return (r) => names(actor(r));
  }

  private summary(
    r: SummaryRow,
    current: boolean,
    by: (row: SummaryRow) => string | null,
  ): CargoManifestSummary {
    return {
      id: r.id,
      tripId: r.tripId,
      stopSeq: r.stopSeq,
      version: r.version,
      current,
      lineCount: r.cargoLineCount,
      issuedAt: r.issuedAt.toISOString(),
      issuedBy: by(r),
    };
  }
}
