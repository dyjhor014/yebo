import { randomBytes } from 'node:crypto';
import type { Env } from '../../config/env';
import { BlindIndex } from './blind-index';

const env = (key: string | undefined = randomBytes(32).toString('base64')) =>
  ({ BLIND_INDEX_KEY: key }) as Env;

describe('BlindIndex (Fase 8.1)', () => {
  const key = randomBytes(32).toString('base64');
  const bi = new BlindIndex(env(key));
  const T1 = '0195a000-0000-7000-8000-000000000001';
  const T2 = '0195a000-0000-7000-8000-000000000002';

  it('es determinista: el mismo dato, la misma empresa y el mismo campo dan el mismo índice (32 bytes)', () => {
    const a = bi.of(T1, 'doc_number', '12345678');
    expect(a).toHaveLength(32);
    expect(a.equals(bi.of(T1, 'doc_number', '12345678'))).toBe(true);
    expect(a.equals(new BlindIndex(env(key)).of(T1, 'doc_number', '12345678'))).toBe(true);
  });

  it('separa empresas, campos y claves: sin correlación entre bancos de datos', () => {
    const a = bi.of(T1, 'doc_number', '12345678');
    expect(a.equals(bi.of(T2, 'doc_number', '12345678'))).toBe(false);
    expect(a.equals(bi.of(T1, 'phone', '12345678'))).toBe(false);
    expect(a.equals(bi.of(T1, 'doc_number', '12345679'))).toBe(false);
    expect(a.equals(new BlindIndex(env()).of(T1, 'doc_number', '12345678'))).toBe(false);
    // El separador evita colisiones por concatenación («ab» + «c» frente a «a» + «bc»).
    expect(bi.of(T1, 'ab', 'c').equals(bi.of(T1, 'a', 'bc'))).toBe(false);
  });

  it('sin la clave no arranca', () => {
    expect(() => new BlindIndex({ BLIND_INDEX_KEY: undefined } as Env)).toThrow(/BLIND_INDEX_KEY/);
  });
});
