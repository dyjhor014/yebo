import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { RefundCargoOrderRequest } from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryService } from '../inventory/inventory.service';
import { SalesService } from '../sales/sales.service';

const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Pedido de carga no encontrado', 404);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const RELEASE_REASON = 'Pedido anulado con devolución';

/**
 * Anulación con devolución de un pedido contratado (Fase 10.3c, capa L3; F10-Q14). Antes de cargar: ningún renglón cargado.
 * Quien tiene `cargo.refund` decide cuánto se devuelve (de 0 a lo cobrado), sin penalidades calculadas; el dinero sale
 * con la caja (Fase 11). Libera los espacios del viaje y anula la línea de venta. Todo con `yebo_app` y su tenant.
 */
@Injectable()
export class CargoRefundsService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly inventory: InventoryService,
    private readonly sales: SalesService,
  ) {}

  async refund(orderId: string, input: RefundCargoOrderRequest): Promise<void> {
    if (!UUID.safeParse(orderId).success) throw NOT_FOUND();
    // Los viajes de sus asignaciones activas, para bloquearlos antes que el pedido (el orden de los candados).
    const trips = await this.db.transaction((tx) =>
      tx.cargoAssignment.findMany({
        where: { orderId, status: { in: ['PLANNED', 'CONFIRMED'] } },
        select: { tripId: true },
      }),
    );
    const tripIds = [...new Set(trips.map((t) => t.tripId))].sort();
    await this.db.transaction(async (tx) => {
      if (tripIds.length > 0) {
        await tx.$queryRaw`SELECT 1 FROM trips WHERE id = ANY(${tripIds}::uuid[]) ORDER BY id FOR SHARE`;
      }
      const [order] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text AS status FROM cargo_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      if (!order) throw NOT_FOUND();
      this.assertRefundable(order.status);
      const active = await tx.$queryRaw<{ id: string; trip_id: string; item_seq: number; loaded: boolean }[]>`
        SELECT a.id::text, a.trip_id::text, i.seq::int AS item_seq, a.loaded_at IS NOT NULL AS loaded
          FROM cargo_assignments a JOIN cargo_items i ON i.tenant_id = a.tenant_id AND i.id = a.item_id
         WHERE a.order_id = ${orderId}::uuid AND a.status IN ('PLANNED', 'CONFIRMED')
         ORDER BY a.id FOR UPDATE OF a`;
      if (active.some((a) => !tripIds.includes(a.trip_id))) {
        throw conflict('El pedido cambió mientras se anulaba: inténtalo de nuevo');
      }
      const loaded = active.find((a) => a.loaded);
      if (loaded) {
        throw conflict(
          `El renglón ${loaded.item_seq} ya está cargado: se anula solo antes de cargar (deshaz la carga primero)`,
        );
      }
      const lines = await tx.saleLine.findMany({
        where: { cargoOrderId: orderId, status: 'ACTIVE' },
        select: { lineTotal: true },
      });
      const paid = lines.reduce((sum, l) => sum.add(l.lineTotal), new Prisma.Decimal(0));
      const refund = new Prisma.Decimal(input.refundAmount);
      if (refund.gt(paid)) {
        throw conflict(`Se devuelve como mucho lo cobrado: S/ ${paid.toFixed(2)}`);
      }
      const actor = this.ctx.actor();
      const now = this.ctx.now();
      await tx.cargoCancellation.create({
        data: {
          id: randomUUID(),
          tenantId: this.ctx.tenantId(),
          orderId,
          reason: input.reason,
          paidAmount: paid,
          refundAmount: refund,
          cancelledByKind: actor.kind,
          cancelledById: actor.id,
          cancelledAt: now,
        },
        select: { id: true },
      });
      if (active.length > 0) {
        const ids = active.map((a) => a.id);
        await this.inventory.releaseIn(tx, ids, false);
        await tx.cargoAssignment.updateMany({
          where: { id: { in: ids } },
          data: {
            status: 'RELEASED',
            releasedAt: now,
            releasedByKind: actor.kind,
            releasedById: actor.id,
            releaseReason: RELEASE_REASON,
          },
        });
      }
      await this.sales.cancelCargoLineIn(tx, orderId);
      await tx.cargoOrder.update({
        where: { id: orderId },
        data: {
          status: 'CANCELLED',
          cancelledAt: now,
          cancelReason: input.reason,
          cancelledByKind: actor.kind,
          cancelledById: actor.id,
        },
        select: { id: true },
      });
    });
  }

  private assertRefundable(status: string): void {
    if (status === 'CONTRACTED' || status === 'SCHEDULED') return;
    if (status === 'CANCELLED') throw conflict('El pedido ya está anulado');
    if (status === 'DELIVERED') throw conflict('El pedido ya fue entregado');
    if (['REQUESTED', 'QUOTED', 'APPROVED'].includes(status)) {
      throw conflict('El pedido aún no está contratado: se anula sin devolución');
    }
    throw conflict('La carga ya se cargó: se anula solo antes de cargar');
  }
}
