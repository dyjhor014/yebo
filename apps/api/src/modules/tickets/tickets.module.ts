import { Module } from '@nestjs/common';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { FleetContext } from '../fleet/fleet-context';
import { IdentityModule } from '../identity/identity.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { PublicTicketController } from './http/public-ticket.controller';
import { TicketsController } from './http/tickets.controller';
import { TicketLinksService } from './ticket-links.service';
import { TicketSigningService } from './ticket-signing.service';
import { TicketsService } from './tickets.service';

/**
 * Boletos y QR firmados (Fase 8.3, capa L3; ADR-011). La venta de pasajes (bookings) los emite al confirmar con
 * `TicketsService.issueIn`; el embarque (8.5) verificará sus QR.
 */
@Module({
  imports: [PermissionsModule, TenancyModule, IdentityModule],
  controllers: [TicketsController, PublicTicketController],
  providers: [TicketsService, TicketLinksService, TicketSigningService, FleetContext, FieldEncryption],
  exports: [TicketsService],
})
export class TicketsModule {}
