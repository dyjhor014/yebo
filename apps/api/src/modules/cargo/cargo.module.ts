import { Module } from '@nestjs/common';
import { BlindIndex } from '../../common/crypto/blind-index';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { IdentityModule } from '../identity/identity.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryModule } from '../inventory/inventory.module';
import { RatesModule } from '../rates/rates.module';
import { SalesModule } from '../sales/sales.module';
import { ShipmentPeople } from '../shipments/shipment-people';
import { CargoAssignmentsService } from './cargo-assignments.service';
import { CargoDeliveriesService } from './cargo-deliveries.service';
import { CargoManifestsService } from './cargo-manifests.service';
import { CargoOrdersService } from './cargo-orders.service';
import { CargoRefundsService } from './cargo-refunds.service';
import { CargoTrackingService } from './cargo-tracking.service';
import { CargoDeliveriesController } from './http/cargo-deliveries.controller';
import { CargoOrdersController } from './http/cargo-orders.controller';
import { CargoRefundsManifestsController } from './http/cargo-refunds-manifests.controller';
import { PublicCargoTrackingController } from './http/public-cargo-tracking.controller';

/**
 * Carga y transporte de vehículos (Fase 10, capa L3): pedidos y cotización (10.1), contratación (10.2a) y asignación a
 * viajes (10.2b),
 * carga, descarga y seguimiento (10.3a), la entrega, el cobro en destino, las fotos y el seguimiento público (10.3b), y la anulación con devolución y el manifiesto (10.3c). Usa el tarifario (9.1/10.1), las tarifas por unidad (7.2), el canal de venta (L2) y el motor de
 * inventario. Sus personas se cifran como las de las encomiendas. El viaje (boarding) usa la asignación al salir.
 */
@Module({
  imports: [PermissionsModule, IdentityModule, TenancyModule, RatesModule, SalesModule, InventoryModule],
  controllers: [
    CargoOrdersController,
    CargoDeliveriesController,
    CargoRefundsManifestsController,
    PublicCargoTrackingController,
  ],
  providers: [
    CargoOrdersService,
    CargoAssignmentsService,
    CargoTrackingService,
    CargoDeliveriesService,
    CargoRefundsService,
    CargoManifestsService,
    ShipmentPeople,
    FleetContext,
    FieldEncryption,
    BlindIndex,
  ],
  exports: [CargoAssignmentsService],
})
export class CargoModule {}
