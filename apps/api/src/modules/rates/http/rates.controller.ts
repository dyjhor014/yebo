import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CreateGoodsCategoryRequestSchema,
  CreateRateTableRequestSchema,
  RateServiceSchema,
  PublishRateDraftRequestSchema,
  RateQuoteRequestSchema,
  RateTableRequestSchema,
  SaveRateDraftRequestSchema,
  UpdateGoodsCategoryRequestSchema,
  type GoodsCategoriesResponse,
  type GoodsCategory,
  type RatePlacesResponse,
  type RateQuote,
  type RateTable,
  type RateTablesResponse,
  type RateVersion,
} from '@yebo/contracts';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { Protected, RequiresModule } from '../../access/route-policy';
import { GoodsCategoriesService } from '../goods-categories.service';
import { RatesService } from '../rates.service';

class CreateGoodsCategoryRequestDto extends createZodDto(CreateGoodsCategoryRequestSchema) {}
class UpdateGoodsCategoryRequestDto extends createZodDto(UpdateGoodsCategoryRequestSchema) {}
class RateTableRequestDto extends createZodDto(RateTableRequestSchema) {}
class CreateRateTableRequestDto extends createZodDto(CreateRateTableRequestSchema) {}
class RateTablesQueryDto extends createZodDto(z.object({ service: RateServiceSchema.optional() }).strict()) {}
class SaveRateDraftRequestDto extends createZodDto(SaveRateDraftRequestSchema) {}
class PublishRateDraftRequestDto extends createZodDto(PublishRateDraftRequestSchema) {}
class RateQuoteRequestDto extends createZodDto(RateQuoteRequestSchema) {}

/**
 * Tarifarios de encomiendas (Fase 9.1) y de carga (10.1): permiso rates.manage y módulo PARCELS o CARGO (cada
 * tarifario, el de su servicio). Leer y cotizar son READ; lo demás, CONFIGURE (bloqueado en SUSPENDED, EXPIRED y
 * CANCELLED). Quien recibe o cotiza un pedido lo hace con su propio permiso (9.2, 10.1).
 */
@ApiTags('rates')
@RequiresModule('PARCELS', 'CARGO')
@Controller({ version: '1' })
export class RatesController {
  constructor(
    private readonly rates: RatesService,
    private readonly categories: GoodsCategoriesService,
  ) {}

  @Get('goods-categories')
  @Protected('rates.manage', 'READ')
  async listCategories(): Promise<GoodsCategoriesResponse> {
    return { categories: await this.categories.list() };
  }

  @Post('goods-categories')
  @Protected('rates.manage', 'CONFIGURE')
  createCategory(@Body() body: CreateGoodsCategoryRequestDto): Promise<GoodsCategory> {
    return this.categories.create(body);
  }

  @Put('goods-categories/:id')
  @Protected('rates.manage', 'CONFIGURE')
  updateCategory(
    @Param('id') id: string,
    @Body() body: UpdateGoodsCategoryRequestDto,
  ): Promise<GoodsCategory> {
    return this.categories.update(id, body);
  }

  @Post('goods-categories/:id/archive')
  @HttpCode(200)
  @Protected('rates.manage', 'CONFIGURE')
  archiveCategory(@Param('id') id: string): Promise<GoodsCategory> {
    return this.categories.archive(id, true);
  }

  @Post('goods-categories/:id/restore')
  @HttpCode(200)
  @Protected('rates.manage', 'CONFIGURE')
  restoreCategory(@Param('id') id: string): Promise<GoodsCategory> {
    return this.categories.archive(id, false);
  }

  @Get('rate-places')
  @Protected('rates.manage', 'READ')
  async places(): Promise<RatePlacesResponse> {
    return { locations: await this.rates.places() };
  }

  @Get('rate-tables')
  @Protected('rates.manage', 'READ')
  async list(@Query() query: RateTablesQueryDto): Promise<RateTablesResponse> {
    return { tables: await this.rates.list(query.service) };
  }

  @Post('rate-tables')
  @Protected('rates.manage', 'CONFIGURE')
  create(@Body() body: CreateRateTableRequestDto): Promise<RateTable> {
    return this.rates.create(body.name, body.service);
  }

  @Get('rate-tables/:id')
  @Protected('rates.manage', 'READ')
  get(@Param('id') id: string): Promise<RateTable> {
    return this.rates.get(id);
  }

  @Put('rate-tables/:id')
  @Protected('rates.manage', 'CONFIGURE')
  rename(@Param('id') id: string, @Body() body: RateTableRequestDto): Promise<RateTable> {
    return this.rates.rename(id, body.name);
  }

  @Post('rate-tables/:id/archive')
  @HttpCode(200)
  @Protected('rates.manage', 'CONFIGURE')
  archive(@Param('id') id: string): Promise<RateTable> {
    return this.rates.archive(id, true);
  }

  @Post('rate-tables/:id/restore')
  @HttpCode(200)
  @Protected('rates.manage', 'CONFIGURE')
  restore(@Param('id') id: string): Promise<RateTable> {
    return this.rates.archive(id, false);
  }

  @Put('rate-tables/:id/draft')
  @Protected('rates.manage', 'CONFIGURE')
  saveDraft(@Param('id') id: string, @Body() body: SaveRateDraftRequestDto): Promise<RateVersion> {
    return this.rates.saveDraft(id, body);
  }

  @Post('rate-tables/:id/draft/publish')
  @HttpCode(200)
  @Protected('rates.manage', 'CONFIGURE')
  publish(@Param('id') id: string, @Body() body: PublishRateDraftRequestDto): Promise<RateVersion> {
    return this.rates.publish(id, body);
  }

  @Get('rate-tables/:id/versions/:version')
  @Protected('rates.manage', 'READ')
  version(@Param('id') id: string, @Param('version', ParseIntPipe) version: number): Promise<RateVersion> {
    return this.rates.version(id, version);
  }

  @Post('rate-tables/:id/versions/:version/cancel')
  @HttpCode(200)
  @Protected('rates.manage', 'CONFIGURE')
  cancel(@Param('id') id: string, @Param('version', ParseIntPipe) version: number): Promise<RateVersion> {
    return this.rates.cancel(id, version);
  }

  @Post('rate-tables/:id/quote')
  @HttpCode(200)
  @Protected('rates.manage', 'READ')
  quote(@Param('id') id: string, @Body() body: RateQuoteRequestDto): Promise<RateQuote> {
    return this.rates.quote(id, body);
  }
}
