import { Injectable, Logger } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDirectoryService } from '../tenancy/tenant-directory.service';
import { BookingExpiryService } from './booking-expiry.service';

export type BookingExpirySummary = { tenants: number; expired: number; failed: number };

/**
 * Vence las retenciones de todas las empresas (también suspendidas o vencidas: liberar su inventario no es una venta
 * nueva). Cada empresa corre con su tenant en el contexto, con `yebo_app` y RLS; un error en una no detiene las demás.
 * Idempotente.
 */
@Injectable()
export class BookingExpiryRunner {
  private readonly logger = new Logger(BookingExpiryRunner.name);

  constructor(
    private readonly directory: TenantDirectoryService,
    private readonly bookings: BookingExpiryService,
    private readonly cls: ClsService<RequestContextStore>,
  ) {}

  async runDue(): Promise<BookingExpirySummary> {
    const summary: BookingExpirySummary = { tenants: 0, expired: 0, failed: 0 };
    for (const tenant of await this.directory.all()) {
      summary.tenants += 1;
      await this.cls.run(async () => {
        this.cls.set('tenantId', tenant.id);
        this.cls.set('tenant', tenant);
        try {
          summary.expired += await this.bookings.expireDue();
        } catch (error) {
          summary.failed += 1;
          this.logger.error(
            { event: 'booking_expiry_failed', tenantId: tenant.id, err: error },
            'No se pudieron vencer las retenciones de una empresa',
          );
        }
      });
    }
    return summary;
  }
}
