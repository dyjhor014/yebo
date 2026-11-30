import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  TICKET_LINK_DAYS,
  type PublicTicketResponse,
  type TicketLink,
  type TicketLinkRevoked,
} from '@yebo/contracts';
import { z } from 'zod';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { AppError } from '../../common/errors/app-error';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { TicketsService } from './tickets.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Boleto no encontrado', 404);
/** Un enlace que no existe, revocado o vencido responde igual: no se puede saber cuál es. */
const LINK_NOT_FOUND = () => new AppError('NOT_FOUND', 'Este enlace no es válido o ya venció', 404);
const CLOSED = ['CANCELLED', 'EXCHANGED', 'REFUNDED'] as const;
const DAY_MS = 86_400_000;
const aad = (id: string) => `ticket_links.token:${id}`;
const hashOf = (token: string) => new Uint8Array(createHash('sha256').update(token, 'ascii').digest());
const isClosed = (status: string): status is (typeof CLOSED)[number] =>
  (CLOSED as readonly string[]).includes(status);

/**
 * Enlace público del boleto (Fase 8.6b; P27). El token (256 bits) no tiene relación con el código impreso ni con el QR:
 * se crea al pedirlo, uno vigente por boleto, se busca por su SHA-256 y se guarda cifrado para volver a compartirlo.
 * Deja de funcionar al revocarlo o `TICKET_LINK_DAYS` días después de la llegada programada.
 */
@Injectable()
export class TicketLinksService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly crypto: FieldEncryption,
    private readonly tickets: TicketsService,
  ) {}

  /** El enlace vigente del boleto; si no tiene, lo crea (dos peticiones simultáneas comparten el mismo). */
  async share(ticketId: string): Promise<TicketLink> {
    if (!UUID.safeParse(ticketId).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const ticket = await tx.ticket.findFirst({ where: { id: ticketId }, select: { status: true } });
      if (!ticket) throw NOT_FOUND();
      if (isClosed(ticket.status)) {
        throw new AppError('CONFLICT', 'El boleto ya está anulado o cambiado: no se comparte', 409);
      }
      const expiresAt = await this.expiryIn(tx, ticketId);
      if (expiresAt <= this.ctx.now()) {
        throw new AppError('CONFLICT', 'El viaje terminó hace tiempo: el boleto ya no se comparte', 409);
      }
      const row = (await this.active(tx, ticketId)) ?? (await this.createIn(tx, ticketId));
      const token = this.crypto
        .decrypt({ ciphertext: Buffer.from(row.tokenCiphertext), keyVersion: row.keyVersion }, aad(row.id))
        .toString('ascii');
      return {
        path: `/boleto#${token}`,
        createdAt: row.createdAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      };
    });
  }

  /** Revoca el enlace vigente (si se envió a quien no era). El siguiente será otro. */
  async revoke(ticketId: string): Promise<TicketLinkRevoked> {
    if (!UUID.safeParse(ticketId).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      if (!(await tx.ticket.findFirst({ where: { id: ticketId }, select: { id: true } }))) throw NOT_FOUND();
      const actor = this.ctx.actor();
      const { count } = await tx.ticketLink.updateMany({
        where: { ticketId, revokedAt: null },
        data: { revokedAt: this.ctx.now(), revokedByKind: actor.kind, revokedById: actor.id },
      });
      return { revoked: count > 0 };
    });
  }

  /** Lo que ve quien abre el enlace. Sin sesión: la empresa es la del host (RLS) y el token, la única llave. */
  async open(token: string): Promise<PublicTicketResponse> {
    const company = await this.tickets.company();
    return this.db.transaction(async (tx) => {
      const link = await tx.ticketLink.findFirst({
        where: { tokenHash: hashOf(token), revokedAt: null },
        select: { ticketId: true, ticket: { select: { code: true, status: true } } },
      });
      if (!link) throw LINK_NOT_FOUND();
      if ((await this.expiryIn(tx, link.ticketId)) <= this.ctx.now()) throw LINK_NOT_FOUND();
      const { code, status } = link.ticket;
      if (isClosed(status)) {
        return { state: 'CLOSED', status, code, company: { tradeName: company.tradeName } };
      }
      return { state: 'VALID', ticket: (await this.tickets.viewIn(tx, link.ticketId, company)).face };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------

  private active(tx: Tx, ticketId: string) {
    return tx.ticketLink.findFirst({
      where: { ticketId, revokedAt: null },
      select: { id: true, tokenCiphertext: true, keyVersion: true, createdAt: true },
    });
  }

  private async createIn(tx: Tx, ticketId: string) {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const enc = this.crypto.encrypt(Buffer.from(token, 'ascii'), aad(id));
    const actor = this.ctx.actor();
    // El índice único parcial (uno vigente por boleto) resuelve la carrera: la segunda espera y no inserta.
    await tx.ticketLink.createMany({
      data: [
        {
          id,
          tenantId: this.ctx.tenantId(),
          ticketId,
          tokenHash: hashOf(token),
          tokenCiphertext: new Uint8Array(enc.ciphertext),
          keyVersion: enc.keyVersion,
          createdByKind: actor.kind,
          createdById: actor.id,
          createdAt: this.ctx.now(),
        },
      ],
      skipDuplicates: true,
    });
    const created = await this.active(tx, ticketId);
    if (!created) throw new Error('El enlace del boleto no quedó registrado');
    return created;
  }

  /** `TICKET_LINK_DAYS` días después de la llegada programada a su parada (o de su salida, si no la hay). */
  private async expiryIn(tx: Tx, ticketId: string): Promise<Date> {
    const ticket = await tx.ticket.findFirstOrThrow({
      where: { id: ticketId },
      select: {
        bookingItem: {
          select: {
            tripId: true,
            originSeq: true,
            destinationSeq: true,
            trip: { select: { plannedDepartureAt: true } },
          },
        },
      },
    });
    const { tripId, originSeq, destinationSeq, trip } = ticket.bookingItem;
    const stops = await tx.tripStop.findMany({
      where: { tripId, seq: { in: [originSeq, destinationSeq] } },
      select: { seq: true, plannedArrivalAt: true, plannedDepartureAt: true },
    });
    const at = (seq: number) => stops.find((s) => s.seq === seq);
    const end =
      at(destinationSeq)?.plannedArrivalAt ?? at(originSeq)?.plannedDepartureAt ?? trip.plannedDepartureAt;
    return new Date(end.getTime() + TICKET_LINK_DAYS * DAY_MS);
  }
}
