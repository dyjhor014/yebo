/**
 * Fase 9.4a · Entrega de encomiendas (shipments.md §1; F9-Q4, Q5 y Q11). PostgreSQL y Redis reales, con una empresa SOLO de
 * encomiendas: con clave y con documento, intentos y bloqueo en paralelo, freno por persona, reemplazo con cuatro ojos, pago
 * en destino, bultos perdidos, reglas de la base, aislamiento, permisos, ámbito y estados.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { SENDER_DECLARATION } from '@yebo/contracts';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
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

const PLACES = {
  pucallpa: { name: 'Pucallpa', kind: 'PORT', lat: -8.3791, lng: -74.5539 },
  contamana: { name: 'Contamana', kind: 'PORT', lat: -7.3352, lng: -75.0094 },
  yurimaguas: { name: 'Yurimaguas', kind: 'LANDING', lat: -5.8984, lng: -76.0911 },
  iquitos: { name: 'Iquitos', kind: 'CITY', lat: -3.7491, lng: -73.2472 },
  requena: { name: 'Requena', kind: 'LANDING', lat: null, lng: null },
} as const;
type Place = keyof typeof PLACES;

describe('Fase 9.4a · entrega de encomiendas', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;
  const loc: Record<Place, string> = {
    pucallpa: '',
    contamana: '',
    yurimaguas: '',
    iquitos: '',
    requena: '',
  };

  const http = () => request(app.getHttpServer());
  const asStaff = (method: 'get' | 'post', path: string, body?: object) => {
    let req = http()[method](path).set('Host', ADMIN).set('Cookie', staff);
    if (method !== 'get') req = req.set('X-CSRF-Token', STAFF_CSRF);
    return body ? req.send(body) : req;
  };
  const cookie = async (c: Company, userId = c.adminUserId) => {
    const sessions = app.get(SessionService);
    const identity = (await sessions.createIdentitySession({ userId, authMethods: ['pwd'] })).id;
    const token = (await sessions.openTenantSession({ identitySessionId: identity, host: c.host }))
      .accessToken;
    return `__Host-yebo_at=${token}; __Host-yebo_csrf=${CSRF}`;
  };
  const as = async (c: Company, method: Method, path: string, body?: object, userId = c.adminUserId) => {
    const agent = http();
    let req = agent[method](path)
      .set('Host', c.host)
      .set('Cookie', await cookie(c, userId));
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
      services: [
        { modality: 'LAND', service: 'PARCEL' },
        { modality: 'RIVER', service: 'PARCEL' },
      ],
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

  /** Transacción de yebo_app en el tenant, siempre revertida (o confirmada para ver el trigger diferido). */
  const inTenant = async <T>(
    c: Company,
    fn: (client: PoolClient) => Promise<T>,
    commit = false,
  ): Promise<T> => {
    const pool = testPool('app', DB, 1);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [c.id]);
      const result = await fn(client);
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
      await pool.end();
    }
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
    // Un solo servidor escuchando: con carga, uno por petición agota los puertos.
    await nest.listen(0, '127.0.0.1');
    app = nest;
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length > 0) await redis.client.del(...keys);
    staff = (
      await seedPlatformSession(seed, { email: 'entrega@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', {
      code: 'entregas',
      name: 'Encomiendas',
    });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PARCELS'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('entr-a', v.body.id);
    b = await company('entr-b', v.body.id);
    for (const [key, place] of Object.entries(PLACES) as [Place, (typeof PLACES)[Place]][]) {
      const created = await as(a, 'post', '/api/v1/locations', { ...place, ubigeo: null, region: null });
      expect(created.status).toBe(201);
      loc[key] = created.body.id;
    }
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([owner.end(), seed.end()]);
  });

  const wh: Record<'pcl' | 'iqt', string> = { pcl: '', iqt: '' };
  const branch: Record<'pcl' | 'iqt', string> = { pcl: '', iqt: '' };
  const counter: Record<'pcl' | 'iqt', string> = { pcl: '', iqt: '' };
  let tableId = '';

  const expectError = (res: request.Response, status: number, code: string, message?: string) => {
    expect([res.status, res.body.error?.code]).toEqual([status, code]);
    if (message !== undefined) expect(res.body.error.message).toBe(message);
  };
  const okBody = (res: request.Response) => {
    expect([res.status < 300, res.body.error?.message]).toEqual([true, undefined]);
    return res.body;
  };
  const post = (path: string, body: object = {}, userId?: string, c: Company = a) =>
    as(c, 'post', `/api/v1/${path}`, body, userId);
  const get = async (path: string) => okBody(await as(a, 'get', `/api/v1/${path}`));
  const keyed = async (path: string, body: object, key: string = randomUUID(), userId = a.adminUserId) =>
    http()
      .post(`/api/v1/${path}`)
      .set('Host', a.host)
      .set('Cookie', await cookie(a, userId))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', key)
      .send(body);
  const cash = (amount: string) => [
    { method: 'CASH', walletBrand: null, amount, reference: null, provider: null },
  ];
  const SENDER = { docType: 'DNI', docNumber: '45678912' };
  const RECIPIENT = { docType: 'DNI', docNumber: '11112222' };
  const person = (over: object = {}) => ({ ...RECIPIENT, givenNames: 'Luis', lastNames: 'Vela', ...over });
  const stranger = person({ docNumber: '99998888' });
  type Parcel = { id: string; label: string; packages: { id: string; label: string }[] };
  const rule = (over: object = {}) =>
    as(a, 'put', '/api/v1/shipment-settings', {
      requireDeliveryPin: false,
      deliveryPinMaxAttempts: 5,
      allowPayAtDestination: true,
      ...over,
    });
  const settings = (over: object = {}) =>
    as(a, 'put', '/api/v1/delivery-settings', {
      requireRecipientIdOnDelivery: true,
      deliveryPinOperatorLimit: 50,
      pinResetFourEyes: false,
      exceptionalDeliveryEnabled: false,
      exceptionalDeliverySecondApprovalThreshold: null,
      exceptionalDeliveryRequiredEvidence: [],
      uncollectedDays: null,
      ...over,
    });
  /** Recibida en Pucallpa, de `n` bultos de 1 kg. */
  const parcel = async (over: object = {}, n = 1): Promise<Parcel> => {
    const total = n.toFixed(2);
    return okBody(
      await keyed('shipments', {
        channelId: counter.pcl,
        originBranchId: branch.pcl,
        destinationBranchId: branch.iqt,
        rateTableId: tableId,
        packages: Array.from({ length: n }, () => ({
          weightKg: '1',
          dimensions: null,
          goodsCategoryId: null,
          description: null,
        })),
        sender: { ...SENDER, givenNames: 'Rosa', lastNames: 'Pinedo', phone: '987654321' },
        recipient: { ...RECIPIENT, givenNames: 'Luis', lastNames: 'Vela', phone: '965000111' },
        description: 'Ropa',
        observations: null,
        declaredValue: null,
        declarationVersion: SENDER_DECLARATION.version,
        expectedTotal: total,
        paymentMode: 'ORIGIN',
        payments: cash(total),
        pin: null,
        ...over,
      }),
    );
  };
  const move = async (p: Parcel, scan: string[] = p.packages.map((x) => x.label)) => {
    const t = okBody(
      await post('transfers', {
        originWarehouseId: wh.pcl,
        destinationWarehouseId: wh.iqt,
        trip: null,
        carrier: 'Camión',
        observations: null,
      }),
    );
    for (const [step, body] of [
      ['packages', { code: p.label }],
      ['ready', {}],
      ['dispatch', {}],
    ] as const)
      okBody(await post(`transfers/${t.id}/${step}`, body));
    for (const code of scan)
      okBody(await post(`transfers/${t.id}/receive`, { code, condition: 'OK', notes: null }));
    return okBody(await post(`transfers/${t.id}/close`)) as { id: string };
  };
  const arrived = async (over: object = {}, n = 1) => {
    const p = await parcel(over, n);
    await move(p);
    return p;
  };
  /** Con clave 0042 (se enciende la regla solo para recibir). */
  const withPin = async (over: object = {}, n = 1) => {
    okBody(await rule({ requireDeliveryPin: true }));
    const p = await arrived({ pin: '0042', ...over }, n);
    okBody(await rule());
    return p;
  };
  const deliver = (p: Parcel, over: object = {}, userId?: string) =>
    post(`shipments/${p.id}/deliver`, { pin: null, receiver: person(), notes: null, ...over }, userId);
  const view = (p: Parcel) => get(`shipments/${p.id}`);
  const count = async (table: string, p: Parcel) =>
    Number((await seed.query(`SELECT count(*) FROM ${table} WHERE shipment_id = $1`, [p.id])).rows[0].count);
  const reset = (p: Parcel, over: object = {}, userId?: string) =>
    post(
      `shipments/${p.id}/pin-reset`,
      { sender: SENDER, pin: '7777', reason: 'La olvidó', authorizationId: null, ...over },
      userId,
    );
  const member = async (email: string, codes: string[], branches: string[] = []) => {
    const id = async (sql: string, args: unknown[]) =>
      (await seed.query<{ id: string }>(sql, args)).rows[0]?.id as string;
    const userId = await id(
      `INSERT INTO users (id, email, password_hash, full_name, status, updated_at) VALUES (gen_random_uuid(), $1, 'x', 'Persona', 'ACTIVE', now()) RETURNING id`,
      [email],
    );
    const membershipId = await id(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at) VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`,
      [a.id, userId],
    );
    const roleId = await id(
      `INSERT INTO roles (id, tenant_id, name, updated_at) VALUES (gen_random_uuid(), $1, $2, now()) RETURNING id`,
      [a.id, email],
    );
    await seed.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE code = ANY($3)`,
      [a.id, roleId, codes],
    );
    await seed.query(`INSERT INTO membership_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)`, [
      a.id,
      membershipId,
      roleId,
    ]);
    for (const b of branches)
      await seed.query(
        `INSERT INTO membership_branch_scopes (tenant_id, membership_id, branch_id) VALUES ($1, $2, $3)`,
        [a.id, membershipId, b],
      );
    return userId;
  };

  it('preparación y ajustes de la entrega, en su rango', async () => {
    for (const [key, place] of [
      ['pcl', 'pucallpa'],
      ['iqt', 'iquitos'],
    ] as const) {
      branch[key] = okBody(
        await post('branches', {
          code: key,
          name: `Agencia ${key.toUpperCase()}`,
          locationId: loc[place],
          address: 'Jr. Uno 123',
          phones: [],
          isPickupPoint: true,
          isReceptionPoint: true,
        }),
      ).id;
    }
    const channels = (await get('sales-channels')).channels as { id: string; branchId: string }[];
    const warehouses = (await get('warehouses')).warehouses as { id: string; branchId: string }[];
    for (const key of ['pcl', 'iqt'] as const) {
      counter[key] = channels.find((c) => c.branchId === branch[key])?.id as string;
      wh[key] = warehouses.find((w) => w.branchId === branch[key])?.id as string;
    }
    tableId = okBody(await post('rate-tables', { name: 'General' })).id;
    const r = {
      originLocationId: null,
      destinationLocationId: null,
      goodsCategoryId: null,
      rangeFrom: '0',
      rangeTo: null,
      pricePerKg: '1',
      pricePerM3: null,
      pricePerPackage: null,
      fixedPrice: null,
      minCharge: null,
    };
    okBody(
      await as(a, 'put', `/api/v1/rate-tables/${tableId}/draft`, {
        revision: null,
        draft: {
          chargeBasis: 'WEIGHT',
          volumetricFactor: null,
          weightStep: '0.001',
          volumeStep: '0.000001',
          amountStep: '0.01',
          minCharge: null,
          rules: [r],
        },
      }),
    );
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    okBody(await post(`rate-tables/${tableId}/draft/publish`, { revision: 1, validFrom: today }));
    expect(await get('delivery-settings')).toEqual({
      requireRecipientIdOnDelivery: true,
      deliveryPinOperatorLimit: 10,
      pinResetFourEyes: false,
      exceptionalDeliveryEnabled: false,
      exceptionalDeliverySecondApprovalThreshold: null,
      exceptionalDeliveryRequiredEvidence: [],
      uncollectedDays: null,
    });
    for (const n of [4, 51])
      expectError(await settings({ deliveryPinOperatorLimit: n }), 400, 'VALIDATION_FAILED');
    okBody(await settings());
    okBody(await rule());
  });

  it('sin clave: el destinatario o alguien autorizado por el remitente; nadie más, y una sola vez', async () => {
    const p = await parcel({}, 2);
    expectError(await deliver(p), 409, 'CONFLICT', 'La encomienda no está completa en Agencia IQT');
    await move(p);
    expectError(await deliver(p, { pin: '0042' }), 422, 'DELIVERY_PIN_NOT_ALLOWED');
    const unknown = 'El documento no es el del destinatario ni el de alguien autorizado por el remitente';
    expectError(await deliver(p, { receiver: stranger }), 409, 'CONFLICT', unknown);
    expectError(await deliver(p, { receiver: person({ docType: 'CE' }) }), 409, 'CONFLICT', unknown);
    expectError(
      await deliver(p, { receiver: person({ docType: 'RUC', docNumber: '20100070970' }) }),
      400,
      'VALIDATION_FAILED',
    );
    const done = okBody(await deliver(p, { notes: 'Conforme' }));
    expect([done.status, done.keyStatus]).toEqual(['DELIVERED', null]);
    expect(done.packages.map((x: { status: string; warehouse: null }) => [x.status, x.warehouse])).toEqual([
      ['DELIVERED', null],
      ['DELIVERED', null],
    ]);
    expect(done.deliveries).toEqual([
      expect.objectContaining({
        method: 'STANDARD',
        relationship: 'RECIPIENT',
        branchName: 'Agencia IQT',
        packages: 2,
        notes: 'Conforme',
        receiver: { docType: 'DNI', docNumberMasked: '****2222', givenNames: 'Luis', lastNames: 'Vela' },
      }),
    ]);
    expectError(await deliver(p), 409, 'CONFLICT', 'La encomienda ya se entregó');
    const raw = JSON.stringify(
      (
        await seed.query(
          `SELECT d.*, encode(doc_number_ciphertext, 'escape') x FROM delivery_confirmations d WHERE shipment_id = $1`,
          [p.id],
        )
      ).rows,
    );
    expect(raw).not.toContain('11112222');

    // Autorizado por el remitente, con su documento.
    const q = await arrived();
    const allow = (over: object = {}) =>
      post(`shipments/${q.id}/pickup-authorizations`, { sender: SENDER, person: stranger, ...over });
    expectError(await allow({ sender: RECIPIENT }), 409, 'CONFLICT', 'El documento no es el del remitente');
    const auth = okBody(await allow()).pickupAuthorizations[0];
    expect([auth.docNumberMasked, auth.revoked]).toEqual(['****8888', false]);
    expectError(await allow(), 409, 'CONFLICT', 'Esa persona ya está autorizada');
    const revoke = (sender: object) =>
      post(`shipments/${q.id}/pickup-authorizations/${auth.id}/revoke`, sender);
    expectError(await revoke(RECIPIENT), 409, 'CONFLICT', 'El documento no es el del remitente');
    expect(okBody(await revoke(SENDER)).pickupAuthorizations[0].revoked).toBe(true);
    expectError(await revoke(SENDER), 409, 'CONFLICT', 'Esa autorización no existe o ya está revocada');
    expectError(await deliver(q, { receiver: stranger }), 409, 'CONFLICT', unknown);
    okBody(await allow());
    for (let i = 0; i < 4; i += 1) okBody(await allow({ person: person({ docNumber: `7000000${i}` }) }));
    expectError(
      await allow({ person: person({ docNumber: '70000009' }) }),
      409,
      'CONFLICT',
      'Hasta 5 personas autorizadas por encomienda',
    );
    expect(okBody(await deliver(q, { receiver: stranger })).deliveries[0].relationship).toBe('AUTHORIZED');
    expectError(
      await allow({ person: person({ docNumber: '70000009' }) }),
      409,
      'CONFLICT',
      'La encomienda ya está cerrada',
    );
  });

  it('con clave: se verifica, cada error cuenta, se bloquea, y bloqueada ni la correcta entrega', async () => {
    okBody(await rule({ deliveryPinMaxAttempts: 3 }));
    const p = await withPin();
    okBody(await rule({ deliveryPinMaxAttempts: 3 }));
    expect((await view(p)).keyStatus).toEqual({ status: 'ACTIVE', failedAttempts: 0 });
    expectError(await deliver(p), 422, 'DELIVERY_PIN_REQUIRED');
    // Un documento que no corresponde no gasta un intento.
    expectError(await deliver(p, { pin: '0042', receiver: stranger }), 409, 'CONFLICT');
    expectError(await deliver(p, { pin: '42' }), 400, 'VALIDATION_FAILED');
    const bad = await deliver(p, { pin: '0043' });
    expectError(bad, 422, 'DELIVERY_PIN_INVALID', 'Clave incorrecta. Intentos restantes: 2');
    expect(bad.text).not.toMatch(/004[23]|argon2/);
    expectError(
      await deliver(p, { pin: '9999' }),
      422,
      'DELIVERY_PIN_INVALID',
      'Clave incorrecta. Intentos restantes: 1',
    );
    expectError(await deliver(p, { pin: '9999' }), 423, 'DELIVERY_PIN_LOCKED');
    expectError(await deliver(p, { pin: '0042' }), 423, 'DELIVERY_PIN_LOCKED');
    expect([(await view(p)).keyStatus, await count('delivery_pin_attempts', p)]).toEqual([
      { status: 'LOCKED', failedAttempts: 3 },
      3,
    ]);
    const rows = (
      await seed.query(
        `SELECT success, ip, actor_kind::text FROM delivery_pin_attempts WHERE shipment_id = $1`,
        [p.id],
      )
    ).rows;
    expect(rows.every((r) => !r.success && r.ip && r.actor_kind === 'MEMBERSHIP')).toBe(true);
    okBody(await rule());

    const q = await withPin();
    expectError(
      await deliver(q, { pin: '1111' }),
      422,
      'DELIVERY_PIN_INVALID',
      'Clave incorrecta. Intentos restantes: 4',
    );
    const done = okBody(await deliver(q, { pin: '0042' }));
    expect([done.status, done.keyStatus, done.deliveries[0].method]).toEqual([
      'DELIVERED',
      { status: 'CONSUMED', failedAttempts: 1 },
      'PIN',
    ]);
    expectError(await deliver(q, { pin: '0042' }), 409, 'CONFLICT', 'La encomienda ya se entregó');
    expect(await count('delivery_pin_attempts', q)).toBe(2);
    // Sin exigir documento, o si el destinatario es una empresa, recoge quien tiene la clave.
    okBody(await settings({ requireRecipientIdOnDelivery: false }));
    expect(
      okBody(await deliver(await withPin(), { pin: '0042', receiver: stranger })).deliveries[0].relationship,
    ).toBe('KEY_HOLDER');
    okBody(await settings());
    const company = await withPin({
      recipient: {
        docType: 'RUC',
        docNumber: '20100070970',
        givenNames: 'Bodega SAC',
        lastNames: null,
        phone: '965000111',
      },
    });
    expectError(await deliver(company, { receiver: stranger }), 422, 'DELIVERY_PIN_REQUIRED');
    expect(
      okBody(await deliver(company, { pin: '0042', receiver: stranger })).deliveries[0].relationship,
    ).toBe('KEY_HOLDER');
    // Sin clave y con RUC, solo alguien autorizado.
    const plain = await arrived({
      recipient: {
        docType: 'RUC',
        docNumber: '20100070970',
        givenNames: 'Bodega SAC',
        lastNames: null,
        phone: '965000111',
      },
    });
    expectError(await deliver(plain), 409, 'CONFLICT');
    okBody(await post(`shipments/${plain.id}/pickup-authorizations`, { sender: SENDER, person: stranger }));
    okBody(await deliver(plain, { receiver: stranger }));
  });

  it('20 intentos en paralelo cuentan todos hasta bloquear; 10 entregas correctas a la vez entregan una', async () => {
    const p = await withPin();
    const all = await Promise.all(Array.from({ length: 20 }, () => deliver(p, { pin: '1234' })));
    expect(all.filter((r) => r.status === 422)).toHaveLength(4);
    expect(all.filter((r) => r.status === 423)).toHaveLength(16);
    expect([(await view(p)).keyStatus, await count('delivery_pin_attempts', p)]).toEqual([
      { status: 'LOCKED', failedAttempts: 5 },
      5,
    ]);
    const q = await withPin();
    const ok = await Promise.all(Array.from({ length: 10 }, () => deliver(q, { pin: '0042' })));
    expect([ok.filter((r) => r.status === 200).length, ok.filter((r) => r.status === 409).length]).toEqual([
      1, 9,
    ]);
    expect([await count('delivery_confirmations', q), await count('delivery_pin_attempts', q)]).toEqual([
      1, 1,
    ]);
    const s = await arrived();
    const plain = await Promise.all(Array.from({ length: 10 }, () => deliver(s)));
    expect(plain.filter((r) => r.status === 200)).toHaveLength(1);
    // Cargada en un traslado, no se entrega hasta quitarla.
    const held = await arrived();
    const back = okBody(
      await post('transfers', {
        originWarehouseId: wh.iqt,
        destinationWarehouseId: wh.pcl,
        trip: null,
        carrier: 'Camión',
        observations: null,
      }),
    );
    okBody(await post(`transfers/${back.id}/packages`, { code: held.label }));
    expectError(
      await deliver(held),
      409,
      'CONFLICT',
      'Un bulto está en la carga de un traslado: quítalo antes de entregar',
    );
    okBody(await post(`transfers/${back.id}/cancel`, { reason: 'Prueba' }));
    okBody(await deliver(held));
    // Cargarla en un traslado y entregarla a la vez: una de las dos.
    const z = await arrived();
    const t = okBody(
      await post('transfers', {
        originWarehouseId: wh.iqt,
        destinationWarehouseId: wh.pcl,
        trip: null,
        carrier: 'Camión',
        observations: null,
      }),
    );
    const [l, d] = await Promise.all([post(`transfers/${t.id}/packages`, { code: z.label }), deliver(z)]);
    expect([l.status, d.status].sort()).toEqual([200, 409]);
    okBody(await post(`transfers/${t.id}/cancel`, { reason: 'Prueba' }));
  });

  it('freno por persona: demasiados errores en una hora, entre encomiendas distintas', async () => {
    okBody(await settings({ deliveryPinOperatorLimit: 5 }));
    const clerk = await member('mostrador@entr-a.pe', ['shipments.deliver']);
    const list = [];
    for (let i = 0; i < 6; i += 1) list.push(await withPin());
    const res = await Promise.all(list.map((p) => deliver(p, { pin: '1234' }, clerk)));
    expect(res.filter((r) => r.status === 422)).toHaveLength(5);
    expect(res.filter((r) => r.status === 429)).toHaveLength(1);
    const last = list[res.findIndex((r) => r.status === 429)] as Parcel;
    expectError(await deliver(last, { pin: '0042' }, clerk), 429, 'RATE_LIMITED');
    expect(await count('delivery_pin_attempts', last)).toBe(0);
    // Otra persona sí puede.
    okBody(await settings({ deliveryPinOperatorLimit: 50 }));
    okBody(await deliver(last, { pin: '0042' }, clerk));
  });

  it('reemplazo de la clave: solo el remitente; la anterior no vale y los intentos empiezan de cero', async () => {
    const p = await withPin();
    for (let i = 0; i < 5; i += 1) await deliver(p, { pin: '1234' });
    expect((await view(p)).keyStatus.status).toBe('LOCKED');
    expectError(
      await reset(p, { sender: RECIPIENT }),
      409,
      'CONFLICT',
      'El documento no es el del remitente',
    );
    expectError(await reset(p, { pin: '77' }), 400, 'VALIDATION_FAILED');
    expectError(
      await reset(p, { authorizationId: randomUUID() }),
      400,
      'VALIDATION_FAILED',
      'La empresa no exige la aprobación de otra persona',
    );
    const clerk = await member('caja@entr-a.pe', ['shipments.deliver', 'shipments.read']);
    expectError(await reset(p, {}, clerk), 403, 'FORBIDDEN', 'No tienes permiso para reemplazar la clave');
    const done = await reset(p);
    expect([okBody(done).keyStatus, done.text.includes('7777')]).toEqual([
      { status: 'ACTIVE', failedAttempts: 0 },
      false,
    ]);
    expectError(await deliver(p, { pin: '0042' }), 422, 'DELIVERY_PIN_INVALID');
    okBody(await deliver(p, { pin: '7777' }));
    expectError(await reset(p), 409, 'CONFLICT', 'La encomienda ya está cerrada');
    expectError(await reset(await arrived()), 409, 'CONFLICT', 'Esta encomienda no lleva clave');
    const log = (
      await seed.query(`SELECT reason, authorization_id FROM delivery_pin_resets WHERE shipment_id = $1`, [
        p.id,
      ])
    ).rows;
    expect(log).toEqual([{ reason: 'La olvidó', authorization_id: null }]);
  });

  it('cuatro ojos: lo aprueba otra persona en su sesión, vale 15 minutos y se usa una vez', async () => {
    okBody(await settings({ pinResetFourEyes: true }));
    const clerk = await member('pide@entr-a.pe', ['shipments.deliver', 'shipments.pin.reset']);
    const boss = await member('aprueba@entr-a.pe', ['shipments.pin.reset']);
    const p = await withPin();
    expectError(
      await reset(p, {}, clerk),
      409,
      'CONFLICT',
      'El reemplazo lo aprueba otra persona: pídelo antes',
    );
    const ask = async (x: Parcel) =>
      okBody(await post(`shipments/${x.id}/pin-reset-requests`, { reason: 'No la recuerda' }, clerk))
        .id as string;
    const id = await ask(p);
    expectError(
      await reset(p, { authorizationId: id }, clerk),
      409,
      'CONFLICT',
      'Falta la aprobación de otra persona, o ya venció',
    );
    expectError(
      await post(`shipment-authorizations/${id}/approve`, {}, clerk),
      403,
      'FORBIDDEN',
      'La aprueba otra persona, no quien la pidió',
    );
    const approved = okBody(await post(`shipment-authorizations/${id}/approve`, {}, boss));
    expect(Date.parse(approved.approvals[0].expiresAt) - Date.parse(approved.approvals[0].approvedAt)).toBe(
      15 * 60_000,
    );
    const other = await withPin();
    expectError(await reset(other, { authorizationId: id }, clerk), 404, 'NOT_FOUND');
    const both = await Promise.all([
      reset(p, { authorizationId: id }, clerk),
      reset(p, { authorizationId: id }, clerk),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expectError(
      await post(`shipment-authorizations/${id}/approve`, {}, boss),
      409,
      'CONFLICT',
      'Ese pedido ya se usó',
    );
    // Vencida, no vale (las aprobaciones no se tocan: se registra una ya vencida).
    const late = await ask(other);
    await seed.query(
      `INSERT INTO shipment_approvals (id, tenant_id, authorization_id, level, approver_membership_id, approver_user_id, approved_at, expires_at)
       VALUES (gen_random_uuid(), $1, $2, 1, gen_random_uuid(), gen_random_uuid(), now() - interval '20 minutes', now() - interval '5 minutes')`,
      [a.id, late],
    );
    expectError(
      await reset(other, { authorizationId: late }, clerk),
      409,
      'CONFLICT',
      'Falta la aprobación de otra persona, o ya venció',
    );
    okBody(await settings());
  });

  it('pago en destino: no se entrega sin cobrar; se cobra una vez, completo, en su mostrador', async () => {
    const p = await arrived({ paymentMode: 'DESTINATION', payments: [] }, 2);
    expectError(
      await deliver(p),
      409,
      'CONFLICT',
      'Falta cobrar S/ 2.00: no se entrega sin el pago en destino',
    );
    const body = { channelId: counter.iqt, payments: cash('2') };
    expectError(
      await keyed(`shipments/${p.id}/collect`, { ...body, payments: cash('1') }),
      400,
      'VALIDATION_FAILED',
    );
    const online = ((await get('sales-channels')).channels as { id: string; kind: string }[]).find(
      (c) => c.kind === 'ONLINE',
    )?.id;
    expectError(
      await keyed(`shipments/${p.id}/collect`, { ...body, channelId: online }),
      400,
      'VALIDATION_FAILED',
      'Se cobra en el mostrador de su sucursal de origen o de destino',
    );
    expectError(
      await post(`shipments/${p.id}/collect`, body),
      400,
      'VALIDATION_FAILED',
      'Falta la cabecera Idempotency-Key o no es válida',
    );
    const key = randomUUID();
    const all = await Promise.all(
      Array.from({ length: 5 }, () => keyed(`shipments/${p.id}/collect`, body, key)),
    );
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(all.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(4);
    expect(all[0]?.body.sale).toMatchObject({ total: '2.00', paidTotal: '2.00' });
    expectError(
      await keyed(`shipments/${p.id}/collect`, { ...body, payments: cash('3') }, key),
      422,
      'IDEMPOTENCY_KEY_REUSED',
    );
    expectError(
      await keyed(`shipments/${p.id}/collect`, body),
      409,
      'CONFLICT',
      'La encomienda ya está pagada',
    );
    expect(await count('sale_lines', p)).toBe(1);
    okBody(await deliver(p));
    // Dos cobros distintos a la vez: uno.
    const q = await arrived({ paymentMode: 'DESTINATION', payments: [] });
    const two = await Promise.all(
      [0, 1].map(() => keyed(`shipments/${q.id}/collect`, { channelId: counter.iqt, payments: cash('1') })),
    );
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('con un bulto perdido se entrega el resto; si aparece después, se entrega aparte, con documento', async () => {
    const p = await parcel({}, 2);
    const t = await move(p, [p.packages[0]?.label as string]);
    expectError(await deliver(p), 409, 'CONFLICT', 'La encomienda no está completa en Agencia IQT');
    okBody(await post(`transfers/${t.id}/packages/${p.packages[1]?.id}/lost`, { reason: 'Se perdió' }));
    const done = okBody(await deliver(p));
    expect([done.status, done.packages.map((x: { status: string }) => x.status)]).toEqual([
      'DELIVERED',
      ['DELIVERED', 'LOST'],
    ]);
    okBody(
      await post(`transfers/${t.id}/receive`, { code: p.packages[1]?.label, condition: 'OK', notes: null }),
    );
    expect((await view(p)).status).toBe('READY_FOR_PICKUP');
    const again = okBody(await deliver(p));
    expect([again.status, again.deliveries.length]).toEqual(['DELIVERED', 2]);
  });

  it('la base: la clave y los registros no se falsean, y una entrega está pagada, con su clave y su receptor', async () => {
    const p = await withPin();
    const q = await arrived();
    const fails = (sql: string, args: unknown[], pattern: RegExp) =>
      expect(inTenant(a, (c) => c.query(sql, args), true)).rejects.toThrow(pattern);
    await fails(
      `UPDATE shipment_delivery_secrets SET failed_attempts = 1 WHERE shipment_id = $1`,
      [p.id],
      /los de sus intentos/,
    );
    await fails(
      `UPDATE shipment_delivery_secrets SET failed_attempts = 3 WHERE shipment_id = $1`,
      [p.id],
      /Transición de clave/,
    );
    const attempt = `INSERT INTO delivery_pin_attempts (id, tenant_id, shipment_id, secret_id, actor_kind, actor_id, success, occurred_at)
      SELECT gen_random_uuid(), tenant_id, shipment_id, id, 'MEMBERSHIP', gen_random_uuid(), $2, now() FROM shipment_delivery_secrets WHERE shipment_id = $1`;
    await fails(attempt, [p.id, false], /los de sus intentos/);
    await deliver(p, { pin: '1234' });
    await fails(
      `UPDATE shipment_delivery_secrets SET failed_attempts = 0 WHERE shipment_id = $1`,
      [p.id],
      /Transición de clave/,
    );
    await fails(`UPDATE shipment_delivery_secrets SET pin_hash = 'x'`, [], /permission denied/);
    await expect(
      seed.query(
        `UPDATE shipment_delivery_secrets SET pin_hash = '$argon2id$v=19$z' WHERE shipment_id = $1`,
        [p.id],
      ),
    ).rejects.toThrow(/no cambia ni se borra/);
    for (let i = 0; i < 4; i += 1) await deliver(p, { pin: '1234' });
    for (const to of ['ACTIVE', 'CONSUMED'])
      await fails(
        `UPDATE shipment_delivery_secrets SET status = $2::delivery_secret_status WHERE shipment_id = $1`,
        [p.id, to],
        /Transición de clave/,
      );
    for (const t of [
      'delivery_pin_attempts',
      'delivery_pin_resets',
      'shipment_approvals',
      'delivery_confirmations',
    ]) {
      await fails(`DELETE FROM ${t}`, [], /permission denied/);
      await fails(`UPDATE ${t} SET id = id`, [], /permission denied/);
      await expect(seed.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [a.id])).rejects.toThrow(
        /solo se agrega/,
      );
    }
    await expect(
      seed.query(`UPDATE shipment_authorizations SET consumed_at = NULL WHERE tenant_id = $1`, [a.id]),
    ).rejects.toThrow(/solo se consume/);
    await fails(
      `UPDATE shipment_authorizations SET consumed_at = now() WHERE consumed_at IS NULL`,
      [],
      /aprobación vigente/,
    );
    await fails(
      `INSERT INTO shipment_approvals (id, tenant_id, authorization_id, level, approver_membership_id, approver_user_id, approved_at, expires_at)
       SELECT gen_random_uuid(), tenant_id, id, 1, gen_random_uuid(), requested_by_user_id, now(), now() + interval '10 minutes' FROM shipment_authorizations WHERE consumed_at IS NULL LIMIT 1`,
      [],
      /otra persona/,
    );
    await fails(
      `INSERT INTO shipment_approvals (id, tenant_id, authorization_id, level, approver_membership_id, approver_user_id, approved_at, expires_at)
       SELECT gen_random_uuid(), tenant_id, id, 1, gen_random_uuid(), gen_random_uuid(), now(), now() + interval '16 minutes' FROM shipment_authorizations WHERE consumed_at IS NULL LIMIT 1`,
      [],
      /shipment_approvals_window/,
    );
    await expect(
      seed.query(`UPDATE shipment_pickup_authorizations SET given_names = 'x' WHERE tenant_id = $1`, [a.id]),
    ).rejects.toThrow(/solo se revoca/);
    // Una entrega escrita a mano: con clave vigente, sin bultos, sin cobrar o de otra persona, no.
    const handed = (
      s: Parcel,
      over: { relationship?: string; method?: string; bidx?: string; packages?: boolean } = {},
    ) =>
      inTenant(
        a,
        async (c) => {
          const id = randomUUID();
          await c.query(
            `INSERT INTO delivery_confirmations (id, tenant_id, shipment_id, method, relationship, doc_type, doc_number_ciphertext, doc_number_bidx, given_names, last_names, key_version, branch_id, delivered_by_kind, delivered_by_id, delivered_at)
           SELECT $2, tenant_id, shipment_id, $3::delivery_method, $4::receiver_relationship, doc_type, doc_number_ciphertext, ${over.bidx ?? 'doc_number_bidx'}, 'A', 'B', key_version, $5, 'MEMBERSHIP', gen_random_uuid(), now()
             FROM shipment_parties WHERE shipment_id = $1 AND role = 'RECIPIENT'`,
            [s.id, id, over.method ?? 'STANDARD', over.relationship ?? 'RECIPIENT', branch.iqt],
          );
          if (over.packages !== false)
            await c.query(
              `UPDATE shipment_packages SET status = 'DELIVERED', current_warehouse_id = NULL, delivery_id = $2 WHERE shipment_id = $1`,
              [s.id, id],
            );
        },
        true,
      );
    await expect(handed(p)).rejects.toThrow(/clave verificada/);
    await expect(handed(q, { method: 'PIN' })).rejects.toThrow(/clave verificada/);
    await expect(handed(q, { packages: false })).rejects.toThrow(/bultos de su envío/);
    await expect(handed(q, { bidx: `decode(repeat('00', 32), 'hex')` })).rejects.toThrow(
      /destinatario o alguien autorizado/,
    );
    await expect(handed(q, { relationship: 'KEY_HOLDER' })).rejects.toThrow(
      /delivery_confirmations_relationship/,
    );
    const due = await arrived({ paymentMode: 'DESTINATION', payments: [] });
    await expect(handed(due)).rejects.toThrow(/sin cobrar/);
    await fails(
      `UPDATE shipment_packages SET status = 'DELIVERED', current_warehouse_id = NULL WHERE shipment_id = $1`,
      [q.id],
      /shipment_packages_delivered/,
    );
    await handed(q);
    await fails(
      `UPDATE shipment_packages SET status = 'LOST', delivery_id = NULL WHERE shipment_id = $1`,
      [q.id],
      /no cambia ni se borra/,
    );
    for (const t of [
      'delivery_pin_attempts',
      'delivery_confirmations',
      'shipment_pickup_authorizations',
      'shipment_authorizations',
      'shipment_approvals',
      'delivery_pin_resets',
    ]) {
      expect(
        (await inTenant(b, (c) => c.query(`SELECT 1 FROM ${t} WHERE tenant_id = $1`, [a.id]))).rows,
      ).toEqual([]);
    }
    for (const path of ['deliver', 'pin-reset', 'pickup-authorizations', 'pin-reset-requests']) {
      const body =
        path === 'deliver'
          ? { pin: null, receiver: person(), notes: null }
          : path === 'pin-reset'
            ? { sender: SENDER, pin: '1111', reason: 'Prueba', authorizationId: null }
            : path === 'pin-reset-requests'
              ? { reason: 'Prueba' }
              : { sender: SENDER, person: stranger };
      expectError(await post(`shipments/${p.id}/${path}`, body, undefined, b), 404, 'NOT_FOUND');
    }
  });

  it('permisos, ámbito y estados: con la empresa suspendida se cobra y se entrega', async () => {
    const none = await member('nada@entr-a.pe', ['shipments.read']);
    const pcl = await member('pcl@entr-a.pe', ['shipments.deliver'], [branch.pcl]);
    const p = await arrived({ paymentMode: 'DESTINATION', payments: [] });
    expectError(await deliver(p, {}, none), 403, 'FORBIDDEN');
    expectError(await reset(p, {}, none), 403, 'FORBIDDEN');
    expectError(await as(a, 'get', '/api/v1/delivery-settings', undefined, none), 403, 'FORBIDDEN');
    expectError(await post(`shipment-authorizations/${randomUUID()}/approve`, {}, pcl), 403, 'FORBIDDEN');
    expectError(await post(`shipment-authorizations/${randomUUID()}/approve`), 404, 'NOT_FOUND');
    expectError(
      await keyed(
        `shipments/${p.id}/collect`,
        { channelId: counter.iqt, payments: cash('1') },
        randomUUID(),
        pcl,
      ),
      403,
      'FORBIDDEN',
    );
    const to = (s: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: s, reason: 'Prueba 9.4' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expectError(await settings(), 403, 'TENANT_RESTRICTED');
      okBody(await keyed(`shipments/${p.id}/collect`, { channelId: counter.iqt, payments: cash('1') }));
      expectError(await deliver(p, {}, pcl), 403, 'FORBIDDEN', 'No trabajas en Agencia IQT');
      okBody(await deliver(p));
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
    const off = await asStaff('post', `/api/v1/platform/tenants/${b.id}/module-overrides`, {
      moduleCode: 'PARCELS',
      effect: 'REVOKE',
      reason: 'Prueba 9.4',
    });
    expect(off.status).toBe(201);
    expectError(await as(b, 'get', '/api/v1/delivery-settings'), 403, 'MODULE_NOT_ENABLED');
  });
});
