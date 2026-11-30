import { Module } from '@nestjs/common';
import { BlindIndex } from '../../common/crypto/blind-index';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { FleetContext } from '../fleet/fleet-context';
import { IdentityModule } from '../identity/identity.module';
import { RatesModule } from '../rates/rates.module';
import { SalesModule } from '../sales/sales.module';
import { DeliveryPinHasher } from './delivery-pin-hasher';
import { ShipmentsController } from './http/shipments.controller';
import { ShipmentsService } from './shipments.service';

/** Encomiendas (Fase 9.2, capa L3): usa el tarifario (9.1), las ventas (L2) y Argon2id del módulo de identidad. */
@Module({
  imports: [PermissionsModule, IdentityModule, RatesModule, SalesModule],
  controllers: [ShipmentsController],
  providers: [ShipmentsService, DeliveryPinHasher, FleetContext, FieldEncryption, BlindIndex],
  exports: [ShipmentsService],
})
export class ShipmentsModule {}
