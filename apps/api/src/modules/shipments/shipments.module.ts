import { Module } from '@nestjs/common';
import { BlindIndex } from '../../common/crypto/blind-index';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryModule } from '../inventory/inventory.module';
import { IdentityModule } from '../identity/identity.module';
import { RatesModule } from '../rates/rates.module';
import { SalesModule } from '../sales/sales.module';
import { DeliveryPinHasher } from './delivery-pin-hasher';
import { ShipmentsController } from './http/shipments.controller';
import { TransfersController } from './http/transfers.controller';
import { ShipmentsService } from './shipments.service';
import { TransfersService } from './transfers.service';
import { WarehousesService } from './warehouses.service';

/**
 * Encomiendas (Fase 9.2 y 9.3, capa L3): usa el tarifario (9.1), las ventas (L2), el motor de inventario (bodega) y
 * Argon2id del módulo de identidad. El viaje (boarding) usa TransfersService al registrar su salida.
 */
@Module({
  imports: [PermissionsModule, IdentityModule, RatesModule, SalesModule, InventoryModule],
  controllers: [ShipmentsController, TransfersController],
  providers: [
    ShipmentsService,
    TransfersService,
    WarehousesService,
    DeliveryPinHasher,
    FleetContext,
    FieldEncryption,
    BlindIndex,
  ],
  exports: [ShipmentsService, TransfersService],
})
export class ShipmentsModule {}
