import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { TrackRequestSchema, type PublicTracking } from '@yebo/contracts';
import type { Request, Response } from 'express';
import { AppError } from '../../../common/errors/app-error';
import { Public } from '../../access/route-policy';
import { RateLimiterService } from '../../identity/rate-limiter.service';
import { TRACKING_NOT_FOUND, TrackingService } from '../tracking.service';

/** Por dirección: consultas por minuto y códigos que no existen por hora (45 bits al azar: no se adivinan). */
const LIMIT = { perIp: 60, windowSeconds: 60 };
const MISSES = { perIp: 60, windowSeconds: 3600 };
const tooMany = (message: string) => new AppError('RATE_LIMITED', message, 429);

/**
 * Seguimiento público (Fase 9.5; F9-Q10), en el dominio de la empresa y sin sesión. Solo lee y no usa cookies: no necesita
 * CSRF. Único archivo de shipments con @Public (eslint.config.mjs).
 */
@ApiTags('public')
@Controller({ path: 'public', version: '1' })
@Public('tenant')
export class PublicTrackingController {
  constructor(
    private readonly service: TrackingService,
    private readonly limiter: RateLimiterService,
  ) {}

  @Post('tracking')
  @HttpCode(200)
  async track(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PublicTracking> {
    res.setHeader('Cache-Control', 'no-store');
    const ip = req.ip ?? 'desconocida';
    const missKey = `tracking-miss:ip:${ip}`;
    const hit = await this.limiter.hit(`tracking:ip:${ip}`, LIMIT.perIp, LIMIT.windowSeconds);
    if (!hit.allowed) throw tooMany('Demasiadas consultas. Espera un minuto e inténtalo de nuevo');
    if ((await this.limiter.count(missKey)) >= MISSES.perIp) {
      throw tooMany('Demasiados códigos incorrectos. Inténtalo más tarde');
    }
    const parsed = TrackRequestSchema.safeParse(body);
    try {
      if (!parsed.success) throw TRACKING_NOT_FOUND();
      return await this.service.track(parsed.data.code);
    } catch (e) {
      if (e instanceof AppError && e.code === 'NOT_FOUND') {
        await this.limiter.hit(missKey, MISSES.perIp, MISSES.windowSeconds);
      }
      throw e;
    }
  }
}
