/**
 * Fase 9.5 · Seguimiento (F9-Q10). PostgreSQL y Redis reales, con una empresa SOLO de encomiendas: historial interno,
 * consulta pública sin datos personales, códigos, freno por dirección, reglas de la base, aislamiento y estados.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { SENDER_DECLARATION, ShipmentSchema, TrackingResponseSchema } from '@yebo/contracts';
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

describe('Fase 9.5 · seguimiento', () => {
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
      await seedPlatformSession(seed, { email: 'seguimiento@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', {
      code: 'seguimiento',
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
    a = await company('seg-a', v.body.id);
    b = await company('seg-b', v.body.id);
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
  const deliver = (p: Parcel, over: object = {}, userId?: string) =>
    post(`shipments/${p.id}/deliver`, { pin: null, receiver: person(), notes: null, ...over }, userId);
  const view = (p: Parcel) => get(`shipments/${p.id}`);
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

  it('preparación', async () => {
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

  const track = (code: unknown, c: Company = a, ip?: string) => {
    const req = http().post('/api/v1/public/tracking').set('Host', c.host);
    return (ip ? req.set('X-Forwarded-For', ip) : req).send({ code });
  };
  const publicOf = async (p: Parcel) => okBody(await track(p.label));
  const steps = async (p: Parcel) =>
    (await publicOf(p)).events.map((e: { status: string; city: string | null }) => [e.status, e.city]);
  const history = async (p: Parcel) =>
    (await get(`shipments/${p.id}/tracking`)).events as {
      seq: number;
      packageLabel: string | null;
      status: string;
      warehouseName: string | null;
      city: string | null;
    }[];
  const cleanLimits = async () => {
    const redis = app.get(RedisService).client;
    const keys = await redis.keys('rl:tracking*');
    if (keys.length > 0) await redis.del(...keys);
  };
  const transfer = async (p: Parcel, from: string, to: string) => {
    const t = okBody(
      await post('transfers', {
        originWarehouseId: from,
        destinationWarehouseId: to,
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
    return t.id as string;
  };
  const arrive = async (id: string, p: Parcel) => {
    for (const x of p.packages)
      okBody(await post(`transfers/${id}/receive`, { code: x.label, condition: 'OK', notes: null }));
    okBody(await post(`transfers/${id}/close`));
  };

  it('de la recepción a la entrega, con una escala: estado, ciudades y fechas; la sucursal, solo lista para recoger', async () => {
    const depot = okBody(
      await post('warehouses', {
        code: 'CENTRO',
        name: 'Centro Contamana',
        kind: 'SORTING_CENTER',
        branchId: null,
        locationId: loc.contamana,
      }),
    ).id as string;
    const p = await parcel(
      { description: 'Medicinas raras', declaredValue: '987.65', observations: 'Frágil' },
      2,
    );
    const first = await publicOf(p);
    expect(first).toEqual({
      label: p.label,
      companyName: 'Empresa seg-a',
      status: 'RECEIVED',
      originCity: 'Pucallpa',
      destinationCity: 'Iquitos',
      requiresPin: false,
      pickup: null,
      events: [{ status: 'RECEIVED', city: 'Pucallpa', at: expect.any(String) }],
    });
    // Un traslado anulado no cuenta en su seguimiento.
    const gone = okBody(
      await post('transfers', {
        originWarehouseId: wh.pcl,
        destinationWarehouseId: depot,
        trip: null,
        carrier: 'Camión',
        observations: null,
      }),
    ).id as string;
    okBody(await post(`transfers/${gone}/packages`, { code: p.label }));
    expect((await get(`shipments/${p.id}/tracking`)).transfers).toMatchObject([
      { id: gone, status: 'DRAFT', packages: 2, dispatchedAt: null, carrier: 'Camión' },
    ]);
    // Un bulto que se quitó de la carga no cuenta; si no queda ninguno, el traslado tampoco.
    const loaded = (await get(`transfers/${gone}`)) as { items: { packageId: string }[] };
    okBody(await post(`transfers/${gone}/packages/remove`, { packageId: loaded.items[0]?.packageId }));
    expect((await get(`shipments/${p.id}/tracking`)).transfers).toMatchObject([{ id: gone, packages: 1 }]);
    okBody(await post(`transfers/${gone}/packages/remove`, { packageId: loaded.items[1]?.packageId }));
    expect((await get(`shipments/${p.id}/tracking`)).transfers).toEqual([]);
    okBody(await post(`transfers/${gone}/packages`, { code: p.label }));
    okBody(await post(`transfers/${gone}/cancel`, { reason: 'Se hizo mal' }));
    expect((await get(`shipments/${p.id}/tracking`)).transfers).toEqual([]);
    const t1 = await transfer(p, wh.pcl, depot);
    expect((await publicOf(p)).status).toBe('IN_TRANSIT');
    await arrive(t1, p);
    expect([(await publicOf(p)).status, (await publicOf(p)).pickup]).toEqual(['IN_WAREHOUSE', null]);
    const t2 = await transfer(p, depot, wh.iqt);
    await arrive(t2, p);
    const ready = await publicOf(p);
    expect([ready.status, ready.pickup]).toEqual([
      'READY_FOR_PICKUP',
      { branchName: 'Agencia IQT', address: 'Jr. Uno 123', phones: [] },
    ]);
    okBody(await deliver(p));
    const done = await track(p.label);
    expect([okBody(done).status, done.body.pickup]).toEqual(['DELIVERED', null]);
    expect(await steps(p)).toEqual([
      ['RECEIVED', 'Pucallpa'],
      ['IN_TRANSIT', 'Pucallpa'],
      ['IN_WAREHOUSE', 'Contamana'],
      ['IN_TRANSIT', 'Contamana'],
      ['READY_FOR_PICKUP', 'Iquitos'],
      ['DELIVERED', 'Iquitos'],
    ]);
    const at = done.body.events.map((e: { at: string }) => Date.parse(e.at));
    expect(at).toEqual([...at].sort((x, y) => x - y));
    expect(at[0]).toBe(Date.parse((await view(p)).receivedAt));
    // Nada personal ni del contenido.
    expect(done.text).not.toMatch(
      /Rosa|Pinedo|Luis|Vela|45678912|11112222|5678|2222|987654321|Medicinas|987\.65|Frágil|Agencia|Jr\. Uno|total|2\.00/,
    );
    expect(Object.keys(done.body).sort()).toEqual([
      'companyName',
      'destinationCity',
      'events',
      'label',
      'originCity',
      'pickup',
      'requiresPin',
      'status',
    ]);
    expect(done.headers['cache-control']).toBe('no-store');

    // El interno, con cada bulto y su almacén, en orden y sin huecos.
    const all = await history(p);
    expect(all.map((e) => e.seq)).toEqual(all.map((_, i) => i + 1));
    expect(all[0]).toMatchObject({
      packageLabel: null,
      status: 'RECEIVED',
      warehouseName: 'Almacén Agencia PCL',
      city: 'Pucallpa',
    });
    const second = all.filter((e) => e.packageLabel === p.packages[1]?.label);
    expect(second.map((e) => [e.status, e.warehouseName, e.city])).toEqual([
      ['IN_TRANSIT', 'Almacén Agencia PCL', 'Pucallpa'],
      ['STORED', 'Centro Contamana', 'Contamana'],
      ['IN_TRANSIT', 'Centro Contamana', 'Contamana'],
      ['STORED', 'Almacén Agencia IQT', 'Iquitos'],
      ['DELIVERED', 'Almacén Agencia IQT', 'Iquitos'],
    ]);
    // 9.6b: los traslados que la llevaron, en orden; y la ficha entera cumple su contrato.
    const full = await get(`shipments/${p.id}/tracking`);
    expect(TrackingResponseSchema.parse(full)).toEqual(full);
    expect(
      full.transfers.map(
        (x: { originName: string; destinationName: string; status: string; packages: number }) => [
          x.originName,
          x.destinationName,
          x.status,
          x.packages,
        ],
      ),
    ).toEqual([
      ['Almacén Agencia PCL', 'Centro Contamana', 'RECEIVED', p.packages.length],
      ['Centro Contamana', 'Almacén Agencia IQT', 'RECEIVED', p.packages.length],
    ]);
    for (const x of full.transfers) {
      expect(x.label).toMatch(/^TR-/);
      expect((x.tripCode === null) !== (x.carrier === null)).toBe(true);
      expect(x.dispatchedAt <= x.closedAt).toBe(true);
    }
    const whole = await get(`shipments/${p.id}`);
    expect(ShipmentSchema.parse(whole)).toEqual(whole);
    expect(all.filter((e) => e.packageLabel === null).map((e) => e.status)).toEqual([
      'RECEIVED',
      'IN_TRANSIT',
      'IN_WAREHOUSE',
      'IN_TRANSIT',
      'READY_FOR_PICKUP',
      'DELIVERED',
    ]);
  });

  it('con clave, faltante, parcial, devuelta y anulada', async () => {
    okBody(await rule({ requireDeliveryPin: true }));
    const key = await parcel({ pin: '0042' });
    okBody(await rule());
    const res = await track(key.label);
    expect([okBody(res).requiresPin, /0042|argon2/.test(res.text)]).toEqual([true, false]);

    // Llega uno de dos: en revisión, sin ciudad; aparece, y está lista.
    const p = await parcel({}, 2);
    const t = await move(p, [p.packages[0]?.label as string]);
    expect((await publicOf(p)).status).toBe('IN_REVIEW');
    okBody(
      await post(`transfers/${t.id}/receive`, { code: p.packages[1]?.label, condition: 'OK', notes: null }),
    );
    expect(await steps(p)).toEqual([
      ['RECEIVED', 'Pucallpa'],
      ['IN_TRANSIT', 'Pucallpa'],
      ['IN_REVIEW', null],
      ['READY_FOR_PICKUP', 'Iquitos'],
    ]);
    // Repartida en dos traslados: «llegó una parte» es, para el público, en almacén.
    const half = await parcel({}, 2);
    const one = {
      ...half,
      label: half.packages[0]?.label as string,
      packages: [half.packages[0] as { id: string; label: string }],
    };
    await arrive(await transfer(one, wh.pcl, wh.iqt), one);
    expect((await view(half)).status).toBe('ARRIVED');
    expect([(await publicOf(half)).status, (await publicOf(half)).pickup]).toEqual(['IN_WAREHOUSE', null]);
    // Devuelta al remitente en el destino, y anulada en el origen.
    const back = await arrived();
    okBody(
      await post(`shipments/${back.id}/return`, {
        sender: SENDER,
        receiver: { ...SENDER, givenNames: 'Rosa', lastNames: 'Pinedo' },
        reason: 'La pidió',
      }),
    );
    expect((await steps(back)).at(-1)).toEqual(['RETURNED', 'Iquitos']);
    const wrong = await parcel();
    okBody(await post(`shipments/${wrong.id}/cancel`, { reason: 'Error' }));
    expect(await steps(wrong)).toEqual([
      ['RECEIVED', 'Pucallpa'],
      ['CANCELLED', 'Pucallpa'],
    ]);
    // De vuelta al almacén de origen: no es otra recepción.
    const again = await arrived();
    const t2 = await transfer(again, wh.iqt, wh.pcl);
    await arrive(t2, again);
    expect((await view(again)).status).toBe('RECEIVED');
    const pub = await publicOf(again);
    expect([pub.status, pub.events.at(-1).status, pub.events.at(-1).city]).toEqual([
      'IN_WAREHOUSE',
      'IN_WAREHOUSE',
      'Pucallpa',
    ]);
  });

  it('el código: como se escriba; uno malo, ajeno o inexistente responde igual, y se frena por dirección', async () => {
    const p = await parcel();
    const body = p.label.replace(/^YE-|-/g, '');
    for (const ok of [p.label, p.label.toLowerCase(), ` ${body} `, p.label.replace(/-/g, ' ')])
      expect((await track(ok)).status).toBe(200);
    const missing = [];
    const last = p.label.at(-1) === '2' ? '3' : '2';
    for (const bad of [`${p.label.slice(0, -1)}${last}`, '', 'x', 'x'.repeat(50), 5, null, `${p.label}-01`]) {
      const r = await track(bad);
      expectError(r, 404, 'NOT_FOUND', 'No encontramos esa encomienda: revisa el código');
      missing.push(Object.keys(r.body.error).sort().join());
    }
    expectError(await track(p.label, b), 404, 'NOT_FOUND', 'No encontramos esa encomienda: revisa el código');
    expect(new Set(missing).size).toBe(1);
    expectError(
      await http().post('/api/v1/public/tracking').set('Host', 'otra.yebo.pe').send({ code: p.label }),
      404,
      'NOT_FOUND',
    );
    const redis = app.get(RedisService).client;
    // Los errores cuentan; los aciertos, no.
    expect((await redis.keys('rl:tracking-miss:*')).length).toBe(1);
    const missKey = (await redis.keys('rl:tracking-miss:*'))[0] as string;
    const misses = Number(await redis.get(missKey));
    await track(p.label);
    expect(Number(await redis.get(missKey))).toBe(misses);
    await redis.set(missKey, '60', 'KEEPTTL');
    expectError(
      await track(p.label),
      429,
      'RATE_LIMITED',
      'Demasiados códigos incorrectos. Inténtalo más tarde',
    );
    await cleanLimits();
    const burst = [];
    for (let i = 0; i < 61; i += 1) burst.push((await track(p.label)).status);
    expect([burst.slice(0, 60).every((s) => s === 200), burst[60]]).toEqual([true, 429]);
    await cleanLimits();
  });

  it('la base: el historial no se escribe, no cambia y no se borra; y en paralelo, cada evento una vez', async () => {
    const p = await parcel({}, 6);
    const fails = (sql: string, pattern: RegExp) =>
      expect(inTenant(a, (c) => c.query(sql, [p.id]), true)).rejects.toThrow(pattern);
    const row = `INSERT INTO tracking_events (id, tenant_id, shipment_id, seq, shipment_status, occurred_at)
      SELECT gen_random_uuid(), tenant_id, id, 99, 'DELIVERED', now() FROM shipments WHERE id = $1`;
    await fails(row, /historial lo escribe la base/);
    await fails(`DELETE FROM tracking_events WHERE shipment_id = $1`, /permission denied/);
    await fails(`UPDATE tracking_events SET seq = 9 WHERE shipment_id = $1`, /permission denied/);
    for (const sql of [
      row,
      `DELETE FROM tracking_events WHERE shipment_id = $1`,
      `UPDATE tracking_events SET occurred_at = now() WHERE shipment_id = $1`,
    ])
      await expect(seed.query(sql, [p.id])).rejects.toThrow(/historial lo escribe la base/);
    expect(
      (await inTenant(b, (c) => c.query(`SELECT 1 FROM tracking_events WHERE shipment_id = $1`, [p.id])))
        .rows,
    ).toEqual([]);
    const subject = (
      await owner.query(
        `SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname = 'tracking_events_subject'`,
      )
    ).rows[0].d;
    expect(subject).toMatch(/num_nonnulls/);
    // Seis bultos recibidos a la vez.
    const t = await transfer(p, wh.pcl, wh.iqt);
    const res = await Promise.all(
      p.packages.map((x) => post(`transfers/${t}/receive`, { code: x.label, condition: 'OK', notes: null })),
    );
    expect(res.every((r) => r.status === 200)).toBe(true);
    const all = await history(p);
    expect(all.map((e) => e.seq)).toEqual(all.map((_, i) => i + 1));
    expect(all.filter((e) => e.status === 'STORED')).toHaveLength(6);
    expect(all.filter((e) => e.packageLabel === null).map((e) => e.status)).toEqual([
      'RECEIVED',
      'IN_TRANSIT',
      'READY_FOR_PICKUP',
    ]);
    // Lo que no cambia de estado ni de lugar no deja evento (medir un bulto).
    const before = (await history(p)).length;
    await inTenant(
      a,
      (c) =>
        c.query(
          `UPDATE shipment_packages SET status = status, length_cm = 10, width_cm = 10, height_cm = 10 WHERE shipment_id = $1`,
          [p.id],
        ),
      true,
    );
    expect(await history(p)).toHaveLength(before);
  });

  it('permisos y estados: se sigue con la empresa suspendida y en cierre; cerrada, no', async () => {
    const p = await parcel();
    const none = await member('nada@seg-a.pe', ['shipments.deliver']);
    const path = `/api/v1/shipments/${p.id}/tracking`;
    expectError(await as(a, 'get', path, undefined, none), 403, 'FORBIDDEN');
    expectError(await as(b, 'get', path), 404, 'NOT_FOUND');
    for (const bad of ['x', randomUUID()])
      expectError(await as(a, 'get', `/api/v1/shipments/${bad}/tracking`), 404, 'NOT_FOUND');
    const to = async (s: string) => {
      const r = await asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, {
        to: s,
        reason: 'Prueba 9.5',
      });
      expect([r.status, r.body.error?.message]).toEqual([200, undefined]);
    };
    await to('PAST_DUE');
    await to('SUSPENDED');
    expect((await track(p.label)).status).toBe(200);
    expect((await as(a, 'get', path)).status).toBe(200);
    await to('CANCELLED');
    expect((await track(p.label)).status).toBe(200);
    await seed.query(`UPDATE tenants SET cancelled_at = now() - interval '200 days' WHERE id = $1`, [a.id]);
    const redis = app.get(RedisService).client;
    const hosts = await redis.keys('*' + a.host + '*');
    if (hosts.length > 0) await redis.del(...hosts);
    expectError(await track(p.label), 404, 'NOT_FOUND', 'No encontramos esa encomienda: revisa el código');
  });
});
