import { Controller, Get, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { TrackingResponse } from '@yebo/contracts';
import { Protected, RequiresModule } from '../../access/route-policy';
import { TrackingService } from '../tracking.service';

/** Historial interno de una encomienda (Fase 9.5; módulo PARCELS). */
@ApiTags('shipments')
@RequiresModule('PARCELS')
@Controller({ version: '1' })
export class TrackingController {
  constructor(private readonly service: TrackingService) {}

  @Get('shipments/:id/tracking')
  @Protected('shipments.read', 'READ')
  history(@Param('id') id: string): Promise<TrackingResponse> {
    return this.service.history(id);
  }
}
