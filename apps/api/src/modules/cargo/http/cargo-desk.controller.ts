import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CargoDeskLegQuerySchema,
  type CargoDesk,
  type CargoDeskBoard,
  type CargoDeskLegQuery,
  type CargoDeskTrip,
} from '@yebo/contracts';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { CargoDeskService } from '../cargo-desk.service';

const legOf = (query: Record<string, unknown>): CargoDeskLegQuery => {
  const parsed = CargoDeskLegQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', 'Indica la sucursal de origen y la de destino', 400);
  }
  return parsed.data;
};

/** Lecturas de las pantallas de carga (Fase 10.5a): cargo.read, READ, módulo CARGO o VEHICLE_TRANSPORT. */
@ApiTags('cargo')
@RequiresModule('CARGO', 'VEHICLE_TRANSPORT')
@Protected('cargo.read', 'READ')
@Controller({ version: '1', path: 'cargo-desk' })
export class CargoDeskController {
  constructor(private readonly service: CargoDeskService) {}

  @Get()
  desk(): Promise<CargoDesk> {
    return this.service.desk();
  }

  @Get('trips')
  async trips(@Query() query: Record<string, unknown>): Promise<{ trips: CargoDeskTrip[] }> {
    return { trips: await this.service.trips(legOf(query)) };
  }

  @Get('trips/:tripId')
  board(@Param('tripId') tripId: string, @Query() query: Record<string, unknown>): Promise<CargoDeskBoard> {
    return this.service.board(tripId, legOf(query));
  }
}
