import { Module } from '@nestjs/common';
import { PermissionsModule } from '../access/permissions.module';
import { FleetContext } from '../fleet/fleet-context';
import { SalesChannelAccess } from './sales-channel-access.service';
import { SalesService } from './sales.service';

/**
 * Ventas y pagos registrados (Fase 8.3, capa L2). Sin rutas propias todavía: la venta de pasajes la usa al confirmar
 * una reserva. La caja (Fase 11) se enganchará a sus pagos.
 */
@Module({
  imports: [PermissionsModule],
  providers: [SalesService, SalesChannelAccess, FleetContext],
  exports: [SalesService, SalesChannelAccess],
})
export class SalesModule {}
