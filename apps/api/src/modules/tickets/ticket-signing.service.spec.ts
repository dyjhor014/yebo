import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import type { TicketQrPayload } from '@yebo/contracts';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import type { Env } from '../../config/env';
import type { FleetContext } from '../fleet/fleet-context';
import { TicketSigningService } from './ticket-signing.service';

const fe = new FieldEncryption({
  FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  FIELD_ENCRYPTION_KEY_VERSION: 1,
} as Env);
const service = new TicketSigningService({} as FleetContext, fe);

const pair = () => {
  const p = generateKeyPairSync('ed25519');
  return {
    key: { id: randomUUID(), privateKey: p.privateKey },
    publicDer: new Uint8Array(p.publicKey.export({ format: 'der', type: 'spki' })),
  };
};
const payload = (keyId: string): TicketQrPayload => ({
  v: 1,
  t: randomUUID(),
  k: keyId,
  i: randomUUID(),
  c: 'K7M2XQ9TZB',
  r: randomUUID(),
  o: 0,
  d: 2,
});

describe('TicketSigningService (ADR-011)', () => {
  it('firma y verifica; el QR se rearma igual desde la carga y la firma guardada', () => {
    const { key, publicDer } = pair();
    const p = payload(key.id);
    const { signature, qr } = service.signQr(key, p);
    expect(signature).toHaveLength(64);
    expect(qr.startsWith('YB1.')).toBe(true);
    expect(service.qrOf(p, signature)).toBe(qr);
    const parsed = service.parse(qr);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.payload).toEqual(p);
    expect(service.verifySignature(publicDer, parsed.signed, parsed.signature)).toBe(true);
  });

  it('una carga alterada, una firma alterada u otra clave no verifican', () => {
    const { key, publicDer } = pair();
    const p = payload(key.id);
    const { qr } = service.signQr(key, p);
    // Otra carga (otro tramo) con la firma original.
    const forged = service.qrOf({ ...p, d: 3 }, Buffer.from(qr.split('.')[2] as string, 'base64url'));
    const f = service.parse(forged);
    expect(f.ok && service.verifySignature(publicDer, f.signed, f.signature)).toBe(false);
    // Un bit de la firma.
    const sig = Buffer.from(qr.split('.')[2] as string, 'base64url');
    sig[0] = (sig[0] as number) ^ 1;
    const t = service.parse(`${qr.split('.').slice(0, 2).join('.')}.${sig.toString('base64url')}`);
    expect(t.ok && service.verifySignature(publicDer, t.signed, t.signature)).toBe(false);
    // Otra clave.
    const other = pair();
    const o = service.parse(qr);
    expect(o.ok && service.verifySignature(other.publicDer, o.signed, o.signature)).toBe(false);
  });

  it('rechaza lo que no tiene el formato YB1.<carga>.<firma> o una carga inválida', () => {
    const { key } = pair();
    const { qr } = service.signQr(key, payload(key.id));
    const [, body, sig] = qr.split('.') as [string, string, string];
    for (const bad of [
      '',
      'hola',
      `YB2.${body}.${sig}`,
      `YB1.${body}`,
      `YB1.${body}.${sig}.extra`,
      `YB1.${body}.${sig.slice(0, 20)}`,
      `YB1.${Buffer.from('{"v":1}').toString('base64url')}.${sig}`,
      `YB1.${Buffer.from('no es json').toString('base64url')}.${sig}`,
      `YB1.${body}.${sig}=`,
    ]) {
      expect(service.parse(bad).ok).toBe(false);
    }
  });
});
