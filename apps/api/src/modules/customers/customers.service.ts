import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  maskEmail,
  maskTail,
  type AccessLogResponse,
  type Consent,
  type Customer,
  type CustomerInput,
  type CustomerSearch,
  type DataPurpose,
  type GrantConsentRequest,
  type PiiField,
  type RevealRequest,
  type RevealResponse,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { BlindIndex } from '../../common/crypto/blind-index';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { UserDirectoryService } from '../identity/user-directory.service';

const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Cliente no encontrado', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const isUnique = (e: unknown): boolean =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];

/** Columnas cifradas: el campo del contrato, la columna (también su AAD) y la columna de su índice ciego. */
const PII = {
  docNumber: { column: 'doc_number', db: 'DOC_NUMBER', bidx: true },
  phone: { column: 'phone', db: 'PHONE', bidx: true },
  emergencyPhone: { column: 'emergency_phone', db: 'EMERGENCY_PHONE', bidx: false },
  email: { column: 'email', db: 'EMAIL', bidx: true },
} as const satisfies Record<PiiField, { column: string; db: string; bidx: boolean }>;

type Row = Prisma.CustomerGetPayload<object>;
type Actor = { kind: 'MEMBERSHIP' | 'PLATFORM_USER'; id: string };

/**
 * Clientes de la empresa del host y sus datos personales (Fase 8.1; data-dictionary §6; security §4–5; F8-Q3, F8-Q4
 * y F8-Q12). Todo con `yebo_app` y el tenant del contexto (RLS forzado): un id de otra empresa no existe (404).
 * - Documento, teléfonos y correo se cifran con AES-256-GCM; el AAD liga cada texto cifrado a su columna y su fila.
 * - El índice ciego (HMAC por empresa y campo) permite buscar por documento sin guardarlo en claro.
 * - Las respuestas van **enmascaradas**. `reveal` devuelve los datos completos y deja una fila por campo en
 *   `personal_data_access_logs` (quién, qué, para qué, cuándo) en la misma transacción.
 * - El documento es único por empresa y tipo: la búsqueda propone el cliente ya registrado (F8-Q4).
 */
@Injectable()
export class CustomersService {
  constructor(
    private readonly db: TenantDbService,
    private readonly cls: ClsService<RequestContextStore>,
    private readonly crypto: FieldEncryption,
    private readonly bidx: BlindIndex,
    private readonly directory: UserDirectoryService,
  ) {}

  async search(q: CustomerSearch): Promise<Customer[]> {
    const tenantId = this.tenantId();
    const rows = await this.db.transaction((tx) =>
      q.docType && q.docNumber
        ? tx.customer.findMany({
            where: {
              docType: q.docType,
              docNumberBidx: new Uint8Array(this.bidx.of(tenantId, PII.docNumber.column, q.docNumber)),
            },
          })
        : tx.customer.findMany({
            where: {
              OR: [
                { lastNames: { startsWith: q.q ?? '', mode: 'insensitive' } },
                { givenNames: { startsWith: q.q ?? '', mode: 'insensitive' } },
              ],
            },
            orderBy: [{ lastNames: 'asc' }, { givenNames: 'asc' }],
            take: 20,
          }),
    );
    return rows.map((r) => this.toCustomer(r));
  }

  async get(id: string): Promise<Customer> {
    return this.toCustomer(await this.db.transaction((tx) => this.find(tx, id)));
  }

  async create(input: CustomerInput): Promise<Customer> {
    const id = randomUUID();
    const actor = this.actor();
    try {
      const row = await this.db.transaction((tx) =>
        tx.customer.create({
          data: {
            id,
            tenantId: this.tenantId(),
            ...this.fields(id, input),
            createdByKind: actor.kind,
            createdById: actor.id,
          },
        }),
      );
      return this.toCustomer(row);
    } catch (e) {
      if (isUnique(e)) throw this.duplicated();
      throw e;
    }
  }

  /** Corrección (rectificación): reemplaza todos los datos y vuelve a cifrar con la clave vigente. */
  async update(id: string, input: CustomerInput): Promise<Customer> {
    try {
      const row = await this.db.transaction(async (tx) => {
        await this.find(tx, id);
        return tx.customer.update({ where: { id }, data: this.fields(id, input) });
      });
      return this.toCustomer(row);
    } catch (e) {
      if (isUnique(e)) throw this.duplicated();
      throw e;
    }
  }

