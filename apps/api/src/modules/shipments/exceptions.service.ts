import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  EVIDENCE_LABELS,
  shipmentLabel,
  type CancelShipmentRequest,
  type ExceptionalDeliverRequest,
  type ExceptionalDelivery,
  type ExceptionalRequest,
  type ExceptionsQuery,
  type PendingAuthorization,
  type Receiver,
  type ReturnRequest,
  type ShipmentAuthorization,
  type UncollectedShipment,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { UserDirectoryService } from '../identity/user-directory.service';
import { SalesService } from '../sales/sales.service';
import { ShipmentEvidenceService } from './evidence.service';
import { ShipmentPeople } from './shipment-people';
import {
  SHIPMENT_NOT_FOUND,
  ShipmentRecords,
  evidenceKinds,
  type ShipmentRow,
  type Tx,
} from './shipment-records';
import { WarehousesService } from './warehouses.service';

const UUID = z.uuid();
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const DAY = 86_400_000;

/**
 * Excepciones de la entrega (Fase 9.4b, capa L3; shipments.md §1.5b; F9-Q14, P53): entrega sin la clave con una o dos
 * aprobaciones, devolución al remitente, anulación de una recepción equivocada y aviso de no recogidas. Los mismos candados
 * que la entrega: primero el envío.
 */
