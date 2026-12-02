/**
 * Fase 9.4b · Excepciones de la entrega (shipments.md §1.5b y §1.6; F9-Q13, F9-Q14; P53 y P57). PostgreSQL, Redis y el
 * almacenamiento reales, con una empresa SOLO de encomiendas: entrega excepcional con uno o dos supervisores, evidencia,
 * devolución, anulación, no recogidas, reglas de la base, aislamiento, permisos, ámbito y estados.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { SENDER_DECLARATION } from '@yebo/contracts';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/common/http/configure-app';
import { parseEnv } from '../../src/config/env';
import { ObjectStorage } from '../../src/infrastructure/storage/object-storage';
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

describe('Fase 9.4b · excepciones de la entrega', () => {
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
      await seedPlatformSession(seed, { email: 'excepciones@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', {
      code: 'excepciones',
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
    a = await company('exc-a', v.body.id);
    b = await company('exc-b', v.body.id);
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

  it('preparación y ajustes, apagados por defecto', async () => {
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

  const ask = (p: Parcel, over: object = {}, userId?: string) =>
    post(
      `shipments/${p.id}/exceptional-requests`,
      {
        reasonCode: 'SENDER_UNREACHABLE',
        reason: 'El remitente no contesta hace tres días',
        receiver: person(),
        ...over,
      },
      userId,
    );
  const approve = (id: string, userId: string) => post(`exceptional-requests/${id}/approve`, {}, userId);
  const exceptional = (p: Parcel, authorizationId: string, over: object = {}, userId?: string) =>
    post(
      `shipments/${p.id}/deliver-exceptional`,
      { authorizationId, receiver: person(), notes: null, ...over },
      userId,
    );
  const giveBack = (p: Parcel, over: object = {}, userId?: string) =>
    post(
      `shipments/${p.id}/return`,
      { sender: SENDER, receiver: sender(), reason: 'La pidió el remitente', ...over },
      userId,
    );
  const sender = (over: object = {}) => ({ ...SENDER, givenNames: 'Rosa', lastNames: 'Pinedo', ...over });
  const cancel = (p: Parcel, userId?: string) =>
    post(`shipments/${p.id}/cancel`, { reason: 'Destino equivocado' }, userId);
  let image: Buffer;
  const photo = async (path: string, body: Buffer = image, type = 'image/png', userId = a.adminUserId) =>
    http()
      .post(`/api/v1/${path}`)
      .set('Host', a.host)
      .set('Cookie', await cookie(a, userId))
      .set('X-CSRF-Token', CSRF)
      .set('Content-Type', type)
      .send(body);
  const look = async (path: string, userId = a.adminUserId, c: Company = a) =>
    http()
      .get(`/api/v1/${path}`)
      .set('Host', c.host)
      .set('Cookie', await cookie(c, userId))
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (d: Buffer) => parts.push(d));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
  const person1 = { clerk: '', boss: '', boss2: '' };

  it('entrega excepcional: apagada por defecto; con motivo, documento del destinatario y un supervisor distinto', async () => {
    person1.clerk = await member('opera@exc-a.pe', [
      'shipments.deliver',
      'shipments.read',
      'shipments.deliver.exceptional.approve',
    ]);
    person1.boss = await member('jefa@exc-a.pe', [
      'shipments.deliver.exceptional.approve',
      'shipments.deliver',
    ]);
    person1.boss2 = await member('jefe@exc-a.pe', ['shipments.deliver.exceptional.approve']);
    const { clerk, boss } = person1;
    const p = await withPin();
    expectError(await ask(p, {}, clerk), 409, 'CONFLICT', 'La empresa no permite la entrega excepcional');
    okBody(await settings({ exceptionalDeliveryEnabled: true }));
    expectError(await ask(p, { reason: 'No contesta' }, clerk), 400, 'VALIDATION_FAILED');
    expectError(await ask(p, { reasonCode: 'X' }, clerk), 400, 'VALIDATION_FAILED');
    expectError(
      await ask(p, { receiver: stranger }, clerk),
      409,
      'CONFLICT',
      'El documento no es el del destinatario',
    );
    expectError(
      await ask(await arrived(), {}, clerk),
      409,
      'CONFLICT',
      'Esta encomienda no lleva clave: se entrega con el documento',
    );
    // Un autorizado por el remitente no basta: solo el destinatario.
    okBody(await post(`shipments/${p.id}/pickup-authorizations`, { sender: SENDER, person: stranger }));
    expectError(
      await ask(p, { receiver: stranger }, clerk),
      409,
      'CONFLICT',
      'El documento no es el del destinatario',
    );

    const req = okBody(await ask(p, {}, clerk));
    expect(req).toMatchObject({
      kind: 'EXCEPTIONAL_DELIVERY',
      shipmentId: p.id,
      shipmentLabel: p.label,
      reasonCode: 'SENDER_UNREACHABLE',
      requiredApprovals: 1,
      approvals: [],
      consumedAt: null,
    });
    expect((await get('shipment-authorizations')).authorizations[0].id).toBe(req.id);
    expectError(
      await exceptional(p, req.id, {}, clerk),
      409,
      'CONFLICT',
      'Falta la aprobación de un supervisor, o ya venció',
    );
    expectError(await approve(req.id, clerk), 403, 'FORBIDDEN', 'La aprueba otra persona, no quien la pidió');
    // El permiso de reemplazar la clave no aprueba esto, ni al revés.
    expectError(await post(`shipment-authorizations/${req.id}/approve`), 404, 'NOT_FOUND');
    const pinReset = okBody(
      await post(`shipments/${p.id}/pin-reset-requests`, { reason: 'No la recuerda' }, clerk),
    ).id;
    expectError(await approve(pinReset, boss), 404, 'NOT_FOUND');
    const done = okBody(await approve(req.id, boss));
    expect(Date.parse(done.approvals[0].expiresAt) - Date.parse(done.approvals[0].approvedAt)).toBe(
      15 * 60_000,
    );
    expectError(await approve(req.id, boss), 409, 'CONFLICT', 'Ya la aprobaste');
    expectError(await approve(req.id, person1.boss2), 409, 'CONFLICT', 'Ya tiene todas sus aprobaciones');
    expectError(await exceptional(p, req.id, {}, boss), 403, 'FORBIDDEN', 'Entrega quien hizo el pedido');
    expectError(
      await exceptional(p, req.id, { receiver: stranger }, clerk),
      409,
      'CONFLICT',
      'El documento no es el del destinatario',
    );
    expectError(await exceptional(p, pinReset, {}, clerk), 404, 'NOT_FOUND');
    const other = await withPin();
    expectError(await exceptional(other, req.id, {}, clerk), 404, 'NOT_FOUND');
    // Si la empresa la apaga, un pedido aprobado tampoco entrega.
    okBody(await settings());
    expectError(
      await exceptional(p, req.id, {}, clerk),
      409,
      'CONFLICT',
      'La empresa no permite la entrega excepcional',
    );
    okBody(await settings({ exceptionalDeliveryEnabled: true }));
    const both = await Promise.all([
      exceptional(p, req.id, {}, clerk),
      exceptional(p, req.id, { notes: 'Conforme' }, clerk),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const s = await view(p);
    expect([s.status, s.keyStatus.status, s.deliveries.length]).toEqual(['DELIVERED', 'VOIDED', 1]);
    expect(s.deliveries[0]).toMatchObject({
      method: 'EXCEPTIONAL',
      relationship: 'RECIPIENT',
      authorizationId: req.id,
    });
    expectError(await approve(req.id, person1.boss2), 409, 'CONFLICT', 'Ese pedido ya se usó');
    expect(await count('delivery_pin_attempts', p)).toBe(0);
    expectError(await ask(p, {}, clerk), 409, 'CONFLICT', 'La encomienda ya está cerrada');

    // Bloqueada por intentos, también; y vencida, hay que renovarla.
    for (let i = 0; i < 5; i += 1) await deliver(other, { pin: '1234' });
    const late = okBody(await ask(other, {}, clerk)).id as string;
    await seed.query(
      `INSERT INTO shipment_approvals (id, tenant_id, authorization_id, level, approver_membership_id, approver_user_id, approved_at, expires_at)
       SELECT gen_random_uuid(), m.tenant_id, $1, 1, m.id, m.user_id, now() - interval '20 minutes', now() - interval '5 minutes'
         FROM tenant_memberships m WHERE m.user_id = $2`,
      [late, boss],
    );
    expectError(
      await exceptional(other, late, {}, clerk),
      409,
      'CONFLICT',
      'Falta la aprobación de un supervisor, o ya venció',
    );
    okBody(await approve(late, boss));
    expect(okBody(await exceptional(other, late, {}, clerk)).status).toBe('DELIVERED');
    // No llegó, o falta cobrar: tampoco.
    okBody(await rule({ requireDeliveryPin: true }));
    const far = await parcel({ pin: '0042' });
    okBody(await rule());
    const farId = okBody(await ask(far, {}, clerk)).id as string;
    okBody(await approve(farId, boss));
    expectError(
      await exceptional(far, farId, {}, clerk),
      409,
      'CONFLICT',
      'La encomienda no está completa en Agencia IQT',
    );
    const due = await withPin({ paymentMode: 'DESTINATION', payments: [] });
    const dueId = okBody(await ask(due, {}, clerk)).id as string;
    okBody(await approve(dueId, boss));
    expectError(
      await exceptional(due, dueId, {}, clerk),
      409,
      'CONFLICT',
      'Falta cobrar S/ 1.00: no se entrega sin el pago en destino',
    );
  });

  it('valor declarado alto: dos supervisores distintos', async () => {
    const { clerk, boss, boss2 } = person1;
    okBody(
      await settings({ exceptionalDeliveryEnabled: true, exceptionalDeliverySecondApprovalThreshold: '500' }),
    );
    expect((await get('delivery-settings')).exceptionalDeliverySecondApprovalThreshold).toBe('500.00');
    const low = await withPin({ declaredValue: '499.99' });
    expect(okBody(await ask(low, {}, clerk)).requiredApprovals).toBe(1);
    const none = await withPin();
    expect(okBody(await ask(none, {}, clerk)).requiredApprovals).toBe(1);
    const p = await withPin({ declaredValue: '500' });
    const { id, requiredApprovals } = okBody(await ask(p, {}, clerk));
    expect(requiredApprovals).toBe(2);
    okBody(await approve(id, boss));
    expectError(await approve(id, boss), 409, 'CONFLICT', 'Ya la aprobaste');
    expectError(
      await exceptional(p, id, {}, clerk),
      409,
      'CONFLICT',
      'Faltan aprobaciones de dos supervisores, o ya vencieron',
    );
    const two = okBody(await approve(id, boss2));
    expect(two.approvals.map((x: { level: number }) => x.level)).toEqual([1, 2]);
    expectError(await approve(id, a.adminUserId), 409, 'CONFLICT', 'Ya tiene todas sus aprobaciones');
    okBody(await exceptional(p, id, {}, clerk));
    // Vencidas las dos, cada quien renueva la suya, en cualquier orden.
    const old = await withPin({ declaredValue: '700' });
    const oldId = okBody(await ask(old, {}, clerk)).id as string;
    for (const [level, user] of [
      [1, boss],
      [2, boss2],
    ] as const)
      await seed.query(
        `INSERT INTO shipment_approvals (id, tenant_id, authorization_id, level, approver_membership_id, approver_user_id, approved_at, expires_at)
         SELECT gen_random_uuid(), m.tenant_id, $1, $3, m.id, m.user_id, now() - interval '20 minutes', now() - interval '5 minutes'
           FROM tenant_memberships m WHERE m.user_id = $2`,
        [oldId, user, level],
      );
    okBody(await approve(oldId, boss2));
    expectError(
      await exceptional(old, oldId, {}, clerk),
      409,
      'CONFLICT',
      'Faltan aprobaciones de dos supervisores, o ya vencieron',
    );
    okBody(await approve(oldId, boss));
    // Con ámbito, solo se pide y se entrega en su sucursal.
    const far = await member('lejos@exc-a.pe', ['shipments.deliver'], [branch.pcl]);
    expectError(await ask(old, {}, far), 403, 'FORBIDDEN', 'No trabajas en Agencia IQT');
    const scope = `(SELECT id FROM tenant_memberships WHERE user_id = '${clerk}')`;
    await seed.query(
      `INSERT INTO membership_branch_scopes (tenant_id, membership_id, branch_id) VALUES ($1, ${scope}, $2)`,
      [a.id, branch.pcl],
    );
    expectError(await exceptional(old, oldId, {}, clerk), 403, 'FORBIDDEN', 'No trabajas en Agencia IQT');
    await seed.query(`DELETE FROM membership_branch_scopes WHERE membership_id = ${scope}`);
    // Cargada en un traslado, tampoco.
    const load = okBody(
      await post('transfers', {
        originWarehouseId: wh.iqt,
        destinationWarehouseId: wh.pcl,
        trip: null,
        carrier: 'Camión',
        observations: null,
      }),
    );
    okBody(await post(`transfers/${load.id}/packages`, { code: old.label }));
    expectError(
      await exceptional(old, oldId, {}, clerk),
      409,
      'CONFLICT',
      'Un bulto está en un traslado: quítalo antes',
    );
    okBody(await post(`transfers/${load.id}/cancel`, { reason: 'Prueba' }));
    okBody(await exceptional(old, oldId, {}, clerk));
    expect(
      (await get('shipment-authorizations')).authorizations.map((x: { id: string }) => x.id),
    ).not.toContain(oldId);
    // Dos aprobaciones de la misma persona a la vez: una.
    const q = await withPin({ declaredValue: '900' });
    const qid = okBody(await ask(q, {}, clerk)).id as string;
    const twice = await Promise.all([approve(qid, boss), approve(qid, boss)]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);

    // El reporte dice quién la pidió y quiénes la aprobaron.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const report = async (q: string) => (await get(`exceptional-deliveries?${q}`)).deliveries;
    const rows = await report(`from=${today}&to=${today}`);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toMatchObject({
      shipmentId: p.id,
      shipmentLabel: p.label,
      branchName: 'Agencia IQT',
      declaredValue: '500.00',
      operatorName: 'Persona',
      approvers: [
        { level: 1, name: 'Persona' },
        { level: 2, name: 'Persona' },
      ],
    });
    expect(rows[0].approvers).toHaveLength(2);
    expect(rows[2].approvers).toHaveLength(1); // La vencida no cuenta: solo la renovada.
    expect(await report(`from=${today}&to=${today}&branchId=${branch.pcl}`)).toEqual([]);
    expect(await report('from=2026-01-01&to=2026-01-02')).toEqual([]);
    for (const bad of [`from=${today}&to=2020-01-01`, 'from=2026-01-01&to=2026-12-31', 'from=x&to=y'])
      expectError(await as(a, 'get', `/api/v1/exceptional-deliveries?${bad}`), 400, 'VALIDATION_FAILED');
    okBody(await settings());
  });

  it('9.6d: pedidos por aprobar con lo que necesita quien decide, el mostrador de entrega y quién entregó', async () => {
    const { clerk, boss2 } = person1;
    okBody(
      await settings({ exceptionalDeliveryEnabled: true, exceptionalDeliverySecondApprovalThreshold: '500' }),
    );
    const p = await withPin({ declaredValue: '800' });
    const id = okBody(await ask(p, {}, clerk)).id as string;
    const reset = await withPin();
    const resetId = okBody(
      await post(`shipments/${reset.id}/pin-reset-requests`, { reason: 'No la recuerda' }, clerk),
    ).id as string;
    const list = async (userId: string) =>
      okBody(await as(a, 'get', '/api/v1/shipment-authorizations', undefined, userId)).authorizations as {
        id: string;
      }[];
    const mineView = (await list(clerk)).find((x) => x.id === id);
    expect(mineView).toMatchObject({
      kind: 'EXCEPTIONAL_DELIVERY',
      requiredApprovals: 2,
      requestedBy: 'Persona',
      mine: true,
      approvedByMe: false,
      branchName: 'Agencia IQT',
      declaredValue: '800.00',
      recipient: { name: 'Luis Vela', docType: 'DNI', docNumberMasked: '****2222' },
      evidence: [],
    });
    const plainImage = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#777777' } })
      .png()
      .toBuffer();
    okBody(await photo(`exceptional-requests/${id}/evidence?kind=DOCUMENT`, plainImage, 'image/png', clerk));
    expect((await list(a.adminUserId)).find((x) => x.id === id)).toMatchObject({
      evidence: [{ id: expect.any(String), kind: 'DOCUMENT' }],
    });
    expect((await list(clerk)).find((x) => x.id === resetId)).toMatchObject({
      kind: 'PIN_RESET',
      mine: true,
      declaredValue: null,
      recipient: null,
    });
    okBody(await approve(id, a.adminUserId));
    expect((await list(a.adminUserId)).find((x) => x.id === id)).toMatchObject({
      mine: false,
      approvedByMe: true,
      approvals: [expect.objectContaining({ level: 1 })],
    });
    expect((await list(clerk)).find((x) => x.id === id)).toMatchObject({ mine: true, approvedByMe: false });
    // Ningún documento ni teléfono completo en la respuesta.
    expect(JSON.stringify(await list(clerk))).not.toMatch(/11112222|965000111|45678912/);

    // Quién entregó, en la ficha.
    okBody(await approve(id, boss2));
    const done = okBody(await exceptional(p, id, {}, clerk));
    expect(done.deliveries[0]).toMatchObject({ method: 'EXCEPTIONAL', deliveredBy: 'Persona' });
    const plain = await arrived();
    expect(okBody(await deliver(plain)).deliveries[0].deliveredBy).toBe('Gerencia General');

    // El mostrador de entrega: las reglas sin leer los ajustes, los mostradores donde cobra y sus sucursales.
    const desk = okBody(await as(a, 'get', '/api/v1/delivery-desk'));
    expect(desk).toEqual({
      rules: {
        requireRecipientIdOnDelivery: true,
        pinResetFourEyes: false,
        exceptionalDeliveryEnabled: true,
        exceptionalDeliverySecondApprovalThreshold: '500.00',
        exceptionalDeliveryRequiredEvidence: [],
        deliveryPinMaxAttempts: 5,
      },
      channels: expect.arrayContaining([
        expect.objectContaining({ id: counter.pcl, branchId: branch.pcl }),
        expect.objectContaining({ id: counter.iqt, branchId: branch.iqt }),
      ]),
      branches: [
        expect.objectContaining({ id: branch.iqt, name: 'Agencia IQT' }),
        expect.objectContaining({ id: branch.pcl, name: 'Agencia PCL' }),
      ],
    });
    // Solo las sucursales donde se recoge, y el máximo de intentos que fijó la empresa.
    await seed.query('UPDATE branches SET is_pickup_point = false WHERE id = $1', [branch.pcl]);
    await seed.query('UPDATE tenant_settings SET delivery_pin_max_attempts = 7 WHERE tenant_id = $1', [a.id]);
    const narrow = okBody(await as(a, 'get', '/api/v1/delivery-desk'));
    expect([narrow.branches.map((x: { id: string }) => x.id), narrow.rules.deliveryPinMaxAttempts]).toEqual([
      [branch.iqt],
      7,
    ]);
    await seed.query('UPDATE branches SET is_pickup_point = true WHERE id = $1', [branch.pcl]);
    await seed.query('UPDATE tenant_settings SET delivery_pin_max_attempts = 5 WHERE tenant_id = $1', [a.id]);
    const there = await member('mostrador@exc-a.pe', ['shipments.deliver'], [branch.iqt]);
    const scoped = okBody(await as(a, 'get', '/api/v1/delivery-desk', undefined, there));
    expect([
      scoped.branches.map((x: { id: string }) => x.id),
      scoped.channels.map((x: { id: string }) => x.id),
    ]).toEqual([[branch.iqt], [counter.iqt]]);
    expectError(await as(a, 'get', '/api/v1/delivery-settings', undefined, there), 403, 'FORBIDDEN');
    const reader = await member('solo-lee@exc-a.pe', ['shipments.read']);
    expectError(await as(a, 'get', '/api/v1/delivery-desk', undefined, reader), 403, 'FORBIDDEN');
    okBody(await settings());
  });

  it('evidencia: fotos privadas sin metadatos; la exigida, antes de entregar; el documento se ve con permiso y queda registrado', async () => {
    const { clerk, boss } = person1;
    image = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#888888' } })
      .withExif({ IFD0: { Make: 'SECRETO' } })
      .png()
      .toBuffer();
    okBody(
      await settings({
        exceptionalDeliveryEnabled: true,
        exceptionalDeliveryRequiredEvidence: ['DOCUMENT', 'SIGNATURE'],
      }),
    );
    const p = await withPin();
    const id = okBody(await ask(p, {}, clerk)).id as string;
    okBody(await approve(id, boss));
    expectError(await exceptional(p, id, {}, clerk), 409, 'CONFLICT', 'Falta la evidencia: documento, firma');
    const path = `exceptional-requests/${id}/evidence`;
    expectError(await photo(`${path}?kind=X`), 400, 'VALIDATION_FAILED');
    expectError(await photo(path), 400, 'VALIDATION_FAILED');
    expectError(
      await photo(`${path}?kind=PHOTO`, Buffer.from('no es una foto')),
      400,
      'VALIDATION_FAILED',
      'La foto debe ser un JPEG, PNG o WebP válido',
    );
    expectError(await post(`${path}?kind=PHOTO`), 400, 'VALIDATION_FAILED');
    expectError(await photo(`exceptional-requests/${randomUUID()}/evidence?kind=PHOTO`), 404, 'NOT_FOUND');
    const own = okBody(await photo(`${path}?kind=DOCUMENT`, image, 'image/png', clerk));
    expect(own.evidence).toEqual([
      expect.objectContaining({ kind: 'DOCUMENT', target: 'AUTHORIZATION', targetId: id }),
    ]);
    expectError(await exceptional(p, id, {}, clerk), 409, 'CONFLICT', 'Falta la evidencia: firma');
    const all = await Promise.all(Array.from({ length: 8 }, () => photo(`${path}?kind=SIGNATURE`)));
    expect([all.filter((r) => r.status === 201).length, all.filter((r) => r.status === 409).length]).toEqual([
      4, 4,
    ]);
    const done = okBody(await exceptional(p, id, {}, clerk));
    expectError(await photo(`${path}?kind=PHOTO`), 409, 'CONFLICT', 'Ese pedido ya se usó');
    // Guardado: privado, JPEG, sin metadatos.
    const files = (
      await seed.query(
        `SELECT f.kind::text, f.visibility::text, f.mime, f.storage_key, count(*) OVER () n FROM shipment_evidence e
           JOIN file_assets f ON f.id = e.file_asset_id WHERE e.shipment_id = $1`,
        [p.id],
      )
    ).rows;
    expect(files[0]).toMatchObject({
      kind: 'SHIPMENT_EVIDENCE',
      visibility: 'PRIVATE',
      mime: 'image/jpeg',
      n: '5',
    });
    const stored = await app.get(ObjectStorage).get(files[0].storage_key);
    expect(stored?.body.includes(Buffer.from('SECRETO'))).toBe(false);

    // Ver: la foto con shipments.read; el documento, con customers.pii.read, un motivo y su registro.
    const doc = `shipments/${p.id}/evidence/${done.evidence[0].id}`;
    const reader = await member('lee@exc-a.pe', ['shipments.read']);
    expect((await look(`${doc}?purpose=CUSTOMER_SERVICE`, reader)).status).toBe(403);
    expect((await look(doc)).status).toBe(400);
    expect((await look(`${doc}?purpose=X`)).status).toBe(400);
    const logs = async () =>
      (
        await seed.query(
          `SELECT l.field::text, l.purpose::text, r.role::text FROM personal_data_access_logs l JOIN shipment_parties r ON r.id = l.shipment_party_id
            WHERE r.shipment_id = $1`,
          [p.id],
        )
      ).rows;
    expect(await logs()).toEqual([]);
    const seen = await look(`${doc}?purpose=CUSTOMER_SERVICE`);
    expect([seen.status, seen.headers['content-type'], seen.headers['cache-control']]).toEqual([
      200,
      'image/jpeg',
      'private, no-store',
    ]);
    expect((seen.body as Buffer).subarray(0, 2).toString('hex')).toBe('ffd8');
    expect(await logs()).toEqual([{ field: 'EVIDENCE', purpose: 'CUSTOMER_SERVICE', role: 'RECIPIENT' }]);
    const other = await arrived();
    expect((await look(`shipments/${other.id}/evidence/${done.evidence[0].id}?purpose=SALE`)).status).toBe(
      404,
    );
    expect((await look(`${doc}?purpose=SALE`, b.adminUserId, b)).status).toBe(404);

    // De una entrega normal y de una incidencia (F9-Q13).
    const given = okBody(await deliver(other)).deliveries[0].id as string;
    const ev = okBody(await photo(`deliveries/${given}/evidence?kind=PHOTO`)).evidence[0];
    expect([ev.target, ev.targetId]).toEqual(['DELIVERY', given]);
    expect((await look(`shipments/${other.id}/evidence/${ev.id}`, reader)).status).toBe(200);
    expectError(
      await photo(`deliveries/${given}/evidence?kind=PHOTO`, image, 'image/png', reader),
      403,
      'FORBIDDEN',
    );
    const pcl = await member('pcl-ev@exc-a.pe', ['shipments.deliver', 'transfers.receive'], [branch.pcl]);
    expectError(
      await photo(`deliveries/${given}/evidence?kind=PHOTO`, image, 'image/png', pcl),
      403,
      'FORBIDDEN',
      'No trabajas en Agencia IQT',
    );
    // El pedido de reemplazo no lleva evidencia; la de una devolución se registra como dato del remitente.
    const key = await withPin();
    const pinReset = okBody(
      await post(`shipments/${key.id}/pin-reset-requests`, { reason: 'No la recuerda' }),
    ).id;
    expectError(await photo(`exceptional-requests/${pinReset}/evidence?kind=PHOTO`), 404, 'NOT_FOUND');
    const returned = okBody(await giveBack(key)).deliveries[0].id as string;
    const signed = okBody(await photo(`deliveries/${returned}/evidence?kind=SIGNATURE`)).evidence[0]
      .id as string;
    expect((await look(`shipments/${key.id}/evidence/${signed}?purpose=DATA_REQUEST`)).status).toBe(200);
    expect(
      (
        await seed.query(
          `SELECT r.role::text FROM personal_data_access_logs l JOIN shipment_parties r ON r.id = l.shipment_party_id WHERE r.shipment_id = $1`,
          [key.id],
        )
      ).rows,
    ).toEqual([{ role: 'SENDER' }]);
    const hurt = await parcel({}, 2);
    await move(hurt, [hurt.packages[0]?.label as string]);
    const incident = (await view(hurt)).incidents[0].id as string;
    expectError(
      await photo(`shipment-incidents/${incident}/evidence?kind=DOCUMENT`),
      400,
      'VALIDATION_FAILED',
      'Una incidencia lleva fotos',
    );
    expectError(
      await photo(`shipment-incidents/${incident}/evidence`, image, 'image/png', reader),
      403,
      'FORBIDDEN',
    );
    expect(okBody(await photo(`shipment-incidents/${incident}/evidence`)).evidence[0]).toMatchObject({
      kind: 'PHOTO',
      target: 'INCIDENT',
      targetId: incident,
    });
    expectError(
      await photo(`shipment-incidents/${incident}/evidence`, image, 'image/png', pcl),
      403,
      'FORBIDDEN',
    );
    okBody(await settings());
  });

  it('devolución: al remitente en persona, con todos los bultos juntos; la clave queda sin efecto y ya no se cobra ni se entrega', async () => {
    const p = await withPin({ paymentMode: 'DESTINATION', payments: [] }, 2);
    expectError(
      await giveBack(p, { sender: RECIPIENT }),
      409,
      'CONFLICT',
      'El documento no es el del remitente',
    );
    expectError(
      await giveBack(p, { receiver: person() }),
      409,
      'CONFLICT',
      'Se devuelve al remitente en persona',
    );
    expectError(
      await giveBack(p, { receiver: sender({ docType: 'CE' }) }),
      409,
      'CONFLICT',
      'Se devuelve al remitente en persona',
    );
    expectError(await giveBack(p, { reason: '' }), 400, 'VALIDATION_FAILED');
    expectError(await giveBack(p, {}, person1.clerk), 403, 'FORBIDDEN');
    const pcl = await member('pcl@exc-a.pe', ['shipments.return'], [branch.pcl]);
    expectError(await giveBack(p, {}, pcl), 403, 'FORBIDDEN', 'No trabajas en Almacén Agencia IQT');
    const both = await Promise.all([giveBack(p), giveBack(p)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const s = await view(p);
    expect([s.status, s.keyStatus.status, s.paid]).toEqual(['RETURNED', 'VOIDED', false]);
    expect(s.packages.map((x: { status: string; warehouse: null }) => [x.status, x.warehouse])).toEqual([
      ['RETURNED', null],
      ['RETURNED', null],
    ]);
    expect(s.deliveries).toEqual([
      expect.objectContaining({
        method: 'RETURN',
        relationship: 'SENDER',
        notes: 'La pidió el remitente',
        branchName: 'Agencia IQT',
        packages: 2,
      }),
    ]);
    expectError(await giveBack(p), 409, 'CONFLICT', 'La encomienda ya se devolvió');
    expectError(await deliver(p, { pin: '0042' }), 409, 'CONFLICT', 'La encomienda ya se devolvió');
    expectError(
      await keyed(`shipments/${p.id}/collect`, { channelId: counter.iqt, payments: cash('2') }),
      409,
      'CONFLICT',
      'La encomienda ya está cerrada',
    );
    // En su sucursal de origen (sin salir, o de vuelta), también; en camino o repartida, no.
    expect(okBody(await giveBack(await parcel())).deliveries[0].branchName).toBe('Agencia PCL');
    const gone = await parcel({}, 2);
    await move(gone, [gone.packages[0]?.label as string]);
    expectError(
      await giveBack(gone),
      409,
      'CONFLICT',
      'Para devolverla, todos sus bultos están en una misma sucursal',
    );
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
    expectError(await giveBack(held), 409, 'CONFLICT', 'Un bulto está en un traslado: quítalo antes');
    for (const step of ['ready', 'dispatch']) okBody(await post(`transfers/${back.id}/${step}`));
    expectError(
      await giveBack(held),
      409,
      'CONFLICT',
      'Para devolverla, todos sus bultos están en una misma sucursal',
    );
    okBody(await post(`transfers/${back.id}/receive`, { code: held.label, condition: 'OK', notes: null }));
    okBody(await post(`transfers/${back.id}/close`));
    expect(okBody(await giveBack(held)).deliveries[0].branchName).toBe('Agencia PCL');
    // Remitente empresa: quien la representa.
    const company = await arrived({
      sender: {
        docType: 'RUC',
        docNumber: '20100070970',
        givenNames: 'Bodega SAC',
        lastNames: null,
        phone: '965000111',
      },
    });
    expectError(await giveBack(company), 409, 'CONFLICT', 'El documento no es el del remitente');
    expect(
      okBody(
        await giveBack(company, { sender: { docType: 'RUC', docNumber: '20100070970' }, receiver: stranger }),
      ).deliveries[0].relationship,
    ).toBe('SENDER_AGENT');
    // Entregar y devolver a la vez: una de las dos.
    const race = await arrived();
    const r = await Promise.all([deliver(race), giveBack(race)]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    // Lo perdido no lo impide.
    const lost = await parcel({}, 2);
    const t = await move(lost, [lost.packages[0]?.label as string]);
    okBody(await post(`transfers/${t.id}/packages/${lost.packages[1]?.id}/lost`, { reason: 'Se perdió' }));
    expect(okBody(await giveBack(lost)).status).toBe('RETURNED');
    // Entregada en parte, y devuelto el bulto que apareció después: queda entregada.
    const half = await parcel({}, 2);
    const th = await move(half, [half.packages[0]?.label as string]);
    okBody(await post(`transfers/${th.id}/packages/${half.packages[1]?.id}/lost`, { reason: 'Se perdió' }));
    okBody(await deliver(half));
    okBody(
      await post(`transfers/${th.id}/receive`, {
        code: half.packages[1]?.label,
        condition: 'OK',
        notes: null,
      }),
    );
    const mixed = okBody(await giveBack(half));
    expect([mixed.status, mixed.packages.map((x: { status: string }) => x.status)]).toEqual([
      'DELIVERED',
      ['DELIVERED', 'RETURNED'],
    ]);
  });

  it('anulación: solo si no salió de su sucursal; se anula su venta y su clave', async () => {
    okBody(await rule({ requireDeliveryPin: true }));
    const p = await parcel({ pin: '0042' }, 2);
    okBody(await rule());
    const none = await member('nada@exc-a.pe', ['shipments.deliver']);
    const iqt = await member('iqt@exc-a.pe', ['shipments.cancel'], [branch.iqt]);
    expectError(await cancel(p, none), 403, 'FORBIDDEN');
    expectError(await cancel(p, iqt), 403, 'FORBIDDEN', 'No trabajas en Agencia PCL');
    expectError(await post(`shipments/${p.id}/cancel`, { reason: 'x' }), 400, 'VALIDATION_FAILED');
    const sale = (await view(p)).sale.code as string;
    // Cargada en un traslado, primero se quita; quitada, se puede.
    const t = okBody(
      await post('transfers', {
        originWarehouseId: wh.pcl,
        destinationWarehouseId: wh.iqt,
        trip: null,
        carrier: 'Camión',
        observations: null,
      }),
    );
    okBody(await post(`transfers/${t.id}/packages`, { code: p.label }));
    expectError(await cancel(p), 409, 'CONFLICT', 'Un bulto está en un traslado: quítalo antes');
    okBody(await post(`transfers/${t.id}/cancel`, { reason: 'Prueba' }));
    const both = await Promise.all([cancel(p), cancel(p)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const s = await view(p);
    expect([s.status, s.keyStatus.status, s.paid, s.sale]).toEqual(['CANCELLED', 'VOIDED', false, null]);
    expect(s.cancellation).toMatchObject({ reason: 'Destino equivocado', saleCode: sale });
    expect(
      (await seed.query(`SELECT status::text FROM sales WHERE code = $1 AND tenant_id = $2`, [sale, a.id]))
        .rows,
    ).toEqual([{ status: 'CANCELLED' }]);
    for (const res of [await cancel(p), await giveBack(p), await deliver(p, { pin: '0042' })])
      expectError(res, 409, 'CONFLICT', 'La recepción de la encomienda está anulada');
    expect(
      (await get(`warehouses/${wh.pcl}/packages`)).packages.map((x: { shipmentId: string }) => x.shipmentId),
    ).not.toContain(p.id);
    // Sin cobrar (pago en destino), también; y después no se cobra.
    const due = await parcel({ paymentMode: 'DESTINATION', payments: [] });
    expect(okBody(await cancel(due)).cancellation.saleCode).toBeNull();
    expectError(
      await keyed(`shipments/${due.id}/collect`, { channelId: counter.pcl, payments: cash('1') }),
      409,
      'CONFLICT',
      'La encomienda ya está cerrada',
    );
    const moved = await arrived();
    expectError(
      await cancel(moved),
      409,
      'CONFLICT',
      'Ya salió de su sucursal: se devuelve al remitente, no se anula',
    );
    // Cargarla y anularla a la vez: una de las dos.
    const race = await parcel();
    const t2 = okBody(
      await post('transfers', {
        originWarehouseId: wh.pcl,
        destinationWarehouseId: wh.iqt,
        trip: null,
        carrier: 'Camión',
        observations: null,
      }),
    );
    const r = await Promise.all([post(`transfers/${t2.id}/packages`, { code: race.label }), cancel(race)]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    okBody(await post(`transfers/${t2.id}/cancel`, { reason: 'Prueba' }));
  });

  it('no recogidas: las que esperan desde hace los días que fijó la empresa', async () => {
    const list = async (q = '') => get(`uncollected-shipments${q}`);
    const p = await arrived();
    expect(await list()).toEqual({ days: null, shipments: [] });
    for (const n of [0, 366]) expectError(await settings({ uncollectedDays: n }), 400, 'VALIDATION_FAILED');
    okBody(await settings({ uncollectedDays: 3 }));
    expect((await list()).shipments).toEqual([]);
    const waited = async (x: Parcel, days: number) => {
      // El traslado ya cerrado no cambia: se mueve la fecha con sus triggers apagados, solo en la prueba.
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
        await client.query(`ALTER TABLE shipment_transfer_items DISABLE TRIGGER USER`);
        await client.query(
          `UPDATE shipment_transfer_items SET received_at = now() - make_interval(days => $2) WHERE package_id IN (SELECT id FROM shipment_packages WHERE shipment_id = $1)`,
          [x.id, days],
        );
        await client.query(`ALTER TABLE shipment_transfer_items ENABLE TRIGGER USER`);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    };
    await waited(p, 4);
    const out = await arrived();
    await waited(out, 9);
    okBody(await deliver(out));
    const res = await list();
    expect([res.days, res.shipments]).toEqual([
      3,
      [
        expect.objectContaining({
          shipmentId: p.id,
          label: p.label,
          branchName: 'Agencia IQT',
          daysWaiting: 4,
        }),
      ],
    ]);
    expect((await list(`?branchId=${branch.pcl}`)).shipments).toEqual([]);
    expect((await list(`?branchId=${branch.iqt}`)).shipments).toHaveLength(1);
    okBody(await settings({ uncollectedDays: 5 }));
    expect((await list()).shipments).toEqual([]);
    okBody(await settings());
  });

  it('la base: nada de esto se falsea desde fuera de la API', async () => {
    const fails = (sql: string, args: unknown[], pattern: RegExp, c: Company = a) =>
      expect(inTenant(c, (x) => x.query(sql, args), true)).rejects.toThrow(pattern);
    const { clerk, boss } = person1;
    okBody(
      await settings({ exceptionalDeliveryEnabled: true, exceptionalDeliverySecondApprovalThreshold: '500' }),
    );
    const p = await withPin({ declaredValue: '800' });
    const plain = await arrived();
    const unpaid = await withPin({ paymentMode: 'DESTINATION', payments: [] });
    const request = (
      n: number,
      kind = 'EXCEPTIONAL_DELIVERY',
      code = `'OTHER'`,
      reason = 'Motivo de veinte letras',
    ) =>
      `INSERT INTO shipment_authorizations (id, tenant_id, shipment_id, kind, reason_code, reason, required_approvals, requested_by_membership_id, requested_by_user_id, requested_at)
       SELECT gen_random_uuid(), tenant_id, id, '${kind}', ${code}, '${reason}', ${n}, gen_random_uuid(), gen_random_uuid(), now() FROM shipments WHERE id = $1`;
    await fails(request(1), [p.id], /esas aprobaciones/);
    await fails(request(2), [plain.id], /esas aprobaciones/);
    await fails(request(2, 'EXCEPTIONAL_DELIVERY', 'NULL'), [p.id], /shipment_authorizations_exceptional/);
    await fails(
      request(2, 'EXCEPTIONAL_DELIVERY', `'OTHER'`, 'corto'),
      [p.id],
      /shipment_authorizations_exceptional/,
    );
    await fails(request(1, 'PIN_RESET'), [p.id], /shipment_authorizations_exceptional/);
    await fails(request(2, 'PIN_RESET', 'NULL'), [p.id], /shipment_authorizations_exceptional/);
    const id = okBody(await ask(p, {}, clerk)).id as string;
    okBody(await approve(id, boss));
    const grant = (level: number, user: string) =>
      `INSERT INTO shipment_approvals (id, tenant_id, authorization_id, level, approver_membership_id, approver_user_id, approved_at, expires_at)
       SELECT gen_random_uuid(), m.tenant_id, '${id}', ${level}, m.id, m.user_id, now(), now() + interval '10 minutes' FROM tenant_memberships m WHERE m.user_id = '${user}'`;
    await fails(grant(2, boss), [], /otra persona/);
    await fails(grant(2, clerk), [], /otra persona/);
    await fails(
      `UPDATE shipment_authorizations SET consumed_at = now() WHERE id = $1`,
      [id],
      /aprobación vigente/,
    );
    await fails(
      `UPDATE shipment_delivery_secrets SET status = 'VOIDED' WHERE shipment_id = $1`,
      [p.id],
      /queda sin efecto solo/,
    );
    await fails(
      `INSERT INTO shipment_approvals (id, tenant_id, authorization_id, level, approver_membership_id, approver_user_id, approved_at, expires_at)
       SELECT gen_random_uuid(), tenant_id, id, 1, gen_random_uuid(), requested_by_user_id, now(), now() + interval '10 minutes' FROM shipment_authorizations WHERE id = $1`,
      [id],
      /otra persona/,
    );
    // Uno de un solo supervisor: ni un segundo nivel, ni consumirlo con la aprobación vencida.
    const single = okBody(await ask(unpaid, {}, clerk)).id as string;
    await fails(grant(2, boss).replace(id, single), [], /otra persona/);
    await seed.query(
      `INSERT INTO shipment_approvals (id, tenant_id, authorization_id, level, approver_membership_id, approver_user_id, approved_at, expires_at)
       VALUES (gen_random_uuid(), $1, $2, 1, gen_random_uuid(), gen_random_uuid(), now() - interval '20 minutes', now() - interval '5 minutes')`,
      [a.id, single],
    );
    await fails(
      `UPDATE shipment_authorizations SET consumed_at = now() WHERE id = $1`,
      [single],
      /aprobación vigente/,
    );
    okBody(await settings());
    await fails(request(1), [plain.id], /esas aprobaciones/);

    /** Una salida escrita a mano. */
    const handed = (
      s: Parcel,
      o: {
        method: string;
        relationship: string;
        role?: string;
        auth?: string | null;
        notes?: string | null;
        packages?: string;
        void?: boolean;
        by?: string;
        consume?: string;
      },
    ) =>
      inTenant(
        a,
        async (c) => {
          const did = randomUUID();
          if (o.consume)
            await c.query(`UPDATE shipment_authorizations SET consumed_at = ${o.consume} WHERE id = $1`, [
              o.auth,
            ]);
          if (o.void !== false)
            await c.query(
              `UPDATE shipment_delivery_secrets SET status = 'VOIDED' WHERE shipment_id = $1 AND status IN ('ACTIVE', 'LOCKED')`,
              [s.id],
            );
          await c.query(
            `INSERT INTO delivery_confirmations (id, tenant_id, shipment_id, method, relationship, authorization_id, doc_type, doc_number_ciphertext, doc_number_bidx, given_names, last_names, key_version, branch_id, notes, delivered_by_kind, delivered_by_id, delivered_at)
             SELECT $2, tenant_id, shipment_id, $3::delivery_method, $4::receiver_relationship, $5, 'DNI', doc_number_ciphertext, doc_number_bidx, 'A', 'B', key_version, $6, $7, 'MEMBERSHIP', coalesce($9::uuid, gen_random_uuid()), now()
               FROM shipment_parties WHERE shipment_id = $1 AND role = $8::shipment_party_role`,
            [
              s.id,
              did,
              o.method,
              o.relationship,
              o.auth ?? null,
              branch.iqt,
              o.notes === undefined ? 'Nota' : o.notes,
              o.role ?? 'SENDER',
              o.by ?? null,
            ],
          );
          await c.query(
            `UPDATE shipment_packages SET status = $3::package_status, current_warehouse_id = NULL, delivery_id = $2 WHERE shipment_id = $1`,
            [s.id, did, o.packages ?? (o.method === 'RETURN' ? 'RETURNED' : 'DELIVERED')],
          );
        },
        true,
      );
    const ret = { method: 'RETURN', relationship: 'SENDER' };
    await expect(handed(plain, { ...ret, role: 'RECIPIENT' })).rejects.toThrow(/Quien recoge/);
    await expect(handed(plain, { ...ret, relationship: 'SENDER_AGENT' })).rejects.toThrow(/Quien recoge/);
    await expect(handed(plain, { ...ret, relationship: 'RECIPIENT', role: 'RECIPIENT' })).rejects.toThrow(
      /delivery_confirmations_relationship/,
    );
    await expect(handed(plain, { ...ret, notes: null })).rejects.toThrow(
      /delivery_confirmations_relationship/,
    );
    await expect(handed(plain, { ...ret, packages: 'DELIVERED' })).rejects.toThrow(/bultos de su envío/);
    await expect(
      handed(plain, {
        method: 'STANDARD',
        relationship: 'RECIPIENT',
        role: 'RECIPIENT',
        packages: 'RETURNED',
      }),
    ).rejects.toThrow(/bultos de su envío/);
    await expect(handed(p, { ...ret, void: false })).rejects.toThrow(/clave verificada/);
    await expect(
      handed(p, { method: 'STANDARD', relationship: 'RECIPIENT', role: 'RECIPIENT' }),
    ).rejects.toThrow(/queda sin efecto solo/);
    const exc = { method: 'EXCEPTIONAL', relationship: 'RECIPIENT', role: 'RECIPIENT' };
    await expect(handed(p, exc)).rejects.toThrow(/delivery_confirmations_relationship/);
    await expect(handed(p, { ...exc, auth: id })).rejects.toThrow(/pedido aprobado/);
    await expect(handed(p, { ...exc, auth: id, relationship: 'SENDER', role: 'SENDER' })).rejects.toThrow(
      /delivery_confirmations_relationship/,
    );
    await expect(handed(plain, { ...exc, auth: id })).rejects.toThrow(/clave verificada/);
    await expect(handed(unpaid, { ...exc, auth: id })).rejects.toThrow(/sin cobrar/);
    await fails(
      `UPDATE shipment_packages SET status = 'RETURNED', current_warehouse_id = NULL WHERE shipment_id = $1`,
      [plain.id],
      /shipment_packages_delivered/,
    );

    // Con su pedido aprobado: consumido en ese momento, por quien lo pidió y de entrega excepcional.
    okBody(await settings({ exceptionalDeliveryEnabled: true }));
    const fine = await withPin();
    const fineId = okBody(await ask(fine, {}, clerk)).id as string;
    okBody(await approve(fineId, boss));
    const resetId = okBody(
      await post(`shipments/${fine.id}/pin-reset-requests`, { reason: 'No la recuerda' }, clerk),
    ).id as string;
    okBody(await post(`shipment-authorizations/${resetId}/approve`));
    const by = (await seed.query(`SELECT id FROM tenant_memberships WHERE user_id = $1`, [clerk])).rows[0].id;
    const good = { ...exc, auth: fineId, consume: 'now()', by };
    await expect(handed(fine, { ...good, consume: `now() + interval '1 second'` })).rejects.toThrow(
      /pedido aprobado/,
    );
    await expect(handed(fine, { ...good, by: randomUUID() })).rejects.toThrow(/pedido aprobado/);
    await expect(handed(fine, { ...good, auth: resetId })).rejects.toThrow(/pedido aprobado/);
    const otherIncident = await parcel({}, 2);
    await move(otherIncident, [otherIncident.packages[0]?.label as string]);
    const incidentId = (await view(otherIncident)).incidents[0].id as string;
    okBody(await settings());

    // Anulación a medias.
    const here = await parcel();
    await fails(
      `UPDATE shipment_packages SET status = 'CANCELLED', current_warehouse_id = NULL WHERE shipment_id = $1`,
      [here.id],
      /donde dicen sus traslados/,
    );
    const annul = `INSERT INTO shipment_cancellations (id, tenant_id, shipment_id, reason, cancelled_by_kind, cancelled_by_id, cancelled_at)
       SELECT gen_random_uuid(), tenant_id, id, $2, 'MEMBERSHIP', gen_random_uuid(), now() FROM shipments WHERE id = $1`;
    await fails(annul, [here.id, 'Prueba'], /Se anula completa/);
    await fails(annul, [here.id, 'x'], /shipment_cancellations_reason/);
    const whole = (s: Parcel, o: { sale?: boolean; key?: boolean; packages?: boolean }) =>
      inTenant(
        a,
        async (c) => {
          await c.query(annul, [s.id, 'Prueba']);
          if (o.key !== false)
            await c.query(`UPDATE shipment_delivery_secrets SET status = 'VOIDED' WHERE shipment_id = $1`, [
              s.id,
            ]);
          if (o.sale !== false)
            await c.query(`UPDATE sale_lines SET status = 'CANCELLED' WHERE shipment_id = $1`, [s.id]);
          if (o.packages !== false)
            await c.query(
              `UPDATE shipment_packages SET status = 'CANCELLED', current_warehouse_id = NULL WHERE shipment_id = $1`,
              [s.id],
            );
        },
        true,
      );
    await expect(whole(here, { sale: false })).rejects.toThrow(/Se anula completa/);
    await expect(whole(here, { packages: false })).rejects.toThrow(/Se anula completa/);
    okBody(await rule({ requireDeliveryPin: true }));
    const locked = await parcel({ pin: '0042' });
    okBody(await rule());
    await expect(whole(locked, { key: false })).rejects.toThrow(/Se anula completa/);
    await expect(whole(plain, {})).rejects.toThrow(/Se anula completa/); // Ya se trasladó.
    okBody(await cancel(here));
    await fails(
      `UPDATE shipment_packages SET status = 'LOST' WHERE shipment_id = $1`,
      [here.id],
      /no cambia ni se borra/,
    );
    await fails(
      `INSERT INTO sale_lines (id, tenant_id, sale_id, concept, description, unit_price, line_total, shipment_id)
       SELECT gen_random_uuid(), tenant_id, sale_id, concept, description, unit_price, line_total, shipment_id FROM sale_lines WHERE shipment_id = $1`,
      [here.id],
      /devuelta o anulada no se cobra/,
    );

    // Evidencia: de su envío, con su archivo, y solo se agrega.
    const [file] = (
      await seed.query(
        `SELECT id, width FROM file_assets WHERE tenant_id = $1 AND kind = 'SHIPMENT_EVIDENCE' LIMIT 1`,
        [a.id],
      )
    ).rows;
    const own = okBody(await deliver(plain)).deliveries[0].id as string;
    const proof = (o: {
      shipment?: string;
      kind?: string;
      delivery?: string | null;
      auth?: string | null;
      incident?: string;
      as?: string;
      status?: string;
      file?: string;
    }) =>
      inTenant(
        a,
        async (c) => {
          const fid = o.file ?? randomUUID();
          if (!o.file)
            await c.query(
              `INSERT INTO file_assets (id, tenant_id, kind, visibility, status, storage_key, mime, size_bytes, width, height, checksum_sha256, uploaded_by_kind, uploaded_by_id)
               SELECT $1::uuid, tenant_id, coalesce($3::file_asset_kind, kind), visibility, coalesce($4::file_asset_status, status), 'tenants/' || tenant_id || '/shipments/' || $1, mime, size_bytes, width, height, checksum_sha256, uploaded_by_kind, uploaded_by_id FROM file_assets WHERE id = $2`,
              [fid, file.id, o.as ?? null, o.status ?? null],
            );
          await c.query(
            `INSERT INTO shipment_evidence (id, tenant_id, shipment_id, kind, delivery_id, authorization_id, file_asset_id, incident_id, created_by_kind, created_by_id, created_at)
             VALUES (gen_random_uuid(), $1, $2, $3::shipment_evidence_kind, $4, $5, $6, $7, 'MEMBERSHIP', gen_random_uuid(), now())`,
            [
              a.id,
              o.shipment ?? plain.id,
              o.kind ?? 'PHOTO',
              o.delivery === undefined ? own : o.delivery,
              o.auth ?? null,
              fid,
              o.incident ?? null,
            ],
          );
        },
        true,
      );
    await expect(proof({ shipment: p.id })).rejects.toThrow(/La evidencia es de su envío/);
    await expect(proof({ delivery: null })).rejects.toThrow(
      /La evidencia es de su envío|shipment_evidence_target/,
    );
    await expect(proof({ auth: id })).rejects.toThrow(/shipment_evidence_target/);
    await expect(proof({ file: file.id })).rejects.toThrow(/shipment_evidence_tenant_id_file_asset_id_key/);
    await expect(proof({ delivery: null, auth: resetId })).rejects.toThrow(/La evidencia es de su envío/);
    await expect(proof({ delivery: null, incident: incidentId })).rejects.toThrow(
      /La evidencia es de su envío/,
    );
    await expect(proof({ as: 'INSPECTION_EVIDENCE' })).rejects.toThrow(/La evidencia es de su envío/);
    await expect(proof({ status: 'DELETED' })).rejects.toThrow(/La evidencia es de su envío/);
    await expect(
      proof({ delivery: null, incident: incidentId, shipment: otherIncident.id, kind: 'DOCUMENT' }),
    ).rejects.toThrow(/shipment_evidence_incident/);
    await proof({ delivery: null, incident: incidentId, shipment: otherIncident.id });
    await proof({});
    await handed(fine, good);
    await expect(proof({ shipment: fine.id, delivery: null, auth: fineId })).rejects.toThrow(
      /La evidencia es de su envío/,
    );
    for (const [t, msg] of [
      ['shipment_evidence', /solo se agrega/],
      ['shipment_cancellations', /solo se agrega/],
    ] as const) {
      await fails(`DELETE FROM ${t}`, [], /permission denied/);
      await fails(`UPDATE ${t} SET id = id`, [], /permission denied/);
      await expect(seed.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [a.id])).rejects.toThrow(msg);
      expect(
        (await inTenant(b, (c) => c.query(`SELECT 1 FROM ${t} WHERE tenant_id = $1`, [a.id]))).rows,
      ).toEqual([]);
    }
    await expect(
      seed.query(`UPDATE tenant_settings SET uncollected_days = 0 WHERE tenant_id = $1`, [a.id]),
    ).rejects.toThrow(/tenant_settings_exceptional/);
    await expect(
      seed.query(
        `UPDATE tenant_settings SET exceptional_delivery_second_approval_threshold = 0 WHERE tenant_id = $1`,
        [a.id],
      ),
    ).rejects.toThrow(/tenant_settings_exceptional/);
    for (const [path, body] of [
      [
        'exceptional-requests',
        { reasonCode: 'OTHER', reason: 'Un motivo suficientemente largo', receiver: person() },
      ],
      ['deliver-exceptional', { authorizationId: id, receiver: person(), notes: null }],
      ['return', { sender: SENDER, receiver: sender(), reason: 'Prueba' }],
      ['cancel', { reason: 'Prueba' }],
    ] as const)
      expectError(await post(`shipments/${p.id}/${path}`, body, undefined, b), 404, 'NOT_FOUND');
    expectError(await post(`exceptional-requests/${id}/approve`, {}, undefined, b), 404, 'NOT_FOUND');
    expect((await as(b, 'get', '/api/v1/shipment-authorizations')).body).toEqual({ authorizations: [] });
  });

  it('con la empresa suspendida se entrega, se devuelve y se anula', async () => {
    const back = await arrived();
    const wrong = await parcel();
    const to = (s: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: s, reason: 'Prueba 9.4b' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expectError(await settings(), 403, 'TENANT_RESTRICTED');
      okBody(await giveBack(back));
      okBody(await cancel(wrong));
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
  });
});
