import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  TICKET_QR_PREFIX,
  TicketQrPayloadSchema,
  type TicketQrPayload,
  type TicketSigningKeysResponse,
} from '@yebo/contracts';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];

export interface SigningKey {
  id: string;
  privateKey: KeyObject;
}

/** Resultado de leer un QR: su carga y la firma, o por qué no tiene el formato. */
export type ParsedQr =
  { ok: true; payload: TicketQrPayload; signed: Buffer; signature: Buffer } | { ok: false };

/**
 * Firma de los QR de los boletos (ADR-011; F8-Q6): una clave Ed25519 por empresa, creada al emitir su primer boleto.
 * La privada se guarda CIFRADA (AES-256-GCM, AAD `ticket_signing_keys.private_key:<id>`) y solo se descifra aquí para
 * firmar; la pública (SPKI DER) se publica para verificar sin conexión.
 *
 * Formato (contrato `tickets.ts`): `YB1.<carga>.<firma>` en base64url; la firma cubre los bytes de `YB1.<carga>`. La
 * carga se arma siempre con las claves en el mismo orden: el QR se rearma desde el boleto con la firma guardada.
 */
@Injectable()
export class TicketSigningService {
  constructor(
    private readonly ctx: FleetContext,
    private readonly crypto: FieldEncryption,
  ) {}

  /** La clave vigente de la empresa; si no tiene, la crea (dos emisiones simultáneas comparten la misma). */
  async activeKeyIn(tx: Tx): Promise<SigningKey> {
    const found = await this.findActive(tx);
    if (found) return found;
    const id = randomUUID();
    const pair = generateKeyPairSync('ed25519');
    const privateDer = pair.privateKey.export({ format: 'der', type: 'pkcs8' });
    const enc = this.crypto.encrypt(privateDer, aad(id));
    // El índice único parcial (una ACTIVE por empresa) resuelve la carrera: la segunda espera y no inserta.
    await tx.ticketSigningKey.createMany({
      data: [
        {
          id,
          tenantId: this.ctx.tenantId(),
          publicKey: new Uint8Array(pair.publicKey.export({ format: 'der', type: 'spki' })),
          privateKeyCiphertext: new Uint8Array(enc.ciphertext),
          keyVersion: enc.keyVersion,
        },
      ],
      skipDuplicates: true,
    });
    const created = await this.findActive(tx);
    if (!created) throw new Error('La clave de firma no quedó registrada');
    return created;
  }

  /** Firma la carga y devuelve la firma (64 bytes) y el texto del QR. */
  signQr(key: SigningKey, payload: TicketQrPayload): { signature: Buffer; qr: string } {
    const signed = signedPart(payload);
    const signature = sign(null, Buffer.from(signed, 'ascii'), key.privateKey);
    return { signature, qr: `${signed}.${signature.toString('base64url')}` };
  }

  /** El texto del QR de un boleto ya firmado. */
  qrOf(payload: TicketQrPayload, signature: Uint8Array): string {
    return `${signedPart(payload)}.${Buffer.from(signature).toString('base64url')}`;
  }

  /** Lee un QR sin verificarlo: formato `YB1.<carga>.<firma>` y carga válida. */
  parse(qr: string): ParsedQr {
    const parts = qr.trim().split('.');
    if (parts.length !== 3 || parts[0] !== TICKET_QR_PREFIX) return { ok: false };
    const [, body, sig] = parts as [string, string, string];
    if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(sig)) return { ok: false };
    let json: unknown;
    try {
      json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return { ok: false };
    }
    const payload = TicketQrPayloadSchema.safeParse(json);
    const signature = Buffer.from(sig, 'base64url');
    if (!payload.success || signature.length !== 64) return { ok: false };
    return {
      ok: true,
      payload: payload.data,
      signed: Buffer.from(`${TICKET_QR_PREFIX}.${body}`, 'ascii'),
      signature,
    };
  }

  /** Verifica la firma con la clave pública (SPKI DER) indicada. */
  verifySignature(publicKeyDer: Uint8Array, signed: Buffer, signature: Buffer): boolean {
    const key = createPublicKey({ key: Buffer.from(publicKeyDer), format: 'der', type: 'spki' });
    return verify(null, signed, key, signature);
  }

  async keysIn(tx: Tx): Promise<TicketSigningKeysResponse> {
    const rows = await tx.ticketSigningKey.findMany({
      orderBy: { createdAt: 'asc' },
      select: { id: true, publicKey: true, status: true, createdAt: true },
    });
    return {
      keys: rows.map((k) => ({
        id: k.id,
        algorithm: 'Ed25519' as const,
        publicKey: Buffer.from(k.publicKey).toString('base64'),
        status: k.status,
        createdAt: k.createdAt.toISOString(),
      })),
    };
  }

  private async findActive(tx: Tx): Promise<SigningKey | null> {
    const row = await tx.ticketSigningKey.findFirst({
      where: { status: 'ACTIVE' },
      select: { id: true, privateKeyCiphertext: true, keyVersion: true },
    });
    if (!row) return null;
    const der = this.crypto.decrypt(
      { ciphertext: Buffer.from(row.privateKeyCiphertext), keyVersion: row.keyVersion },
      aad(row.id),
    );
    return { id: row.id, privateKey: createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }) };
  }
}

const aad = (id: string) => `ticket_signing_keys.private_key:${id}`;

/** `YB1.<carga>` con las claves de la carga siempre en el mismo orden. */
function signedPart(p: TicketQrPayload): string {
  const ordered = { v: p.v, t: p.t, k: p.k, i: p.i, c: p.c, r: p.r, o: p.o, d: p.d };
  return `${TICKET_QR_PREFIX}.${Buffer.from(JSON.stringify(ordered), 'utf8').toString('base64url')}`;
}
