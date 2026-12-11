import { Module } from '@nestjs/common';
import { BlindIndex } from '../../common/crypto/blind-index';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { FleetContext } from '../fleet/fleet-context';
import { RatesModule } from '../rates/rates.module';
import { SalesModule } from '../sales/sales.module';
import { ShipmentPeople } from '../shipments/shipment-people';
import { CargoOrdersService } from './cargo-orders.service';
import { CargoOrdersController } from './http/cargo-orders.controller';

/**
 * Carga y transporte de vehículos (Fase 10, capa L3): pedidos y cotización (10.1). Usa el tarifario (9.1/10.1), las
 * tarifas por unidad (7.2) y el canal de venta (L2). Sus personas se cifran como las de las encomiendas.
 */
@Module({
  imports: [PermissionsModule, RatesModule, SalesModule],
  controllers: [CargoOrdersController],
  providers: [CargoOrdersService, ShipmentPeople, FleetContext, FieldEncryption, BlindIndex],
})
export class CargoModule {}
