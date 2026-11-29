import { Module } from '@nestjs/common';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { CustomersModule } from '../customers/customers.module';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryModule } from '../inventory/inventory.module';
import { SalesModule } from '../sales/sales.module';
import { TicketsModule } from '../tickets/tickets.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { BookingChangesService } from './booking-changes.service';
import { BookingDeskService } from './booking-desk.service';
import { BookingExpiryRunner } from './booking-expiry.runner';
import { BookingExpiryService } from './booking-expiry.service';
import { BookingPlanner } from './booking-planner.service';
import { BookingsService } from './bookings.service';
import { BookingDeskController } from './http/booking-desk.controller';
import { BookingsController } from './http/bookings.controller';

/**
 * Reservas y retenciones (Fase 8.2, capa L3): usa el motor de inventario (7.4) y los clientes (8.1); al confirmar
 * (8.3), las ventas (L2) y los boletos. El job que vence
 * las retenciones vive en el worker (bookings.worker.ts); BookingExpiryRunner se registra también aquí para que las
 * pruebas de integración lo ejecuten con la aplicación.
 */
@Module({
  imports: [PermissionsModule, InventoryModule, CustomersModule, TenancyModule, SalesModule, TicketsModule],
  controllers: [BookingsController, BookingDeskController],
  providers: [
    BookingsService,
    BookingChangesService,
    BookingDeskService,
    BookingPlanner,
    BookingExpiryService,
    BookingExpiryRunner,
    FleetContext,
    FieldEncryption,
  ],
  exports: [BookingsService],
})
export class BookingsModule {}
