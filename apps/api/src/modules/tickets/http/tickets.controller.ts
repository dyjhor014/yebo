import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  VerifyTicketRequestSchema,
  type TicketLink,
  type TicketLinkRevoked,
  type TicketSigningKeysResponse,
  type TicketView,
  type VerifyTicketResponse,
} from '@yebo/contracts';
import { createZodDto } from 'nestjs-zod';
import { Protected, RequiresModule } from '../../access/route-policy';
import { TicketLinksService } from '../ticket-links.service';
import { TicketsService } from '../tickets.service';

class VerifyTicketRequestDto extends createZodDto(VerifyTicketRequestSchema) {}

/**
 * Boletos (Fase 8.3; módulo PASSENGERS). Se emiten al confirmar la reserva (`POST /bookings/{id}/confirm`). Ver un
 * boleto (lo que se imprime), verificar un QR y leer las claves públicas: `bookings.manage`, categoría READ (también
 * con la empresa suspendida). El embarque (8.5) tendrá su propio permiso.
 */
@ApiTags('tickets')
@Controller({ version: '1' })
@RequiresModule('PASSENGERS')
export class TicketsController {
  constructor(
    private readonly service: TicketsService,
    private readonly links: TicketLinksService,
  ) {}

  @Get('tickets/:id')
  @Protected('bookings.manage', 'READ')
  get(@Param('id') id: string): Promise<TicketView> {
    return this.service.view(id);
  }

  /** 200 siempre: `{ valid: true, ticket }` o `{ valid: false, reason, message }`. */
  @Post('tickets/verify')
  @HttpCode(200)
  @Protected('bookings.manage', 'READ')
  verify(@Body() body: VerifyTicketRequestDto): Promise<VerifyTicketResponse> {
    return this.service.verify(body.qr);
  }

  /** El enlace del pasajero (8.6b; P27): el vigente o, si no tiene, uno nuevo. También con la empresa suspendida. */
  @Post('tickets/:id/link')
  @HttpCode(200)
  @Protected('bookings.manage', 'AFTER_SALES')
  share(@Param('id') id: string): Promise<TicketLink> {
    return this.links.share(id);
  }

  /** Revoca el enlace: deja de abrirse y el siguiente será otro. */
  @Post('tickets/:id/link/revoke')
  @HttpCode(200)
  @Protected('bookings.manage', 'AFTER_SALES')
  revoke(@Param('id') id: string): Promise<TicketLinkRevoked> {
    return this.links.revoke(id);
  }

  /** Claves públicas Ed25519 de la empresa (SPKI DER en base64), para verificar sin conexión (ADR-011). */
  @Get('ticket-signing-keys')
  @Protected('bookings.manage', 'READ')
  keys(): Promise<TicketSigningKeysResponse> {
    return this.service.keys();
  }
}
