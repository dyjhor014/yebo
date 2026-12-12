import { Module } from '@nestjs/common';
import { BlindIndex } from '../../common/crypto/blind-index';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryModule } from '../inventory/inventory.module';
import { RatesModule } from '../rates/rates.module';
import { SalesModule } from '../sales/sales.module';
import { ShipmentPeople } from '../shipments/shipment-people';
import { CargoAssignmentsService } from './cargo-assignments.service';
import { CargoOrdersService } from './cargo-orders.service';
import { CargoOrdersController } from './http/cargo-orders.controller';

/**
 * Carga y transporte de vehículos (Fase 10, capa L3): pedidos y cotización (10.1), contratación (10.2a) y asignación a
 * viajes (10.2b). Usa el tarifario (9.1/10.1), las tarifas por unidad (7.2), el canal de venta (L2) y el motor de
 * inventario. Sus personas se cifran como las de las encomiendas. El viaje (boarding) usa la asignación al salir.
 */
@Module({
  imports: [PermissionsModule, RatesModule, SalesModule, InventoryModule],
  controllers: [CargoOrdersController],
  providers: [
    CargoOrdersService,
    CargoAssignmentsService,
    ShipmentPeople,
    FleetContext,
    FieldEncryption,
    BlindIndex,
  ],
  exports: [CargoAssignmentsService],
})
export class CargoModule {}
