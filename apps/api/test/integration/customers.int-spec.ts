/**
 * Fase 8.1 · Clientes y datos personales (data-dictionary §6; security §4–5; Ley N.º 29733; F8-Q3, F8-Q4 y F8-Q12).
 * PostgreSQL y Redis reales, con `yebo_app` y RLS:
 * - registrar, buscar por documento (índice ciego) y por nombre; respuestas enmascaradas; documento único por empresa;
 * - en la base, nada en claro: texto cifrado ligado a su fila y columna, e índices ciegos distintos entre empresas;
 * - revelar con `customers.pii.read`, una fila del registro de accesos por campo; el registro solo se agrega;
 * - finalidades y consentimientos (el dato sensible, por escrito; solo se revocan); reglas de la base;
 * - aislamiento, privilegios, permisos y estados del tenant.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Pool, PoolClient } from 'pg';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { FieldEncryption } from '../../src/common/crypto/field-encryption';
import { configureApp } from '../../src/common/http/configure-app';
import { parseEnv } from '../../src/config/env';
import { RedisService } from '../../src/infrastructure/redis/redis.service';
import { PERMISSION_CODES } from '../../src/modules/access/permission-catalog';
import { SessionService } from '../../src/modules/identity/session.service';
import { RESET_TENANT_DATA, testBypassPool, testPool } from '../support/db';
import { STAFF_CSRF, seedPlatformSession } from '../support/platform-session';

const DB = 'yebo_test';
const ADMIN = 'admin.yebo.pe';
const HUB = 'cuentas.yebo.pe';
const CSRF = 'csrf-de-prueba-0123456789abcdef';
const PASSWORD = 'rios-claros-del-amazonas-2026';

type Company = { id: string; host: string; adminUserId: string };
type Method = 'get' | 'put' | 'post';

const ROSA = {
  givenNames: 'Rosa María',
  lastNames: 'Pérez Ríos',
  docType: 'DNI',
  docNumber: '12345678',
  nationality: 'PE',
  sex: 'FEMALE',
  birthDate: '1990-04-12',
  phone: '987654321',
  emergencyPhone: '+51 961 222 333',
  email: 'Rosa.Perez@Correo.pe',
};

describe('Fase 8.1 · clientes y datos personales', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;
  let cashier = '';
  let rosa = '';

  const http = () => request(app.getHttpServer());
  const asStaff = (method: 'get' | 'post', path: string, body?: object) => {
    let req = http()[method](path).set('Host', ADMIN).set('Cookie', staff);
    if (method !== 'get') req = req.set('X-CSRF-Token', STAFF_CSRF);
    return body ? req.send(body) : req;
  };
  const as = async (c: Company, method: Method, path: string, body?: object, userId = c.adminUserId) => {
    const sessions = app.get(SessionService);
    const identity = (await sessions.createIdentitySession({ userId, authMethods: ['pwd'] })).id;
    const token = (await sessions.openTenantSession({ identitySessionId: identity, host: c.host }))
      .accessToken;
    const agent = http();
    let req = agent[method](path)
      .set('Host', c.host)
      .set('Cookie', `__Host-yebo_at=${token}; __Host-yebo_csrf=${CSRF}`);
    if (method !== 'get') req = req.set('X-CSRF-Token', CSRF);
    return body ? req.send(body) : req;
  };
  const company = async (slug: string, planVersionId: string): Promise<Company> => {
    const created = await asStaff('post', '/api/v1/platform/tenants', {
      slug,
      legalName: `${slug} SAC`,
      tradeName: `Empresa ${slug}`,
      taxIdType: 'RUC',
      taxId: `20${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
      planVersionId,
      services: [{ modality: 'LAND', service: 'PASSENGER' }],
      firstAdminEmail: `admin@${slug}.pe`,
    });
    expect(created.status).toBe(201);
    const link = created.body.firstAdminInvitation.link as string;
    const reg = await http()
      .post('/api/v1/hub/invitations/register')
      .set('Host', HUB)
      .set('Cookie', `__Host-yebo_csrf=${CSRF}`)
      .set('X-CSRF-Token', CSRF)
      .send({ token: link.split('#')[1], fullName: 'Gerencia General', password: PASSWORD });
    expect(reg.status).toBe(200);
    const userId = (
      await seed.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [`admin@${slug}.pe`])
    ).rows[0]?.id as string;
    return { id: created.body.id, host: created.body.primaryHost, adminUserId: userId };
  };
  /** Transacción de yebo_app en el tenant, siempre revertida. */
  const inTenant = async <T>(c: Company, fn: (client: PoolClient) => Promise<T>): Promise<T> => {
    const pool = testPool('app', DB, 1);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [c.id]);
      return await fn(client);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
      await pool.end();
    }
  };
  const expectError = (res: request.Response, status: number, code: string, message?: string) => {
    expect([res.status, res.body.error?.code]).toEqual([status, code]);
    if (message !== undefined) expect(res.body.error.message).toBe(message);
  };

  beforeAll(async () => {
    owner = testPool('owner', DB, 2);
    seed = testBypassPool(DB, 2);
    await owner.query(
      `TRUNCATE plan_version_modules, plan_versions, plans, platform_audit_logs, platform_setup_tokens,
                platform_sessions, platform_users CASCADE`,
    );
    await owner.query(RESET_TENANT_DATA);
    await owner.query(
      `INSERT INTO permissions (id, code, module_code, description, is_sensitive, updated_at)
         SELECT gen_random_uuid(), c, 'ACCESS', c, false, now() FROM unnest($1::text[]) c
       ON CONFLICT (code) DO NOTHING`,
      [PERMISSION_CODES],
    );
    await owner.query(
      `INSERT INTO role_templates (id, code, name, permission_codes, updated_at)
         VALUES (gen_random_uuid(), 'ADMIN', 'Administrador', $1, now())
       ON CONFLICT (code) DO UPDATE SET permission_codes = EXCLUDED.permission_codes`,
      [PERMISSION_CODES],
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(nest, parseEnv(process.env), { swagger: false });
    await nest.init();
    app = nest;
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length > 0) await redis.client.del(...keys);
    staff = (
      await seedPlatformSession(seed, { email: 'clientes@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'clientes', name: 'Clientes' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PASSENGERS'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('clientes-a', v.body.id);
    b = await company('clientes-b', v.body.id);

    // Una cajera de A con customers.manage pero sin customers.pii.read: ve los datos enmascarados.
    cashier = (
      await seed.query<{ id: string }>(
        `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
         VALUES (gen_random_uuid(), 'cajera@clientes-a.pe', 'x', 'Cajera Uno', 'ACTIVE', now()) RETURNING id`,
      )
    ).rows[0]?.id as string;
    const membership = (
      await seed.query<{ id: string }>(
        `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
         VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`,
        [a.id, cashier],
      )
    ).rows[0]?.id as string;
    const role = (
      await seed.query<{ id: string }>(
        `INSERT INTO roles (id, tenant_id, name, is_system, updated_at)
         VALUES (gen_random_uuid(), $1, 'Mostrador', false, now()) RETURNING id`,
        [a.id],
      )
    ).rows[0]?.id as string;
    await seed.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
       SELECT $1, $2, id FROM permissions WHERE code = 'customers.manage'`,
      [a.id, role],
    );
    await seed.query('INSERT INTO membership_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)', [
      a.id,
      membership,
      role,
    ]);
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([owner.end(), seed.end()]);
  });

  it('registrar y buscar: respuestas enmascaradas, documento normalizado y único por empresa', async () => {
    const created = await as(a, 'post', '/api/v1/customers', ROSA);
    expect(created.status).toBe(201);
    rosa = created.body.id;
    expect(created.body).toMatchObject({
      givenNames: 'Rosa María',
      lastNames: 'Pérez Ríos',
      docType: 'DNI',
      docNumberMasked: '****5678',
      nationality: 'PE',
      sex: 'FEMALE',
      birthDate: '1990-04-12',
      phoneMasked: '********4321',
      emergencyPhoneMasked: '********2333',
      emailMasked: 'r***@correo.pe',
    });
    expect(JSON.stringify(created.body)).not.toMatch(/12345678|987654321|rosa\.perez/i);

    // Por documento (escrito de otra forma: el índice ciego usa el normalizado) y por nombre.
    const byDoc = await as(a, 'get', '/api/v1/customers?docType=DNI&docNumber=12.345-678');
    expect(byDoc.body.customers.map((c: { id: string }) => c.id)).toEqual([rosa]);
    const byName = await as(a, 'get', `/api/v1/customers?q=${encodeURIComponent('pér')}`);
    expect(byName.body.customers.map((c: { id: string }) => c.id)).toEqual([rosa]);
    expect((await as(a, 'get', '/api/v1/customers?docType=CE&docNumber=12345678')).body.customers).toEqual(
      [],
    );

    // El mismo documento: 409 en A; en B es otro banco de datos (otra empresa) y se registra.
    expectError(
      await as(a, 'post', '/api/v1/customers', { ...ROSA, givenNames: 'Otra' }),
      409,
      'CONFLICT',
      'Ya hay un cliente con ese documento: búscalo y usa sus datos (o corrígelos)',
    );
    expect((await as(b, 'post', '/api/v1/customers', ROSA)).status).toBe(201);
    // B no la encuentra por el índice de A (ni al revés): cada empresa ve solo lo suyo.
    expect((await as(b, 'get', '/api/v1/customers?q=Rosa')).body.customers).toHaveLength(1);
    expect((await as(b, 'get', `/api/v1/customers/${rosa}`)).status).toBe(404);

    expectError(
      await as(a, 'post', '/api/v1/customers', { ...ROSA, docNumber: '1234567' }),
      400,
      'VALIDATION_FAILED',
    );
    expect((await as(a, 'get', '/api/v1/customers?docType=DNI')).status).toBe(400);
  });

  it('en la base nada está en claro: texto cifrado ligado a su fila y columna, índice ciego por empresa', async () => {
    const { rows } = await seed.query<{
      tenant_id: string;
      given_names: string;
      doc: Buffer;
      bidx: Buffer;
      phone: Buffer;
      email: Buffer;
      key_version: number;
    }>(
      `SELECT tenant_id, given_names, doc_number_ciphertext AS doc, doc_number_bidx AS bidx,
              phone_ciphertext AS phone, email_ciphertext AS email, key_version
         FROM customers WHERE given_names = 'Rosa María' ORDER BY tenant_id`,
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      for (const bytes of [r.doc, r.phone, r.email]) {
        expect(bytes.toString('latin1')).not.toMatch(/12345678|987654321|rosa/i);
        expect(bytes.length).toBeGreaterThan(28);
      }
      expect(r.bidx).toHaveLength(32);
      expect(r.key_version).toBe(1);
    }
    // El mismo DNI en dos empresas: índices ciegos distintos (sin correlación entre bancos de datos).
    expect(rows[0]?.bidx.equals(rows[1]?.bidx as Buffer)).toBe(false);

    // El AAD liga el texto cifrado a su fila y columna: copiado a otra fila o columna, no se descifra.
    const crypto = app.get(FieldEncryption);
    const mine = rows.find((r) => r.tenant_id === a.id) as (typeof rows)[number];
    expect(
      crypto.decrypt({ ciphertext: mine.doc, keyVersion: 1 }, `customers.doc_number:${rosa}`).toString(),
    ).toBe('12345678');
    expect(() =>
      crypto.decrypt({ ciphertext: mine.doc, keyVersion: 1 }, `customers.phone:${rosa}`),
    ).toThrow();
    expect(() =>
      crypto.decrypt(
        { ciphertext: mine.doc, keyVersion: 1 },
        'customers.doc_number:00000000-0000-0000-0000-000000000000',
      ),
    ).toThrow();
  });

  it('revelar: con customers.pii.read, una fila del registro de accesos por campo; sin él, 403', async () => {
    const revealed = await as(a, 'post', `/api/v1/customers/${rosa}/reveal`, {
      fields: ['docNumber', 'phone'],
      purpose: 'SALE',
    });
    expect(revealed.status).toBe(200);
    expect(revealed.body).toEqual({ docNumber: '12345678', phone: '+51987654321' });
    await as(a, 'post', `/api/v1/customers/${rosa}/reveal`, {
      fields: ['email'],
      purpose: 'CUSTOMER_SERVICE',
    });

    const log = await as(a, 'get', `/api/v1/customers/${rosa}/access-log`);
    expect(log.status).toBe(200);
    expect(
      log.body.entries.map((e: { field: string; purpose: string; actor: { name: string } }) => [
        e.field,
        e.purpose,
        e.actor.name,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['docNumber', 'SALE', 'Gerencia General'],
        ['phone', 'SALE', 'Gerencia General'],
        ['email', 'CUSTOMER_SERVICE', 'Gerencia General'],
      ]),
    );
    expect(log.body.entries).toHaveLength(3);

    // La cajera ve al cliente enmascarado, pero no revela ni ve el registro; y no queda nada registrado.
    expect((await as(a, 'get', `/api/v1/customers/${rosa}`, undefined, cashier)).body.docNumberMasked).toBe(
      '****5678',
    );
    expect(
      (
        await as(
          a,
          'post',
          `/api/v1/customers/${rosa}/reveal`,
          { fields: ['docNumber'], purpose: 'SALE' },
          cashier,
        )
      ).status,
    ).toBe(403);
    expect((await as(a, 'get', `/api/v1/customers/${rosa}/access-log`, undefined, cashier)).status).toBe(403);
    expect((await as(a, 'get', `/api/v1/customers/${rosa}/access-log`)).body.entries).toHaveLength(3);
    // De otra empresa: 404, sin registrar nada.
    expect(
      (await as(b, 'post', `/api/v1/customers/${rosa}/reveal`, { fields: ['docNumber'], purpose: 'SALE' }))
        .status,
    ).toBe(404);
  });

  it('el registro de accesos solo se agrega (privilegios y trigger)', async () => {
    await expect(
      inTenant(a, (c) => c.query(`UPDATE personal_data_access_logs SET purpose = 'SALE'`)),
    ).rejects.toThrow(/permission denied/);
    await expect(inTenant(a, (c) => c.query('DELETE FROM personal_data_access_logs'))).rejects.toThrow(
      /permission denied/,
    );
    await expect(seed.query(`DELETE FROM personal_data_access_logs`)).rejects.toThrow(/solo se agrega/);
    await expect(seed.query(`UPDATE personal_data_access_logs SET purpose = 'SALE'`)).rejects.toThrow(
      /solo se agrega/,
    );
  });

  it('corregir: reemplaza y vuelve a cifrar; el documento sigue siendo único', async () => {
    const other = await as(a, 'post', '/api/v1/customers', {
      ...ROSA,
      givenNames: 'Luis',
      lastNames: 'Ramírez',
      docType: 'PASSPORT',
      docNumber: 'ab-123456',
      nationality: 've',
      sex: 'MALE',
      birthDate: null,
      phone: null,
      emergencyPhone: null,
      email: null,
    });
    expect(other.status).toBe(201);
    expect(other.body).toMatchObject({
      docType: 'PASSPORT',
      docNumberMasked: '****3456',
      nationality: 'VE',
      phoneMasked: null,
      emailMasked: null,
    });
    const fixed = await as(a, 'put', `/api/v1/customers/${other.body.id}`, {
      ...ROSA,
      givenNames: 'Luis Alberto',
      lastNames: 'Ramírez',
      docType: 'PASSPORT',
      docNumber: 'AB123456',
      nationality: 'VE',
      sex: 'MALE',
      phone: '912 345 678',
      emergencyPhone: null,
      email: null,
    });
    expect(fixed.status).toBe(200);
    expect(fixed.body).toMatchObject({ givenNames: 'Luis Alberto', phoneMasked: '********5678' });
    expectError(
      await as(a, 'put', `/api/v1/customers/${other.body.id}`, { ...ROSA, givenNames: 'Luis' }),
      409,
      'CONFLICT',
    );
    expect((await as(b, 'put', `/api/v1/customers/${other.body.id}`, ROSA)).status).toBe(404);
  });

  it('consentimientos: solo para finalidades de consentimiento; el dato sensible, por escrito; solo se revocan', async () => {
    const purposes = await as(a, 'get', '/api/v1/data-processing-purposes');
    expect(
      purposes.body.purposes.map((p: { code: string; legalBasis: string; sensitive: boolean }) => [
        p.code,
        p.legalBasis,
        p.sensitive,
      ]),
    ).toEqual([
      ['TRANSPORT_CONTRACT', 'CONTRACT', false],
      ['PASSENGER_MANIFEST', 'LEGAL_OBLIGATION', false],
      ['TRAVEL_HEALTH_CARE', 'CONSENT', true],
      ['MARKETING', 'CONSENT', false],
    ]);
    const health = { purposeCode: 'TRAVEL_HEALTH_CARE', textVersion: '1', channel: 'COUNTER' };
    const grant = (body: object) => as(a, 'post', `/api/v1/customers/${rosa}/consents`, body);

    expectError(
      await grant({ ...health, purposeCode: 'TRANSPORT_CONTRACT', writtenAcceptance: true }),
      400,
      'VALIDATION_FAILED',
      '«Contrato de transporte» no requiere consentimiento: su base legal es otra',
    );
    expectError(
      await grant({ ...health, writtenAcceptance: false }),
      400,
      'VALIDATION_FAILED',
      'Es un dato sensible: el consentimiento debe constar por escrito',
    );
    expectError(
      await grant({ ...health, textVersion: '0', writtenAcceptance: true }),
      400,
      'VALIDATION_FAILED',
      'El texto aceptado no es la versión vigente: vuelve a mostrarlo',
    );
    const ok = await grant({ ...health, writtenAcceptance: true });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ purposeCode: 'TRAVEL_HEALTH_CARE', textVersion: '1', revokedAt: null });
    expectError(await grant({ ...health, writtenAcceptance: true }), 409, 'CONFLICT');

    const revoked = await as(a, 'post', `/api/v1/customers/${rosa}/consents/${ok.body.id}/revoke`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.revokedAt).not.toBeNull();
    expectError(
      await as(a, 'post', `/api/v1/customers/${rosa}/consents/${ok.body.id}/revoke`),
      409,
      'CONFLICT',
    );
    // Volver a consentir es otro registro; el revocado queda en el historial.
    expect((await grant({ ...health, writtenAcceptance: true })).status).toBe(201);
    expect((await as(a, 'get', `/api/v1/customers/${rosa}/consents`)).body.consents).toHaveLength(2);
  });

  it('reglas de la base: consentimiento sensible sin escrito, finalidad sin consentimiento, «des-revocar» y borrar', async () => {
    const insert = (purpose: string, written: boolean, version = '1') =>
      inTenant(a, (c) =>
        c.query(
          `INSERT INTO consent_records (id, tenant_id, customer_id, purpose_code, text_version, channel,
                                        written_acceptance, granted_by_kind, granted_by_id)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, 'COUNTER', $5, 'MEMBERSHIP', gen_random_uuid())`,
          [a.id, rosa, purpose, version, written],
        ),
      );
    await expect(insert('MARKETING', false, '0')).rejects.toThrow(/versión vigente/);
    await expect(insert('TRANSPORT_CONTRACT', true)).rejects.toThrow(/no se basa en el consentimiento/);
    await expect(insert('TRAVEL_HEALTH_CARE', false)).rejects.toThrow(/por escrito/);
    const revokedId = (
      await seed.query<{ id: string }>(
        `SELECT id FROM consent_records WHERE customer_id = $1 AND revoked_at IS NOT NULL`,
        [rosa],
      )
    ).rows[0]?.id;
    await expect(
      seed.query(
        `UPDATE consent_records SET revoked_at = NULL, revoked_by_kind = NULL, revoked_by_id = NULL WHERE id = $1`,
        [revokedId],
      ),
    ).rejects.toThrow(/solo se revoca/);
    await expect(seed.query(`DELETE FROM consent_records WHERE id = $1`, [revokedId])).rejects.toThrow(
      /no se borra/,
    );
    // Clientes: sin DELETE para yebo_app; el tenant no cambia.
    await expect(inTenant(a, (c) => c.query('DELETE FROM customers'))).rejects.toThrow(/permission denied/);
    await expect(inTenant(a, (c) => c.query(`UPDATE customers SET tenant_id = $1`, [b.id]))).rejects.toThrow(
      /permission denied/,
    );
  });

  it('aislamiento: RLS en las tablas de clientes y el panel de YEBO no los ve', async () => {
    const counts = await inTenant(b, async (c) => {
      const out: Record<string, number> = {};
      for (const t of ['customers', 'consent_records', 'personal_data_access_logs']) {
        out[t] = (
          await c.query(`SELECT count(*)::int AS n FROM ${t} WHERE tenant_id = $1`, [a.id])
        ).rows[0].n;
      }
      return out;
    });
    expect(counts).toEqual({ customers: 0, consent_records: 0, personal_data_access_logs: 0 });
    const { rows } = await owner.query<{ t: string; can: boolean }>(
      `SELECT t, has_table_privilege('yebo_backoffice', t, 'SELECT') AS can
         FROM unnest(ARRAY['customers', 'consent_records', 'personal_data_access_logs']) t`,
    );
    expect(rows.every((r) => !r.can)).toBe(true);
  });

  it('permisos y estados: sin permiso 403, sin sesión 401; suspendida no registra, pero corrige y revoca', async () => {
    const nobody = (
      await seed.query<{ id: string }>(
        `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
         VALUES (gen_random_uuid(), 'nadie@clientes-a.pe', 'x', 'Sin permisos', 'ACTIVE', now()) RETURNING id`,
      )
    ).rows[0]?.id as string;
    await seed.query(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now())`,
      [a.id, nobody],
    );
    expect((await as(a, 'get', '/api/v1/customers?q=Rosa', undefined, nobody)).status).toBe(403);
    expect((await as(a, 'post', '/api/v1/customers', ROSA, nobody)).status).toBe(403);
    expect((await http().get('/api/v1/customers?q=Rosa').set('Host', a.host)).status).toBe(401);

    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 8.1' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expect((await as(a, 'post', '/api/v1/customers', { ...ROSA, docNumber: '87654321' })).status).toBe(403);
      expect((await as(a, 'get', '/api/v1/customers?q=Rosa')).status).toBe(200);
      expect((await as(a, 'put', `/api/v1/customers/${rosa}`, { ...ROSA, phone: null })).status).toBe(200);
      const active = (await as(a, 'get', `/api/v1/customers/${rosa}/consents`)).body.consents.find(
        (c: { revokedAt: string | null }) => c.revokedAt === null,
      );
      expect((await as(a, 'post', `/api/v1/customers/${rosa}/consents/${active.id}/revoke`)).status).toBe(
        200,
      );
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
  });
});
