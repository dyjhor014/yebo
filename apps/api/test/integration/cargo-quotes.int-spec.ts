/**
 * Fase 10.1 · Pedidos de carga y cotización (main-flows F6; data-dictionary §10; F10-Q1 a F10-Q5, Q8 y Q9). PostgreSQL
 * y Redis reales, con una empresa SOLO de carga y de vehículos (módulos CARGO y VEHICLE_TRANSPORT; sin PASSENGERS ni
 * PARCELS): tarifario de carga con metro lineal, tarifa por unidad de los vehículos, pedido con idempotencia y datos
 * cifrados, versiones de la cotización, ajuste con permiso, aceptación bajo concurrencia, vencimiento, rechazo y
 * anulación, reglas de la base (CHECK, triggers, comprobación diferida y privilegios), aislamiento (RLS), permisos,
 * módulos y estados del tenant.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { CargoOrderSchema, CargoPricingSchema } from '@yebo/contracts';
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
  iquitos: { name: 'Iquitos', kind: 'CITY', lat: -3.7491, lng: -73.2472 },
} as const;
type Place = keyof typeof PLACES;

describe('Fase 10.1 · pedidos de carga y cotización', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;
  const loc: Record<Place, string> = { pucallpa: '', contamana: '', iquitos: '' };
  const branch = { pcl: '', iqt: '', ctm: '' };
  let counter = '';
  const counters = { iqt: '', ctm: '' };
  let routeId = '';
  let tableId = '';
  let general = '';
  let explosivos = '';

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
    const server = http();
    let req = server[method](path)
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
        { modality: 'RIVER', service: 'CARGO' },
        { modality: 'RIVER', service: 'VEHICLE_TRANSPORT' },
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

  /** Transacción de yebo_app en el tenant, revertida (o confirmada para ver los triggers diferidos). */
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
  const dbError = async (c: Company, sql: string, args: unknown[] = [], commit = false) => {
    try {
      await inTenant(c, (cl) => cl.query(sql, args), commit);
    } catch (e) {
      return (e as Error).message;
    }
    return null;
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
    staff = (await seedPlatformSession(seed, { email: 'carga@yebo.pe', role: 'SUPERADMIN', now: new Date() }))
      .cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'carga', name: 'Carga' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '199.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['CARGO', 'VEHICLE_TRANSPORT'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('carga-a', v.body.id);
    b = await company('carga-b', v.body.id);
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

  /** Fecha `AAAA-MM-DD` a `offset` días de hoy en Lima (el calendario de la empresa). */
  const day = (offset: number) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const expectError = (res: request.Response, status: number, code: string, message?: string) => {
    expect([res.status, res.body.error?.code]).toEqual([status, code]);
    if (message !== undefined) expect(res.body.error.message).toBe(message);
  };
  const party = (over: object = {}) => ({
    docType: 'DNI',
    docNumber: '45678912',
    givenNames: 'Rosa',
    lastNames: 'Pinedo',
    phone: '987654321',
    ...over,
  });
  const truck = (over: object = {}) => ({
    kind: 'TRUCK',
    description: 'Camión Volvo FH con carrocería',
    quantity: 1,
    unitWeightKg: '18000',
    dimensions: { lengthCm: 950, widthCm: 250, heightCm: 380 },
    goodsCategoryId: null,
    priceClassCode: 'CAMION',
    vehicle: {
      plate: 'abc-123',
      brand: 'Volvo',
      model: 'FH 460',
      color: 'Blanco',
      vin: null,
      ownershipCard: null,
    },
    ...over,
  });
  const excavator = (over: object = {}) => ({
    kind: 'HEAVY_MACHINERY',
    description: 'Excavadora CAT 320',
    quantity: 1,
    unitWeightKg: '22000',
    dimensions: { lengthCm: 980, widthCm: 300, heightCm: 320 },
    goodsCategoryId: general,
    priceClassCode: null,
    vehicle: null,
    ...over,
  });
  const sacks = (over: object = {}) => ({
    kind: 'GENERAL',
    description: 'Sacos de cemento',
    quantity: 40,
    unitWeightKg: '42.5',
    dimensions: { lengthCm: 80, widthCm: 50, heightCm: 15 },
    goodsCategoryId: null,
    priceClassCode: null,
    vehicle: null,
    ...over,
  });
  const order = (over: object = {}) => ({
    channelId: counter,
    originBranchId: branch.pcl,
    destinationBranchId: branch.iqt,
    sender: party(),
    recipient: party({
      docType: 'RUC',
      docNumber: '20100070970',
      givenNames: 'Constructora Iquitos SAC',
      lastNames: null,
      phone: '965000111',
    }),
    description: 'Obra del puerto de Iquitos',
    specialConditions: 'La excavadora sube por la rampa de popa',
    declaredValue: '450000',
    items: [truck(), excavator(), sacks()],
    ...over,
  });
  const create = async (over: object = {}, key: string = randomUUID(), c: Company = a, userId?: string) =>
    http()
      .post('/api/v1/cargo-orders')
      .set('Host', c.host)
      .set('Cookie', await cookie(c, userId ?? c.adminUserId))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', key)
      .send(order(over));
  const ok = async (over: object = {}) => {
    const res = await create(over);
    expect([res.status, res.body.error]).toEqual([201, undefined]);
    return res.body as { id: string; code: string; label: string; status: string };
  };
  const pricing = { rateTableId: '', routeId: '' };
  const preview = (id: string, over: object = {}, c = a) =>
    as(c, 'post', `/api/v1/cargo-orders/${id}/quotes/preview`, { ...pricing, ...over });
  const issue = (id: string, over: object = {}, userId?: string) =>
    as(
      a,
      'post',
      `/api/v1/cargo-orders/${id}/quotes`,
      { ...pricing, expectedComputedTotal: '6516', finalTotal: null, overrideReason: null, ...over },
      userId,
    );
  const acceptor = { docType: 'DNI', docNumber: '45678912', givenNames: 'Rosa', lastNames: 'Pinedo' };
  const accept = (id: string, version: number, over: object = {}) =>
    as(a, 'post', `/api/v1/cargo-orders/${id}/quotes/${version}/accept`, {
      via: 'IN_PERSON',
      acceptedBy: acceptor,
      expectedTotal: '6516',
      ...over,
    });
  const member = async (email: string, codes: string[]) => {
    const id = async (sql: string, args: unknown[]) =>
      (await seed.query<{ id: string }>(sql, args)).rows[0]?.id as string;
    const userId = await id(
      `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
       VALUES (gen_random_uuid(), $1, 'x', 'Persona', 'ACTIVE', now()) RETURNING id`,
      [email],
    );
    const membershipId = await id(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`,
      [a.id, userId],
    );
    if (codes.length > 0) {
      const roleId = await id(
        `INSERT INTO roles (id, tenant_id, name, updated_at) VALUES (gen_random_uuid(), $1, $2, now()) RETURNING id`,
        [a.id, email],
      );
      await seed.query(
        `INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE code = ANY($3)`,
        [a.id, roleId, codes],
      );
      await seed.query(
        `INSERT INTO membership_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)`,
        [a.id, membershipId, roleId],
      );
    }
    return userId;
  };

  it('preparación: sucursales, ruta con tarifas de vehículos y tarifario de carga por metro lineal', async () => {
    const make = async (code: string, place: Place, isReceptionPoint: boolean, isPickupPoint: boolean) => {
      const res = await as(a, 'post', '/api/v1/branches', {
        code,
        name: `Puerto ${code}`,
        locationId: loc[place],
        address: 'Malecón 123',
        phones: [],
        isPickupPoint,
        isReceptionPoint,
      });
      expect([res.status, res.body.error]).toEqual([201, undefined]);
      return res.body.id as string;
    };
    branch.pcl = await make('PCL', 'pucallpa', true, false);
    branch.iqt = await make('IQT', 'iquitos', false, true);
    branch.ctm = await make('CTM', 'contamana', true, true);
    const channels = (await as(a, 'get', '/api/v1/sales-channels')).body.channels as {
      id: string;
      branchId: string | null;
    }[];
    counter = channels.find((c) => c.branchId === branch.pcl)?.id as string;
    counters.iqt = channels.find((c) => c.branchId === branch.iqt)?.id as string;
    counters.ctm = channels.find((c) => c.branchId === branch.ctm)?.id as string;

    const stop = (place: Place, offsetMinutes: number, over: object = {}) => ({
      locationId: loc[place],
      offsetMinutes,
      dwellMinutes: 0,
      allowsBoarding: true,
      allowsAlighting: true,
      pathToNext: null,
      ...over,
    });
    const route = await as(a, 'post', '/api/v1/routes', {
      code: 'PCL-IQT',
      name: 'Pucallpa – Iquitos',
      modality: 'RIVER',
      stops: [
        stop('pucallpa', 0, { allowsAlighting: false }),
        stop('contamana', 720),
        stop('iquitos', 5040, { allowsBoarding: false }),
      ],
    });
    expect([route.status, route.body.error]).toEqual([201, undefined]);
    routeId = route.body.id;
    const fares = await as(a, 'post', `/api/v1/routes/${routeId}/fares`, {
      service: 'VEHICLE_TRANSPORT',
      validFrom: day(0),
      validTo: null,
      items: [
        {
          originLocationId: loc.pucallpa,
          destinationLocationId: loc.iquitos,
          priceClassCode: 'CAMION',
          amount: '1500',
        },
        {
          originLocationId: loc.pucallpa,
          destinationLocationId: loc.iquitos,
          priceClassCode: 'AUTO',
          amount: '450',
        },
      ],
    });
    expect([fares.status, fares.body.error]).toEqual([201, undefined]);

    const category = async (code: string, name: string, accepted: boolean) =>
      (await as(a, 'post', '/api/v1/goods-categories', { code, name, accepted })).body.id as string;
    general = await category('MAQUINARIA', 'Maquinaria', true);
    explosivos = await category('EXPLOSIVOS', 'Explosivos', false);

    // Sin PARCELS no hay tarifarios de encomiendas; el de carga se crea y se lista con su servicio.
    expectError(
      await as(a, 'post', '/api/v1/rate-tables', { name: 'Encomiendas' }),
      403,
      'MODULE_NOT_ENABLED',
    );
    const table = await as(a, 'post', '/api/v1/rate-tables', { name: 'Carga fluvial', service: 'CARGO' });
    expect([table.status, table.body.service]).toEqual([201, 'CARGO']);
    tableId = table.body.id;
    const rule = {
      originLocationId: null,
      destinationLocationId: null,
      goodsCategoryId: null,
      rangeFrom: '0',
      rangeTo: null,
      pricePerKg: null,
      pricePerM3: null,
      pricePerPackage: null,
      fixedPrice: null,
      pricePerLinearM: '120',
      minCharge: null,
    };
    const draft = {
      chargeBasis: 'LINEAR',
      volumetricFactor: null,
      weightStep: '0.001',
      volumeStep: '0.000001',
      amountStep: '0.01',
      linearStep: '0.10',
      minCharge: null,
      rules: [rule],
    };
    const saved = await as(a, 'put', `/api/v1/rate-tables/${tableId}/draft`, { revision: null, draft });
    expect([saved.status, saved.body.linearStep, saved.body.rules[0].pricePerLinearM]).toEqual([
      200,
      '0.10',
      '120.00',
    ]);
    const pub = await as(a, 'post', `/api/v1/rate-tables/${tableId}/draft/publish`, {
      revision: 1,
      validFrom: day(0),
    });
    expect(pub.status).toBe(200);
    expect((await as(a, 'get', '/api/v1/rate-tables?service=CARGO')).body.tables).toHaveLength(1);
    expect((await as(a, 'get', '/api/v1/rate-tables?service=PARCEL')).body.tables).toEqual([]);
    pricing.rateTableId = tableId;
    pricing.routeId = routeId;

    // La base: el metro lineal solo en un tarifario de carga.
    expect(
      await dbError(
        a,
        `WITH t AS (INSERT INTO rate_tables (id, tenant_id, name, service, updated_at)
                    VALUES (gen_random_uuid(), $1, 'Encomiendas', 'PARCEL', now()) RETURNING id)
         INSERT INTO rate_table_versions (id, tenant_id, rate_table_id, version, charge_basis, weight_step,
                                          volume_step, amount_step, updated_at)
         SELECT gen_random_uuid(), $1, t.id, 1, 'LINEAR', 0.001, 0.000001, 0.01, now() FROM t`,
        [a.id],
      ),
    ).toMatch(/solo de los tarifarios de carga/);

    // Ajustes: sin vigencia configurada; la empresa la fija.
    expect((await as(a, 'get', '/api/v1/cargo-settings')).body).toEqual({
      quoteValidDays: null,
      quoteTerms: null,
      allowPayAtDestination: false,
      vehiclePhotosOnLoad: false,
    });
  });

  let first = { id: '', code: '', label: '', status: '' };

  it('registra el pedido: carga, maquinaria y un vehículo; datos cifrados y enmascarados; idempotente', async () => {
    const key = randomUUID();
    const res = await create({}, key);
    expect([res.status, res.body.error]).toEqual([201, undefined]);
    first = res.body;
    expect(CargoOrderSchema.parse(res.body)).toEqual(res.body);
    expect(res.body).toMatchObject({
      status: 'REQUESTED',
      items: 3,
      vehicles: 1,
      senderName: 'Rosa Pinedo',
      recipientName: 'Constructora Iquitos SAC',
      origin: { code: 'PCL', locationName: 'Pucallpa' },
      destination: { code: 'IQT', locationName: 'Iquitos' },
      sender: { docType: 'DNI', docNumberMasked: '****8912', phoneMasked: '********4321' },
      recipient: { docType: 'RUC', docNumberMasked: '*******0970', lastNames: null },
      declaredValue: '450000.00',
      quotes: [],
      cancellation: null,
    });
    expect(res.body.label).toBe(`YC-${res.body.code.slice(0, 5)}-${res.body.code.slice(5)}`);
    expect(
      res.body.lines.map(
        (l: { seq: number; kind: string; quantity: number; vehicle: { plate: string } | null }) => [
          l.seq,
          l.kind,
          l.quantity,
          l.vehicle?.plate ?? null,
        ],
      ),
    ).toEqual([
      [1, 'TRUCK', 1, 'ABC-123'],
      [2, 'HEAVY_MACHINERY', 1, null],
      [3, 'GENERAL', 40, null],
    ]);
    // Nada en claro en la base.
    const raw = await seed.query(
      `SELECT encode(doc_number_ciphertext, 'escape') AS d, encode(phone_ciphertext, 'escape') AS p
         FROM cargo_order_parties WHERE order_id = $1`,
      [first.id],
    );
    for (const r of raw.rows) {
      expect(r.d).not.toContain('45678912');
      expect(r.p).not.toContain('987654321');
    }
    // Repetir con la misma clave: el mismo pedido; con otros datos, 422; sin clave, 400.
    const again = await create({}, key);
    expect([again.status, again.headers['idempotent-replayed'], again.body.id]).toEqual([
      200,
      'true',
      first.id,
    ]);
    expectError(await create({ description: 'Otro pedido' }, key), 422, 'IDEMPOTENCY_KEY_REUSED');
    const noKey = await as(a, 'post', '/api/v1/cargo-orders', order());
    expectError(noKey, 400, 'VALIDATION_FAILED');
    // Búsquedas: por código (con o sin guiones), por documento y por estado.
    const find = async (q: string) =>
      ((await as(a, 'get', `/api/v1/cargo-orders?${q}`)).body.orders as { id: string }[]).map((o) => o.id);
    expect(await find(`code=${first.label}`)).toEqual([first.id]);
    expect(await find(`code=${first.code.toLowerCase()}`)).toEqual([first.id]);
    // Otro código: el mismo con la última letra cambiada (nunca por la que ya tiene).
    const other = first.code.endsWith('X') ? 'Y' : 'X';
    expect(await find(`code=YC-${first.code.slice(0, 9)}${other}`)).toEqual([]);
    expect(await find('docType=RUC&docNumber=20100070970')).toEqual([first.id]);
    expect(await find('docType=DNI&docNumber=20100070970')).toEqual([]);
    expect(await find('status=QUOTED')).toEqual([]);
  });

  it('valida los renglones: un vehículo por renglón con su placa y clase; categorías aceptadas; sucursales', async () => {
    const fail = async (over: object, status: number, code: string, message?: string) =>
      expectError(await create(over), status, code, message);
    await fail({ items: [truck({ quantity: 2 })] }, 400, 'VALIDATION_FAILED');
    await fail({ items: [truck({ vehicle: null })] }, 400, 'VALIDATION_FAILED');
    await fail({ items: [truck({ priceClassCode: null })] }, 400, 'VALIDATION_FAILED');
    await fail({ items: [excavator({ dimensions: null })] }, 400, 'VALIDATION_FAILED');
    await fail({ items: [sacks({ priceClassCode: 'AUTO' })] }, 400, 'VALIDATION_FAILED');
    await fail(
      { items: [truck({ vehicle: { ...truck().vehicle, vin: 'IOQ00000000000000' } })] },
      400,
      'VALIDATION_FAILED',
    );
    await fail({ items: [sacks({ unitWeightKg: '200001' })] }, 400, 'VALIDATION_FAILED');
    await fail({ items: [] }, 400, 'VALIDATION_FAILED');
    await fail(
      { items: [sacks({ goodsCategoryId: explosivos })] },
      409,
      'CONFLICT',
      'La empresa no recibe «Explosivos»',
    );
    await fail({ destinationBranchId: branch.pcl }, 400, 'VALIDATION_FAILED');
    await fail({ originBranchId: branch.iqt }, 400, 'VALIDATION_FAILED'); // El mostrador es de PCL.
    // El mostrador de PCL no registra en Contamana; Pucallpa no entrega.
    await fail({ destinationBranchId: branch.pcl, originBranchId: branch.ctm }, 400, 'VALIDATION_FAILED');
    // Con su propio mostrador: Iquitos no recibe carga; Pucallpa no la entrega.
    await fail(
      { channelId: counters.iqt, originBranchId: branch.iqt, destinationBranchId: branch.ctm },
      409,
      'CONFLICT',
      'Puerto IQT no recibe carga',
    );
    await fail(
      { channelId: counters.ctm, originBranchId: branch.ctm, destinationBranchId: branch.pcl },
      409,
      'CONFLICT',
      'En Puerto PCL no se entrega carga',
    );
  });

  it('cotiza: carga por metro lineal y vehículo con la tarifa de la ruta; exige vigencia y lo que corresponde', async () => {
    // Excavadora 9,80 m (Maquinaria) y 40 sacos de 0,80 m = 32,00 m (sin categoría), a S/ 120 el metro: 1176 + 3840.
    // Camión: tarifa CAMION de la ruta, 1500. Total: 6516.
    const p = await preview(first.id);
    expect([p.status, p.body.error]).toEqual([200, undefined]);
    expect(CargoPricingSchema.parse(p.body)).toEqual(p.body);
    expect(p.body.computedTotal).toBe('6516.00');
    expect(p.body.rate).toMatchObject({ chargeBasis: 'LINEAR', total: '5016.00' });
    expect(
      p.body.rate.lines.map(
        (l: { goodsCategoryId: string | null; packages: number; billedLinearM: string; amount: string }) => [
          l.goodsCategoryId,
          l.packages,
          l.billedLinearM,
          l.amount,
        ],
      ),
    ).toEqual([
      [general, 1, '9.80', '1176.00'],
      [null, 40, '32.00', '3840.00'],
    ]);
    expect(p.body.fares).toEqual([
      expect.objectContaining({
        itemSeq: 1,
        priceClassCode: 'CAMION',
        quantity: 1,
        unitPrice: '1500.00',
        amount: '1500.00',
      }),
    ]);
    expectError(
      await preview(first.id, { rateTableId: null }),
      400,
      'VALIDATION_FAILED',
      'Elige el tarifario de carga',
    );
    expectError(
      await preview(first.id, { routeId: null }),
      400,
      'VALIDATION_FAILED',
      'Elige la ruta de la tarifa de los vehículos',
    );
    // Un pedido solo de vehículos no usa tarifario; uno sin vehículos no usa ruta.
    const onlyCar = await ok({ items: [truck({ kind: 'CAR', priceClassCode: 'AUTO' })] });
    expectError(await preview(onlyCar.id), 400, 'VALIDATION_FAILED');
    const car = await preview(onlyCar.id, { rateTableId: null });
    expect([car.status, car.body.rate, car.body.computedTotal]).toEqual([200, null, '450.00']);
    const noFare = await ok({ items: [truck({ kind: 'TRACTOR', priceClassCode: 'TRACTOR' })] });
    const missing = await preview(noFare.id, { rateTableId: null });
    expectError(missing, 409, 'CONFLICT');
    expect(missing.body.error.message).toMatch(
      /No hay tarifa TRACTOR de transporte de vehículos de Pucallpa a Iquitos/,
    );

    // Sin vigencia configurada no se emite; después, vence a los días fijados y lleva los términos.
    expectError(await issue(first.id), 409, 'CONFLICT');
    const s = await as(a, 'put', '/api/v1/cargo-settings', {
      quoteValidDays: 7,
      quoteTerms: 'Precio en soles. La empresa no responde por daños de embalaje.',
      allowPayAtDestination: false,
    });
    expect(s.body).toEqual({
      quoteValidDays: 7,
      quoteTerms: 'Precio en soles. La empresa no responde por daños de embalaje.',
      allowPayAtDestination: false,
      vehiclePhotosOnLoad: false,
    });
    expectError(await issue(first.id, { expectedComputedTotal: '6500' }), 409, 'CONFLICT');
    const issued = await issue(first.id);
    expect([issued.status, issued.body.error]).toEqual([200, undefined]);
    expect(issued.body.status).toBe('QUOTED');
    expect(issued.body.quotes).toEqual([
      expect.objectContaining({
        version: 1,
        phase: 'SENT',
        computedTotal: '6516.00',
        total: '6516.00',
        overrideReason: null,
        validUntil: day(7),
        terms: 'Precio en soles. La empresa no responde por daños de embalaje.',
        accepted: null,
        closed: null,
      }),
    ]);
  });

  it('ajuste del total: solo con cargo.quote.override y su motivo; la versión nueva reemplaza a la anterior', async () => {
    const seller = await member('vendedor@carga-a.pe', ['cargo.quote', 'cargo.read']);
    const override = {
      finalTotal: '6000',
      overrideReason: 'Cliente frecuente: precio acordado por gerencia',
    };
    expectError(await issue(first.id, override, seller), 403, 'FORBIDDEN');
    expectError(
      await issue(first.id, { finalTotal: '6000', overrideReason: null }),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await issue(first.id, { finalTotal: '6516', overrideReason: 'Igual' }),
      400,
      'VALIDATION_FAILED',
    );
    const v2 = await issue(first.id, override);
    expect([v2.status, v2.body.error]).toEqual([200, undefined]);
    expect(
      v2.body.quotes.map((q: { version: number; phase: string; total: string }) => [
        q.version,
        q.phase,
        q.total,
      ]),
    ).toEqual([
      [2, 'SENT', '6000.00'],
      [1, 'SUPERSEDED', '6516.00'],
    ]);
    expect(v2.body.quotes[0]).toMatchObject({
      computedTotal: '6516.00',
      overrideReason: 'Cliente frecuente: precio acordado por gerencia',
    });
    // El vendedor emite sin ajuste.
    const v3 = await issue(first.id, {}, seller);
    expect(v3.body.quotes.map((q: { phase: string }) => q.phase)).toEqual([
      'SENT',
      'SUPERSEDED',
      'SUPERSEDED',
    ]);
  });

  it('acepta: la versión vigente, con el total que vio el cliente; quién aceptó queda cifrado; después no se cotiza', async () => {
    expectError(await accept(first.id, 2, { expectedTotal: '6000' }), 409, 'CONFLICT');
    expectError(await accept(first.id, 3, { expectedTotal: '6000' }), 409, 'CONFLICT');
    expectError(await accept(first.id, 9), 404, 'NOT_FOUND');
    expectError(await accept(first.id, 99999999999), 404, 'NOT_FOUND');
    expectError(await accept('no-es-uuid', 1), 404, 'NOT_FOUND');
    const res = await accept(first.id, 3, { via: 'PHONE' });
    expect([res.status, res.body.error]).toEqual([200, undefined]);
    expect(res.body.status).toBe('APPROVED');
    expect(res.body.quotes[0]).toMatchObject({
      phase: 'ACCEPTED',
      accepted: { via: 'PHONE', docType: 'DNI', docNumberMasked: '****8912', givenNames: 'Rosa' },
    });
    const raw = await seed.query(
      `SELECT encode(acceptor_doc_ciphertext, 'escape') AS d FROM cargo_quotes WHERE order_id = $1 AND version = 3`,
      [first.id],
    );
    expect(raw.rows[0].d).not.toContain('45678912');
    expectError(await accept(first.id, 3), 409, 'CONFLICT', 'La cotización 3 ya fue aceptada');
    expectError(await issue(first.id), 409, 'CONFLICT', 'El pedido ya tiene una cotización aceptada');
    expectError(await preview(first.id), 409, 'CONFLICT');
  });

  it('concurrencia: 12 aceptaciones a la vez de la misma versión dejan una sola', async () => {
    const o = await ok();
    expect((await issue(o.id)).status).toBe(200);
    const results = await Promise.all(Array.from({ length: 12 }, () => accept(o.id, 1)));
    expect(results.map((r) => r.status).sort()).toEqual([200, ...Array(11).fill(409)]);
    const n = await seed.query(
      `SELECT count(*)::int AS n FROM cargo_quotes WHERE order_id = $1 AND status = 'ACCEPTED'`,
      [o.id],
    );
    expect(n.rows[0].n).toBe(1);
    // Y 10 emisiones a la vez dejan versiones consecutivas con una sola enviada.
    const o2 = await ok();
    const issued = await Promise.all(Array.from({ length: 10 }, () => issue(o2.id)));
    expect(issued.every((r) => r.status === 200)).toBe(true);
    const q = await seed.query<{ version: number; status: string }>(
      `SELECT version, status::text FROM cargo_quotes WHERE order_id = $1 ORDER BY version`,
      [o2.id],
    );
    expect(q.rows.map((r) => r.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(q.rows.filter((r) => r.status === 'SENT')).toHaveLength(1);
  });

  it('vence, se rechaza y se anula', async () => {
    const o = await ok();
    await issue(o.id);
    // Vencida: el día ya pasó (se fuerza la fecha con el trigger desactivado).
    await owner.query('ALTER TABLE cargo_quotes DISABLE TRIGGER cargo_quotes_guard');
    try {
      await seed.query(`UPDATE cargo_quotes SET valid_until = $2 WHERE order_id = $1`, [o.id, day(-1)]);
    } finally {
      await owner.query('ALTER TABLE cargo_quotes ENABLE TRIGGER cargo_quotes_guard');
    }
    const view = await as(a, 'get', `/api/v1/cargo-orders/${o.id}`);
    expect(view.body.quotes[0].phase).toBe('EXPIRED');
    const expired = await accept(o.id, 1);
    expectError(expired, 409, 'CONFLICT');
    expect(expired.body.error.message).toMatch(/venció el/);
    // Rechazar: vuelve a esperar precio; se cotiza otra vez.
    const rejected = await as(a, 'post', `/api/v1/cargo-orders/${o.id}/quotes/1/reject`, {
      reason: 'Le parece caro',
    });
    expect([rejected.status, rejected.body.status, rejected.body.quotes[0].phase]).toEqual([
      200,
      'REQUESTED',
      'REJECTED',
    ]);
    expect(rejected.body.quotes[0].closed).toMatchObject({ reason: 'Le parece caro' });
    expect((await issue(o.id)).body.quotes[0]).toMatchObject({ version: 2, phase: 'SENT' });
    // Anular: la enviada queda anulada; anulado no cambia.
    const cancelled = await as(a, 'post', `/api/v1/cargo-orders/${o.id}/cancel`, {
      reason: 'El cliente desistió',
    });
    expect([cancelled.status, cancelled.body.status]).toEqual([200, 'CANCELLED']);
    expect(cancelled.body.cancellation).toMatchObject({ reason: 'El cliente desistió' });
    expect(cancelled.body.quotes[0]).toMatchObject({
      phase: 'CANCELLED',
      closed: { reason: 'El cliente desistió' },
    });
    expectError(
      await as(a, 'post', `/api/v1/cargo-orders/${o.id}/cancel`, { reason: 'Otra vez' }),
      409,
      'CONFLICT',
    );
    expectError(await issue(o.id), 409, 'CONFLICT', 'El pedido está anulado');
    // El aprobado también se anula (aún sin venta; el contratado, con su devolución, en la 10.3).
    const approved = await as(a, 'post', `/api/v1/cargo-orders/${first.id}/cancel`, {
      reason: 'Cambió de transportista',
    });
    expect(approved.body.status).toBe('CANCELLED');
    expect(approved.body.quotes[0].phase).toBe('ACCEPTED');
  });

  it('reglas de la base: lo registrado no cambia, transiciones, cotizaciones y comprobación al cerrar', async () => {
    const o = await ok();
    await issue(o.id);
    const id = o.id;
    expect(await dbError(a, `UPDATE cargo_items SET quantity = 2 WHERE order_id = $1`, [id])).toMatch(
      /permission denied/,
    );
    expect(
      await dbError(a, `UPDATE cargo_order_parties SET given_names = 'X' WHERE order_id = $1`, [id]),
    ).toMatch(/permission denied/);
    expect(await dbError(a, `DELETE FROM cargo_orders WHERE id = $1`, [id])).toMatch(/permission denied/);
    // También con el dueño de las tablas (los triggers no dependen de los privilegios).
    const ownerClient = await owner.connect();
    try {
      await ownerClient.query('BEGIN');
      await ownerClient.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
      for (const [sql, error] of [
        ['DELETE FROM cargo_quotes WHERE order_id = $1', /no se borra/],
        ['UPDATE cargo_items SET quantity = 2 WHERE order_id = $1', /no cambia ni se borra/],
        ['DELETE FROM cargo_order_parties WHERE order_id = $1', /no cambia ni se borra/],
        ['UPDATE cargo_orders SET description = $$Otro$$ WHERE id = $1', /solo cambian su estado/],
        ['UPDATE cargo_quotes SET total = 1 WHERE order_id = $1', /solo se acepta/],
      ] as const) {
        await ownerClient.query('SAVEPOINT s');
        await expect(ownerClient.query(sql, [id])).rejects.toThrow(error);
        await ownerClient.query('ROLLBACK TO SAVEPOINT s');
      }
    } finally {
      await ownerClient.query('ROLLBACK');
      ownerClient.release();
    }
    expect(await dbError(a, `UPDATE cargo_orders SET status = 'CONTRACTED' WHERE id = $1`, [id])).toMatch(
      /no pasa de QUOTED a CONTRACTED/,
    );
    expect(await dbError(a, `UPDATE cargo_orders SET description = 'Otro' WHERE id = $1`, [id])).toMatch(
      /permission denied/,
    );
    expect(await dbError(a, `UPDATE cargo_quotes SET total = 1 WHERE order_id = $1`, [id])).toMatch(
      /permission denied/,
    );
    // La enviada no vuelve a enviada ni pasa a aceptada sin sus datos.
    expect(await dbError(a, `UPDATE cargo_quotes SET status = 'ACCEPTED' WHERE order_id = $1`, [id])).toMatch(
      /cargo_quotes_acceptance/,
    );
    // Dos enviadas a la vez: el índice único.
    expect(
      await dbError(
        a,
        `INSERT INTO cargo_quotes (id, tenant_id, order_id, version, route_id, pricing, computed_total, total,
                                   valid_until, issued_by_kind, issued_by_id, issued_at)
         SELECT gen_random_uuid(), tenant_id, order_id, 2, route_id, pricing, computed_total, total, valid_until,
                issued_by_kind, issued_by_id, now() FROM cargo_quotes WHERE order_id = $1`,
        [id],
      ),
    ).toMatch(/cargo_quotes_one_sent/);
    // Saltar un número.
    expect(
      await dbError(
        a,
        `UPDATE cargo_quotes SET status = 'SUPERSEDED', closed_at = now(), closed_by_kind = issued_by_kind,
                closed_by_id = issued_by_id WHERE order_id = $1;`,
        [id],
      ),
    ).toBeNull(); // Revertido: solo comprueba que la transición vale.
    expect(
      await dbError(
        a,
        `INSERT INTO cargo_quotes (id, tenant_id, order_id, version, route_id, pricing, computed_total, total,
                                   valid_until, issued_by_kind, issued_by_id, issued_at, status)
         SELECT gen_random_uuid(), tenant_id, order_id, 5, route_id, pricing, computed_total, total, valid_until,
                issued_by_kind, issued_by_id, now(), 'SENT' FROM cargo_quotes WHERE order_id = $1`,
        [id],
      ),
    ).toMatch(/sin saltos|cargo_quotes_one_sent/);
    // Al cerrar: un pedido sin partes ni renglones no se confirma; uno cotizado sin enviada, tampoco.
    expect(
      await dbError(
        a,
        `INSERT INTO cargo_orders (id, tenant_id, code, channel_id, origin_branch_id, destination_branch_id, item_count,
                                   description, created_by_kind, created_by_id, requested_at)
         VALUES (gen_random_uuid(), $1, '23456789AB', $2, $3, $4, 1, 'Pedido incompleto', 'MEMBERSHIP',
                 gen_random_uuid(), now())`,
        [a.id, counter, branch.pcl, branch.iqt],
        true,
      ),
    ).toMatch(/remitente y consignatario/);
    expect(
      await dbError(
        a,
        `UPDATE cargo_quotes SET status = 'REJECTED', close_reason = 'xxx', closed_at = now(),
                closed_by_kind = issued_by_kind, closed_by_id = issued_by_id WHERE order_id = $1 AND status = 'SENT'`,
        [id],
        true,
      ),
    ).toMatch(/no coincide con sus cotizaciones/);
    // CHECK del renglón: un vehículo sin placa.
    expect(
      await dbError(
        a,
        `INSERT INTO cargo_items (id, tenant_id, order_id, seq, kind, description, quantity, unit_weight_kg,
                                  length_cm, width_cm, height_cm, price_class_code, brand, model, color)
         VALUES (gen_random_uuid(), $1, $2, 9, 'CAR', 'Auto sin placa', 1, 1200, 400, 180, 150, 'AUTO', 'X', 'Y', 'Z')`,
        [a.id, id],
      ),
    ).toMatch(/cargo_items_vehicle/);
    // El panel de YEBO no ve pedidos ni personas (minimización).
    const office = testPool('backoffice', DB, 1);
    try {
      await expect(office.query('SELECT 1 FROM cargo_order_parties LIMIT 1')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await office.end();
    }
  });

  it('aislamiento: otra empresa no ve ni cotiza los pedidos de esta', async () => {
    const o = await ok();
    expectError(await as(b, 'get', `/api/v1/cargo-orders/${o.id}`), 404, 'NOT_FOUND');
    expect((await as(b, 'get', '/api/v1/cargo-orders')).body.orders).toEqual([]);
    expectError(await preview(o.id, {}, b), 404, 'NOT_FOUND');
    expectError(
      await as(b, 'post', `/api/v1/cargo-orders/${o.id}/cancel`, { reason: 'Ajeno' }),
      404,
      'NOT_FOUND',
    );
    const seen = await inTenant(b, (cl) => cl.query('SELECT count(*)::int AS n FROM cargo_orders'));
    expect(seen.rows[0].n).toBe(0);
  });

  it('permisos, módulos y estados: cada renglón exige su módulo; suspendida lee y no registra', async () => {
    const reader = await member('lector@carga-a.pe', ['cargo.read']);
    const nobody = await member('nadie@carga-a.pe', []);
    expectError(await as(a, 'get', '/api/v1/cargo-orders', undefined, nobody), 403, 'FORBIDDEN');
    expect((await as(a, 'get', '/api/v1/cargo-orders', undefined, reader)).status).toBe(200);
    expectError(await create({}, randomUUID(), a, reader), 403, 'FORBIDDEN');
    expectError(await as(a, 'get', '/api/v1/cargo-settings', undefined, reader), 403, 'FORBIDDEN');
    // Sin pasajes ni encomiendas.
    expectError(await as(a, 'get', '/api/v1/booking-desk/channels'), 403, 'MODULE_NOT_ENABLED');
    expectError(await as(a, 'get', '/api/v1/shipment-desk'), 403, 'MODULE_NOT_ENABLED');

    // B sin VEHICLE_TRANSPORT: la carga sí, los vehículos no. Sin CARGO tampoco: la ruta entera se cierra.
    const revoke = async (moduleCode: string) =>
      expect(
        (
          await asStaff('post', `/api/v1/platform/tenants/${b.id}/module-overrides`, {
            moduleCode,
            effect: 'REVOKE',
            reason: 'Prueba 10.1',
          })
        ).status,
      ).toBe(201);
    await revoke('VEHICLE_TRANSPORT');
    const bBranches = async () => {
      const mk = async (code: string, place: Place, rec: boolean, pick: boolean) => {
        const l = await as(b, 'post', '/api/v1/locations', { ...PLACES[place], ubigeo: null, region: null });
        const br = await as(b, 'post', '/api/v1/branches', {
          code,
          name: `Puerto ${code}`,
          locationId: l.body.id,
          address: 'Malecón 1',
          phones: [],
          isPickupPoint: pick,
          isReceptionPoint: rec,
        });
        return br.body.id as string;
      };
      const origin = await mk('PCL', 'pucallpa', true, false);
      const destination = await mk('IQT', 'iquitos', false, true);
      const ch = (await as(b, 'get', '/api/v1/sales-channels')).body.channels as {
        id: string;
        branchId: string;
      }[];
      return { origin, destination, channel: ch.find((c) => c.branchId === origin)?.id as string };
    };
    const bb = await bBranches();
    const inB = { channelId: bb.channel, originBranchId: bb.origin, destinationBranchId: bb.destination };
    expectError(await create({ ...inB, items: [truck()] }, randomUUID(), b), 403, 'MODULE_NOT_ENABLED');
    const goods = await create({ ...inB, items: [sacks()] }, randomUUID(), b);
    expect([goods.status, goods.body.error]).toEqual([201, undefined]);
    await revoke('CARGO');
    expectError(await as(b, 'get', '/api/v1/cargo-orders'), 403, 'MODULE_NOT_ENABLED');
    expectError(await as(b, 'get', '/api/v1/rate-tables'), 403, 'MODULE_NOT_ENABLED');

    // Suspendida: lee, calcula y anula; no registra, no cotiza ni anota aceptaciones.
    const o = await ok();
    await issue(o.id);
    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 10.1' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expect((await as(a, 'get', `/api/v1/cargo-orders/${o.id}`)).status).toBe(200);
      expect((await preview(o.id)).status).toBe(200);
      expectError(await create(), 403, 'TENANT_RESTRICTED');
      expectError(await issue(o.id), 403, 'TENANT_RESTRICTED');
      expectError(await accept(o.id, 1), 403, 'TENANT_RESTRICTED');
      const cancelled = await as(a, 'post', `/api/v1/cargo-orders/${o.id}/cancel`, { reason: 'Suspendida' });
      expect(cancelled.status).toBe(200);
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
  });
});
