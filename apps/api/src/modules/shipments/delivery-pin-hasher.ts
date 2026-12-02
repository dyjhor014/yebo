import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ENV } from '../../config/env.module';
import { InvalidConfigurationError, type Env } from '../../config/env';
import { PasswordHasher } from '../identity/password-hasher';

const Previous = z.array(
  z.object({
    version: z.number().int().min(1),
    key: z.string().refine((v) => Buffer.from(v, 'base64').length === 32),
  }),
);

/**
 * Hash del PIN de entrega (shipments.md §1.2): Argon2id sobre HMAC-SHA256(pepper, empresa ‖ envío ‖ PIN).
 * El pepper vive fuera de la base: sin él, un volcado no permite probar los 10 000 PIN. El HMAC liga el hash a su
 * envío: copiado a otro, no vale. Cada hash lleva la versión de su pepper, para poder rotarlo.
 */
@Injectable()
export class DeliveryPinHasher {
  private readonly peppers = new Map<number, Buffer>();
  private readonly version: number;

  constructor(
    @Inject(ENV) env: Env,
    private readonly argon: PasswordHasher,
  ) {
    if (!env.DELIVERY_PIN_PEPPER) {
      throw new InvalidConfigurationError([
        'DELIVERY_PIN_PEPPER: obligatoria para la clave de entrega (Fase 9.2; scripts/dev/init-env.sh la genera)',
      ]);
    }
    this.version = env.DELIVERY_PIN_PEPPER_VERSION;
    for (const p of previous(env.DELIVERY_PIN_PREVIOUS_PEPPERS)) {
      this.peppers.set(p.version, Buffer.from(p.key, 'base64'));
    }
    if (this.peppers.has(this.version)) {
      throw new InvalidConfigurationError([
        'DELIVERY_PIN_PREVIOUS_PEPPERS: repite la versión vigente (DELIVERY_PIN_PEPPER_VERSION)',
      ]);
    }
    this.peppers.set(this.version, Buffer.from(env.DELIVERY_PIN_PEPPER, 'base64'));
  }

  async hash(
    tenantId: string,
    shipmentId: string,
    pin: string,
  ): Promise<{ hash: string; pepperVersion: number }> {
    return {
      hash: await this.argon.hash(this.peppered(this.version, tenantId, shipmentId, pin)),
      pepperVersion: this.version,
    };
  }

  /** `false` también si la versión del pepper no está configurada: falla cerrado. */
  async verify(
    stored: { hash: string; pepperVersion: number },
    tenantId: string,
    shipmentId: string,
    pin: string,
  ): Promise<boolean> {
    if (!this.peppers.has(stored.pepperVersion)) return false;
    return this.argon.verify(stored.hash, this.peppered(stored.pepperVersion, tenantId, shipmentId, pin));
  }

  /**
   * Huella de una petición que lleva un PIN, para la idempotencia. Un SHA-256 corriente guardado en la base permitiría
   * probar los 10 000 PIN con los demás datos; con el pepper, no.
   */
  requestFingerprint(tenantId: string, body: string): Buffer {
    return this.hmac(this.version, 'idempotency', tenantId, body);
  }

  private peppered(version: number, tenantId: string, shipmentId: string, pin: string): string {
    return this.hmac(version, 'delivery-pin', tenantId, shipmentId, pin).toString('base64');
  }

  private hmac(version: number, ...parts: string[]): Buffer {
    const key = this.peppers.get(version);
    if (!key) throw new Error('Versión de pepper desconocida');
    return createHmac('sha256', key).update(parts.join('\u0000'), 'utf8').digest();
  }
}

/** El mensaje nunca incluye el valor (son claves). */
function previous(raw: string): z.infer<typeof Previous> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const result = Previous.safeParse(parsed);
  if (!result.success) {
    throw new InvalidConfigurationError([
      'DELIVERY_PIN_PREVIOUS_PEPPERS: JSON [{"version":1,"key":"<32 bytes en base64>"}]',
    ]);
  }
  return result.data;
}
