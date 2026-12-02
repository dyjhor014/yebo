import { Module } from '@nestjs/common';
import { PermissionsModule } from '../access/permissions.module';
import { FleetContext } from '../fleet/fleet-context';
import { GoodsCategoriesService } from './goods-categories.service';
import { RatesController } from './http/rates.controller';
import { RatesService } from './rates.service';

/** Tarifario de encomiendas: categorías, tarifarios con versiones y cotización (Fase 9.1; F9-Q1). */
@Module({
  imports: [PermissionsModule],
  controllers: [RatesController],
  providers: [RatesService, GoodsCategoriesService, FleetContext],
  exports: [RatesService, GoodsCategoriesService],
})
export class RatesModule {}
