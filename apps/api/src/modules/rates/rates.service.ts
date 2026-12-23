import { Injectable } from '@nestjs/common';
import {
  CARGO_ONLY_BASES,
  RateQuoteError,
  computeRateQuote,
  type Place,
  type RatePackage,
  type PublishRateDraftRequest,
  type RateDraft,
  type RateQuote,
  type RateQuoteRequest,
  type RateService,
  type RateTable,
  type RateVersion,
  type RateVersionPhase,
  type SaveRateDraftRequest,
} from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { EffectiveModulesService } from '../access/effective-modules.service';
import { FleetContext } from '../fleet/fleet-context';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Recurso no encontrado', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
/** Un número que no cabe en un entero de la base no es de ninguna versión. */
const assertVersionNumber = (n: number) => {
  if (n < 1 || n > 2_147_483_647) throw NOT_FOUND();
};
const day = (d: string) => new Date(`${d}T00:00:00Z`);
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const human = (d: string) => d.split('-').reverse().join('/');
const STALE = 'Otra persona cambió el borrador: vuelve a abrirlo antes de guardar';
/** El módulo que habilita los tarifarios de cada servicio (10.1). */
const MODULE_OF: Record<RateService, string> = { PARCEL: 'PARCELS', CARGO: 'CARGO' };
const SERVICE_NAME: Record<RateService, string> = { PARCEL: 'encomiendas', CARGO: 'carga' };
/** Cotizar con la cantidad de cada renglón (la carga, 10.1); la API pública cotiza bultos sueltos. */
export type RateQuoteInput = Omit<RateQuoteRequest, 'packages'> & { packages: readonly RatePackage[] };

const VERSION_SELECT = {
  id: true,
  version: true,
  revision: true,
  status: true,
  chargeBasis: true,
  validFrom: true,
  publishedAt: true,
  _count: { select: { rules: true } },
} as const satisfies Prisma.RateTableVersionSelect;
const TABLE_INCLUDE = {
  versions: { orderBy: { version: 'desc' }, select: VERSION_SELECT },
} as const satisfies Prisma.RateTableInclude;
type TableRow = Prisma.RateTableGetPayload<{ include: typeof TABLE_INCLUDE }>;
const FULL_INCLUDE = { rules: { orderBy: { seq: 'asc' } } } as const satisfies Prisma.RateTableVersionInclude;
type FullVersion = Prisma.RateTableVersionGetPayload<{ include: typeof FULL_INCLUDE }>;

/**
 * Tarifario de encomiendas (Fase 9.1; data-dictionary §9; F9-Q1 a F9-Q3).
 * - Un tarifario tiene un borrador (se guarda entero, con revisión) y versiones publicadas que no cambian (ADR-010).
 * - En una fecha vale la publicada de inicio más reciente ya llegado; a igual inicio, la de número mayor: un error se
 *   corrige el mismo día publicando otra. Una que aún no empieza se anula; nada se publica hacia atrás.
 * - El cálculo es el de `@yebo/contracts` (`computeRateQuote`), el mismo que usará la recepción (9.2).
 * - Fase 10.1: un tarifario es de encomiendas o de carga (no cambia). Cada uno exige su módulo (PARCELS o CARGO): los
 *   de un servicio sin módulo no se listan ni se usan (404). El metro lineal es solo de los de carga.
 */
