import { Module } from '@nestjs/common';
import { BlindIndex } from '../../common/crypto/blind-index';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryModule } from '../inventory/inventory.module';
import { IdentityModule } from '../identity/identity.module';
import { RatesModule } from '../rates/rates.module';
import { SalesModule } from '../sales/sales.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { DeliveriesService } from './deliveries.service';
import { DeliveryPinHasher } from './delivery-pin-hasher';
import { ShipmentEvidenceService } from './evidence.service';
import { ExceptionsService } from './exceptions.service';
import { PickupService } from './pickup.service';
import { DeliveriesController } from './http/deliveries.controller';
import { ExceptionsController } from './http/exceptions.controller';
import { PublicTrackingController } from './http/public-tracking.controller';
import { ShipmentsController } from './http/shipments.controller';
import { TrackingController } from './http/tracking.controller';
import { TransfersController } from './http/transfers.controller';
import { ShipmentPeople } from './shipment-people';
import { ShipmentRecords } from './shipment-records';
import { ShipmentsService } from './shipments.service';
import { TrackingService } from './tracking.service';
import { TransfersService } from './transfers.service';
import { WarehousesService } from './warehouses.service';

/**
 * Encomiendas (Fase 9.2 a 9.5, capa L3): usa el tarifario (9.1), las ventas (L2), el motor de inventario (bodega) y
 * Argon2id del módulo de identidad. El viaje (boarding) usa TransfersService al registrar su salida.
 */
@Module({
  imports: [PermissionsModule, TenancyModule, IdentityModule, RatesModule, SalesModule, InventoryModule],
  controllers: [
    ShipmentsController,
    TransfersController,
    DeliveriesController,
    ExceptionsController,
    TrackingController,
    PublicTrackingController,
  ],
  providers: [
    ShipmentsService,
    DeliveriesService,
    ExceptionsService,
    PickupService,
    ShipmentEvidenceService,
    ShipmentPeople,
    ShipmentRecords,
    TrackingService,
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
