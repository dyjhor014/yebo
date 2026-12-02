import { Injectable } from '@nestjs/common';
import type { ChangePickupRequest, PickupOptions } from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { BRANCH_SELECT, toBranch } from './shipment-branch';
import { SHIPMENT_NOT_FOUND, type Tx } from './shipment-records';

const UUID = z.uuid();
const conflict = (message: string) => new AppError('CONFLICT', message, 409);

/**
 * Cambiar la sucursal de recojo (Fase 9.4c; P77 y P87): a otra del mismo distrito (ubigeo) o de la misma ubicación, activa,
 * punto de recojo y con agencia; no a la de origen. Antes de entregar, aunque vaya en camino. El precio, la clave y las
 * autorizaciones no cambian. La base revisa lo mismo y cambia el destino al registrar el cambio.
 */
@Injectable()
export class PickupService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly cls: ClsService<RequestContextStore>,
  ) {}

  /** Las sucursales a las que se puede cambiar, o por qué ya no se puede. */
  async options(id: string): Promise<PickupOptions> {
    if (!UUID.safeParse(id).success) throw SHIPMENT_NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const s = await this.load(tx, id, false);
      const closedReason = closed(s);
      if (closedReason) return { closedReason, branches: [] };
      const rows = await tx.branch.findMany({
        where: eligible(s),
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: BRANCH_SELECT,
      });
      return { closedReason: null, branches: rows.map(toBranch) };
    });
  }

  async change(id: string, input: ChangePickupRequest): Promise<void> {
    if (!UUID.safeParse(id).success) throw SHIPMENT_NOT_FOUND();
    const actor = this.ctx.actor();
    await this.db.transaction(async (tx) => {
      const s = await this.load(tx, id, true);
      const closedReason = closed(s);
      if (closedReason) throw conflict(closedReason);
      if (input.branchId === s.destinationBranchId) throw conflict(`Ya se recoge en ${s.destination.name}`);
      const target = await tx.branch.findFirst({
        where: { AND: [{ id: input.branchId }, eligible(s)] },
        select: { id: true },
      });
      if (!target) {
        const known = await tx.branch.findUnique({ where: { id: input.branchId }, select: { id: true } });
        if (!known) throw new AppError('VALIDATION_FAILED', 'La sucursal no es de la empresa', 422);
        throw conflict(
          `Solo a otra sucursal de ${s.destination.location.name} (mismo distrito) que reciba encomiendas`,
        );
      }
      await this.assertWorksAt(tx, s.destination.name, [s.destinationBranchId, input.branchId]);
      await tx.shipmentPickupChange.create({
        data: {
          tenantId: this.ctx.tenantId(),
          shipmentId: id,
          fromBranchId: s.destinationBranchId,
          toBranchId: input.branchId,
          reason: input.reason,
          changedByKind: actor.kind,
          changedById: actor.id,
          changedAt: this.ctx.now(),
        },
        select: { id: true },
      });
    });
  }

  private async load(tx: Tx, id: string, lock: boolean) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM shipments WHERE id = ${id}::uuid FOR UPDATE`;
    const s = await tx.shipment.findUnique({
      where: { id },
      select: {
        status: true,
        originBranchId: true,
        destinationBranchId: true,
        destination: { select: { name: true, location: { select: { id: true, name: true, ubigeo: true } } } },
      },
    });
    if (!s) throw SHIPMENT_NOT_FOUND();
    return s;
  }

  /** Quien trabaja solo en algunas sucursales: en la de ahora o en la nueva. */
  private async assertWorksAt(tx: Tx, name: string, branchIds: string[]): Promise<void> {
    const principal = this.cls.get('principal');
    if (!principal) return;
    const scopes = await tx.membershipBranchScope.findMany({
      where: { membershipId: principal.membershipId },
      select: { branchId: true },
    });
    if (scopes.length > 0 && !scopes.some((x) => branchIds.includes(x.branchId))) {
      throw new AppError('FORBIDDEN', `No trabajas en ${name} ni en la sucursal nueva`, 403);
    }
  }
}

type Loaded = Awaited<ReturnType<PickupService['load']>>;

function closed(s: Loaded): string | null {
  if (s.status === 'CANCELLED') return 'La recepción de la encomienda está anulada';
  if (s.status === 'RETURNED') return 'La encomienda ya se devolvió';
  if (s.status === 'DELIVERED') return 'La encomienda ya se entregó';
  return null;
}

/** Del mismo distrito (o de la misma ubicación), activa, punto de recojo y con agencia; ni la actual ni la de origen. */
function eligible(s: Loaded): Prisma.BranchWhereInput {
  const place = s.destination.location;
  return {
    id: { notIn: [s.destinationBranchId, s.originBranchId] },
    archivedAt: null,
    isPickupPoint: true,
    warehouses: { some: { kind: 'AGENCY', archivedAt: null } },
    location: { OR: [{ id: place.id }, ...(place.ubigeo ? [{ ubigeo: place.ubigeo }] : [])] },
  };
}