  /** Datos completos pedidos, con una fila del registro de accesos por campo (en la misma transacción). */
  async reveal(id: string, req: RevealRequest): Promise<RevealResponse> {
    const actor = this.actor();
    return this.db.transaction(async (tx) => {
      const row = await this.find(tx, id);
      await tx.personalDataAccessLog.createMany({
        data: req.fields.map((field) => ({
          tenantId: row.tenantId,
          customerId: row.id,
          field: PII[field].db,
          purpose: req.purpose,
          actorKind: actor.kind,
          actorId: actor.id,
        })),
      });
      const out: RevealResponse = {};
      for (const field of req.fields) out[field] = this.plain(row, field);
      return out;
    });
  }

  /** Registra el acceso a un dato completo de varios clientes (embarque y manifiesto, 8.5), en la transacción del llamador. */
  async logAccessIn(
    tx: Tx,
    customerIds: string[],
    field: 'DOC_NUMBER' | 'CARE',
    purpose: 'BOARDING' | 'MANIFEST',
  ): Promise<void> {
    const actor = this.actor();
    const tenantId = this.tenantId();
    await tx.personalDataAccessLog.createMany({
      data: [...new Set(customerIds)].map((customerId) => ({
        tenantId,
        customerId,
        field,
        purpose,
        actorKind: actor.kind,
        actorId: actor.id,
      })),
    });
  }

  /** Quién vio los datos completos del cliente, para qué y cuándo (lo más reciente primero). */
  async accessLog(id: string): Promise<AccessLogResponse> {
    const { rows, members } = await this.db.transaction(async (tx) => {
      await this.find(tx, id);
      const rows = await tx.personalDataAccessLog.findMany({
        where: { customerId: id },
        orderBy: { accessedAt: 'desc' },
        take: 200,
      });
      const ids = [...new Set(rows.filter((r) => r.actorKind === 'MEMBERSHIP').map((r) => r.actorId))];
      const members =
        ids.length === 0
          ? []
          : await tx.tenantMembership.findMany({
              where: { id: { in: ids } },
              select: { id: true, userId: true },
            });
      return { rows, members };
    });
    const people = await this.directory.describe(members.map((m) => m.userId));
    const userOf = new Map(members.map((m) => [m.id, m.userId]));
    const field = Object.fromEntries(Object.entries(PII).map(([k, v]) => [v.db, k])) as Record<
      string,
      PiiField
    >;
    return {
      entries: rows.map((r) => ({
        field: r.field === 'CARE' ? ('care' as const) : (field[r.field] as PiiField),
        purpose: r.purpose,
        actor: {
          kind: r.actorKind as Actor['kind'],
          id: r.actorId,
          name:
            r.actorKind === 'PLATFORM_USER'
              ? 'Soporte de YEBO'
              : (people.get(userOf.get(r.actorId) ?? '')?.fullName ?? null),
        },
        accessedAt: r.accessedAt.toISOString(),
      })),
    };
  }

  async purposes(): Promise<DataPurpose[]> {
    const rows = await this.db.transaction((tx) =>
      tx.dataProcessingPurpose.findMany({ orderBy: { sortOrder: 'asc' } }),
    );
    return rows.map((p) => ({
      code: p.code,
      name: p.name,
      description: p.description,
      legalBasis: p.legalBasis,
      sensitive: p.sensitive,
      consentText: p.consentText,
      consentTextVersion: p.consentTextVersion,
    }));
  }

  async consents(id: string): Promise<Consent[]> {
    const rows = await this.db.transaction(async (tx) => {
      await this.find(tx, id);
      return tx.consentRecord.findMany({ where: { customerId: id }, orderBy: { grantedAt: 'desc' } });
    });
    return rows.map(toConsent);
  }

