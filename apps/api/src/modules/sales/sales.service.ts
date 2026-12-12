import { randomInt, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type PaymentInput, type PaymentView, type SaleView } from '@yebo/contracts';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
/** Alfabeto de los códigos legibles: sin 0, O, 1 ni I. */
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Una línea de la venta con su origen tipado: un pasajero de una reserva, un envío (9.2) o un pedido de carga (10.2a). */
export type SaleLineInput = {
  description: string;
  unitPrice: Prisma.Decimal;
  discount: Prisma.Decimal;
  discountReason: string | null;
} & (
  | { concept: 'PASSENGER_FARE'; bookingItemId: string }
  | { concept: 'PARCEL_FREIGHT'; shipmentId: string }
  | { concept: 'CARGO_FREIGHT'; cargoOrderId: string }
);

export interface RecordSaleInput {
  channelId: string;
  lines: SaleLineInput[];
  payments: PaymentInput[];
}

/**
 * Ventas y pagos registrados (Fase 8.3, capa L2; data-dictionary §7; F8-Q1). No conoce boletos ni reservas: recibe
 * líneas con su referencia tipada y los pagos que las cubren. Sin caja (Fase 11) ni impuestos (S5) todavía.
 */
@Injectable()
export class SalesService {
  constructor(private readonly ctx: FleetContext) {}

  /**
   * Registra en la transacción del llamador una venta CONFIRMED con el pago completo: los pagos suman exactamente el
   * total (subtotal menos descuentos). Devuelve su id.
   */
  async recordIn(tx: Tx, input: RecordSaleInput): Promise<string> {
    const zero = new Prisma.Decimal(0);
    const subtotal = input.lines.reduce((s, l) => s.plus(l.unitPrice), zero);
    const discountTotal = input.lines.reduce((s, l) => s.plus(l.discount), zero);
    const total = subtotal.minus(discountTotal);
    const paid = input.payments.reduce((s, p) => s.plus(p.amount), zero);
    if (!paid.equals(total)) {
      throw invalid(
        `Los pagos suman S/ ${paid.toFixed(2)} y el total es S/ ${total.toFixed(2)}: se confirma solo con el pago completo`,
      );
    }
    const tenantId = this.ctx.tenantId();
    const actor = this.ctx.actor();
    const now = this.ctx.now();
    const saleId = randomUUID();
    await tx.sale.create({
      data: {
        id: saleId,
        tenantId,
        code: saleCode(),
        channelId: input.channelId,
        status: 'CONFIRMED',
        subtotal,
        discountTotal,
        total,
        paidTotal: paid,
        createdByKind: actor.kind,
        createdById: actor.id,
      },
      select: { id: true },
    });
    await tx.saleLine.createMany({
      data: input.lines.map((l) => ({
        tenantId,
        saleId,
        concept: l.concept,
        description: l.description,
        quantity: 1,
        unitPrice: l.unitPrice,
        discount: l.discount,
        discountReason: l.discountReason,
        lineTotal: l.unitPrice.minus(l.discount),
        bookingItemId: l.concept === 'PASSENGER_FARE' ? l.bookingItemId : null,
        shipmentId: l.concept === 'PARCEL_FREIGHT' ? l.shipmentId : null,
        cargoOrderId: l.concept === 'CARGO_FREIGHT' ? l.cargoOrderId : null,
      })),
    });
    for (const p of input.payments) {
      const paymentId = randomUUID();
      await tx.payment.create({
        data: {
          id: paymentId,
          tenantId,
          method: p.method,
          walletBrand: p.walletBrand,
          amount: new Prisma.Decimal(p.amount),
          reference: p.reference,
          provider: p.provider,
          receivedByKind: actor.kind,
          receivedById: actor.id,
          receivedAt: now,
        },
        select: { id: true },
      });
      await tx.paymentAllocation.create({
        data: { tenantId, paymentId, saleId, amount: new Prisma.Decimal(p.amount) },
        select: { id: true },
      });
    }
    return saleId;
  }

