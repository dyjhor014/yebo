import { Module } from '@nestjs/common';
import { CoreModule } from './infrastructure/core.module';
import { AccessModule } from './modules/access/access.module';
import { BillingModule } from './modules/billing/billing.module';
import { FleetModule } from './modules/fleet/fleet.module';
import { LocationsModule } from './modules/locations/locations.module';
import { AgenciesModule } from './modules/agencies/agencies.module';
import { RoutesModule } from './modules/routes/routes.module';
import { FaresModule } from './modules/fares/fares.module';
import { RatesModule } from './modules/rates/rates.module';
import { ShipmentsModule } from './modules/shipments/shipments.module';
import { CargoModule } from './modules/cargo/cargo.module';
import { TripsModule } from './modules/trips/trips.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { EquipmentModule } from './modules/equipment/equipment.module';
import { CustomersModule } from './modules/customers/customers.module';
import { BookingsModule } from './modules/bookings/bookings.module';
import { BoardingModule } from './modules/boarding/boarding.module';
import { ManifestsModule } from './modules/manifests/manifests.module';
import { TicketsModule } from './modules/tickets/tickets.module';
import { SiteModule } from './modules/site/site.module';
import { SupportModule } from './modules/support/support.module';
import { HealthModule } from './modules/health/health.module';
import { ClockModule } from './modules/identity/clock.module';
import { IdentityModule } from './modules/identity/identity.module';
import { TenancyModule } from './modules/tenancy/tenancy.module';

/** Proceso API (HTTP). */
@Module({
  imports: [
    CoreModule,
    ClockModule,
    HealthModule.forService('api'),
    TenancyModule,
    IdentityModule,
    AccessModule,
    BillingModule,
    SupportModule,
    SiteModule,
    LocationsModule,
    AgenciesModule,
    FleetModule,
    RoutesModule,
    FaresModule,
    RatesModule,
    ShipmentsModule,
    CargoModule,
    TripsModule,
    InventoryModule,
    EquipmentModule,
    CustomersModule,
    BookingsModule,
    TicketsModule,
    BoardingModule,
    ManifestsModule,
  ],
})
export class AppModule {}
