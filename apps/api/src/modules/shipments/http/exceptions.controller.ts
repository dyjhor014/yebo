import { Body, Controller, Get, HttpCode, Ip, Param, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AccessPurposeSchema,
  CancelShipmentRequestSchema,
  ExceptionalDeliverRequestSchema,
  ExceptionalRequestSchema,
  ExceptionsQuerySchema,
  ReturnRequestSchema,
  type CancelShipmentRequest,
  type EvidenceTarget,
  type ExceptionalDeliverRequest,
  type ExceptionalDelivery,
  type ExceptionalRequest,
  type ExceptionsQuery,
  type ReturnRequest,
  type Shipment,
  type ShipmentAuthorization,
  type UncollectedShipment,
} from '@yebo/contracts';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { Protected, RequiresModule } from '../../access/route-policy';
import { ShipmentEvidenceService } from '../evidence.service';
import { ExceptionsService } from '../exceptions.service';
import { ShipmentsService } from '../shipments.service';

class ExceptionalRequestDto extends createZodDto(ExceptionalRequestSchema) {}
class ExceptionalDeliverRequestDto extends createZodDto(ExceptionalDeliverRequestSchema) {}
class ReturnRequestDto extends createZodDto(ReturnRequestSchema) {}
class CancelShipmentRequestDto extends createZodDto(CancelShipmentRequestSchema) {}
class ExceptionsQueryDto extends createZodDto(ExceptionsQuerySchema) {}
class UncollectedQueryDto extends createZodDto(z.object({ branchId: z.uuid().optional() }).strict()) {}
class EvidenceFileQueryDto extends createZodDto(
  z.object({ purpose: AccessPurposeSchema.optional() }).strict(),
) {}

/**
 * Excepciones de la entrega (Fase 9.4b; módulo PARCELS). Entregar y devolver es FULFILL, y anular la recepción,
 * AFTER_SALES: también con la empresa suspendida (multitenancy §5).
 */
@ApiTags('deliveries')
@RequiresModule('PARCELS')
@Controller({ version: '1' })
export class ExceptionsController {
  constructor(
    private readonly service: ExceptionsService,
    private readonly evidence: ShipmentEvidenceService,
    private readonly shipments: ShipmentsService,
  ) {}

  @Post('shipments/:id/exceptional-requests')
  @Protected('shipments.deliver', 'FULFILL')
  request(
    @Param('id') id: string,
    @Body() body: ExceptionalRequestDto,
    @Ip() ip: string,
  ): Promise<ShipmentAuthorization> {
    return this.service.request(id, body as ExceptionalRequest, ip || null);
  }

  @Post('exceptional-requests/:authorizationId/approve')
  @HttpCode(200)
  @Protected('shipments.deliver.exceptional.approve', 'FULFILL')
  approve(
    @Param('authorizationId') authorizationId: string,
    @Ip() ip: string,
  ): Promise<ShipmentAuthorization> {
    return this.service.approve(authorizationId, ip || null);
  }

  @Get('shipment-authorizations')
  @Protected('shipments.read', 'READ')
  async pending(): Promise<{ authorizations: ShipmentAuthorization[] }> {
    return { authorizations: await this.service.pendingAuthorizations() };
  }

  @Post('shipments/:id/deliver-exceptional')
  @HttpCode(200)
  @Protected('shipments.deliver', 'FULFILL')
  async deliver(@Param('id') id: string, @Body() body: ExceptionalDeliverRequestDto): Promise<Shipment> {
    await this.service.deliver(id, body as ExceptionalDeliverRequest);
    return this.shipments.get(id);
  }

  @Get('exceptional-deliveries')
  @Protected('shipments.read', 'READ')
  async report(@Query() query: ExceptionsQueryDto): Promise<{ deliveries: ExceptionalDelivery[] }> {
    return { deliveries: await this.service.report(query as ExceptionsQuery) };
  }

  @Post('shipments/:id/return')
  @HttpCode(200)
  @Protected('shipments.return', 'FULFILL')
  async returnToSender(@Param('id') id: string, @Body() body: ReturnRequestDto): Promise<Shipment> {
    await this.service.returnToSender(id, body as ReturnRequest);
    return this.shipments.get(id);
  }

  @Post('shipments/:id/cancel')
  @HttpCode(200)
  @Protected('shipments.cancel', 'AFTER_SALES')
  async cancel(@Param('id') id: string, @Body() body: CancelShipmentRequestDto): Promise<Shipment> {
    await this.service.cancel(id, body as CancelShipmentRequest);
    return this.shipments.get(id);
  }

  @Get('uncollected-shipments')
  @Protected('shipments.read', 'READ')
  uncollected(
    @Query() query: UncollectedQueryDto,
  ): Promise<{ days: number | null; shipments: UncollectedShipment[] }> {
    return this.service.uncollected(query.branchId ?? null);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Evidencia: la foto en el cuerpo (JPEG, PNG o WebP; hasta 5 MB) y `?kind=DOCUMENT|PHOTO|SIGNATURE`
  // ---------------------------------------------------------------------------------------------------------------

  @Post('deliveries/:id/evidence')
  @Protected('shipments.deliver', 'FULFILL')
  deliveryEvidence(@Param('id') id: string, @Query('kind') kind: unknown, @Body() body: unknown) {
    return this.add('DELIVERY', id, kind, body);
  }

  @Post('exceptional-requests/:id/evidence')
  @Protected('shipments.deliver', 'FULFILL')
  requestEvidence(@Param('id') id: string, @Query('kind') kind: unknown, @Body() body: unknown) {
    return this.add('AUTHORIZATION', id, kind, body);
  }

  @Post('shipment-incidents/:id/evidence')
  @Protected('transfers.receive', 'FULFILL')
  incidentEvidence(@Param('id') id: string, @Query('kind') kind: unknown, @Body() body: unknown) {
    return this.add('INCIDENT', id, kind, body);
  }

  /** La foto (privada): sin caché compartida ni ejecución de contenido. El documento y la firma piden `?purpose=`. */
  @Get('shipments/:id/evidence/:evidenceId')
  @Protected('shipments.read', 'READ')
  async file(
    @Param('id') id: string,
    @Param('evidenceId') evidenceId: string,
    @Query() query: EvidenceFileQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.evidence.file(id, evidenceId, query.purpose ?? null);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${file.filename}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type('image/jpeg').send(file.body);
  }

  private async add(target: EvidenceTarget, id: string, kind: unknown, body: unknown): Promise<Shipment> {
    return this.shipments.get(await this.evidence.add(target, id, kind, body));
  }
}
