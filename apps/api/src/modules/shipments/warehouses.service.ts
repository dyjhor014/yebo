import { Injectable } from '@nestjs/common';
import type {
  CreateWarehouseRequest,
  StoredPackage,
  Warehouse,
  WarehousePlacesResponse,
  WarehouseRef,
} from '@yebo/contracts';
import { packageLabel } from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { BRANCH_SELECT, toBranch } from './shipment-branch';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Almacén no encontrado', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);

export const WAREHOUSE_SELECT = {
  id: true,
  code: true,
  name: true,
  kind: true,
  branchId: true,
  archivedAt: true,
  location: { select: { id: true, name: true } },
  branch: { select: { location: { select: { id: true, name: true } } } },
} as const satisfies Prisma.WarehouseSelect;
export type WarehouseRow = Prisma.WarehouseGetPayload<{ select: typeof WAREHOUSE_SELECT }>;
const OPEN_TRANSFERS = ['DRAFT', 'READY', 'IN_TRANSIT', 'PARTIALLY_RECEIVED'] as const;

/** Almacenes (Fase 9.3; F9-Q7): el de cada sucursal nace con ella (LocationsService); aquí, los que agrega la empresa. */
@Injectable()
export class WarehousesService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly cls: ClsService<RequestContextStore>,
  ) {}

  async list(): Promise<Warehouse[]> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.warehouse.findMany({
        orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { name: 'asc' }],
        select: { ...WAREHOUSE_SELECT, _count: { select: { packages: true } } },
      });
      return rows.map((r) => toWarehouse(r, r._count.packages));
    });
  }

  /** Sucursales y ubicaciones activas: dónde puede estar un almacén nuevo. */
  async places(): Promise<WarehousePlacesResponse> {
    return this.db.transaction(async (tx) => {
      const branches = await tx.branch.findMany({
        where: { archivedAt: null },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: BRANCH_SELECT,
      });
      const locations = await tx.location.findMany({
        where: { archivedAt: null },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true },
      });
      return { branches: branches.map(toBranch), locations };
    });
  }

  async create(input: CreateWarehouseRequest): Promise<Warehouse> {
    try {
      return await this.db.transaction(async (tx) => {
        if (input.branchId) {
          const branch = await tx.branch.findFirst({ where: { id: input.branchId, archivedAt: null } });
          if (!branch) throw invalid('La sucursal no es de la empresa o está archivada');
        }
        if (input.locationId) {
          const location = await tx.location.findFirst({ where: { id: input.locationId, archivedAt: null } });
          if (!location) throw invalid('La ubicación no es de la empresa o está archivada');
        }
        const { id } = await tx.warehouse.create({
          data: { tenantId: this.ctx.tenantId(), ...input },
          select: { id: true },
        });
        return this.view(tx, id);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict(`Ya hay un almacén con el código ${input.code}`);
      }
      throw e;
    }
  }

  async rename(id: string, name: string): Promise<Warehouse> {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, id);
      await tx.warehouse.updateMany({ where: { id }, data: { name } });
      return this.view(tx, id);
    });
  }

  /** El de una sucursal se archiva y se restaura con ella. Con bultos o traslados abiertos no se archiva. */
  async archive(id: string, archived: boolean): Promise<Warehouse> {
    return this.db.transaction(async (tx) => {
      const kind = await this.lock(tx, id);
      if (kind === 'AGENCY') throw conflict('El almacén de una sucursal se archiva con ella');
      if (archived) {
        if (await tx.shipmentPackage.count({ where: { currentWarehouseId: id } })) {
          throw conflict('El almacén tiene bultos: trasládalos antes de archivarlo');
        }
        const open = await tx.shipmentTransfer.count({
          where: {
            status: { in: [...OPEN_TRANSFERS] },
            OR: [{ originWarehouseId: id }, { destinationWarehouseId: id }],
          },
        });
        if (open > 0) throw conflict('El almacén tiene traslados abiertos');
      }
      await tx.warehouse.updateMany({
        where: { id },
        data: { archivedAt: archived ? this.ctx.now() : null },
      });
      return this.view(tx, id);
    });
  }

  /** Bultos que están ahí y no van en ningún traslado abierto. */
  async stored(id: string): Promise<StoredPackage[]> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      if (!(await tx.warehouse.findFirst({ where: { id }, select: { id: true } }))) throw NOT_FOUND();
      const rows = await tx.shipmentPackage.findMany({
        where: { currentWarehouseId: id, transferItems: { none: { closedAt: null } } },
        orderBy: [{ shipment: { receivedAt: 'asc' } }, { shipmentId: 'asc' }, { seq: 'asc' }],
        take: 500,
        select: {
          id: true,
          seq: true,
          weightKg: true,
          lengthCm: true,
          shipment: { select: { id: true, code: true, destination: { select: BRANCH_SELECT } } },
        },
      });
      return rows.map((p) => ({
        packageId: p.id,
        label: packageLabel(p.shipment.code, p.seq),
        shipmentId: p.shipment.id,
        destination: toBranch(p.shipment.destination),
        weightKg: p.weightKg.toFixed(3),
        measured: p.lengthCm !== null,
      }));
    });
  }

  /** Activo y de la empresa; bloqueado en modo compartido: no se archiva mientras tanto. */
  async usableIn(tx: Tx, id: string): Promise<WarehouseRow> {
    await tx.$queryRaw`SELECT 1 FROM warehouses WHERE id = ${id}::uuid FOR SHARE`;
    const row = await tx.warehouse.findFirst({ where: { id }, select: WAREHOUSE_SELECT });
    if (!row || row.archivedAt) throw invalid('Uno de los almacenes no es de la empresa o está archivado');
    return row;
  }

  /** Con ámbito de sucursal (F6-Q4), solo se opera en los almacenes de esas sucursales. */
  async assertOperates(tx: Tx, warehouse: { name: string; branchId: string | null }): Promise<void> {
    const principal = this.cls.get('principal');
    if (!principal) return;
    const scopes = await tx.membershipBranchScope.findMany({
      where: { membershipId: principal.membershipId },
      select: { branchId: true },
    });
    if (scopes.length > 0 && !scopes.some((s) => s.branchId === warehouse.branchId)) {
      throw new AppError('FORBIDDEN', `No trabajas en ${warehouse.name}`, 403);
    }
  }

  private async lock(tx: Tx, id: string): Promise<string> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const [row] = await tx.$queryRaw<{ kind: string }[]>`
      SELECT kind::text AS kind FROM warehouses WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row) throw NOT_FOUND();
    return row.kind;
  }

  private async view(tx: Tx, id: string): Promise<Warehouse> {
    const row = await tx.warehouse.findFirstOrThrow({
      where: { id },
      select: { ...WAREHOUSE_SELECT, _count: { select: { packages: true } } },
    });
    return toWarehouse(row, row._count.packages);
  }
}

const placeOf = (w: WarehouseRow) => {
  const place = w.branch?.location ?? w.location;
  if (!place) throw new Error('El almacén no tiene ubicación');
  return place;
};

export function toWarehouseRef(w: WarehouseRow): WarehouseRef {
  return { id: w.id, code: w.code, name: w.name, locationName: placeOf(w).name };
}

function toWarehouse(w: WarehouseRow, packages: number): Warehouse {
  const place = placeOf(w);
  return {
    id: w.id,
    code: w.code,
    name: w.name,
    kind: w.kind,
    branchId: w.branchId,
    locationId: place.id,
    locationName: place.name,
    archived: w.archivedAt !== null,
    packages,
  };
}
