import { Injectable } from '@nestjs/common';
import {
  APPROVAL_MINUTES,
  EvidenceKindSchema,
  shipmentLabel,
  type EvidenceKind,
  type PartyDocument,
  type ShipmentAuthorization,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { ShipmentPeople } from './shipment-people';

export type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
export const SHIPMENT_NOT_FOUND = () => new AppError('NOT_FOUND', 'Encomienda no encontrada', 404);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
/** Bultos que ya salieron de la empresa o no están. */
const GONE = ['DELIVERED', 'RETURNED', 'CANCELLED', 'LOST'];

/** La evidencia exigida, como la guarda el ajuste (texto, con su CHECK). */
export const evidenceKinds = (stored: string[]): EvidenceKind[] => EvidenceKindSchema.array().parse(stored);

const SHIPMENT = {
  id: true,
  code: true,
  status: true,
  total: true,
  paymentMode: true,
  declaredValue: true,
  originBranchId: true,
  destinationBranchId: true,
  origin: { select: { name: true, location: { select: { name: true } } } },
  destination: { select: { name: true, location: { select: { name: true } } } },
  parties: { select: { role: true, docType: true, docNumberBidx: true } },
  saleLines: { where: { status: 'ACTIVE' }, select: { id: true, saleId: true } },
} as const satisfies Prisma.ShipmentSelect;
export type ShipmentRow = Prisma.ShipmentGetPayload<{ select: typeof SHIPMENT }>;

const AUTHORIZATION = {
  approvals: { orderBy: { approvedAt: 'asc' } },
  shipment: { select: { code: true } },
} as const satisfies Prisma.ShipmentAuthorizationInclude;

/** Lo que comparten la entrega (9.4a) y sus excepciones (9.4b): el envío bloqueado, su clave, sus bultos y los pedidos. */
@Injectable()
export class ShipmentRecords {
  constructor(
    private readonly cls: ClsService<RequestContextStore>,
    private readonly ctx: FleetContext,
    private readonly people: ShipmentPeople,
  ) {}

  async lock(tx: Tx, id: string): Promise<ShipmentRow> {
    await tx.$queryRaw`SELECT 1 FROM shipments WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.shipment.findUnique({ where: { id }, select: SHIPMENT });
    if (!row) throw SHIPMENT_NOT_FOUND();
    return row;
  }

  assertOpen(s: ShipmentRow): void {
    if (['DELIVERED', 'RETURNED', 'CANCELLED'].includes(s.status)) {
      throw conflict('La encomienda ya está cerrada');
    }
  }

  assertSender(s: ShipmentRow, given: PartyDocument): void {
    const sender = s.parties.find((p) => p.role === 'SENDER');
    if (!sender || !this.people.matches(sender, given)) {
      throw conflict('El documento no es el del remitente');
    }
  }

  /** Los bultos que siguen a cargo de la empresa, con su lugar. Los confirmados perdidos no cuentan. */
  async pending(tx: Tx, s: ShipmentRow) {
    const rows = await tx.shipmentPackage.findMany({
      where: { shipmentId: s.id },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        status: true,
        warehouse: { select: { name: true, branchId: true } },
        transferItems: { where: { closedAt: null }, select: { id: true } },
      },
    });
    const pending = rows.filter((p) => !GONE.includes(p.status));
    if (pending.length === 0) {
      throw conflict(
        s.status === 'CANCELLED'
          ? 'La recepción de la encomienda está anulada'
          : s.status === 'RETURNED'
            ? 'La encomienda ya se devolvió'
            : 'La encomienda ya se entregó',
      );
    }
    return pending;
  }

  /** La clave vigente (activa o bloqueada), ya con el envío bloqueado. */
  currentSecret(tx: Tx, shipmentId: string) {
    return tx.shipmentDeliverySecret.findFirst({
      where: { shipmentId, status: { in: ['ACTIVE', 'LOCKED'] } },
      select: { id: true, status: true, pinHash: true, pepperVersion: true, failedAttempts: true },
    });
  }

  /** La clave deja de valer sin haberse usado (entrega excepcional, devolución o anulación). */
  async voidSecret(tx: Tx, shipmentId: string): Promise<void> {
    await tx.shipmentDeliverySecret.updateMany({
      where: { shipmentId, status: { in: ['ACTIVE', 'LOCKED'] } },
      data: { status: 'VOIDED' },
    });
  }

  /** La persona de la empresa que actúa (no el soporte de YEBO). */
  member(): { membershipId: string; userId: string } {
    const principal = this.cls.get('principal');
    if (!principal) throw new AppError('FORBIDDEN', 'Solo una persona de la empresa puede hacerlo', 403);
    return principal;
  }

  /** Las sucursales donde trabaja quien actúa; null si no tiene ámbito (todas) o es el soporte de YEBO. */
  async scopes(tx: Tx): Promise<string[] | null> {
    const principal = this.cls.get('principal');
    if (!principal) return null;
    const rows = await tx.membershipBranchScope.findMany({
      where: { membershipId: principal.membershipId },
      select: { branchId: true },
    });
    return rows.length > 0 ? rows.map((r) => r.branchId) : null;
  }

  async lockAuthorization(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT 1 FROM shipment_authorizations WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.shipmentAuthorization.findUnique({ where: { id } });
    if (!row) throw new AppError('NOT_FOUND', 'Pedido de aprobación no encontrado', 404);
    return row;
  }

  /** La aprobación de otra persona, vigente 15 minutos. `level`: 1, o 2 si el pedido exige dos. */
  async approve(tx: Tx, authorizationId: string, level: number, ip: string | null): Promise<void> {
    const { membershipId, userId } = this.member();
    const now = this.ctx.now();
    await tx.shipmentApproval.create({
      data: {
        tenantId: this.ctx.tenantId(),
        authorizationId,
        level,
        approverMembershipId: membershipId,
        approverUserId: userId,
        ip,
        approvedAt: now,
        expiresAt: new Date(now.getTime() + APPROVAL_MINUTES * 60_000),
      },
      select: { id: true },
    });
  }

  async authorizationViews(
    tx: Tx,
    where: Prisma.ShipmentAuthorizationWhereInput,
  ): Promise<ShipmentAuthorization[]> {
    const rows = await tx.shipmentAuthorization.findMany({
      where,
      include: AUTHORIZATION,
      orderBy: { requestedAt: 'desc' },
      take: 100,
    });
    return rows.map((a) => ({
      id: a.id,
      kind: a.kind,
      shipmentId: a.shipmentId,
      shipmentLabel: shipmentLabel(a.shipment.code),
      reasonCode: a.reasonCode,
      reason: a.reason,
      requiredApprovals: a.requiredApprovals,
      requestedAt: a.requestedAt.toISOString(),
      approvals: a.approvals.map((p) => ({
        level: p.level,
        approvedAt: p.approvedAt.toISOString(),
        expiresAt: p.expiresAt.toISOString(),
      })),
      consumedAt: a.consumedAt?.toISOString() ?? null,
    }));
  }

  async authorizationView(tx: Tx, id: string): Promise<ShipmentAuthorization> {
    const [view] = await this.authorizationViews(tx, { id });
    if (!view) throw new AppError('NOT_FOUND', 'Pedido de aprobación no encontrado', 404);
    return view;
  }
}
