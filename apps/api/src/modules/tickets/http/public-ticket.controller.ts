import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PublicTicketRequestSchema, type PublicTicketResponse } from '@yebo/contracts';
import type { Request, Response } from 'express';
import { AppError } from '../../../common/errors/app-error';
import { Public } from '../../access/route-policy';
import { RateLimiterService } from '../../identity/rate-limiter.service';
import { TicketLinksService } from '../ticket-links.service';

/** Holgado: en los celulares, muchas personas salen por la misma dirección. Adivinar 256 bits no es posible. */
const LIMIT = { perIp: 120, windowSeconds: 60 };

/**
 * Boleto del pasajero (Fase 8.6b; P27), en el dominio de la empresa y sin sesión. El token va en el cuerpo: la página lo
 * lee del fragmento (#) y no queda en los registros. Solo lee y no usa cookies, así que no necesita CSRF. Único archivo
 * de tickets con @Public (eslint.config.mjs).
 */
@ApiTags('public')
@Controller({ path: 'public', version: '1' })
@Public('tenant')
export class PublicTicketController {
  constructor(
    private readonly links: TicketLinksService,
    private readonly limiter: RateLimiterService,
  ) {}

  @Post('tickets')
  @HttpCode(200)
  async open(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PublicTicketResponse> {
    res.setHeader('Cache-Control', 'no-store');
    const hit = await this.limiter.hit(
      `ticket-link:ip:${req.ip ?? 'desconocida'}`,
      LIMIT.perIp,
      LIMIT.windowSeconds,
    );
    if (!hit.allowed) {
      throw new AppError('RATE_LIMITED', 'Demasiados intentos. Espera un minuto e inténtalo de nuevo', 429);
    }
    const parsed = PublicTicketRequestSchema.safeParse(body);
    // Un token con otro formato responde como uno que no existe.
    if (!parsed.success) throw new AppError('NOT_FOUND', 'Este enlace no es válido o ya venció', 404);
    return this.links.open(parsed.data.token);
  }
}