  /**
   * Consentimiento para una finalidad con base legal «consentimiento», con la versión vigente de su texto. Uno sensible
   * (la marca de gestante, F8-Q12) exige la aceptación por escrito. La base lo comprueba también (trigger).
   */
  async grantConsent(id: string, req: GrantConsentRequest): Promise<Consent> {
    const actor = this.actor();
    try {
      const row = await this.db.transaction(async (tx) => {
        const customer = await this.find(tx, id);
        const purpose = await tx.dataProcessingPurpose.findUnique({ where: { code: req.purposeCode } });
        if (!purpose) throw invalid('Esa finalidad no existe');
        if (purpose.legalBasis !== 'CONSENT') {
          throw invalid(`«${purpose.name}» no requiere consentimiento: su base legal es otra`);
        }
        if (req.textVersion !== purpose.consentTextVersion) {
          throw invalid('El texto aceptado no es la versión vigente: vuelve a mostrarlo');
        }
        if (purpose.sensitive && !req.writtenAcceptance) {
          throw invalid('Es un dato sensible: el consentimiento debe constar por escrito');
        }
        return tx.consentRecord.create({
          data: {
            tenantId: customer.tenantId,
            customerId: customer.id,
            purposeCode: purpose.code,
            textVersion: req.textVersion,
            channel: req.channel,
            writtenAcceptance: req.writtenAcceptance,
            grantedByKind: actor.kind,
            grantedById: actor.id,
          },
        });
      });
      return toConsent(row);
    } catch (e) {
      if (isUnique(e)) {
        throw new AppError('CONFLICT', 'Ya tiene un consentimiento vigente para esa finalidad', 409);
      }
      throw e;
    }
  }

