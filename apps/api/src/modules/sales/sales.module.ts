import { Module } from '@nestjs/common';
import { FleetContext } from '../fleet/fleet-context';
import { SalesService } from './sales.service';

/**
 * Ventas y pagos registrados (Fase 8.3, capa L2). Sin rutas propias todavía: la venta de pasajes la usa al confirmar
 * una reserva. La caja (Fase 11) se enganchará a sus pagos.
 */
@Module({
  providers: [SalesService, FleetContext],
  exports: [SalesService],
})
export class SalesModule {}
