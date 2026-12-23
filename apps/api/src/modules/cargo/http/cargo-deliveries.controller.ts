import { Body, Controller, Get, Headers, HttpCode, Param, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AuthorizePickupRequestSchema,
  CargoDeliverRequestSchema,
  CollectRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  PartyDocumentSchema,
  type AuthorizePickupRequest,
  type CargoDeliverRequest,
  type CargoOrder,
  type CollectRequest,
  type PartyDocument,
} from '@yebo/contracts';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { CargoDeliveriesService } from '../cargo-deliveries.service';
import { CargoOrdersService } from '../cargo-orders.service';

class CargoDeliverRequestDto extends createZodDto(CargoDeliverRequestSchema) {}
class CollectRequestDto extends createZodDto(CollectRequestSchema) {}
class AuthorizePickupRequestDto extends createZodDto(AuthorizePickupRequestSchema) {}
class PartyDocumentDto extends createZodDto(PartyDocumentSchema) {}

const idempotencyKey = (key: string | undefined): string => {
  const parsed = IdempotencyKeySchema.safeParse(key);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', 'Falta la cabecera Idempotency-Key o no es válida', 400);
  }
  return parsed.data;
};

/**
 * Entrega de la carga (Fase 10.3b; permiso cargo.deliver). Entregar, autorizar o revocar a quien recoge y las fotos de la
 * entrega cumplen lo ya contratado: FULFILL (también con la empresa suspendida). Cobrar el pago en destino, AFTER_SALES,
 * como en las encomiendas. Las fotos al cargar, con cargo.load; verlas, con cargo.read y nunca en público.
 */
@ApiTags('cargo')
@RequiresModule('CARGO', 'VEHICLE_TRANSPORT')
@Controller({ version: '1' })
export class CargoDeliveriesController {
  constructor(
    private readonly deliveries: CargoDeliveriesService,
    private readonly orders: CargoOrdersService,
  ) {}

  @Post('cargo-orders/:id/deliver')
  @HttpCode(200)
  @Protected('cargo.deliver', 'FULFILL')
  async deliver(@Param('id') id: string, @Body() body: CargoDeliverRequestDto): Promise<CargoOrder> {
    await this.deliveries.deliver(id, body as CargoDeliverRequest);
    return this.orders.get(id);
  }

  /** `Idempotency-Key` obligatoria: al repetir la petición, el mismo pedido y `Idempotent-Replayed: true`. */
  @Post('cargo-orders/:id/collect')
  @HttpCode(200)
  @Protected('cargo.deliver', 'AFTER_SALES')
  async collect(
    @Param('id') id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: string | undefined,
    @Body() body: CollectRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CargoOrder> {
    const { replayed } = await this.deliveries.collect(id, idempotencyKey(key), body as CollectRequest);
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return this.orders.get(id);
  }

  @Post('cargo-orders/:id/pickup-authorizations')
  @HttpCode(200)
  @Protected('cargo.deliver', 'FULFILL')
  async authorizePickup(
    @Param('id') id: string,
    @Body() body: AuthorizePickupRequestDto,
  ): Promise<CargoOrder> {
    await this.deliveries.authorizePickup(id, body as AuthorizePickupRequest);
    return this.orders.get(id);
  }

  @Post('cargo-orders/:id/pickup-authorizations/:authorizationId/revoke')
  @HttpCode(200)
  @Protected('cargo.deliver', 'FULFILL')
  async revokePickup(
    @Param('id') id: string,
    @Param('authorizationId') authorizationId: string,
    @Body() body: PartyDocumentDto,
  ): Promise<CargoOrder> {
    await this.deliveries.revokePickup(id, authorizationId, body as PartyDocument);
    return this.orders.get(id);
  }

  // Fotos: la imagen en el cuerpo (JPEG, PNG o WebP; hasta 5 MB); se guarda como JPEG sin metadatos.

  @Post('cargo-orders/:id/assignments/:assignmentId/photos')
  @HttpCode(200)
  @Protected('cargo.load', 'FULFILL')
  async loadingPhoto(
    @Param('id') id: string,
    @Param('assignmentId') assignmentId: string,
    @Body() body: unknown,
  ): Promise<CargoOrder> {
    await this.deliveries.addLoadingPhoto(id, assignmentId, body);
    return this.orders.get(id);
  }

  @Post('cargo-orders/:id/delivery/photos')
  @HttpCode(200)
  @Protected('cargo.deliver', 'FULFILL')
  async deliveryPhoto(@Param('id') id: string, @Body() body: unknown): Promise<CargoOrder> {
    await this.deliveries.addDeliveryPhoto(id, body);
    return this.orders.get(id);
  }

  /** La foto (privada): sin caché compartida ni ejecución de contenido. */
  @Get('cargo-orders/:id/photos/:evidenceId')
  @Protected('cargo.read', 'READ')
  async photo(
    @Param('id') id: string,
    @Param('evidenceId') evidenceId: string,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.deliveries.photo(id, evidenceId);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${file.filename}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type('image/jpeg').send(file.body);
  }
}