@Injectable()
export class ExceptionsService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly people: ShipmentPeople,
    private readonly records: ShipmentRecords,
    private readonly evidence: ShipmentEvidenceService,
    private readonly sales: SalesService,
    private readonly warehouses: WarehousesService,
    private readonly directory: UserDirectoryService,
    private readonly cls: ClsService<RequestContextStore>,
  ) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Entrega excepcional
  // ---------------------------------------------------------------------------------------------------------------

  async request(id: string, input: ExceptionalRequest, ip: string | null): Promise<ShipmentAuthorization> {
    if (!UUID.safeParse(id).success) throw SHIPMENT_NOT_FOUND();
    const { membershipId, userId } = this.records.member();
    return this.db.transaction(async (tx) => {
      const s = await this.records.lock(tx, id);
      this.records.assertOpen(s);
      const rule = await this.rule(tx);
      await this.operatesAtDestination(tx, s);
      if (!(await this.records.currentSecret(tx, id))) {
        throw conflict('Esta encomienda no lleva clave: se entrega con el documento');
      }
      this.assertRecipient(s, input.receiver);
      const second = rule.exceptionalDeliverySecondApprovalThreshold;
      const { id: rowId } = await tx.shipmentAuthorization.create({
        data: {
          tenantId: this.ctx.tenantId(),
          shipmentId: id,
          kind: 'EXCEPTIONAL_DELIVERY',
          reasonCode: input.reasonCode,
          reason: input.reason,
          requiredApprovals: second && s.declaredValue?.gte(second) ? 2 : 1,
          requestedByMembershipId: membershipId,
          requestedByUserId: userId,
          ip,
          requestedAt: this.ctx.now(),
        },
        select: { id: true },
      });
      return this.records.authorizationView(tx, rowId);
    });
  }

  /** Un supervisor, en su propia sesión; si el valor declarado lo pide, otro más. */
  async approve(authorizationId: string, ip: string | null): Promise<ShipmentAuthorization> {
    if (!UUID.safeParse(authorizationId).success) {
      throw new AppError('NOT_FOUND', 'Pedido de aprobación no encontrado', 404);
    }
    const { membershipId, userId } = this.records.member();
    return this.db.transaction(async (tx) => {
      const a = await this.records.lockAuthorization(tx, authorizationId);
      if (a.kind !== 'EXCEPTIONAL_DELIVERY') {
        throw new AppError('NOT_FOUND', 'Pedido de aprobación no encontrado', 404);
      }
      if (a.consumedAt) throw conflict('Ese pedido ya se usó');
      if (a.requestedByUserId === userId || a.requestedByMembershipId === membershipId) {
        throw new AppError('FORBIDDEN', 'La aprueba otra persona, no quien la pidió', 403);
      }
      const now = this.ctx.now();
      const approvals = await tx.shipmentApproval.findMany({ where: { authorizationId } });
      const valid = new Set(approvals.filter((p) => p.expiresAt > now).map((p) => p.level));
      const own = approvals.find((p) => p.approverUserId === userId)?.level;
      if (own !== undefined && valid.has(own)) throw conflict('Ya la aprobaste');
      // Quien ya aprobó un nivel solo renueva el suyo.
      const level =
        own ?? Array.from({ length: a.requiredApprovals }, (_, i) => i + 1).find((n) => !valid.has(n));
      if (level === undefined) throw conflict('Ya tiene todas sus aprobaciones');
      await this.records.approve(tx, authorizationId, level, ip);
      return this.records.authorizationView(tx, authorizationId);
    });
  }

  /**
   * Pedidos sin usar de las últimas 24 horas (de la clave y excepcionales), con quién lo pidió, si lo pidió o aprobó
   * quien consulta, la sucursal de recojo, el valor declarado y la destinataria de una entrega excepcional (9.6d).
   */
  async pendingAuthorizations(): Promise<PendingAuthorization[]> {
    const me = this.cls.get('principal')?.userId ?? null;
    const { views, rows } = await this.db.transaction(async (tx) => {
      const found = await this.records.authorizationViews(tx, {
        consumedAt: null,
        requestedAt: { gt: new Date(this.ctx.now().getTime() - DAY) },
      });
      const extra = await tx.shipmentAuthorization.findMany({
        where: { id: { in: found.map((v) => v.id) } },
        select: {
          id: true,
          requestedByUserId: true,
          approvals: { select: { approverUserId: true } },
          evidence: { select: { id: true, kind: true }, orderBy: { createdAt: 'asc' } },
          shipment: {
            select: {
              declaredValue: true,
              destination: { select: { name: true } },
              parties: {
                where: { role: 'RECIPIENT' },
                select: {
                  id: true,
                  docType: true,
                  docNumberCiphertext: true,
                  keyVersion: true,
                  givenNames: true,
                  lastNames: true,
                },
              },
            },
          },
        },
      });
      return { views: found, rows: new Map(extra.map((r) => [r.id, r])) };
    });
    const people = await this.directory.describe([...rows.values()].map((r) => r.requestedByUserId));
    return views.map((v) => {
      const r = rows.get(v.id);
      if (!r) throw new Error('Pedido sin sus datos');
      const p = r.shipment.parties[0];
      return {
        ...v,
        requestedBy: people.get(r.requestedByUserId)?.fullName ?? null,
        mine: r.requestedByUserId === me,
        approvedByMe: me !== null && r.approvals.some((a) => a.approverUserId === me),
        branchName: r.shipment.destination.name,
        declaredValue: r.shipment.declaredValue?.toFixed(2) ?? null,
        evidence: r.evidence,
        recipient:
          v.kind === 'EXCEPTIONAL_DELIVERY' && p
            ? {
                name: [p.givenNames, p.lastNames].filter(Boolean).join(' '),
                docType: p.docType,
                docNumberMasked: this.people.maskedDoc('shipment_parties', p),
              }
            : null,
      };
    });
  }

  async deliver(id: string, input: ExceptionalDeliverRequest): Promise<void> {
    if (!UUID.safeParse(id).success) throw SHIPMENT_NOT_FOUND();
    const { membershipId } = this.records.member();
    await this.db.transaction(async (tx) => {
      const s = await this.records.lock(tx, id);
      const rule = await this.rule(tx);
      const pending = await this.records.pending(tx, s);
      if (pending.some((p) => p.warehouse?.branchId !== s.destinationBranchId)) {
        throw conflict(`La encomienda no está completa en ${s.destination.name}`);
      }
      assertFree(pending);
      await this.operatesAtDestination(tx, s);
      if (s.saleLines.length === 0) {
        throw conflict(`Falta cobrar S/ ${s.total.toFixed(2)}: no se entrega sin el pago en destino`);
      }
      this.assertRecipient(s, input.receiver);
      const a = await this.records.lockAuthorization(tx, input.authorizationId);
      if (a.shipmentId !== id || a.kind !== 'EXCEPTIONAL_DELIVERY') {
        throw new AppError('NOT_FOUND', 'Pedido de aprobación no encontrado', 404);
      }
      if (a.consumedAt) throw conflict('Ese pedido ya se usó');
      if (a.requestedByMembershipId !== membershipId) {
        throw new AppError('FORBIDDEN', 'Entrega quien hizo el pedido', 403);
      }
      if (!(await this.records.currentSecret(tx, id))) {
        throw conflict('Esta encomienda no lleva clave: se entrega con el documento');
      }
      const now = this.ctx.now();
      const approvals = await tx.shipmentApproval.findMany({
        where: { authorizationId: a.id, expiresAt: { gt: now } },
        select: { level: true },
      });
      if (new Set(approvals.map((p) => p.level)).size < a.requiredApprovals) {
        throw conflict(
          a.requiredApprovals === 2
            ? 'Faltan aprobaciones de dos supervisores, o ya vencieron'
            : 'Falta la aprobación de un supervisor, o ya venció',
        );
      }
      const have = await this.evidence.kindsOf(tx, a.id);
      const missing = evidenceKinds(rule.exceptionalDeliveryRequiredEvidence).filter((k) => !have.has(k));
      if (missing.length > 0) {
        throw conflict(`Falta la evidencia: ${missing.map((k) => EVIDENCE_LABELS[k]).join(', ')}`);
      }
      await tx.shipmentAuthorization.update({
        where: { id: a.id },
        data: { consumedAt: now },
        select: { id: true },
      });
      await this.records.voidSecret(tx, id);
      await this.confirm(tx, s, pending, {
        method: 'EXCEPTIONAL',
        relationship: 'RECIPIENT',
        authorizationId: a.id,
        receiver: input.receiver,
        branchId: s.destinationBranchId,
        notes: input.notes,
        now,
      });
    });
  }

  /** Reporte: cada entrega excepcional, con quién la pidió y quiénes la aprobaron. */
  async report(q: ExceptionsQuery): Promise<ExceptionalDelivery[]> {
    const { rows, members } = await this.db.transaction(async (tx) => {
      const rows = await tx.deliveryConfirmation.findMany({
        where: {
          method: 'EXCEPTIONAL',
          deliveredAt: { gte: limaStart(q.from), lt: new Date(limaStart(q.to).getTime() + DAY) },
          ...(q.branchId ? { branchId: q.branchId } : {}),
        },
        orderBy: [{ deliveredAt: 'desc' }, { id: 'desc' }],
        take: 500,
        select: {
          id: true,
          deliveredAt: true,
          branch: { select: { name: true } },
          shipment: { select: { id: true, code: true, declaredValue: true } },
          authorization: { include: { approvals: { orderBy: { level: 'asc' } } } },
        },
      });
      const ids = rows.flatMap((r) =>
        r.authorization
          ? [
              r.authorization.requestedByMembershipId,
              ...r.authorization.approvals.map((p) => p.approverMembershipId),
            ]
          : [],
      );
      const members = await tx.tenantMembership.findMany({
        where: { id: { in: [...new Set(ids)] } },
        select: { id: true, userId: true },
      });
      return { rows, members };
    });
    const people = await this.directory.describe(members.map((m) => m.userId));
    const userOf = new Map(members.map((m) => [m.id, m.userId]));
    const name = (membershipId: string) => people.get(userOf.get(membershipId) ?? '')?.fullName ?? null;
    return rows.flatMap(({ authorization: a, ...r }) =>
      a?.reasonCode
        ? [
            {
              deliveryId: r.id,
              shipmentId: r.shipment.id,
              shipmentLabel: shipmentLabel(r.shipment.code),
              branchName: r.branch.name,
              declaredValue: r.shipment.declaredValue?.toFixed(2) ?? null,
              reasonCode: a.reasonCode,
              reason: a.reason,
              operatorName: name(a.requestedByMembershipId),
              // Las que valían al entregar: si una venció y se renovó, la renovada.
              approvers: a.approvals
                .filter((p) => a.consumedAt && p.approvedAt <= a.consumedAt && p.expiresAt > a.consumedAt)
                .map((p) => ({
                  level: p.level,
                  name: name(p.approverMembershipId),
                  approvedAt: p.approvedAt.toISOString(),
                })),
              deliveredAt: r.deliveredAt.toISOString(),
            },
          ]
        : [],
    );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Devolución, anulación y no recogidas
  // ---------------------------------------------------------------------------------------------------------------

  /** Devuelve al remitente, con su documento, los bultos que estén juntos en una sucursal. Sin cargos (F9-Q14). */
  async returnToSender(id: string, input: ReturnRequest): Promise<void> {
    if (!UUID.safeParse(id).success) throw SHIPMENT_NOT_FOUND();
    await this.db.transaction(async (tx) => {
      const s = await this.records.lock(tx, id);
      const pending = await this.records.pending(tx, s);
      const place = pending[0]?.warehouse;
      if (!place?.branchId || pending.some((p) => p.warehouse?.branchId !== place.branchId)) {
        throw conflict('Para devolverla, todos sus bultos están en una misma sucursal');
      }
      assertFree(pending);
      await this.warehouses.assertOperates(tx, place);
      this.records.assertSender(s, input.sender);
      const company = input.sender.docType === 'RUC';
      if (
        !company &&
        (input.receiver.docType !== input.sender.docType ||
          input.receiver.docNumber !== input.sender.docNumber)
      ) {
        throw conflict('Se devuelve al remitente en persona');
      }
      await this.records.voidSecret(tx, id);
      await this.confirm(tx, s, pending, {
        method: 'RETURN',
        relationship: company ? 'SENDER_AGENT' : 'SENDER',
        authorizationId: null,
        receiver: input.receiver,
        branchId: place.branchId,
        notes: input.reason,
        now: this.ctx.now(),
      });
    });
  }

  /** Anula una recepción equivocada: nunca se trasladó. Su venta se anula; el reembolso llega con la caja (Fase 11). */
  async cancel(id: string, input: CancelShipmentRequest): Promise<void> {
    if (!UUID.safeParse(id).success) throw SHIPMENT_NOT_FOUND();
    const actor = this.ctx.actor();
    await this.db.transaction(async (tx) => {
      const s = await this.records.lock(tx, id);
      const pending = await this.records.pending(tx, s);
      await this.warehouses.assertOperates(tx, { name: s.origin.name, branchId: s.originBranchId });
      assertFree(pending);
      const moved = await tx.shipmentTransferItem.count({
        where: { package: { shipmentId: id }, status: { not: 'CANCELLED' } },
      });
      if (moved > 0) throw conflict('Ya salió de su sucursal: se devuelve al remitente, no se anula');
      await tx.shipmentCancellation.create({
        data: {
          tenantId: this.ctx.tenantId(),
          shipmentId: id,
          reason: input.reason,
          cancelledByKind: actor.kind,
          cancelledById: actor.id,
          cancelledAt: this.ctx.now(),
        },
        select: { id: true },
      });
      await this.records.voidSecret(tx, id);
      await this.sales.cancelShipmentLineIn(tx, id);
      await tx.shipmentPackage.updateMany({
        where: { shipmentId: id },
        data: { status: 'CANCELLED', currentWarehouseId: null },
      });
    });
  }

  /** Listas para recoger desde hace los días que fijó la empresa, o más (F9-Q14). Sin el ajuste, ninguna. */
  async uncollected(
    branchId: string | null,
  ): Promise<{ days: number | null; shipments: UncollectedShipment[] }> {
    return this.db.transaction(async (tx) => {
      const { uncollectedDays: days } = await tx.tenantSetting.findUniqueOrThrow({
        where: { tenantId: this.ctx.tenantId() },
        select: { uncollectedDays: true },
      });
      if (days === null) return { days, shipments: [] };
      const now = this.ctx.now();
      const rows = await tx.$queryRaw<
        { id: string; code: string; branch_id: string; branch: string; arrived_at: Date }[]
      >`
        SELECT s.id::text, s.code, b.id::text AS branch_id, b.name AS branch, max(i.received_at) AS arrived_at
          FROM shipments s
          JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.destination_branch_id
          JOIN shipment_packages p ON p.tenant_id = s.tenant_id AND p.shipment_id = s.id
          JOIN shipment_transfer_items i ON i.tenant_id = p.tenant_id AND i.package_id = p.id
         WHERE s.status = 'READY_FOR_PICKUP' AND (${branchId}::uuid IS NULL OR b.id = ${branchId}::uuid)
         GROUP BY s.id, s.code, b.id, b.name
        HAVING max(i.received_at) <= ${new Date(now.getTime() - days * DAY)}
         ORDER BY max(i.received_at), s.id
         LIMIT 200`;
      return {
        days,
        shipments: rows.map((r) => ({
          shipmentId: r.id,
          label: shipmentLabel(r.code),
          branchId: r.branch_id,
          branchName: r.branch,
          arrivedAt: r.arrived_at.toISOString(),
          daysWaiting: Math.floor((now.getTime() - r.arrived_at.getTime()) / DAY),
        })),
      };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async rule(tx: Tx) {
    const rule = await tx.tenantSetting.findUniqueOrThrow({
      where: { tenantId: this.ctx.tenantId() },
      select: {
        exceptionalDeliveryEnabled: true,
        exceptionalDeliverySecondApprovalThreshold: true,
        exceptionalDeliveryRequiredEvidence: true,
      },
    });
    if (!rule.exceptionalDeliveryEnabled) throw conflict('La empresa no permite la entrega excepcional');
    return rule;
  }

  private operatesAtDestination(tx: Tx, s: ShipmentRow): Promise<void> {
    return this.warehouses.assertOperates(tx, {
      name: s.destination.name,
      branchId: s.destinationBranchId,
    });
  }

  /** Solo el destinatario, con su documento: ni autorizados ni quien tenga el código. */
  private assertRecipient(s: ShipmentRow, receiver: Receiver): void {
    const recipient = s.parties.find((p) => p.role === 'RECIPIENT');
    if (!recipient || !this.people.matches(recipient, receiver)) {
      throw conflict('El documento no es el del destinatario');
    }
  }

  private async confirm(
    tx: Tx,
    s: ShipmentRow,
    pending: { id: string }[],
    d: {
      method: 'EXCEPTIONAL' | 'RETURN';
      relationship: 'RECIPIENT' | 'SENDER' | 'SENDER_AGENT';
      authorizationId: string | null;
      receiver: Receiver;
      branchId: string;
      notes: string | null;
      now: Date;
    },
  ): Promise<void> {
    const actor = this.ctx.actor();
    const deliveryId = randomUUID();
    await tx.deliveryConfirmation.create({
      data: {
        id: deliveryId,
        tenantId: this.ctx.tenantId(),
        shipmentId: s.id,
        method: d.method,
        relationship: d.relationship,
        authorizationId: d.authorizationId,
        ...this.people.columns('delivery_confirmations', deliveryId, d.receiver),
        branchId: d.branchId,
        notes: d.notes,
        deliveredByKind: actor.kind,
        deliveredById: actor.id,
        deliveredAt: d.now,
      },
      select: { id: true },
    });
    await tx.shipmentPackage.updateMany({
      where: { id: { in: pending.map((p) => p.id) } },
      data: {
        status: d.method === 'RETURN' ? 'RETURNED' : 'DELIVERED',
        currentWarehouseId: null,
        deliveryId,
      },
    });
  }
}

function assertFree(pending: { transferItems: unknown[] }[]): void {
  if (pending.some((p) => p.transferItems.length > 0)) {
    throw conflict('Un bulto está en un traslado: quítalo antes');
  }
}

/** Medianoche de Lima (UTC-5, sin horario de verano) de una fecha. */
function limaStart(date: string): Date {
  return new Date(`${date}T00:00:00-05:00`);
}
