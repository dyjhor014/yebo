import { randomBytes } from 'node:crypto';
import type { Env } from '../../config/env';
import { PasswordHasher } from '../identity/password-hasher';
import { DeliveryPinHasher } from './delivery-pin-hasher';

const key = () => randomBytes(32).toString('base64');
const K1 = key();
const K2 = key();
const env = (over: Partial<Env> = {}) =>
  ({
    DELIVERY_PIN_PEPPER: K1,
    DELIVERY_PIN_PEPPER_VERSION: 1,
    DELIVERY_PIN_PREVIOUS_PEPPERS: '[]',
    ARGON2_MEMORY_KIB: 19456,
    ARGON2_ITERATIONS: 2,
    ARGON2_PARALLELISM: 1,
    ARGON2_MAX_CONCURRENT: 4,
    ARGON2_MAX_QUEUE: 64,
    ...over,
  }) as Env;
const hasher = (over: Partial<Env> = {}) => new DeliveryPinHasher(env(over), new PasswordHasher(env()));
const T = '0195a000-0000-7000-8000-000000000001';
const S1 = '0195a000-0000-7000-8000-0000000000a1';
const S2 = '0195a000-0000-7000-8000-0000000000a2';

describe('DeliveryPinHasher (Fase 9.2; shipments.md §1.2)', () => {
  it('verifica el PIN con ceros iniciales; otro PIN, otro envío u otra empresa no', async () => {
    const h = hasher();
    const stored = await h.hash(T, S1, '0042');
    expect(stored.pepperVersion).toBe(1);
    expect(stored.hash).toMatch(/^\$argon2id\$v=19\$/);
    expect(await h.verify(stored, T, S1, '0042')).toBe(true);
    for (const [t, s, pin] of [
      [T, S1, '42'],
      [T, S1, '0043'],
      [T, S2, '0042'],
      [S2, S1, '0042'],
    ] as const) {
      expect(await h.verify(stored, t, s, pin)).toBe(false);
    }
    expect((await h.hash(T, S1, '0042')).hash).not.toBe(stored.hash);
  });

  it('sin el pepper, el hash no sirve: con otra clave el mismo PIN no verifica', async () => {
    const stored = await hasher().hash(T, S1, '0042');
    expect(await hasher({ DELIVERY_PIN_PEPPER: K2 }).verify(stored, T, S1, '0042')).toBe(false);
    expect(await new PasswordHasher(env()).verify(stored.hash, '0042')).toBe(false);
  });

  it('rotación: los anteriores siguen verificando con su versión; una desconocida falla cerrado', async () => {
    const stored = await hasher().hash(T, S1, '0042');
    const rotated = hasher({
      DELIVERY_PIN_PEPPER: K2,
      DELIVERY_PIN_PEPPER_VERSION: 2,
      DELIVERY_PIN_PREVIOUS_PEPPERS: JSON.stringify([{ version: 1, key: K1 }]),
    });
    expect(await rotated.verify(stored, T, S1, '0042')).toBe(true);
    expect((await rotated.hash(T, S1, '0042')).pepperVersion).toBe(2);
    const without = hasher({ DELIVERY_PIN_PEPPER: K2, DELIVERY_PIN_PEPPER_VERSION: 2 });
    expect(await without.verify(stored, T, S1, '0042')).toBe(false);
  });

  it('la huella de la petición depende del cuerpo, la empresa y el pepper', () => {
    const a = hasher().requestFingerprint(T, '{"pin":"0042"}');
    expect(a).toHaveLength(32);
    expect(a.equals(hasher().requestFingerprint(T, '{"pin":"0042"}'))).toBe(true);
    for (const b of [
      hasher().requestFingerprint(T, '{"pin":"0043"}'),
      hasher().requestFingerprint(S1, '{"pin":"0042"}'),
      hasher({ DELIVERY_PIN_PEPPER: K2 }).requestFingerprint(T, '{"pin":"0042"}'),
    ]) {
      expect(a.equals(b)).toBe(false);
    }
  });

  it('configuración: sin pepper, con la lista mal escrita o la versión repetida, no arranca (y no muestra claves)', () => {
    expect(() => hasher({ DELIVERY_PIN_PEPPER: undefined })).toThrow(/DELIVERY_PIN_PEPPER/);
    for (const bad of ['x', '{}', '[{"version":1}]', '[{"version":1,"key":"corta"}]']) {
      expect(() => hasher({ DELIVERY_PIN_PREVIOUS_PEPPERS: bad, DELIVERY_PIN_PEPPER_VERSION: 2 })).toThrow(
        /DELIVERY_PIN_PREVIOUS_PEPPERS/,
      );
    }
    let message = '';
    try {
      hasher({ DELIVERY_PIN_PREVIOUS_PEPPERS: JSON.stringify([{ version: 1, key: K2 }]) });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/repite la versión/);
    expect(message).not.toContain(K2);
  });
});
