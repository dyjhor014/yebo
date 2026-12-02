/**
 * Fase 9.1 · Tarifario de encomiendas (data-dictionary §9; F9-Q1 a F9-Q3 y F9-Q15). PostgreSQL y Redis reales, con una
 * empresa SOLO de encomiendas (módulo PARCELS, sin PASSENGERS): categorías, borrador con revisión, publicación y
 * vigencia, versiones inmutables, cotización con cada forma de cobro, concurrencia, reglas de la base (EXCLUDE, CHECK,
 * triggers y privilegios), aislamiento (RLS), permisos, módulo y estados del tenant.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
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

describe('Fase 9.1 · tarifario de encomiendas', () => {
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
    app = nest;
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length > 0) await redis.client.del(...keys);
    staff = (
      await seedPlatformSession(seed, { email: 'tarifario@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', {
      code: 'encomiendas',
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
    a = await company('encom-a', v.body.id);
    b = await company('encom-b', v.body.id);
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

  type RuleOver = object;
  const rule = (over: RuleOver = {}) => ({
    originLocationId: null,
    destinationLocationId: null,
    goodsCategoryId: null,
    rangeFrom: '0',
    rangeTo: null,
    pricePerKg: null,
    pricePerM3: null,
    pricePerPackage: null,
    fixedPrice: null,
    minCharge: null,
    ...over,
  });
  const draftOf = (rules: object[], over: object = {}) => ({
    chargeBasis: 'WEIGHT',
    volumetricFactor: null,
    weightStep: '0.001',
    volumeStep: '0.000001',
    amountStep: '0.01',
    minCharge: null,
    rules,
    ...over,
  });
  const perKg = (price: string, over: RuleOver = {}) => rule({ pricePerKg: price, ...over });
  const table = async (name: string): Promise<string> => {
    const res = await as(a, 'post', '/api/v1/rate-tables', { name });
    expect([res.status, res.body.error?.message]).toEqual([201, undefined]);
    return res.body.id;
  };
  const save = (id: string, revision: number | null, draft: object, c: Company = a) =>
    as(c, 'put', `/api/v1/rate-tables/${id}/draft`, { revision, draft });
  const publish = (id: string, revision: number, validFrom = day(0)) =>
    as(a, 'post', `/api/v1/rate-tables/${id}/draft/publish`, { revision, validFrom });
  /** Guarda y publica de una vez. */
  const released = async (id: string, draft: object, validFrom = day(0)) => {
    const saved = await save(id, null, draft);
    expect([saved.status, saved.body.error?.message]).toEqual([200, undefined]);
    const res = await publish(id, saved.body.revision, validFrom);
    expect([res.status, res.body.error?.message]).toEqual([200, undefined]);
    return res.body;
  };
  const box = (weightKg: string, size: number[] | null = null, goodsCategoryId: string | null = null) => ({
    weightKg,
    dimensions: size && { lengthCm: size[0], widthCm: size[1], heightCm: size[2] },
    goodsCategoryId,
  });
  const quote = (id: string, packages: object[], over: object = {}, c: Company = a, userId?: string) =>
    as(
      c,
      'post',
      `/api/v1/rate-tables/${id}/quote`,
      { originLocationId: loc.pucallpa, destinationLocationId: loc.iquitos, packages, ...over },
      userId,
    );
  const expectError = (res: request.Response, status: number, code: string, message?: string) => {
    expect([res.status, res.body.error?.code]).toEqual([status, code]);
    if (message !== undefined) expect(res.body.error.message).toBe(message);
  };
  const category = async (code: string, name: string, accepted = true): Promise<string> => {
    const res = await as(a, 'post', '/api/v1/goods-categories', { code, name, accepted });
    expect(res.status).toBe(201);
    return res.body.id;
  };
  let fragil = '';

  it('categorías: alta con código único que no cambia, editar, archivar y restaurar', async () => {
    fragil = await category('fragil', 'Frágil');
    const list = (await as(a, 'get', '/api/v1/goods-categories')).body.categories;
    expect(list).toEqual([{ id: fragil, code: 'FRAGIL', name: 'Frágil', accepted: true, archived: false }]);
    expectError(
      await as(a, 'post', '/api/v1/goods-categories', { code: 'FRAGIL', name: 'Otra', accepted: true }),
      409,
      'CONFLICT',
      'Ya hay una categoría con el código FRAGIL',
    );
    const put = (body: object) => as(a, 'put', `/api/v1/goods-categories/${fragil}`, body);
    expect((await put({ name: 'Muy frágil', accepted: true })).body.name).toBe('Muy frágil');
    expectError(await put({ name: 'x', accepted: true }), 400, 'VALIDATION_FAILED');
    expectError(await put({ name: 'Frágil', accepted: true, code: 'OTRO' }), 400, 'VALIDATION_FAILED');
    expect((await as(a, 'post', `/api/v1/goods-categories/${fragil}/archive`)).body.archived).toBe(true);
    expect((await as(a, 'post', `/api/v1/goods-categories/${fragil}/restore`)).body.archived).toBe(false);
    expectError(
      await as(a, 'put', `/api/v1/goods-categories/${randomUUID()}`, { name: 'Nada', accepted: true }),
      404,
      'NOT_FOUND',
    );
  });

  it('lugares para las reglas (9.6a): las ubicaciones activas, con rates.manage y sin locations.manage', async () => {
    const userId = (
      await seed.query<{ id: string }>(
        `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
         VALUES (gen_random_uuid(), 'tarifas@encom-a.pe', 'x', 'Tarifas', 'ACTIVE', now()) RETURNING id`,
      )
    ).rows[0]?.id as string;
    await seed.query(
      `WITH m AS (INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
                  VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id),
            r AS (INSERT INTO roles (id, tenant_id, name, updated_at) VALUES (gen_random_uuid(), $1, 'Tarifas', now()) RETURNING id),
            p AS (INSERT INTO role_permissions (tenant_id, role_id, permission_id)
                  SELECT $1, r.id, p.id FROM r, permissions p WHERE p.code = 'rates.manage')
       INSERT INTO membership_roles (tenant_id, membership_id, role_id) SELECT $1, m.id, r.id FROM m, r`,
      [a.id, userId],
    );
    const places = () => as(a, 'get', '/api/v1/rate-places', undefined, userId);
    expectError(await as(a, 'get', '/api/v1/locations', undefined, userId), 403, 'FORBIDDEN');
    const names = async () => (await places()).body.locations.map((l: { name: string }) => l.name);
    expect(await names()).toEqual(['Contamana', 'Iquitos', 'Pucallpa', 'Requena', 'Yurimaguas']);
    expect((await places()).body.locations[0]).toEqual({ id: loc.contamana, name: 'Contamana' });
    expect((await as(a, 'post', `/api/v1/locations/${loc.requena}/archive`)).status).toBe(200);
    expect(await names()).toEqual(['Contamana', 'Iquitos', 'Pucallpa', 'Yurimaguas']);
    expect((await as(a, 'post', `/api/v1/locations/${loc.requena}/restore`)).status).toBe(200);
  });

  it('borrador: se guarda entero con su revisión; si otro lo guardó antes, 409; se descarta', async () => {
    const id = await table('Nacional');
    expectError(
      await as(a, 'post', '/api/v1/rate-tables', { name: 'Nacional' }),
      409,
      'CONFLICT',
      'Ya hay un tarifario que se llama «Nacional»',
    );
    const first = await save(id, null, draftOf([perKg('2.5')]));
    expect([first.status, first.body.version, first.body.revision, first.body.phase]).toEqual([
      200,
      1,
      1,
      'DRAFT',
    ]);
    expect(first.body.rules[0]).toMatchObject({ pricePerKg: '2.50', rangeFrom: '0.000000', rangeTo: null });
    const stale = 'Otra persona cambió el borrador: vuelve a abrirlo antes de guardar';
    expectError(await save(id, null, draftOf([perKg('3')])), 409, 'CONFLICT', stale);
    // Cambiar la forma de cobro reemplaza todas las reglas.
    const second = await save(id, 1, draftOf([rule({ fixedPrice: '15' })], { chargeBasis: 'FIXED' }));
    expect([second.status, second.body.version, second.body.revision]).toEqual([200, 1, 2]);
    expectError(await publish(id, 1), 409, 'CONFLICT', stale);
    // Diez guardados a la vez con la misma revisión: uno.
    const race = await Promise.all(
      Array.from({ length: 10 }, (_, i) => save(id, 2, draftOf([perKg(`${i + 1}`)]))),
    );
    expect(race.filter((r) => r.status === 200)).toHaveLength(1);
    expect(race.filter((r) => r.status === 409)).toHaveLength(9);
    const seen = (await as(a, 'get', `/api/v1/rate-tables/${id}/versions/1`)).body;
    expect([seen.revision, seen.rules.length]).toEqual([3, 1]);
    // Dos primeros guardados a la vez: un solo borrador.
    const other = await table('Otro');
    const both = await Promise.all([1, 2].map((i) => save(other, null, draftOf([perKg(`${i}`)]))));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const gone = await as(a, 'post', `/api/v1/rate-tables/${other}/versions/1/cancel`);
    expect([gone.status, gone.body.phase]).toEqual([200, 'CANCELLED']);
    // El número de una descartada no se reutiliza.
    expect((await save(other, null, draftOf([perKg('1')]))).body.version).toBe(2);
    expectError(await as(a, 'get', `/api/v1/rate-tables/${other}/versions/9`), 404, 'NOT_FOUND');
    // Un número que no cabe en la base tampoco existe: no es un error interno.
    expectError(await as(a, 'get', `/api/v1/rate-tables/${other}/versions/99999999999`), 404, 'NOT_FOUND');
    expectError(
      await as(a, 'post', `/api/v1/rate-tables/${other}/versions/99999999999/cancel`),
      404,
      'NOT_FOUND',
    );
    expectError(await as(a, 'get', `/api/v1/rate-tables/${other}/versions/x`), 400, 'BAD_REQUEST');
  });

  it('validaciones del borrador: precios de la forma de cobro, rangos, pares, y ubicaciones y categorías de la empresa', async () => {
    const id = await table('Validaciones');
    const bad = async (draft: object, message?: string) =>
      expectError(await save(id, null, draft), 400, 'VALIDATION_FAILED', message);
    await bad(draftOf([]));
    await bad(draftOf([perKg('2')], { chargeBasis: 'VOLUME' }));
    await bad(draftOf([perKg('2')], { chargeBasis: 'GREATER_OF' }));
    await bad(draftOf([perKg('2', { rangeTo: '5' }), perKg('1', { rangeFrom: '4' })]));
    await bad(draftOf([perKg('2', { originLocationId: loc.pucallpa })]));
    await bad(draftOf([perKg('2')], { weightStep: '0.250' }));
    const where = 'Una de las ubicaciones de las reglas no es de la empresa o está archivada';
    await bad(
      draftOf([perKg('2', { originLocationId: randomUUID(), destinationLocationId: loc.iquitos })]),
      where,
    );
    await bad(
      draftOf([perKg('2', { goodsCategoryId: randomUUID() })]),
      'Una de las categorías de las reglas no es de la empresa o está archivada',
    );
    expectError(await publish(id, 1), 409, 'CONFLICT', 'No hay un borrador para publicar');
    // Entre guardar y publicar se archiva la categoría: no se publica.
    const temp = await category('TEMPORAL', 'Temporal');
    expect((await save(id, null, draftOf([perKg('2', { goodsCategoryId: temp })]))).status).toBe(200);
    await as(a, 'post', `/api/v1/goods-categories/${temp}/archive`);
    expectError(await publish(id, 1), 400, 'VALIDATION_FAILED');
    await as(a, 'post', `/api/v1/goods-categories/${temp}/restore`);
    expectError(await publish(id, 1, day(-1)), 400, 'VALIDATION_FAILED');
    expect((await publish(id, 1)).status).toBe(200);
  });

  it('vigencia: la publicada de inicio más reciente ya llegado; a igual inicio, la última; lo programado se anula', async () => {
    const id = await table('Vigencias');
    expectError(
      await quote(id, [box('1')]),
      409,
      'CONFLICT',
      `El tarifario no tiene una versión vigente el ${day(0).split('-').reverse().join('/')}`,
    );
    const price = async (date?: string) =>
      (await quote(id, [box('10')], date ? { date } : {})).body.total as string;
    await released(id, draftOf([perKg('1')]));
    expect(await price()).toBe('10.00');
    expectError(await quote(id, [box('1')], { date: day(-1) }), 409, 'CONFLICT');
    await released(id, draftOf([perKg('2')]), day(10));
    expect([await price(day(9)), await price(day(10)), await price(day(99))]).toEqual([
      '10.00',
      '20.00',
      '20.00',
    ]);
    // Un error se corrige el mismo día con otra versión.
    const fix = await released(id, draftOf([perKg('1.5')]));
    expect([fix.version, fix.phase]).toEqual([3, 'CURRENT']);
    expect([await price(), await price(day(9)), await price(day(10))]).toEqual(['15.00', '15.00', '20.00']);
    const phases = async () =>
      (await as(a, 'get', `/api/v1/rate-tables/${id}`)).body.versions.map(
        (v: { version: number; phase: string }) => `${v.version} ${v.phase}`,
      );
    expect(await phases()).toEqual(['3 CURRENT', '2 SCHEDULED', '1 PAST']);
    const cancel = (v: number) => as(a, 'post', `/api/v1/rate-tables/${id}/versions/${v}/cancel`);
    expectError(await cancel(3), 409, 'CONFLICT', 'Esa versión ya empezó: publica otra en vez de anularla');
    expectError(await cancel(1), 409, 'CONFLICT');
    expect((await cancel(2)).body.phase).toBe('CANCELLED');
    expectError(await cancel(2), 409, 'CONFLICT', 'Esa versión ya está anulada');
    expect(await price(day(10))).toBe('15.00');
    // El borrador se prueba sin publicarlo.
    expectError(
      await quote(id, [box('1')], { draft: true }),
      409,
      'CONFLICT',
      'El tarifario no tiene un borrador',
    );
    await save(id, null, draftOf([perKg('9')]));
    expect((await quote(id, [box('10')], { draft: true })).body.total).toBe('90.00');
    expect(await price()).toBe('15.00');
    // Publicar a la vez: una.
    const twice = await Promise.all([publish(id, 1), publish(id, 1)]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('cotizar con cada forma de cobro (cifras a mano) y con la regla más específica', async () => {
    const id = await table('Formas de cobro');
    // 12 kg reales y 60 000 cm³ (0,06 m³).
    const parcel = [box('12', [50, 40, 30])];
    const cases: [string, object, object, string][] = [
      ['WEIGHT', { pricePerKg: '2.50' }, {}, '30.00'],
      ['VOLUME', { pricePerM3: '400' }, {}, '24.00'],
      ['GREATER_OF', { pricePerKg: '2.50' }, { volumetricFactor: 4000 }, '37.50'],
      ['SUM', { pricePerKg: '1', pricePerM3: '400' }, {}, '36.00'],
      ['PER_PACKAGE', { pricePerPackage: '18' }, {}, '18.00'],
      ['FIXED', { fixedPrice: '20' }, {}, '20.00'],
    ];
    for (const [chargeBasis, prices, over, total] of cases) {
      const v = await released(id, draftOf([rule(prices)], { chargeBasis, ...over }));
      const q = await quote(id, parcel);
      expect([chargeBasis, q.body.total, q.body.version, q.body.currency]).toEqual([
        chargeBasis,
        total,
        v.version,
        'PEN',
      ]);
    }
    const to = { originLocationId: loc.pucallpa, destinationLocationId: loc.iquitos };
    await released(
      id,
      draftOf(
        [
          perKg('1'),
          perKg('2', { ...to, rangeTo: '20' }),
          perKg('3', { ...to, goodsCategoryId: fragil, minCharge: '50' }),
        ],
        { minCharge: '5', amountStep: '0.50' },
      ),
    );
    const q = await quote(id, [box('10.2'), box('4', null, fragil)]);
    expect(q.body).toMatchObject({
      lines: [
        { goodsCategoryId: null, packages: 1, billedKg: '10.200', computed: '20.40', amount: '20.40' },
        { goodsCategoryId: fragil, computed: '12.00', minApplied: true, amount: '50.00' },
      ],
      subtotal: '70.40',
      total: '70.50',
    });
    expect((await quote(id, [box('30')])).body.total).toBe('30.00');
    expect(
      (await quote(id, [box('1')], { originLocationId: loc.iquitos, destinationLocationId: loc.pucallpa }))
        .body,
    ).toMatchObject({
      subtotal: '1.00',
      minApplied: true,
      total: '5.00',
    });
  });

  it('cotizar, errores: medidas, sin regla, categoría no aceptada o archivada, ubicaciones y tarifario archivado', async () => {
    const id = await table('Errores');
    await released(id, draftOf([rule({ pricePerM3: '100', rangeTo: '1' })], { chargeBasis: 'VOLUME' }));
    expectError(
      await quote(id, [box('1', [10, 10, 10]), box('2')]),
      400,
      'VALIDATION_FAILED',
      'Faltan las medidas del bulto 2: este tarifario cobra el volumen',
    );
    expectError(
      await quote(id, [box('1', [200, 100, 100], fragil)]),
      409,
      'CONFLICT',
      'No hay tarifa de Pucallpa a Iquitos para «Muy frágil» con ese peso o volumen',
    );
    const armas = await category('ARMAS', 'Armas', false);
    expectError(
      await quote(id, [box('1', [1, 1, 1], armas)]),
      409,
      'CONFLICT',
      'La empresa no recibe «Armas»',
    );
    await as(a, 'post', `/api/v1/goods-categories/${armas}/archive`);
    expectError(await quote(id, [box('1', [1, 1, 1], armas)]), 400, 'VALIDATION_FAILED');
    expectError(
      await quote(id, [box('1', [1, 1, 1])], { destinationLocationId: randomUUID() }),
      400,
      'VALIDATION_FAILED',
      'El origen o el destino no es una ubicación activa de la empresa',
    );
    expectError(
      await quote(id, [box('1')], { destinationLocationId: loc.pucallpa }),
      400,
      'VALIDATION_FAILED',
    );
    expect((await as(a, 'post', `/api/v1/rate-tables/${id}/archive`)).body.archived).toBe(true);
    expectError(await quote(id, [box('1', [1, 1, 1])]), 409, 'CONFLICT', 'El tarifario está archivado');
    expectError(await save(id, null, draftOf([perKg('1')])), 409, 'CONFLICT');
    expect((await as(a, 'post', `/api/v1/rate-tables/${id}/restore`)).body.archived).toBe(false);
    expect((await quote(id, [box('1', [10, 10, 10])])).status).toBe(200);
    expect((await as(a, 'put', `/api/v1/rate-tables/${id}`, { name: 'Con errores' })).body.name).toBe(
      'Con errores',
    );
    expectError(await as(a, 'put', `/api/v1/rate-tables/${id}`, { name: 'Otro' }), 409, 'CONFLICT');
    expectError(await as(a, 'get', '/api/v1/rate-tables/nada'), 404, 'NOT_FOUND');
  });

  it('reglas de la base: publicada no cambia, precios de la forma de cobro, rangos, CHECK y privilegios', async () => {
    const id = await table('Base');
    const v = await released(id, draftOf([perKg('1')]));
    const d = (await save(id, null, draftOf([perKg('2')]))).body;
    const attempt = (sql: string, params: unknown[] = []) =>
      inTenant(a, (c) => c.query(sql, params)).then(
        () => 'ok',
        (e: { code?: string }) => e.code,
      );
    // Publicada: ni ella ni sus reglas.
    expect(await attempt(`UPDATE rate_table_versions SET min_charge = 5 WHERE id = $1`, [v.id])).toBe(
      'P0001',
    );
    expect(
      await attempt(
        `UPDATE rate_table_versions SET status = 'DRAFT', valid_from = NULL, published_at = NULL WHERE id = $1`,
        [v.id],
      ),
    ).toBe('P0001');
    expect(await attempt(`DELETE FROM rate_rules WHERE version_id = $1`, [v.id])).toBe('P0001');
    const insert = `INSERT INTO rate_rules (id, tenant_id, version_id, seq, range_from, range_to, price_per_kg)
                    VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)`;
    expect(await attempt(insert, [a.id, v.id, 9, 100, 200, 1])).toBe('P0001');
    // Borrador: rangos que se cruzan, precio cero y rango al revés.
    expect(await attempt(insert, [a.id, d.id, 9, 100, 200, 1])).toBe('23P01');
    expect(await attempt(`UPDATE rate_rules SET price_per_kg = 1 WHERE version_id = $1`, [d.id])).toBe(
      '42501',
    );
    const clean = `DELETE FROM rate_rules WHERE version_id = '${d.id}';`;
    const withClean = (sql: string) => attempt(clean + sql);
    const row = (cols: string, vals: string) =>
      `INSERT INTO rate_rules (id, tenant_id, version_id, seq, ${cols}) VALUES (gen_random_uuid(), '${a.id}', '${d.id}', 0, ${vals});`;
    expect(await withClean(row('range_from, price_per_kg', '0, 0'))).toBe('23514');
    expect(await withClean(row('range_from, range_to, price_per_kg', '5, 5, 1'))).toBe('23514');
    expect(
      await withClean(row('range_from, price_per_kg, origin_location_id', `0, 1, '${loc.pucallpa}'`)),
    ).toBe('23514');
    // Publicar sin reglas o con precios de otra forma de cobro.
    const pub = `UPDATE rate_table_versions SET status = 'PUBLISHED', valid_from = current_date, published_at = now() WHERE id = '${d.id}';`;
    expect(await attempt(pub)).toBe('ok');
    expect(await withClean(pub)).toBe('P0001');
    expect(await withClean(row('range_from, fixed_price', '0, 9') + pub)).toBe('P0001');
    expect(
      await attempt(`UPDATE rate_table_versions SET charge_basis = 'FIXED' WHERE id = '${d.id}';` + pub),
    ).toBe('P0001');
    expect(
      await attempt(`UPDATE rate_table_versions SET volumetric_factor = 5000 WHERE id = $1`, [d.id]),
    ).toBe('23514');
    expect(await attempt(`UPDATE rate_table_versions SET amount_step = 0.25 WHERE id = $1`, [d.id])).toBe(
      '23514',
    );
    expect(await attempt(`UPDATE rate_table_versions SET status = 'PUBLISHED' WHERE id = $1`, [d.id])).toBe(
      '23514',
    );
    // Un borrador por tarifario, y una versión nace en borrador.
    const version = (status: string, n: number) =>
      attempt(
        `INSERT INTO rate_table_versions (id, tenant_id, rate_table_id, version, status, charge_basis, weight_step, volume_step, amount_step, valid_from, published_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4::rate_version_status, 'WEIGHT', 1, 0.1, 0.1, CASE WHEN $5 THEN current_date END, CASE WHEN $5 THEN now() END)`,
        [a.id, id, n, status, status === 'PUBLISHED'],
      );
    expect(await version('DRAFT', 9)).toBe('23505');
    expect(await version('PUBLISHED', 9)).toBe('P0001');
    // Privilegios: sin borrar tarifarios ni cambiar números o códigos.
    expect(await attempt(`DELETE FROM rate_tables WHERE id = $1`, [id])).toBe('42501');
    expect(await attempt(`UPDATE rate_table_versions SET version = 8 WHERE id = $1`, [d.id])).toBe('42501');
    expect(await attempt(`UPDATE goods_categories SET code = 'OTRO' WHERE id = $1`, [fragil])).toBe('42501');
  });

  it('publicar y escribir reglas a la vez: la base no deja entrar una regla en una versión publicada', async () => {
    const id = await table('Carrera');
    const d = (await save(id, null, draftOf([perKg('1', { rangeTo: '10' })]))).body;
    const pool = testPool('app', DB, 2);
    const [one, two] = await Promise.all([pool.connect(), pool.connect()]);
    try {
      for (const c of [one, two]) {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
      }
      await one.query(
        `UPDATE rate_table_versions SET status = 'PUBLISHED', valid_from = current_date, published_at = now() WHERE id = $1`,
        [d.id],
      );
      const late = two
        .query(
          `INSERT INTO rate_rules (id, tenant_id, version_id, seq, range_from, price_per_kg) VALUES (gen_random_uuid(), $1, $2, 1, 10, 1)`,
          [a.id, d.id],
        )
        .then(
          () => 'ok',
          (e: { code?: string }) => e.code,
        );
      await new Promise((r) => setTimeout(r, 200));
      await one.query('COMMIT');
      expect(await late).toBe('P0001');
      await two.query('ROLLBACK');
    } finally {
      one.release();
      two.release();
      await pool.end();
    }
    expect((await as(a, 'get', `/api/v1/rate-tables/${id}/versions/1`)).body.rules).toHaveLength(1);
  });

  it('aislamiento: otra empresa no ve, no cotiza ni usa ubicaciones o categorías ajenas; RLS sin filas', async () => {
    const id = (await as(a, 'get', '/api/v1/rate-tables')).body.tables[0].id as string;
    expect((await as(b, 'get', '/api/v1/rate-tables')).body.tables).toEqual([]);
    expect((await as(b, 'get', '/api/v1/goods-categories')).body.categories).toEqual([]);
    expect((await as(b, 'get', '/api/v1/rate-places')).body).toEqual({ locations: [] });
    expectError(await as(b, 'get', `/api/v1/rate-tables/${id}`), 404, 'NOT_FOUND');
    expectError(await quote(id, [box('1')], {}, b), 404, 'NOT_FOUND');
    expectError(await save(id, null, draftOf([perKg('1')]), b), 404, 'NOT_FOUND');
    expectError(await as(b, 'post', `/api/v1/rate-tables/${id}/archive`), 404, 'NOT_FOUND');
    expectError(await as(b, 'post', `/api/v1/goods-categories/${fragil}/archive`), 404, 'NOT_FOUND');
    const mine = (await as(b, 'post', '/api/v1/rate-tables', { name: 'Nacional' })).body.id as string;
    const pair = { originLocationId: loc.pucallpa, destinationLocationId: loc.iquitos };
    expectError(await save(mine, null, draftOf([perKg('1', pair)]), b), 400, 'VALIDATION_FAILED');
    expectError(
      await save(mine, null, draftOf([perKg('1', { goodsCategoryId: fragil })]), b),
      400,
      'VALIDATION_FAILED',
    );
    for (const t of ['goods_categories', 'rate_table_versions', 'rate_rules']) {
      const n = await inTenant(
        b,
        async (c) => (await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n,
      );
      expect([t, n]).toEqual([t, 0]);
    }
  });

  it('permisos, módulo y estados: sin rates.manage, 403; sin PARCELS, MODULE_NOT_ENABLED; suspendida lee y no configura', async () => {
    const id = (await as(a, 'get', '/api/v1/rate-tables')).body.tables[0].id as string;
    const userId = (
      await seed.query<{ id: string }>(
        `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
         VALUES (gen_random_uuid(), 'almacen@encom-a.pe', 'x', 'Almacén', 'ACTIVE', now()) RETURNING id`,
      )
    ).rows[0]?.id as string;
    await seed.query(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at) VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now())`,
      [a.id, userId],
    );
    expectError(await as(a, 'get', '/api/v1/rate-tables', undefined, userId), 403, 'FORBIDDEN');
    expectError(await as(a, 'get', '/api/v1/rate-places', undefined, userId), 403, 'FORBIDDEN');
    expectError(await quote(id, [box('1')], {}, a, userId), 403, 'FORBIDDEN');
    expect((await http().get('/api/v1/rate-tables').set('Host', a.host)).status).toBe(401);
    // La empresa solo de encomiendas no tiene la venta de pasajes.
    expectError(await as(a, 'get', '/api/v1/booking-desk/channels'), 403, 'MODULE_NOT_ENABLED');
    const override = await asStaff('post', `/api/v1/platform/tenants/${b.id}/module-overrides`, {
      moduleCode: 'PARCELS',
      effect: 'REVOKE',
      reason: 'Prueba 9.1',
    });
    expect(override.status).toBe(201);
    expectError(await as(b, 'get', '/api/v1/rate-tables'), 403, 'MODULE_NOT_ENABLED');
    expectError(await as(b, 'get', '/api/v1/goods-categories'), 403, 'MODULE_NOT_ENABLED');
    expectError(await as(b, 'get', '/api/v1/rate-places'), 403, 'MODULE_NOT_ENABLED');
    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 9.1' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expect((await as(a, 'get', '/api/v1/rate-tables')).status).toBe(200);
      expect((await as(a, 'get', '/api/v1/rate-places')).status).toBe(200);
      expect((await quote(id, [box('1')], { draft: true })).body.error?.code).not.toBe('TENANT_RESTRICTED');
      expectError(await as(a, 'post', '/api/v1/rate-tables', { name: 'Nueva' }), 403, 'TENANT_RESTRICTED');
      expectError(await save(id, null, draftOf([perKg('1')])), 403, 'TENANT_RESTRICTED');
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
  });
});