  /**
   * Anula las líneas activas de los pasajeros (8.4); si la venta se queda sin líneas activas, se anula. Los pagos no
   * cambian: el reembolso llega con la caja (Fase 11).
   */
  async cancelLinesIn(tx: Tx, saleId: string, bookingItemIds: string[]): Promise<void> {
    const { count } = await tx.saleLine.updateMany({
      where: { saleId, bookingItemId: { in: bookingItemIds }, status: 'ACTIVE' },
      data: { status: 'CANCELLED' },
    });
    if (count !== bookingItemIds.length) throw new Error('Un pasajero no tiene su línea de venta');
    if ((await tx.saleLine.count({ where: { saleId, status: 'ACTIVE' } })) === 0) {
      await tx.sale.update({ where: { id: saleId }, data: { status: 'CANCELLED' }, select: { id: true } });
    }
  }

  /** Anula la línea activa de un envío (9.4b), si la tiene, y su venta si se queda sin líneas. Los pagos no cambian. */
  async cancelShipmentLineIn(tx: Tx, shipmentId: string): Promise<void> {
    await this.cancelLineWhere(tx, { shipmentId, status: 'ACTIVE' });
  }

  /** Anula la línea activa de un pedido de carga (10.3c), si la tiene, y su venta si se queda sin líneas. */
  async cancelCargoLineIn(tx: Tx, cargoOrderId: string): Promise<void> {
    await this.cancelLineWhere(tx, { cargoOrderId, status: 'ACTIVE' });
  }

  private async cancelLineWhere(
    tx: Tx,
    where: { shipmentId: string; status: 'ACTIVE' } | { cargoOrderId: string; status: 'ACTIVE' },
  ): Promise<void> {
    const line = await tx.saleLine.findFirst({ where, select: { id: true, saleId: true } });
    if (!line) return;
    await tx.saleLine.updateMany({ where: { id: line.id }, data: { status: 'CANCELLED' } });
    if ((await tx.saleLine.count({ where: { saleId: line.saleId, status: 'ACTIVE' } })) === 0) {
      await tx.sale.update({
        where: { id: line.saleId },
        data: { status: 'CANCELLED' },
        select: { id: true },
      });
    }
  }

  /** Pasa las líneas activas a otros pasajeros (cambio, 8.4) con su mismo importe: la venta no cambia. */
  async moveLinesIn(
    tx: Tx,
    saleId: string,
    moves: { fromItemId: string; toItemId: string; description: string }[],
  ): Promise<void> {
    for (const m of moves) {
      const line = await tx.saleLine.findFirstOrThrow({
        where: { saleId, bookingItemId: m.fromItemId, status: 'ACTIVE' },
      });
      await tx.saleLine.updateMany({ where: { id: line.id }, data: { status: 'CANCELLED' } });
      await tx.saleLine.create({
        data: {
          tenantId: line.tenantId,
          saleId,
          concept: line.concept,
          description: m.description,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discount: line.discount,
          discountReason: line.discountReason,
          lineTotal: line.lineTotal,
          bookingItemId: m.toItemId,
          replacesLineId: line.id,
        },
        select: { id: true },
      });
    }
  }

  /** Las ventas con sus pagos, por id. */
  async viewsIn(tx: Tx, saleIds: string[]): Promise<Map<string, SaleView>> {
    if (saleIds.length === 0) return new Map();
    const rows = await tx.sale.findMany({
      where: { id: { in: saleIds } },
      include: {
        lines: {
          where: { status: 'CANCELLED', replacedBy: null },
          select: { lineTotal: true },
        },
        allocations: { orderBy: { createdAt: 'asc' }, include: { payment: true } },
      },
    });
    return new Map(
      rows.map((s) => [
        s.id,
        {
          id: s.id,
          code: s.code,
          status: s.status,
          currency: 'PEN',
          subtotal: s.subtotal.toFixed(2),
          discountTotal: s.discountTotal.toFixed(2),
          total: s.total.toFixed(2),
          paidTotal: s.paidTotal.toFixed(2),
          cancelledTotal: s.lines.reduce((t, l) => t.plus(l.lineTotal), new Prisma.Decimal(0)).toFixed(2),
          payments: s.allocations.map((a): PaymentView => ({
            id: a.payment.id,
            method: a.payment.method,
            walletBrand: a.payment.walletBrand,
            amount: a.amount.toFixed(2),
            reference: a.payment.reference,
            provider: a.payment.provider,
            receivedAt: a.payment.receivedAt.toISOString(),
          })),
          createdAt: s.createdAt.toISOString(),
        },
      ]),
    );
  }
}

function saleCode(): string {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}
