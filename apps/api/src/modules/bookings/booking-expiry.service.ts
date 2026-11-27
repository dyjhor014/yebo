import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryService } from '../inventory/inventory.service';

const UUID = z.uuid();
/** Cuántas retenciones vencidas se cierran por empresa y vuelta (el resto, en la siguiente). */
const EXPIRE_BATCH = 500;

/** Vencimiento de las retenciones (Fase 8.2; F8-Q5): lo usan la venta (por viaje) y el job del worker (por empresa). */
@Injectable()
export class BookingExpiryService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly inventory: InventoryService,
  ) {}

  /**
   * Cierra las retenciones vencidas (de un viaje, o de toda la empresa en el job): EXPIRED, con sus pasajeros, y libera
   * su inventario en la misma transacción. Las que otra transacción tiene tomadas se saltan (la siguiente vuelta).
   */
  async expireDue(tripId?: string): Promise<number> {
    if (tripId !== undefined && !UUID.safeParse(tripId).success) return 0;
    const now = this.ctx.now();
    return this.db.transaction(async (tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT b.id::text FROM bookings b
         WHERE b.status = 'HOLD' AND b.hold_expires_at <= ${now}
           AND (${tripId ?? null}::uuid IS NULL
                OR EXISTS (SELECT 1 FROM booking_items i WHERE i.booking_id = b.id AND i.trip_id = ${tripId ?? null}::uuid))
         ORDER BY b.id LIMIT ${EXPIRE_BATCH} FOR UPDATE OF b SKIP LOCKED`;
      if (due.length === 0) return 0;
      const ids = due.map((d) => d.id);
      await tx.$executeRaw`
        UPDATE bookings SET status = 'EXPIRED', expired_at = ${now}, updated_at = ${now} WHERE id = ANY(${ids}::uuid[])`;
      const items = await tx.$queryRaw<{ id: string }[]>`
        UPDATE booking_items SET status = 'EXPIRED' WHERE booking_id = ANY(${ids}::uuid[]) AND status = 'HELD'
        RETURNING id::text`;
      await this.inventory.releaseIn(
        tx,
        items.map((i) => i.id),
        false,
      );
      return ids.length;
    });
  }
}