@Injectable()
export class RatesService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly modules: EffectiveModulesService,
  ) {}

  /** Los tarifarios de los servicios que la empresa tiene habilitados; con `service`, solo los de ese. */
  async list(service?: RateService): Promise<RateTable[]> {
    const services = await this.enabledServices();
    const rows = await this.db.transaction((tx) =>
      tx.rateTable.findMany({
        where: { service: { in: service ? services.filter((s) => s === service) : services } },
        orderBy: [{ name: 'asc' }],
        include: TABLE_INCLUDE,
      }),
    );
    return rows.map((r) => this.toTable(r));
  }

  /** Ubicaciones activas, para elegir el par de una regla sin gestionar ubicaciones. */
  async places(): Promise<Place[]> {
    return this.db.transaction((tx) =>
      tx.location.findMany({
        where: { archivedAt: null },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true },
      }),
    );
  }

  async get(id: string): Promise<RateTable> {
    const services = await this.enabledServices();
    return this.db.transaction((tx) => this.view(tx, id, services));
  }

  async create(name: string, service: RateService = 'PARCEL'): Promise<RateTable> {
    const services = await this.enabledServices();
    if (!services.includes(service)) {
      throw new AppError(
        'MODULE_NOT_ENABLED',
        `La empresa no tiene habilitado el módulo de ${SERVICE_NAME[service]}`,
        403,
      );
    }
    return this.named(name, () =>
      this.db.transaction(async (tx) => {
        const { id } = await tx.rateTable.create({
          data: { tenantId: this.ctx.tenantId(), name, service },
          select: { id: true },
        });
        return this.view(tx, id, services);
      }),
    );
  }

  async rename(id: string, name: string): Promise<RateTable> {
    return this.named(name, () => this.change(id, { name }));
  }

  async archive(id: string, archived: boolean): Promise<RateTable> {
    return this.change(id, { archivedAt: archived ? this.ctx.now() : null });
  }

  async version(id: string, version: number): Promise<RateVersion> {
    assertVersionNumber(version);
    const services = await this.enabledServices();
    return this.db.transaction(async (tx) => {
      const table = await this.view(tx, id, services);
      const row = await tx.rateTableVersion.findFirst({
        where: { rateTableId: id, version },
        include: FULL_INCLUDE,
      });
      if (!row) throw NOT_FOUND();
      return this.toVersion(row, table);
    });
  }

  /** Crea o reemplaza el borrador, entero. Con la revisión que se leyó: si otro lo guardó antes, 409. */
  async saveDraft(id: string, { revision, draft }: SaveRateDraftRequest): Promise<RateVersion> {
    const services = await this.enabledServices();
    return this.db.transaction(async (tx) => {
      const service = await this.lockTable(tx, id, services);
      if (service !== 'CARGO' && CARGO_ONLY_BASES.includes(draft.chargeBasis)) {
        throw invalid('El metro lineal es solo de los tarifarios de carga');
      }
      await this.assertReferences(tx, draft);
      const current = await tx.rateTableVersion.findFirst({
        where: { rateTableId: id, status: 'DRAFT' },
        select: { id: true, version: true, revision: true },
      });
      if ((current?.revision ?? null) !== revision) throw conflict(STALE);
      const data = {
        chargeBasis: draft.chargeBasis,
        volumetricFactor: draft.volumetricFactor,
        weightStep: draft.weightStep,
        volumeStep: draft.volumeStep,
        amountStep: draft.amountStep,
        linearStep: draft.linearStep,
        minCharge: draft.minCharge,
      };
      const tenantId = this.ctx.tenantId();
      let versionId: string;
      if (current) {
        versionId = current.id;
        await tx.rateRule.deleteMany({ where: { versionId } });
        await tx.rateTableVersion.update({
          where: { id: versionId },
          data: { ...data, revision: current.revision + 1 },
          select: { id: true },
        });
      } else {
        const last = await tx.rateTableVersion.aggregate({
          where: { rateTableId: id },
          _max: { version: true },
        });
        versionId = (
          await tx.rateTableVersion.create({
            data: { tenantId, rateTableId: id, version: (last._max.version ?? 0) + 1, ...data },
            select: { id: true },
          })
        ).id;
      }
      await tx.rateRule.createMany({
        data: draft.rules.map((r, seq) => ({ tenantId, versionId, seq, ...r })),
      });
      return this.fullById(tx, id, versionId, services);
    });
  }

  /** Publica el borrador desde una fecha (hoy o después). */
  async publish(id: string, input: PublishRateDraftRequest): Promise<RateVersion> {
    if (input.validFrom < this.ctx.today()) {
      throw invalid('La vigencia empieza hoy o más adelante: el pasado no cambia');
    }
    const services = await this.enabledServices();
    return this.db.transaction(async (tx) => {
      await this.lockTable(tx, id, services);
      const row = await tx.rateTableVersion.findFirst({
        where: { rateTableId: id, status: 'DRAFT' },
        include: FULL_INCLUDE,
      });
      if (!row) throw conflict('No hay un borrador para publicar');
      if (row.revision !== input.revision) throw conflict(STALE);
      // Entre guardar y publicar se pudo archivar una ubicación o una categoría.
      await this.assertReferences(tx, toDraft(row));
      await tx.rateTableVersion.update({
        where: { id: row.id },
        data: { status: 'PUBLISHED', validFrom: day(input.validFrom), publishedAt: this.ctx.now() },
        select: { id: true },
      });
      return this.fullById(tx, id, row.id, services);
    });
  }

  /** Descarta el borrador o anula una publicada que aún no empieza. */
  async cancel(id: string, version: number): Promise<RateVersion> {
    assertVersionNumber(version);
    const services = await this.enabledServices();
    return this.db.transaction(async (tx) => {
      await this.lockTable(tx, id, services, true);
      const row = await tx.rateTableVersion.findFirst({
        where: { rateTableId: id, version },
        select: { id: true, status: true, validFrom: true },
      });
      if (!row) throw NOT_FOUND();
      if (row.status === 'CANCELLED') throw conflict('Esa versión ya está anulada');
      if (row.validFrom && isoDate(row.validFrom) <= this.ctx.today()) {
        throw conflict('Esa versión ya empezó: publica otra en vez de anularla');
      }
      await tx.rateTableVersion.update({
        where: { id: row.id },
        data: { status: 'CANCELLED', cancelledAt: this.ctx.now() },
        select: { id: true },
      });
      return this.fullById(tx, id, row.id, services);
    });
  }

  async quote(id: string, q: RateQuoteRequest): Promise<RateQuote> {
    const services = await this.enabledServices();
    return this.db.transaction(async (tx) => {
      const table = await tx.rateTable.findFirst({ where: { id }, select: { service: true } });
      if (!table || !services.includes(table.service as RateService)) throw NOT_FOUND();
      return this.quoteIn(tx, id, q, table.service as RateService);
    });
  }

  /**
   * Cotiza en la transacción del llamador (la recepción, 9.2, y la carga, 10.1, congelan el resultado). `service`: el
   * tarifario debe ser de ese servicio (uno de encomiendas no cotiza carga, ni al revés).
   */
  async quoteIn(tx: Tx, id: string, q: RateQuoteInput, service: RateService): Promise<RateQuote> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const table = await tx.rateTable.findFirst({
      where: { id },
      select: { archivedAt: true, service: true },
    });
    if (!table) throw NOT_FOUND();
    if (table.service !== service) {
      throw invalid(`Ese tarifario no es de ${SERVICE_NAME[service]}`);
    }
    if (table.archivedAt) throw conflict('El tarifario está archivado');
    const date = q.date ?? this.ctx.today();
    const names = await this.locationNames(tx, [q.originLocationId, q.destinationLocationId]);
    const from = names.get(q.originLocationId);
    const to = names.get(q.destinationLocationId);
    if (!from || !to) throw invalid('El origen o el destino no es una ubicación activa de la empresa');
    const ids = [...new Set(q.packages.flatMap((p) => (p.goodsCategoryId ? [p.goodsCategoryId] : [])))];
    const categories = new Map(
      (
        await tx.goodsCategory.findMany({
          where: { id: { in: ids }, archivedAt: null },
          select: { id: true, name: true, accepted: true },
        })
      ).map((c) => [c.id, c]),
    );
    if (categories.size !== ids.length)
      throw invalid('Una de las categorías no es de la empresa o está archivada');
    const refused = [...categories.values()].find((c) => !c.accepted);
    if (refused) throw conflict(`La empresa no recibe «${refused.name}»`);

    const row = await tx.rateTableVersion.findFirst({
      where: q.draft
        ? { rateTableId: id, status: 'DRAFT' }
        : { rateTableId: id, status: 'PUBLISHED', validFrom: { lte: day(date) } },
      orderBy: [{ validFrom: 'desc' }, { version: 'desc' }],
      include: FULL_INCLUDE,
    });
    if (!row) {
      throw conflict(
        q.draft
          ? 'El tarifario no tiene un borrador'
          : `El tarifario no tiene una versión vigente el ${human(date)}`,
      );
    }
    try {
      return {
        rateTableId: id,
        versionId: row.id,
        version: row.version,
        chargeBasis: row.chargeBasis,
        currency: row.currency,
        volumetricFactor: row.volumetricFactor,
        amountStep: toDraft(row).amountStep,
        ...computeRateQuote({ ...toDraft(row), rules: row.rules.map(toRule) }, q),
      };
    } catch (e) {
      if (!(e instanceof RateQuoteError)) throw e;
      if (e.reason === 'DIMENSIONS_REQUIRED') {
        throw invalid(
          `Faltan las medidas ${service === 'CARGO' ? 'del renglón' : 'del bulto'} ${(e.index ?? 0) + 1}: ` +
            `este tarifario cobra ${row.chargeBasis === 'LINEAR' ? 'el largo' : 'el volumen'}`,
        );
      }
      const category = e.goodsCategoryId ? categories.get(e.goodsCategoryId)?.name : null;
      throw conflict(
        `No hay tarifa de ${from} a ${to}${category ? ` para «${category}»` : ''} con ese peso o volumen`,
      );
    }
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async named(name: string, run: () => Promise<RateTable>): Promise<RateTable> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict(`Ya hay un tarifario que se llama «${name}»`);
      }
      throw e;
    }
  }

  private async change(id: string, data: Prisma.RateTableUpdateManyMutationInput): Promise<RateTable> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const services = await this.enabledServices();
    return this.db.transaction(async (tx) => {
      const { count } = await tx.rateTable.updateMany({
        where: { id, service: { in: services } },
        data,
      });
      if (count !== 1) throw NOT_FOUND();
      return this.view(tx, id, services);
    });
  }

  /** Servicios con tarifario cuyo módulo está habilitado. */
  private async enabledServices(): Promise<RateService[]> {
    const enabled = await this.modules.current();
    return (Object.keys(MODULE_OF) as RateService[]).filter((s) => enabled.has(MODULE_OF[s]));
  }

  /** Las operaciones sobre las versiones de un tarifario se hacen de una en una. Devuelve su servicio. */
  private async lockTable(
    tx: Tx,
    id: string,
    services: readonly RateService[],
    allowArchived = false,
  ): Promise<RateService> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const [row] = await tx.$queryRaw<{ archived: boolean; service: RateService }[]>`
      SELECT archived_at IS NOT NULL AS archived, service::text AS service
        FROM rate_tables WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row || !services.includes(row.service)) throw NOT_FOUND();
    if (row.archived && !allowArchived)
      throw conflict('El tarifario está archivado: restáuralo antes de cambiarlo');
    return row.service;
  }

  private async locationNames(tx: Tx, ids: string[]): Promise<Map<string, string>> {
    const rows = await tx.location.findMany({
      where: { id: { in: ids }, archivedAt: null },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** Las ubicaciones y categorías de las reglas son de la empresa y no están archivadas. */
  private async assertReferences(tx: Tx, draft: RateDraft): Promise<void> {
    const locations = [
      ...new Set(
        draft.rules.flatMap((r) => [r.originLocationId, r.destinationLocationId]).filter((x) => x !== null),
      ),
    ];
    if ((await this.locationNames(tx, locations)).size !== locations.length) {
      throw invalid('Una de las ubicaciones de las reglas no es de la empresa o está archivada');
    }
    const categories = [...new Set(draft.rules.map((r) => r.goodsCategoryId).filter((x) => x !== null))];
    const found = await tx.goodsCategory.count({ where: { id: { in: categories }, archivedAt: null } });
    if (found !== categories.length) {
      throw invalid('Una de las categorías de las reglas no es de la empresa o está archivada');
    }
  }

  private async view(tx: Tx, id: string, services: readonly RateService[]): Promise<RateTable> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const row = await tx.rateTable.findFirst({
      where: { id, service: { in: [...services] } },
      include: TABLE_INCLUDE,
    });
    if (!row) throw NOT_FOUND();
    return this.toTable(row);
  }

  private async fullById(
    tx: Tx,
    tableId: string,
    versionId: string,
    services: readonly RateService[],
  ): Promise<RateVersion> {
    const row = await tx.rateTableVersion.findFirst({ where: { id: versionId }, include: FULL_INCLUDE });
    if (!row) throw NOT_FOUND();
    return this.toVersion(row, await this.view(tx, tableId, services));
  }

  private toTable(r: TableRow): RateTable {
    const today = this.ctx.today();
    // La que vale hoy: inicio más reciente ya llegado y, a igual inicio, número mayor (la misma regla que la cotización).
    const started = r.versions
      .filter((v) => v.status === 'PUBLISHED' && v.validFrom && isoDate(v.validFrom) <= today)
      .sort((a, b) => Number(b.validFrom) - Number(a.validFrom) || b.version - a.version);
    const currentId = started[0]?.id;
    const phase = (v: TableRow['versions'][number]): RateVersionPhase =>
      v.status !== 'PUBLISHED'
        ? v.status
        : v.id === currentId
          ? 'CURRENT'
          : v.validFrom && isoDate(v.validFrom) > today
            ? 'SCHEDULED'
            : 'PAST';
    return {
      id: r.id,
      name: r.name,
      service: r.service as RateService,
      archived: r.archivedAt !== null,
      versions: r.versions.map((v) => ({
        id: v.id,
        version: v.version,
        revision: v.revision,
        phase: phase(v),
        chargeBasis: v.chargeBasis,
        validFrom: v.validFrom ? isoDate(v.validFrom) : null,
        publishedAt: v.publishedAt?.toISOString() ?? null,
        rules: v._count.rules,
      })),
    };
  }

  private toVersion(row: FullVersion, table: RateTable): RateVersion {
    const summary = table.versions.find((v) => v.id === row.id);
    if (!summary) throw NOT_FOUND();
    return { ...summary, ...toDraft(row), rules: row.rules.map(toRule) };
  }
}

function toRule(r: FullVersion['rules'][number]): RateVersion['rules'][number] {
  return {
    id: r.id,
    originLocationId: r.originLocationId,
    destinationLocationId: r.destinationLocationId,
    goodsCategoryId: r.goodsCategoryId,
    rangeFrom: r.rangeFrom.toFixed(6),
    rangeTo: r.rangeTo?.toFixed(6) ?? null,
    pricePerKg: r.pricePerKg?.toFixed(2) ?? null,
    pricePerM3: r.pricePerM3?.toFixed(2) ?? null,
    pricePerPackage: r.pricePerPackage?.toFixed(2) ?? null,
    fixedPrice: r.fixedPrice?.toFixed(2) ?? null,
    pricePerLinearM: r.pricePerLinearM?.toFixed(2) ?? null,
    minCharge: r.minCharge?.toFixed(2) ?? null,
  };
}

/** Los pasos vuelven con los decimales del contrato (la base los guarda como número; sus CHECK son los mismos). */
function toDraft(r: FullVersion): RateDraft {
  return {
    chargeBasis: r.chargeBasis,
    volumetricFactor: r.volumetricFactor,
    weightStep: r.weightStep.toFixed(3) as RateDraft['weightStep'],
    volumeStep: r.volumeStep.toFixed(6) as RateDraft['volumeStep'],
    amountStep: r.amountStep.toFixed(2) as RateDraft['amountStep'],
    linearStep: r.linearStep.toFixed(2) as RateDraft['linearStep'],
    minCharge: r.minCharge?.toFixed(2) ?? null,
    rules: r.rules.map(toRule),
  };
}
