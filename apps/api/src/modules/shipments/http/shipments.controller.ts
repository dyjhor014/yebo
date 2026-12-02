import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CreateShipmentRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  PartyRoleSchema,
  RevealPartyRequestSchema,
  ShipmentQuoteRequestSchema,
  ShipmentSettingsSchema,
  ShipmentsQuerySchema,
  type CreateShipmentRequest,
  type RateQuote,
  type RevealPartyResponse,
  type Shipment,
  type ShipmentDesk,
  type ShipmentOptions,
  type ShipmentSettings,
  type ShipmentsResponse,
} from '@yebo/contracts';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { ShipmentsService } from '../shipments.service';

class CreateShipmentRequestDto extends createZodDto(CreateShipmentRequestSchema) {}
class ShipmentQuoteRequestDto extends createZodDto(ShipmentQuoteRequestSchema) {}
class ShipmentSettingsDto extends createZodDto(ShipmentSettingsSchema) {}
class RevealPartyRequestDto extends createZodDto(RevealPartyRequestSchema) {}

/**
 * Recepción de encomiendas (Fase 9.2; módulo PARCELS). Recibir es NEW_COMMERCIAL (no con la empresa suspendida);
 * cotizar, buscar y ver, READ; los ajustes, CONFIGURE. Ver completos los datos de una parte exige `customers.pii.read`.
 */
@ApiTags('shipments')
@RequiresModule('PARCELS')
@Controller({ version: '1' })
export class ShipmentsController {
  constructor(private readonly service: ShipmentsService) {}

  @Get('shipment-settings')
  @Protected('shipments.configure', 'READ')
  settings(): Promise<ShipmentSettings> {
    return this.service.settings();
  }

  @Put('shipment-settings')
  @Protected('shipments.configure', 'CONFIGURE')
  updateSettings(@Body() body: ShipmentSettingsDto): Promise<ShipmentSettings> {
    return this.service.updateSettings(body);
  }

  @Get('shipment-desk')
  @Protected('shipments.receive', 'READ')
  desk(): Promise<ShipmentDesk> {
    return this.service.desk();
  }

  @Get('shipment-options')
  @Protected('shipments.read', 'READ')
  options(): Promise<ShipmentOptions> {
    return this.service.options();
  }

  @Post('shipment-desk/quote')
  @HttpCode(200)
  @Protected('shipments.receive', 'READ')
  quote(@Body() body: ShipmentQuoteRequestDto): Promise<RateQuote> {
    return this.service.quote(body);
  }

  /** `Idempotency-Key` obligatoria: 201 al recibir; 200 (y `Idempotent-Replayed: true`) al repetir la petición. */
  @Post('shipments')
  @Protected('shipments.receive', 'NEW_COMMERCIAL')
  async create(
    @Headers(IDEMPOTENCY_KEY_HEADER) key: string | undefined,
    @Body() body: CreateShipmentRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Shipment> {
    const parsed = IdempotencyKeySchema.safeParse(key);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', 'Falta la cabecera Idempotency-Key o no es válida', 400);
    }
    const { shipment, replayed } = await this.service.create(parsed.data, body as CreateShipmentRequest);
    if (replayed) {
      res.status(200);
      res.setHeader('Idempotent-Replayed', 'true');
    }
    return shipment;
  }

  @Get('shipments')
  @Protected('shipments.read', 'READ')
  async list(@Query() query: Record<string, unknown>): Promise<ShipmentsResponse> {
    const parsed = ShipmentsQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', parsed.error.issues[0]?.message ?? 'Búsqueda no válida', 400);
    }
    return { shipments: await this.service.list(parsed.data) };
  }

  @Get('shipments/:id')
  @Protected('shipments.read', 'READ')
  get(@Param('id') id: string): Promise<Shipment> {
    return this.service.get(id);
  }

  @Post('shipments/:id/parties/:role/reveal')
  @HttpCode(200)
  @Protected('customers.pii.read', 'READ')
  reveal(
    @Param('id') id: string,
    @Param('role') role: string,
    @Body() body: RevealPartyRequestDto,
  ): Promise<RevealPartyResponse> {
    const parsed = PartyRoleSchema.safeParse(role.toUpperCase());
    if (!parsed.success) throw new AppError('NOT_FOUND', 'Recurso no encontrado', 404);
    return this.service.reveal(id, parsed.data, body);
  }
}
