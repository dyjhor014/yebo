import { Body, Controller, Get, Headers, HttpCode, Ip, Param, Post, Put, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AuthorizePickupRequestSchema,
  CollectRequestSchema,
  DeliverRequestSchema,
  DeliverySettingsSchema,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  PartyDocumentSchema,
  RequestAuthorizationSchema,
  ResetPinRequestSchema,
  type AuthorizePickupRequest,
  type CollectRequest,
  type DeliverRequest,
  type DeliveryDesk,
  type DeliverySettings,
  type PartyDocument,
  type ResetPinRequest,
  type Shipment,
  type ShipmentAuthorization,
} from '@yebo/contracts';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { DeliveriesService } from '../deliveries.service';
import { ShipmentsService } from '../shipments.service';

class DeliverySettingsDto extends createZodDto(DeliverySettingsSchema) {}
class DeliverRequestDto extends createZodDto(DeliverRequestSchema) {}
class CollectRequestDto extends createZodDto(CollectRequestSchema) {}
class AuthorizePickupRequestDto extends createZodDto(AuthorizePickupRequestSchema) {}
class PartyDocumentDto extends createZodDto(PartyDocumentSchema) {}
class RequestAuthorizationDto extends createZodDto(RequestAuthorizationSchema) {}
class ResetPinRequestDto extends createZodDto(ResetPinRequestSchema) {}

/**
 * Entrega (Fase 9.4a; módulo PARCELS). Entregar y reemplazar la clave es FULFILL, y cobrar el saldo, AFTER_SALES: también
 * con la empresa suspendida (multitenancy §5). El PIN entra y nunca sale.
 */
@ApiTags('deliveries')
@RequiresModule('PARCELS')
@Controller({ version: '1' })
export class DeliveriesController {
  constructor(
    private readonly service: DeliveriesService,
    private readonly shipments: ShipmentsService,
  ) {}

  /** 9.6d: lo que necesita quien entrega, sin leer los ajustes. */
  @Get('delivery-desk')
  @Protected('shipments.deliver', 'READ')
  desk(): Promise<DeliveryDesk> {
    return this.service.desk();
  }

  @Get('delivery-settings')
  @Protected('shipments.configure', 'READ')
  settings(): Promise<DeliverySettings> {
    return this.service.settings();
  }

  @Put('delivery-settings')
  @Protected('shipments.configure', 'CONFIGURE')
  updateSettings(@Body() body: DeliverySettingsDto): Promise<DeliverySettings> {
    return this.service.updateSettings(body);
  }

  @Post('shipments/:id/deliver')
  @HttpCode(200)
  @Protected('shipments.deliver', 'FULFILL')
  async deliver(
    @Param('id') id: string,
    @Body() body: DeliverRequestDto,
    @Ip() ip: string,
  ): Promise<Shipment> {
    await this.service.deliver(id, body as DeliverRequest, ip || null);
    return this.shipments.get(id);
  }

  @Post('shipments/:id/collect')
  @HttpCode(200)
  @Protected('shipments.deliver', 'AFTER_SALES')
  async collect(
    @Param('id') id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: string | undefined,
    @Body() body: CollectRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Shipment> {
    const parsed = IdempotencyKeySchema.safeParse(key);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', 'Falta la cabecera Idempotency-Key o no es válida', 400);
    }
    const { replayed } = await this.service.collect(id, parsed.data, body as CollectRequest);
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return this.shipments.get(id);
  }

  @Post('shipments/:id/pickup-authorizations')
  @Protected('shipments.deliver', 'FULFILL')
  async authorizePickup(@Param('id') id: string, @Body() body: AuthorizePickupRequestDto): Promise<Shipment> {
    await this.service.authorizePickup(id, body as AuthorizePickupRequest);
    return this.shipments.get(id);
  }

  @Post('shipments/:id/pickup-authorizations/:authorizationId/revoke')
  @HttpCode(200)
  @Protected('shipments.deliver', 'FULFILL')
  async revokePickup(
    @Param('id') id: string,
    @Param('authorizationId') authorizationId: string,
    @Body() body: PartyDocumentDto,
  ): Promise<Shipment> {
    await this.service.revokePickup(id, authorizationId, body as PartyDocument);
    return this.shipments.get(id);
  }

  @Post('shipments/:id/pin-reset-requests')
  @Protected('shipments.deliver', 'FULFILL')
  requestReset(
    @Param('id') id: string,
    @Body() body: RequestAuthorizationDto,
    @Ip() ip: string,
  ): Promise<ShipmentAuthorization> {
    return this.service.requestReset(id, body.reason, ip || null);
  }

  @Post('shipment-authorizations/:authorizationId/approve')
  @HttpCode(200)
  @Protected('shipments.pin.reset', 'FULFILL')
  approve(
    @Param('authorizationId') authorizationId: string,
    @Ip() ip: string,
  ): Promise<ShipmentAuthorization> {
    return this.service.approve(authorizationId, ip || null);
  }

  /** Sin cuatro ojos exige `shipments.pin.reset`; con ellos, la aprobación de otra persona. */
  @Post('shipments/:id/pin-reset')
  @HttpCode(200)
  @Protected('shipments.deliver', 'FULFILL')
  async resetPin(@Param('id') id: string, @Body() body: ResetPinRequestDto): Promise<Shipment> {
    await this.service.resetPin(id, body as ResetPinRequest);
    return this.shipments.get(id);
  }
}