  /** Revocar es definitivo; para volver a consentir se registra otro. */
  async revokeConsent(id: string, consentId: string): Promise<Consent> {
    if (!UUID.safeParse(consentId).success)
      throw new AppError('NOT_FOUND', 'Consentimiento no encontrado', 404);
    const actor = this.actor();
    const row = await this.db.transaction(async (tx) => {
      await this.find(tx, id);
      const c = await tx.consentRecord.findFirst({ where: { id: consentId, customerId: id } });
      if (!c) throw new AppError('NOT_FOUND', 'Consentimiento no encontrado', 404);
      if (c.revokedAt) throw new AppError('CONFLICT', 'El consentimiento ya estaba revocado', 409);
      return tx.consentRecord.update({
        where: { id: consentId },
        data: { revokedAt: new Date(), revokedByKind: actor.kind, revokedById: actor.id },
      });
    });
    return toConsent(row);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Para la venta (8.2), dentro de su transacción
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * El cliente con ese documento (F8-Q4: se reutiliza y sus datos no cambian) o uno nuevo con los datos declarados.
   * Dos ventas simultáneas del mismo documento nuevo no chocan: la segunda espera y usa el que creó la primera.
   */
  async resolveIn(tx: Tx, input: CustomerInput): Promise<string> {
    const tenantId = this.tenantId();
    const where = {
      tenantId_docType_docNumberBidx: {
        tenantId,
        docType: input.docType,
        docNumberBidx: new Uint8Array(this.bidx.of(tenantId, PII.docNumber.column, input.docNumber)),
      },
    };
    const found = await tx.customer.findUnique({ where, select: { id: true } });
    if (found) return found.id;
    const id = randomUUID();
    const actor = this.actor();
    await tx.customer.createMany({
      data: [{ id, tenantId, ...this.fields(id, input), createdByKind: actor.kind, createdById: actor.id }],
      skipDuplicates: true,
    });
    const row = await tx.customer.findUnique({ where, select: { id: true } });
    if (!row) throw new Error('El cliente no quedó registrado');
    return row.id;
  }

  /**
   * Consentimiento vigente del cliente para la finalidad (el que ya tiene o uno nuevo con la versión vigente del texto),
   * con las mismas reglas que `grantConsent`. Devuelve su id.
   */
  async consentIn(tx: Tx, customerId: string, req: GrantConsentRequest): Promise<string> {
    const active = await tx.consentRecord.findFirst({
      where: { customerId, purposeCode: req.purposeCode, revokedAt: null },
      select: { id: true },
    });
    const purpose = await tx.dataProcessingPurpose.findUnique({ where: { code: req.purposeCode } });
    if (!purpose || purpose.legalBasis !== 'CONSENT')
      throw invalid('Esa finalidad no requiere consentimiento');
    if (active) return active.id;
    if (req.textVersion !== purpose.consentTextVersion) {
      throw invalid('El texto aceptado no es la versión vigente: vuelve a mostrarlo');
    }
    if (purpose.sensitive && !req.writtenAcceptance) {
      throw invalid('Es un dato sensible: el consentimiento debe constar por escrito');
    }
    const actor = this.actor();
    const row = await tx.consentRecord.create({
      data: {
        tenantId: this.tenantId(),
        customerId,
        purposeCode: purpose.code,
        textVersion: req.textVersion,
        channel: req.channel,
        writtenAcceptance: req.writtenAcceptance,
        grantedByKind: actor.kind,
        grantedById: actor.id,
      },
      select: { id: true },
    });
    return row.id;
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async find(tx: Tx, id: string): Promise<Row> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const row = await tx.customer.findUnique({ where: { id } });
    if (!row) throw NOT_FOUND();
    return row;
  }

  /** Columnas a guardar: lo cifrado (AAD = tabla.columna:id) con su índice ciego, y lo que va en claro. */
  private fields(id: string, input: CustomerInput) {
    const tenantId = this.tenantId();
    const enc = (field: PiiField, value: string | null) => {
      if (value === null) return { ciphertext: null, bidx: null };
      const meta = PII[field];
      const { ciphertext, keyVersion } = this.crypto.encrypt(
        Buffer.from(value, 'utf8'),
        `customers.${meta.column}:${id}`,
      );
      return {
        ciphertext: new Uint8Array(ciphertext),
        keyVersion,
        bidx: meta.bidx ? new Uint8Array(this.bidx.of(tenantId, meta.column, value)) : null,
      };
    };
    const doc = enc('docNumber', input.docNumber);
    const phone = enc('phone', input.phone);
    const emergency = enc('emergencyPhone', input.emergencyPhone);
    const email = enc('email', input.email);
    return {
      givenNames: input.givenNames,
      lastNames: input.lastNames,
      docType: input.docType,
      docNumberCiphertext: doc.ciphertext as Uint8Array<ArrayBuffer>,
      docNumberBidx: doc.bidx as Uint8Array<ArrayBuffer>,
      nationality: input.nationality,
      sex: input.sex,
      birthDate: input.birthDate ? new Date(`${input.birthDate}T00:00:00Z`) : null,
      phoneCiphertext: phone.ciphertext as Uint8Array<ArrayBuffer> | null,
      phoneBidx: phone.bidx as Uint8Array<ArrayBuffer> | null,
      emergencyPhoneCiphertext: emergency.ciphertext as Uint8Array<ArrayBuffer> | null,
      emailCiphertext: email.ciphertext as Uint8Array<ArrayBuffer> | null,
      emailBidx: email.bidx as Uint8Array<ArrayBuffer> | null,
      keyVersion: doc.keyVersion as number,
    };
  }

  private plain(row: Row, field: PiiField): string | null {
    const bytes = {
      docNumber: row.docNumberCiphertext,
      phone: row.phoneCiphertext,
      emergencyPhone: row.emergencyPhoneCiphertext,
      email: row.emailCiphertext,
    }[field];
    if (!bytes) return null;
    return this.crypto
      .decrypt(
        { ciphertext: Buffer.from(bytes), keyVersion: row.keyVersion },
        `customers.${PII[field].column}:${row.id}`,
      )
      .toString('utf8');
  }

  private toCustomer(row: Row): Customer {
    const phone = this.plain(row, 'phone');
    const emergency = this.plain(row, 'emergencyPhone');
    const email = this.plain(row, 'email');
    return {
      id: row.id,
      givenNames: row.givenNames,
      lastNames: row.lastNames,
      docType: row.docType,
      docNumberMasked: maskTail(this.plain(row, 'docNumber') ?? ''),
      nationality: row.nationality,
      sex: row.sex,
      birthDate: row.birthDate ? row.birthDate.toISOString().slice(0, 10) : null,
      phoneMasked: phone ? maskTail(phone) : null,
      emergencyPhoneMasked: emergency ? maskTail(emergency) : null,
      emailMasked: email ? maskEmail(email) : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private duplicated() {
    return new AppError(
      'CONFLICT',
      'Ya hay un cliente con ese documento: búscalo y usa sus datos (o corrígelos)',
      409,
    );
  }

  private tenantId(): string {
    const id = this.cls.get('tenantId');
    if (!id) throw new Error('Los clientes requieren el tenant del host');
    return id;
  }

  private actor(): Actor {
    const principal = this.cls.get('principal');
    if (principal) return { kind: 'MEMBERSHIP', id: principal.membershipId };
    const support = this.cls.get('supportPrincipal');
    if (support) return { kind: 'PLATFORM_USER', id: support.platformUserId };
    throw new Error('Los clientes requieren una sesión verificada');
  }
}

function toConsent(r: Prisma.ConsentRecordGetPayload<object>): Consent {
  return {
    id: r.id,
    purposeCode: r.purposeCode,
    textVersion: r.textVersion,
    channel: r.channel,
    grantedAt: r.grantedAt.toISOString(),
    revokedAt: r.revokedAt?.toISOString() ?? null,
  };
}
