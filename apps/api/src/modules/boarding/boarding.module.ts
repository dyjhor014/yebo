import { Module } from '@nestjs/common';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { CargoModule } from '../cargo/cargo.module';
import { CustomersModule } from '../customers/customers.module';
import { FleetContext } from '../fleet/fleet-context';
import { IdentityModule } from '../identity/identity.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { TicketsModule } from '../tickets/tickets.module';
import { BoardingService } from './boarding.service';
import { BoardingController } from './http/boarding.controller';

/** Embarque en línea y horas reales del viaje (Fase 8.5, capa L3). */
@Module({
  imports: [PermissionsModule, CustomersModule, IdentityModule, TicketsModule, ShipmentsModule, CargoModule],
  controllers: [BoardingController],
  providers: [BoardingService, FleetContext, FieldEncryption],
})
export class BoardingModule {}
