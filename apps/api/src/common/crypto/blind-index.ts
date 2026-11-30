import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ENV } from '../../config/env.module';
import { InvalidConfigurationError, type Env } from '../../config/env';

/**
 * Índice ciego (Fase 8.1; security §4): HMAC-SHA256 de un dato personal ya normalizado, para buscarlo por igualdad sin
 * guardarlo en claro. La clave es propia (BLIND_INDEX_KEY), distinta de la de cifrado, y el mensaje incluye la empresa
 * y el campo: el mismo DNI da índices distintos en dos empresas y en dos campos (sin correlación entre ellas).
 */
@Injectable()
export class BlindIndex {
  private readonly key: Buffer;

  constructor(@Inject(ENV) env: Env) {
    if (!env.BLIND_INDEX_KEY) {
      throw new InvalidConfigurationError([
        'BLIND_INDEX_KEY: obligatoria para los datos personales (Fase 8.1; scripts/dev/init-env.sh la genera)',
      ]);
    }
    this.key = Buffer.from(env.BLIND_INDEX_KEY, 'base64');
  }

  /** `tenantId` y `field` separan los dominios; `value` debe venir normalizado (mismo dato → mismo índice). */
  of(tenantId: string, field: string, value: string): Buffer {
    return createHmac('sha256', this.key).update(`${tenantId}\u0000${field}\u0000${value}`, 'utf8').digest();
  }
}
