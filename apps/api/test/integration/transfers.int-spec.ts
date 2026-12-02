/**
 * Fase 9.3 · Almacenes y traslados (main-flows F4; F9-Q7, Q8, Q12 y Q13). PostgreSQL y Redis reales, con una empresa SOLO de
 * encomiendas: almacenes, traslados con y sin viaje, bodega por tramo, conciliación e incidencias, salida del viaje,
 * concurrencia, reglas de la base, aislamiento, permisos, ámbito y estados.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  SENDER_DECLARATION,
  TransferDeskTripsResponseSchema,
  TransferSchema,
  TransfersResponseSchema,
  emptyLayout,
  pooledZone,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import request from 'supertest';
import sharp from 'sharp';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/common/http/configure-app';
import { parseEnv } from '../../src/config/env';
import { InventoryService } from '../../src/modules/inventory/inventory.service';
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

describe('Fase 9.3 · almacenes y traslados', () => {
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
      await seedPlatformSession(seed, { email: 'traslados@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', {
      code: 'traslados',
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
    a = await company('tras-a', v.body.id);
    b = await company('tras-b', v.body.id);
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

  const wh: Record<'pcl' | 'con' | 'iqt' | 'depot', string> = { pcl: '', con: '', iqt: '', depot: '' };
  const branch: Record<'pcl' | 'con' | 'iqt', string> = { pcl: '', con: '', iqt: '' };
  let counter = '';
  let tableId = '';
  let routeId = '';
  let vehicleId = '';
  let vehicle2 = '';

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
  const day = (offset: number) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  type Parcel = { id: string; code: string; label: string; packages: { id: string; label: string }[] };
  /** Una encomienda de Pucallpa a Iquitos con un bulto por peso; medidas de 1 m³ salvo `null`. */
  const parcel = async (
    weights: string[],
    dimensions: object | null = { lengthCm: 100, widthCm: 100, heightCm: 100 },
  ): Promise<Parcel> => {
    const party = (docNumber: string) => ({
      docType: 'DNI',
      docNumber,
      givenNames: 'Rosa',
      lastNames: 'Pinedo',
      phone: '987654321',
    });
    const total = weights.reduce((s, w) => s + Number(w), 0).toFixed(2);
    const res = await http()
      .post('/api/v1/shipments')
      .set('Host', a.host)
      .set('Cookie', await cookie(a))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', randomUUID())
      .send({
        channelId: counter,
        originBranchId: branch.pcl,
        destinationBranchId: branch.iqt,
        rateTableId: tableId,
        packages: weights.map((weightKg) => ({
          weightKg,
          dimensions,
          goodsCategoryId: null,
          description: null,
        })),
        sender: party('45678912'),
        recipient: party('11112222'),
        description: 'Ropa',
        observations: null,
        declaredValue: null,
        declarationVersion: SENDER_DECLARATION.version,
        expectedTotal: total,
        paymentMode: 'ORIGIN',
        payments: [{ method: 'CASH', walletBrand: null, amount: total, reference: null, provider: null }],
        pin: null,
      });
    return okBody(res);
  };
  const status = async (p: Parcel) => (await get(`shipments/${p.id}`)).status as string;
  const draft = async (over: object = {}) =>
    okBody(
      await post('transfers', {
        originWarehouseId: wh.pcl,
        destinationWarehouseId: wh.iqt,
        trip: null,
        carrier: 'Camión propio',
        observations: null,
        ...over,
      }),
    );
  const load = (id: string, code: string) => post(`transfers/${id}/packages`, { code });
  const act = (id: string, action: string, body: object = {}) => post(`transfers/${id}/${action}`, body);
  const scan = (id: string, code: string, condition = 'OK', notes: string | null = null) =>
    act(id, 'receive', { code, condition, notes });
  /** Borrador con esa carga, listo y (sin viaje) despachado. */
  const sent = async (codes: string[], over: object = {}) => {
    const t = await draft(over);
    for (const c of codes) okBody(await load(t.id, c));
    okBody(await act(t.id, 'ready'));
    return okBody(await act(t.id, 'dispatch'));
  };
  const items = (t: { items: { label: string; status: string }[] }) => t.items.map((i) => i.status);
  const stored = async (w: string) =>
    ((await get(`warehouses/${w}/packages`)).packages as { label: string }[]).map((p) => p.label);
  let trips = 0;
  /** Local de Lima a `hours` horas de ahora (`AAAA-MM-DDTHH:mm`). */
  const soon = (hours: number) => new Date(Date.now() + (hours - 5) * 3_600_000).toISOString().slice(0, 16);
  /** Sin `departure`, un viaje lejano; con ella, uno que ya se puede registrar que salió. */
  const openTrip = async (departure?: string, vehicle = vehicleId) => {
    trips += 1;
    const trip = okBody(
      await post('trips', {
        routeId,
        departureLocal: departure ?? `${day(5 * trips + 5)}T08:00`,
        vehicleId: vehicle,
        layout: null,
        minPassengers: null,
        confirmationDeadlineLocal: null,
      }),
    );
    okBody(await post(`trips/${trip.id}/open`));
    return trip as { id: string; code: string };
  };
  const onTrip = (trip: { id: string }, fromSeq = 0, toSeq = 2) => ({
    trip: { tripId: trip.id, fromSeq, toSeq, zoneCode: 'BODEGA' },
    carrier: null,
  });
  const hold = async (trip: { id: string }, dimension: string) =>
    (
      (await get(`trips/${trip.id}/availability`)).pools as {
        dimension: string;
        zoneCode: string;
        used: number[];
      }[]
    ).find((p) => p.zoneCode === 'BODEGA' && p.dimension === dimension)?.used;
  const reconciled = async () => {
    const cls = app.get(ClsService);
    const rows = await cls.run(async () => {
      cls.set('tenantId', a.id);
      return app.get(InventoryService).reconciliation();
    });
    expect(rows).toEqual([]);
  };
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

  it('almacenes: uno por sucursal, con ella; los demás, en una sucursal o una ubicación', async () => {
    for (const [key, place] of [
      ['pcl', 'pucallpa'],
      ['con', 'contamana'],
      ['iqt', 'iquitos'],
    ] as const) {
      const res = await post('branches', {
        code: key,
        name: `Agencia ${key.toUpperCase()}`,
        locationId: loc[place],
        address: 'Jr. Uno 123',
        phones: [],
        isPickupPoint: true,
        isReceptionPoint: true,
      });
      branch[key] = okBody(res).id;
    }
    const list = (await get('warehouses')).warehouses as {
      id: string;
      code: string;
      branchId: string;
      kind: string;
      locationName: string;
      packages: number;
    }[];
    expect(list.map((w) => [w.code, w.kind, w.locationName, w.packages])).toEqual([
      ['ALM-CON', 'AGENCY', 'Contamana', 0],
      ['ALM-IQT', 'AGENCY', 'Iquitos', 0],
      ['ALM-PCL', 'AGENCY', 'Pucallpa', 0],
    ]);
    for (const key of ['pcl', 'con', 'iqt'] as const)
      wh[key] = list.find((w) => w.branchId === branch[key])?.id as string;
    // 9.6a: dónde puede estar uno nuevo; solo lo activo.
    const places = await get('warehouse-places');
    expect(places.branches).toEqual(
      (['con', 'iqt', 'pcl'] as const).map((k, i) => ({
        id: branch[k],
        code: k.toUpperCase(),
        name: `Agencia ${k.toUpperCase()}`,
        locationName: ['Contamana', 'Iquitos', 'Pucallpa'][i],
      })),
    );
    expect(places.locations).toContainEqual({ id: loc.yurimaguas, name: 'Yurimaguas' });
    okBody(await post(`locations/${loc.yurimaguas}/archive`));
    expect((await get('warehouse-places')).locations).not.toContainEqual({
      id: loc.yurimaguas,
      name: 'Yurimaguas',
    });
    okBody(await post(`locations/${loc.yurimaguas}/restore`));
    const spare = okBody(
      await post('branches', {
        code: 'temp',
        name: 'Agencia Temporal',
        locationId: loc.contamana,
        address: 'Jr. Dos 2',
        phones: [],
        isPickupPoint: false,
        isReceptionPoint: false,
      }),
    );
    okBody(await post(`branches/${spare.id}/archive`));
    expect((await get('warehouse-places')).branches).toHaveLength(3);
    const make = (over: object = {}) =>
      post('warehouses', {
        code: 'dep-1',
        name: 'Depósito',
        kind: 'DEPOT',
        branchId: null,
        locationId: loc.yurimaguas,
        ...over,
      });
    const depot = okBody(await make());
    wh.depot = depot.id;
    expect([depot.code, depot.locationName, depot.branchId]).toEqual(['DEP-1', 'Yurimaguas', null]);
    expectError(await make(), 409, 'CONFLICT', 'Ya hay un almacén con el código DEP-1');
    expectError(await make({ code: 'ALM-X' }), 400, 'VALIDATION_FAILED');
    expectError(await make({ code: 'D2', branchId: branch.pcl }), 400, 'VALIDATION_FAILED');
    expectError(
      await make({ code: 'D2', locationId: randomUUID() }),
      400,
      'VALIDATION_FAILED',
      'La ubicación no es de la empresa o está archivada',
    );
    expect(
      okBody(await as(a, 'put', `/api/v1/warehouses/${wh.depot}`, { name: 'Depósito Yurimaguas' })).name,
    ).toBe('Depósito Yurimaguas');
    expect(okBody(await post(`warehouses/${wh.depot}/archive`)).archived).toBe(true);
    expect(okBody(await post(`warehouses/${wh.depot}/restore`)).archived).toBe(false);
    expectError(
      await post(`warehouses/${wh.pcl}/archive`),
      409,
      'CONFLICT',
      'El almacén de una sucursal se archiva con ella',
    );

    // Lo demás para probar: mostrador, tarifario de S/ 1 por kg, ruta, lancha con bodega.
    counter = ((await get('sales-channels')).channels as { id: string; branchId: string }[]).find(
      (c) => c.branchId === branch.pcl,
    )?.id as string;
    tableId = okBody(await post('rate-tables', { name: 'General' })).id;
    const rule = {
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
          rules: [rule],
        },
      }),
    );
    okBody(await post(`rate-tables/${tableId}/draft/publish`, { revision: 1, validFrom: day(0) }));
    const stop = (place: Place, offsetMinutes: number, over: object = {}) => ({
      locationId: loc[place],
      offsetMinutes,
      dwellMinutes: 0,
      allowsBoarding: true,
      allowsAlighting: true,
      pathToNext: null,
      ...over,
    });
    routeId = okBody(
      await post('routes', {
        code: 'PCL-IQT',
        name: 'Pucallpa – Iquitos',
        modality: 'RIVER',
        stops: [
          stop('pucallpa', 0, { allowsAlighting: false }),
          stop('contamana', 720),
          stop('iquitos', 2160, { allowsBoarding: false }),
        ],
      }),
    ).id;
    const document = {
      ...emptyLayout('RIVER'),
      zones: [
        pooledZone('BODEGA', 'Bodega', 'HOLD', 'PARCEL', { x: 0, y: 0, w: 10, h: 10 }, [
          { dimension: 'WEIGHT_KG', value: 100 },
          { dimension: 'VOLUME_M3', value: 10 },
        ]),
      ],
      totalPersons: 4,
    };
    const layout = okBody(
      await post('layouts', { name: 'Lancha de carga', modality: 'RIVER', vehicleTypeId: null, document }),
    );
    okBody(await post(`layouts/${layout.layoutId}/publish`));
    const type = okBody(
      await post('vehicle-types', { name: 'Lancha', modality: 'RIVER', catalogCode: null }),
    );
    const boat = async (code: string) => {
      const id = okBody(
        await post('vehicles', {
          code,
          name: code,
          vehicleTypeId: type.id,
          registration: code,
          status: 'ACTIVE',
          ownership: 'OWN',
          nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
          features: [],
        }),
      ).id as string;
      okBody(
        await post(`vehicles/${id}/layout-assignments`, {
          layoutId: layout.layoutId,
          version: 1,
          validFrom: day(0),
          validTo: null,
        }),
      );
      return id;
    };
    vehicleId = await boat('LANCHA-01');
    vehicle2 = await boat('LANCHA-02');
  });

  it('sin viaje: se carga, se despacha y se recibe; el envío dice dónde va', async () => {
    const p = await parcel(['2', '3']);
    expect([await status(p), await stored(wh.pcl)]).toEqual(['RECEIVED', p.packages.map((x) => x.label)]);
    const t = await draft();
    expect([t.status, t.label, t.packages, t.carrier]).toEqual([
      'DRAFT',
      `TR-${t.code.slice(0, 4)}-${t.code.slice(4)}`,
      0,
      'Camión propio',
    ]);
    expectError(await act(t.id, 'ready'), 409, 'CONFLICT', 'El traslado no tiene bultos');
    // Con la etiqueta dictada, uno; con el código del envío, los que faltan. Escanear dos veces no es un error.
    expect(
      okBody(await load(t.id, p.packages[1]?.label.toLowerCase().replace(/-/g, ' ') as string)).items,
    ).toHaveLength(1);
    expect(okBody(await load(t.id, p.packages[1]?.label as string)).items).toHaveLength(1);
    const loaded = okBody(await load(t.id, p.label));
    expect([loaded.items.length, loaded.weightKg, loaded.volumeM3]).toEqual([2, '5.000', '2.000000']);
    expect(await stored(wh.pcl)).toEqual([]);
    okBody(await act(t.id, 'packages/remove', { packageId: p.packages[0]?.id }));
    expectError(
      await act(t.id, 'packages/remove', { packageId: p.packages[0]?.id }),
      409,
      'CONFLICT',
      'Ese bulto no está en la carga',
    );
    okBody(await load(t.id, p.packages[0]?.label as string));
    const wrong = p.packages[0]?.label.replace(/.(?=-01$)/, (c) => (c === '2' ? '3' : '2')) as string;
    expectError(
      await load(t.id, wrong),
      400,
      'VALIDATION_FAILED',
      'Ese código no es de una encomienda: vuelve a escanearlo',
    );
    expectError(await load(t.id, `${p.label}-03`), 404, 'NOT_FOUND', 'Ese bulto no existe');
    const other = await draft();
    expectError(await load(other.id, p.label), 409, 'CONFLICT', `Ya va en el traslado ${t.label}`);
    const far = await draft({ originWarehouseId: wh.con });
    expectError(await load(far.id, p.label), 409, 'CONFLICT', `Ya va en el traslado ${t.label}`);
    const elsewhere = await parcel(['1']);
    expectError(
      await load(far.id, elsewhere.label),
      409,
      'CONFLICT',
      'No está en el almacén de origen de este traslado',
    );
    expectError(await act(t.id, 'dispatch'), 409, 'CONFLICT', 'El traslado está en borrador');
    okBody(await act(t.id, 'ready'));
    expectError(await load(t.id, p.label), 409, 'CONFLICT', 'El traslado está listo: ábrelo para cambiarlo');
    expectError(await scan(t.id, p.label), 409, 'CONFLICT', 'El traslado está listo: ábrelo para cambiarlo');
    okBody(await act(t.id, 'reopen'));
    okBody(await act(t.id, 'ready'));
    expect(await status(p)).toBe('RECEIVED');
    expect(okBody(await act(t.id, 'dispatch')).status).toBe('IN_TRANSIT');
    expect(await status(p)).toBe('IN_TRANSIT');
    expectError(
      await act(t.id, 'cancel', { reason: 'Prueba' }),
      409,
      'CONFLICT',
      'El traslado está en camino',
    );
    okBody(await scan(t.id, p.packages[0]?.label as string));
    expect(await status(p)).toBe('IN_TRANSIT');
    expect(items(okBody(await scan(t.id, p.packages[0]?.label as string)))).toEqual(
      expect.arrayContaining(['RECEIVED', 'PENDING']),
    );
    okBody(await scan(t.id, p.packages[1]?.label as string));
    expect(await status(p)).toBe('READY_FOR_PICKUP');
    const closed = okBody(await act(t.id, 'close'));
    expect([closed.status, items(closed)]).toEqual(['RECEIVED', ['RECEIVED', 'RECEIVED']]);
    expectError(await act(t.id, 'close'), 409, 'CONFLICT', 'El traslado ya está recibido');
    expect((await stored(wh.iqt)).sort()).toEqual(p.packages.map((x) => x.label));
    expect(
      (await get(`shipments/${p.id}`)).packages.map((x: { status: string; warehouse: { name: string } }) => [
        x.status,
        x.warehouse.name,
      ]),
    ).toEqual([
      ['STORED', 'Almacén Agencia IQT'],
      ['STORED', 'Almacén Agencia IQT'],
    ]);
    // Por partes y con escala: en otro almacén, IN_WAREHOUSE; una parte en destino, ARRIVED.
    const q = await parcel(['1', '1']);
    const hop = await sent([q.label], { destinationWarehouseId: wh.depot });
    okBody(await scan(hop.id, q.label));
    expect(await status(q)).toBe('IN_WAREHOUSE');
    okBody(await act(hop.id, 'close'));
    const last = await sent([q.packages[0]?.label as string], { originWarehouseId: wh.depot });
    okBody(await scan(last.id, q.label));
    expect(await status(q)).toBe('ARRIVED');
    okBody(await act(last.id, 'close'));
    await post(`transfers/${other.id}/cancel`, { reason: 'No se usó' });
    await post(`transfers/${far.id}/cancel`, { reason: 'No se usó' });
  });

  it('dañado, faltante, perdido, de más y aparecido, con sus incidencias', async () => {
    const p = await parcel(['1', '1', '1', '1']);
    const extra = await parcel(['1']);
    const t = await sent([p.label]);
    const [ok, bad, gone, late] = p.packages.map((x) => x.label) as [string, string, string, string];
    expectError(await scan(t.id, bad, 'DAMAGED'), 400, 'VALIDATION_FAILED');
    okBody(await scan(t.id, ok));
    const scanned = TransferSchema.parse(okBody(await scan(t.id, bad, 'DAMAGED', 'Caja abierta')));
    // 9.6c: el daño de cada bulto, con sus fotos; lo que llegó bien no tiene incidencia.
    const damage = scanned.items.find((i) => i.label === bad)?.incident;
    expect([damage?.photos, scanned.items.find((i) => i.label === ok)?.incident]).toEqual([[], null]);
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#777777' } })
      .png()
      .toBuffer();
    const upload = await http()
      .post(`/api/v1/shipment-incidents/${damage?.id}/evidence`)
      .set('Host', a.host)
      .set('Cookie', await cookie(a))
      .set('X-CSRF-Token', CSRF)
      .set('Content-Type', 'image/png')
      .send(png);
    const photoId = (okBody(upload).evidence as { id: string }[])[0]?.id;
    expect(
      (await get(`transfers/${t.id}`)).items.find((i: { label: string }) => i.label === bad).incident,
    ).toEqual({ id: damage?.id, photos: [photoId] });
    // 9.6c: lo recibido bien se marca dañado después, mientras se recibe.
    const later = okBody(await scan(t.id, ok, 'DAMAGED', 'Golpeado'));
    const okItem = later.items.find((i: { label: string }) => i.label === ok);
    expect([okItem.status, okItem.damaged, okItem.notes, okItem.receivedAt, okItem.incident?.photos]).toEqual(
      ['DAMAGED', true, 'Golpeado', scanned.items.find((i) => i.label === ok)?.receivedAt, []],
    );
    expectError(await scan(t.id, ok, 'DAMAGED', 'Roto'), 409, 'CONFLICT', 'Ese bulto ya está recibido');
    // De más: estaba en Pucallpa sin traslado. Con el código del envío no: hay que escanear el bulto.
    expectError(
      await scan(t.id, extra.label),
      409,
      'CONFLICT',
      'Ese envío no viene en la carga: escanea el bulto',
    );
    const withExtra = okBody(await scan(t.id, extra.packages[0]?.label as string));
    expect(items(withExtra).filter((s) => s === 'EXTRA')).toHaveLength(1);
    expect(withExtra.items.find((i: { status: string }) => i.status === 'EXTRA').incident).toEqual({
      id: expect.any(String),
      photos: [],
    });
    expect([await status(extra), withExtra.weightKg]).toEqual(['READY_FOR_PICKUP', '4.000']);
    // De más y dañado: sus fotos van con el daño.
    const both = await parcel(['1']);
    const bothLabel = both.packages[0]?.label as string;
    const withBoth = okBody(await scan(t.id, bothLabel, 'DAMAGED', 'Mojado'));
    const incidents = (await get(`shipments/${both.id}`)).incidents as { id: string; kind: string }[];
    expect(withBoth.items.find((i: { label: string }) => i.label === bothLabel).incident.id).toBe(
      incidents.find((i) => i.kind === 'DAMAGED')?.id,
    );
    expectError(
      await scan(t.id, bothLabel, 'DAMAGED', 'Otra vez'),
      409,
      'CONFLICT',
      'Ese bulto ya está recibido',
    );
    const closed = okBody(await act(t.id, 'close'));
    expect([closed.status, items(closed).sort()]).toEqual([
      'PARTIALLY_RECEIVED',
      ['DAMAGED', 'DAMAGED', 'EXTRA', 'EXTRA', 'MISSING', 'MISSING'],
    ]);
    expect(await status(p)).toBe('INCIDENT');
    // Un faltante no se carga en otro traslado.
    const d = await draft();
    expectError(await load(d.id, late), 409, 'CONFLICT', `Ya va en el traslado ${t.label}`);
    const lostId = p.packages[2]?.id as string;
    expectError(
      await post(`transfers/${t.id}/packages/${p.packages[0]?.id}/lost`, { reason: 'Se perdió' }),
      409,
      'CONFLICT',
      'Ese bulto no es un faltante de este traslado',
    );
    expect(
      okBody(await post(`transfers/${t.id}/packages/${lostId}/lost`, { reason: 'Se perdió en el puerto' }))
        .status,
    ).toBe('PARTIALLY_RECEIVED');
    // El otro faltante aparece en otro traslado: allá es de más, aquí queda aparecido y el traslado se cierra con pérdida.
    const other = await parcel(['1']);
    const t2 = await sent([other.label], { destinationWarehouseId: wh.con });
    okBody(await scan(t2.id, late));
    const after = await get(`transfers/${t.id}`);
    expect([after.status, items(after).sort()]).toEqual([
      'INCIDENT',
      ['DAMAGED', 'DAMAGED', 'EXTRA', 'EXTRA', 'FOUND', 'LOST'],
    ]);
    expect((await stored(wh.con)).includes(late)).toBe(true);
    // Cerrado con pérdida, ya no se marca dañado lo de más que llegó bien.
    expectError(
      await scan(t.id, extra.packages[0]?.label as string, 'DAMAGED', 'Tarde'),
      409,
      'CONFLICT',
      'Ese bulto ya está recibido',
    );
    // Uno que viaja en otro traslado se recibe allá.
    const moving = await parcel(['1']);
    const t3 = await sent([moving.label]);
    expectError(
      await scan(t2.id, moving.packages[0]?.label as string),
      409,
      'CONFLICT',
      `Ese bulto va en el traslado ${t3.label}: recíbelo ahí`,
    );
    // El perdido aparece al final en su destino: el traslado queda recibido.
    expectError(await scan(t.id, late), 409, 'CONFLICT');
    const found = okBody(await scan(t.id, gone));
    expect([found.status, items(found).includes('LOST')]).toEqual(['RECEIVED', false]);
    const kinds = (
      (await get(`shipments/${p.id}`)).incidents as { kind: string; notes: string | null }[]
    ).map((i) => [i.kind, i.notes]);
    expect(kinds.sort()).toEqual([
      ['DAMAGED', 'Caja abierta'],
      ['DAMAGED', 'Golpeado'],
      ['EXTRA', null],
      ['LOST', 'Se perdió en el puerto'],
      ['MISSING', null],
      ['MISSING', null],
    ]);
    expect(((await get(`shipments/${extra.id}`)).incidents as { kind: string }[]).map((i) => i.kind)).toEqual(
      ['EXTRA'],
    );
  });

  it('9.6c · la lista: abiertos o cerrados, y por almacén (sale o llega); cumple su contrato', async () => {
    const p = await parcel(['1']);
    const open = await draft({ originWarehouseId: wh.con, destinationWarehouseId: wh.depot });
    const done = await sent([p.label]);
    okBody(await scan(done.id, p.packages[0]?.label as string));
    okBody(await act(done.id, 'close'));
    const ids = async (q: string) =>
      TransfersResponseSchema.parse(await get(`transfers?${q}`)).transfers.map((t) => t.id);
    expect(await ids('state=OPEN')).toContain(open.id);
    expect(await ids('state=OPEN')).not.toContain(done.id);
    expect(await ids('state=CLOSED')).toContain(done.id);
    expect(await ids('state=CLOSED')).not.toContain(open.id);
    // El depósito solo recibe el abierto; Contamana lo despacha.
    expect(await ids(`warehouseId=${wh.depot}`)).toContain(open.id);
    expect(await ids(`warehouseId=${wh.depot}`)).not.toContain(done.id);
    expect(await ids(`warehouseId=${wh.con}&state=OPEN`)).toContain(open.id);
    expect(await ids(`warehouseId=${wh.iqt}`)).toContain(done.id);
    expectError(await as(a, 'get', '/api/v1/transfers?state=OPEN&status=DRAFT'), 400, 'VALIDATION_FAILED');
    expectError(await as(a, 'get', '/api/v1/transfers?state=ALL'), 400, 'VALIDATION_FAILED');
  });

  it('un perdido que apareció como de más en otro lado no se recibe otra vez en su traslado', async () => {
    const p = await parcel(['1', '1']);
    const t = await sent([p.label]);
    okBody(await scan(t.id, p.packages[0]?.label as string));
    okBody(await act(t.id, 'close'));
    okBody(await post(`transfers/${t.id}/packages/${p.packages[1]?.id}/lost`, { reason: 'Se perdió' }));
    const q = await parcel(['1']);
    const t2 = await sent([q.label], { destinationWarehouseId: wh.con });
    okBody(await scan(t2.id, p.packages[1]?.label as string));
    expectError(
      await scan(t.id, p.packages[1]?.label as string, 'DAMAGED', 'Otra vez'),
      409,
      'CONFLICT',
      'Ese bulto apareció en otro traslado',
    );
    expect((await stored(wh.con)).includes(p.packages[1]?.label as string)).toBe(true);
  });

  it('en un viaje: ocupa la bodega del tramo, entera o nada; abrir y anular la sueltan', async () => {
    const trip = await openTrip();
    const desk = (await get(`transfer-desk/trips?date=${day(5 * trips + 5)}`)).trips as {
      id: string;
      holds: object[];
      stops: { name: string }[];
    }[];
    expect(desk.map((t) => [t.id, t.holds, t.stops.map((s) => s.name)])).toEqual([
      [
        trip.id,
        [
          {
            zoneCode: 'BODEGA',
            name: 'Bodega',
            pools: [
              { dimension: 'WEIGHT_KG', capacity: 100, free: [100, 100] },
              { dimension: 'VOLUME_M3', capacity: 10, free: [10, 10] },
            ],
          },
        ],
        ['Pucallpa', 'Contamana', 'Iquitos'],
      ],
    ]);
    const p = await parcel(['60', '1']);
    const t = await draft(onTrip(trip));
    expect(t.trip).toEqual({
      id: trip.id,
      code: trip.code,
      fromSeq: 0,
      toSeq: 2,
      fromName: 'Pucallpa',
      toName: 'Iquitos',
      zoneCode: 'BODEGA',
      vehicleCode: expect.any(String),
      departureAt: expect.any(String),
    });
    // 9.6c: el viaje del día trae la salida prevista de cada parada, y cumple su contrato.
    const deskRes = await get(`transfer-desk/trips?date=${day(5 * trips + 5)}`);
    expect(TransferDeskTripsResponseSchema.parse(deskRes).trips[0]?.stops[0]?.plannedDepartureAt).toBe(
      t.trip.departureAt,
    );
    okBody(await load(t.id, p.label));
    expect(await hold(trip, 'WEIGHT_KG')).toEqual([0, 0]);
    // 9.6c: la bodega en el tramo; mientras se carga, el traslado no ocupa nada.
    expect(TransferSchema.parse(await get(`transfers/${t.id}`)).hold).toEqual({
      name: 'Bodega',
      pools: [
        { dimension: 'WEIGHT_KG', capacity: 100, free: 100, mine: 0 },
        { dimension: 'VOLUME_M3', capacity: 10, free: 10, mine: 0 },
      ],
    });
    okBody(await act(t.id, 'ready'));
    expect((await get(`transfers/${t.id}`)).hold.pools).toEqual([
      { dimension: 'WEIGHT_KG', capacity: 100, free: 39, mine: 61 },
      { dimension: 'VOLUME_M3', capacity: 10, free: 8, mine: 2 },
    ]);
    expect((await draft()).hold).toBeNull();
    expect([await hold(trip, 'WEIGHT_KG'), await hold(trip, 'VOLUME_M3')]).toEqual([
      [61, 61],
      [2, 2],
    ]);
    // Cabe en volumen pero no en peso: nada. Solo en el segundo tramo sigue sin caber.
    const big = await parcel(['40']);
    const t2 = await draft(onTrip(trip, 1, 2));
    okBody(await load(t2.id, big.label));
    expectError(
      await act(t2.id, 'ready'),
      409,
      'CAPACITY_EXCEEDED',
      'La zona BODEGA (kg) sin capacidad entre Contamana y Iquitos',
    );
    expect([await hold(trip, 'WEIGHT_KG'), await hold(trip, 'VOLUME_M3')]).toEqual([
      [61, 61],
      [2, 2],
    ]);
    okBody(await act(t.id, 'reopen'));
    expect(await hold(trip, 'WEIGHT_KG')).toEqual([0, 0]);
    okBody(await act(t2.id, 'ready'));
    expect([await hold(trip, 'WEIGHT_KG'), await hold(trip, 'VOLUME_M3')]).toEqual([
      [0, 40],
      [0, 1],
    ]);
    // Del tramo más lleno: el que sube en Pucallpa ve los 40 kg que van de Contamana a Iquitos.
    expect((await get(`transfers/${t.id}`)).hold.pools[0]).toEqual({
      dimension: 'WEIGHT_KG',
      capacity: 100,
      free: 60,
      mine: 0,
    });
    // Con ocupación el viaje no se cancela; al anular el traslado, la suelta y los bultos quedan libres.
    expectError(await post(`trips/${trip.id}/cancel`, { reason: 'Prueba' }), 409, 'CONFLICT');
    expect(okBody(await act(t2.id, 'cancel', { reason: 'Se queda' })).status).toBe('CANCELLED');
    expect(await hold(trip, 'WEIGHT_KG')).toEqual([0, 0]);
    expect((await stored(wh.pcl)).includes(big.packages[0]?.label as string)).toBe(true);
    // Sin medidas no se sabe el volumen: se anotan una vez.
    const raw = await parcel(['1'], null);
    const t3 = await draft(onTrip(trip));
    okBody(await load(t3.id, raw.label));
    expectError(
      await act(t3.id, 'ready'),
      409,
      'CONFLICT',
      `Faltan las medidas de ${raw.packages[0]?.label}: la bodega BODEGA cuenta el volumen`,
    );
    const size = { lengthCm: 33, widthCm: 33, heightCm: 33 };
    expect((await post(`shipment-packages/${raw.packages[0]?.id}/measure`, size)).status).toBe(204);
    expectError(
      await post(`shipment-packages/${raw.packages[0]?.id}/measure`, size),
      409,
      'CONFLICT',
      'Ese bulto ya tiene sus medidas',
    );
    okBody(await act(t3.id, 'ready'));
    // 35 937 cm³ ocupan 0,036 m³: sube al milésimo.
    expect(await hold(trip, 'VOLUME_M3')).toEqual([0.036, 0.036]);
    expect((await get(`shipments/${raw.id}`)).total).toBe('1.00');
    // Datos del viaje que no valen.
    for (const [over, st, code, message] of [
      [
        { trip: { tripId: randomUUID(), fromSeq: 0, toSeq: 1, zoneCode: 'BODEGA' } },
        400,
        'VALIDATION_FAILED',
        'El viaje no es de la empresa',
      ],
      [
        { trip: { tripId: trip.id, fromSeq: 0, toSeq: 3, zoneCode: 'BODEGA' } },
        400,
        'VALIDATION_FAILED',
        'Ese tramo no es del viaje',
      ],
      [
        { trip: { tripId: trip.id, fromSeq: 0, toSeq: 1, zoneCode: 'OTRA' } },
        400,
        'VALIDATION_FAILED',
        'El viaje no tiene una bodega OTRA',
      ],
      [
        { trip: { tripId: trip.id, fromSeq: 1, toSeq: 1, zoneCode: 'BODEGA' } },
        400,
        'VALIDATION_FAILED',
        undefined,
      ],
      [
        { carrier: 'Camión', trip: { tripId: trip.id, fromSeq: 0, toSeq: 1, zoneCode: 'BODEGA' } },
        400,
        'VALIDATION_FAILED',
        undefined,
      ],
      [{ trip: null }, 400, 'VALIDATION_FAILED', undefined],
      [{ destinationWarehouseId: wh.pcl, trip: null, carrier: 'x y' }, 400, 'VALIDATION_FAILED', undefined],
    ] as const) {
      expectError(
        await post('transfers', {
          originWarehouseId: wh.pcl,
          destinationWarehouseId: wh.iqt,
          carrier: null,
          observations: null,
          ...over,
        }),
        st,
        code,
        message,
      );
    }
    // Un borrador cambia de viaje a camión, y el origen solo sin carga.
    const edit = (over: object) =>
      as(a, 'put', `/api/v1/transfers/${t.id}`, {
        originWarehouseId: wh.pcl,
        destinationWarehouseId: wh.con,
        trip: null,
        carrier: 'Tercero SAC',
        observations: 'Con cuidado',
        ...over,
      });
    expectError(
      await edit({ originWarehouseId: wh.depot }),
      409,
      'CONFLICT',
      'Quita la carga antes de cambiar el almacén de origen',
    );
    expect(okBody(await edit({}))).toMatchObject({
      trip: null,
      carrier: 'Tercero SAC',
      destination: { id: wh.con },
    });
    okBody(await act(t.id, 'cancel', { reason: 'Fin' }));
    okBody(await act(t3.id, 'cancel', { reason: 'Fin' }));
    await reconciled();
  });

  it('la salida del viaje despacha (solo con PARCELS), revertirla los devuelve, y con algo recibido no se revierte', async () => {
    const departure = soon(2);
    const trip = await openTrip(departure);
    const p = await parcel(['5', '5']);
    const q = await parcel(['7']);
    const t = await draft(onTrip(trip));
    okBody(await load(t.id, p.label));
    okBody(await act(t.id, 'ready'));
    expectError(
      await act(t.id, 'dispatch'),
      409,
      'CONFLICT',
      'Va en un viaje: sale al registrar la salida de su parada',
    );
    const later = await draft(onTrip(trip, 0, 1));
    okBody(await load(later.id, q.label));
    const list = (await get(`boarding/trips?date=${departure.slice(0, 10)}`)).trips as { id: string }[];
    expect(list.map((x) => x.id)).toContain(trip.id);
    okBody(await post(`trips/${trip.id}/stops/0/depart`));
    expect([
      (await get(`transfers/${t.id}`)).status,
      await status(p),
      (await get(`transfers/${later.id}`)).status,
    ]).toEqual(['IN_TRANSIT', 'IN_TRANSIT', 'DRAFT']);
    expectError(await act(later.id, 'ready'), 409, 'CONFLICT', 'El viaje ya salió de Pucallpa');
    const body = {
      originWarehouseId: wh.pcl,
      destinationWarehouseId: wh.iqt,
      observations: null,
      ...onTrip(trip),
    };
    expectError(await post('transfers', body), 409, 'CONFLICT', 'El viaje ya salió de Pucallpa');
    okBody(await post(`trips/${trip.id}/stops/revert-last`, { reason: 'Se registró por error' }));
    expect([
      (await get(`transfers/${t.id}`)).status,
      (await get(`transfers/${t.id}`)).dispatchedAt,
      await status(p),
    ]).toEqual(['READY', null, 'RECEIVED']);
    okBody(await post(`trips/${trip.id}/stops/0/depart`));
    okBody(await scan(t.id, p.packages[0]?.label as string));
    expectError(
      await post(`trips/${trip.id}/stops/revert-last`, { reason: 'Otra vez' }),
      409,
      'CONFLICT',
      `El traslado ${t.label} ya se está recibiendo: la salida no se revierte`,
    );
    okBody(await scan(t.id, p.label));
    expect(okBody(await act(t.id, 'close')).status).toBe('RECEIVED');
    // La bodega sigue ocupada en ese tramo: es lo que viajó.
    expect(await hold(trip, 'WEIGHT_KG')).toEqual([10, 10]);
    okBody(await act(later.id, 'cancel', { reason: 'Perdió el viaje' }));
    await reconciled();
  });

  it('concurrencia: un bulto en un solo traslado; 50 por la última capacidad; recibir a la vez no se pisa', async () => {
    const p = await parcel(['1']);
    const drafts = await Promise.all(Array.from({ length: 10 }, () => draft()));
    const loads = await Promise.all(drafts.map((d) => load(d.id, p.label)));
    expect(loads.filter((r) => r.status === 200)).toHaveLength(1);
    expect(loads.filter((r) => r.status === 409)).toHaveLength(9);
    for (const d of drafts) okBody(await act(d.id, 'cancel', { reason: 'Prueba' }));

    const trip = await openTrip();
    const many: string[] = [];
    for (let i = 0; i < 50; i += 1) {
      const x = await parcel(['10'], { lengthCm: 10, widthCm: 10, heightCm: 10 });
      const t = await draft(onTrip(trip));
      okBody(await load(t.id, x.label));
      many.push(t.id);
    }
    const ready = await Promise.all(many.map((id) => act(id, 'ready')));
    expect(ready.filter((r) => r.status === 200)).toHaveLength(10);
    expect(ready.filter((r) => r.body.error?.code === 'CAPACITY_EXCEEDED')).toHaveLength(40);
    expect(await hold(trip, 'WEIGHT_KG')).toEqual([100, 100]);
    await reconciled();
    await Promise.all(many.map((id) => act(id, 'cancel', { reason: 'Prueba' })));
    expect(await hold(trip, 'WEIGHT_KG')).toEqual([0, 0]);

    // Un envío en dos traslados, recibidos a la vez: el estado final es el de todos sus bultos.
    const s = await parcel(['1', '1', '1', '1', '1', '1']);
    const halves = await Promise.all(
      [0, 1].map((h) => sent(s.packages.filter((_, i) => i % 2 === h).map((x) => x.label))),
    );
    expect(await status(s)).toBe('IN_TRANSIT');
    const scans = await Promise.all(s.packages.map((x, i) => scan(halves[i % 2].id, x.label)));
    expect(scans.map((r) => r.status)).toEqual(s.packages.map(() => 200));
    expect(await status(s)).toBe('READY_FOR_PICKUP');
    const closes = await Promise.all([...Array(5)].map(() => act(halves[0].id, 'close')));
    expect(closes.filter((r) => r.status === 200)).toHaveLength(1);

    // Cerrar la carga y registrar la salida a la vez: o sale con el viaje o no estaba lista; nunca a medias.
    const out = await openTrip(soon(3), vehicle2);
    const c = await parcel(['1']);
    const t = await draft(onTrip(out));
    okBody(await load(t.id, c.label));
    const [r, d] = await Promise.all([act(t.id, 'ready'), post(`trips/${out.id}/stops/0/depart`)]);
    expect(d.status).toBe(200);
    expect((await get(`transfers/${t.id}`)).status).toBe(r.status === 200 ? 'IN_TRANSIT' : 'DRAFT');
    await reconciled();
  }, 120_000);

  it('archivar: ni un almacén con bultos ni una sucursal con encomiendas pendientes', async () => {
    const p = await parcel(['1']);
    const t = await sent([p.label], { destinationWarehouseId: wh.depot });
    // Vacío, pero con un traslado abierto.
    const empty = okBody(
      await post('warehouses', {
        code: 'DEP-2',
        name: 'Vacío',
        kind: 'SORTING_CENTER',
        branchId: branch.con,
        locationId: null,
      }),
    );
    const bound = await draft({ destinationWarehouseId: empty.id });
    expectError(
      await post(`warehouses/${empty.id}/archive`),
      409,
      'CONFLICT',
      'El almacén tiene traslados abiertos',
    );
    okBody(await act(bound.id, 'cancel', { reason: 'Prueba' }));
    okBody(await post(`warehouses/${empty.id}/archive`));
    okBody(await scan(t.id, p.label));
    okBody(await act(t.id, 'close'));
    expectError(
      await post(`warehouses/${wh.depot}/archive`),
      409,
      'CONFLICT',
      'El almacén tiene bultos: trasládalos antes de archivarlo',
    );
    for (const key of ['pcl', 'iqt', 'con'] as const) {
      expectError(
        await post(`branches/${branch[key]}/archive`),
        409,
        'CONFLICT',
        'La sucursal tiene encomiendas o traslados pendientes: termínalos antes de archivarla',
      );
    }
    const spare = okBody(
      await post('branches', {
        code: 'REQ',
        name: 'Agencia REQ',
        locationId: loc.requena,
        address: 'Jr. Uno 123',
        phones: [],
        isPickupPoint: true,
        isReceptionPoint: true,
      }),
    );
    okBody(await post(`branches/${spare.id}/archive`));
    const w = (
      (await get('warehouses')).warehouses as { id: string; branchId: string; archived: boolean }[]
    ).find((x) => x.branchId === spare.id);
    expect(w?.archived).toBe(true);
    expectError(
      await post('transfers', {
        originWarehouseId: wh.pcl,
        destinationWarehouseId: w?.id,
        trip: null,
        carrier: 'Camión',
        observations: null,
      }),
      400,
      'VALIDATION_FAILED',
      'Uno de los almacenes no es de la empresa o está archivado',
    );
    okBody(await post(`branches/${spare.id}/restore`));
  });

  it('la base: estados derivados, transiciones, un bulto donde dicen sus traslados, e incidencias que solo se agregan', async () => {
    const p = await parcel(['1', '1']);
    const t = await sent([p.packages[0]?.label as string]);
    const [moving, home] = p.packages.map((x) => x.id) as [string, string];
    const fails = (sql: string, args: unknown[], pattern: RegExp, commit = true) =>
      expect(inTenant(a, (c) => c.query(sql, args), commit)).rejects.toThrow(pattern);
    // El estado del envío no se escribe a mano: se recalcula.
    await inTenant(
      a,
      (c) => c.query(`UPDATE shipments SET status = 'DELIVERED' WHERE id = $1`, [p.id]),
      true,
    );
    expect(await status(p)).toBe('IN_TRANSIT');
    await fails(`UPDATE shipments SET total = 1 WHERE id = $1`, [p.id], /permission denied/);
    await expect(seed.query(`UPDATE shipments SET total = 1 WHERE id = $1`, [p.id])).rejects.toThrow(
      /no cambia ni se borra/,
    );
    await expect(
      seed.query(`UPDATE shipment_packages SET weight_kg = 9 WHERE id = $1`, [home]),
    ).rejects.toThrow(/no cambia ni se borra/);
    await fails(`UPDATE shipment_packages SET length_cm = 5 WHERE id = $1`, [home], /no cambia ni se borra/);
    const consistent = /no está donde dicen sus traslados/;
    await fails(
      `UPDATE shipment_packages SET current_warehouse_id = $2 WHERE id = $1`,
      [home, wh.iqt],
      consistent,
    );
    await fails(
      `UPDATE shipment_packages SET status = 'STORED', current_warehouse_id = $2 WHERE id = $1`,
      [moving, wh.pcl],
      consistent,
    );
    await fails(
      `UPDATE shipment_packages SET status = 'MISSING', current_warehouse_id = NULL WHERE id = $1`,
      [home],
      consistent,
    );
    await fails(
      `UPDATE shipment_packages SET status = 'IN_TRANSIT' WHERE id = $1`,
      [home],
      /shipment_packages_place/,
    );
    const now = `now()`;
    await fails(
      `UPDATE shipment_transfers SET status = 'RECEIVED', closed_at = ${now}, closed_by_kind = 'MEMBERSHIP', closed_by_id = gen_random_uuid() WHERE id = $1`,
      [t.id],
      /no cuadra con sus bultos/,
    );
    await fails(
      `UPDATE shipment_transfers SET status = 'DRAFT' WHERE id = $1`,
      [t.id],
      /Transición de traslado no permitida/,
    );
    await fails(
      `UPDATE shipment_transfers SET status = 'READY', dispatched_at = NULL, dispatched_by_kind = NULL, dispatched_by_id = NULL WHERE id = $1`,
      [t.id],
      /no vuelve atrás/,
    );
    await fails(
      `UPDATE shipment_transfers SET destination_warehouse_id = $2 WHERE id = $1`,
      [t.id, wh.con],
      /solo cambia sus datos en borrador/,
    );
    await fails(`DELETE FROM shipment_transfers WHERE id = $1`, [t.id], /permission denied/);
    await expect(seed.query(`DELETE FROM shipment_transfers WHERE id = $1`, [t.id])).rejects.toThrow(
      /no se borra/,
    );
    await fails(
      `DELETE FROM shipment_transfer_items WHERE transfer_id = $1`,
      [t.id],
      /solo cambia en borrador/,
    );
    const insert = `INSERT INTO shipment_transfer_items (id, tenant_id, transfer_id, package_id, status, received_at, closed_at) VALUES (gen_random_uuid(), $1, $2, $3, $4::transfer_item_status, $5, $5)`;
    await fails(insert, [a.id, t.id, home, 'PENDING', null], /solo cambia en borrador/);
    await fails(insert, [a.id, t.id, home, 'EXTRA', new Date()], consistent);
    await fails(insert, [a.id, t.id, home, 'EXTRA', null], /transfer_items_open|transfer_items_received/);
    const d = await draft();
    await fails(insert, [a.id, d.id, moving, 'PENDING', null], /transfer_items_one_open/);
    await fails(
      `UPDATE shipment_transfer_items SET status = 'LOST', closed_at = now() WHERE transfer_id = $1`,
      [t.id],
      /Transición de bulto no permitida/,
    );
    await fails(
      `UPDATE shipment_transfer_items SET status = 'RECEIVED', received_at = now(), closed_at = now() WHERE transfer_id = $1`,
      [t.id],
      consistent,
    );
    // 9.6c: recibido → dañado solo mientras se recibe, sin tocar su llegada; y una sola vez.
    const p2 = await parcel(['1']);
    const t2 = await sent([p2.label]);
    okBody(await scan(t2.id, p2.packages[0]?.label as string));
    expectError(
      await scan(t2.id, p2.label, 'DAMAGED', 'Roto'),
      409,
      'CONFLICT',
      'Escanea el bulto dañado, no el envío',
    );
    const damage = `UPDATE shipment_transfer_items SET status = 'DAMAGED', damaged = true, notes = 'Roto' WHERE transfer_id = $1`;
    await fails(
      `UPDATE shipment_transfer_items SET status = 'DAMAGED', damaged = true, notes = 'Roto', received_at = now() - interval '1 hour' WHERE transfer_id = $1`,
      [t2.id],
      /solo se marca dañado mientras se recibe/,
    );
    await inTenant(a, (c) => c.query(damage, [t2.id]), true);
    // Lo de más que llegó bien también se marca dañado, una vez; y solo eso cambia.
    const [x1, x2] = [await parcel(['1']), await parcel(['1'])];
    const [l1, l2] = [x1.packages[0]?.label as string, x2.packages[0]?.label as string];
    okBody(await scan(t2.id, l1));
    okBody(await scan(t2.id, l2));
    const marked = okBody(await scan(t2.id, l1, 'DAMAGED', 'Abierto'));
    const x1Item = marked.items.find((i: { label: string }) => i.label === l1);
    expect([x1Item.status, x1Item.damaged, x1Item.incident?.photos]).toEqual(['EXTRA', true, []]);
    const extraNotes = `UPDATE shipment_transfer_items SET notes = 'Cambio' WHERE transfer_id = $1 AND package_id = $2`;
    await fails(extraNotes, [t2.id, x1.packages[0]?.id], /solo se marca dañado mientras se recibe/);
    await fails(extraNotes, [t2.id, x2.packages[0]?.id], /solo se marca dañado mientras se recibe/);
    await fails(
      `UPDATE shipment_transfer_items SET status = 'DAMAGED', notes = 'Otra vez' WHERE transfer_id = $1`,
      [t2.id],
      /Transición de bulto no permitida/,
    );
    okBody(await act(t2.id, 'close'));
    const p3 = await parcel(['1']);
    const t3 = await sent([p3.label]);
    okBody(await scan(t3.id, p3.packages[0]?.label as string));
    okBody(await act(t3.id, 'close'));
    await fails(damage, [t3.id], /solo se marca dañado mientras se recibe/);
    expectError(await scan(t3.id, p3.packages[0]?.label as string, 'DAMAGED', 'Tarde'), 409, 'CONFLICT');
    // Listo en un viaje sin ocupar su bodega, no; ni despachado sin que salga su parada.
    const trip = await openTrip();
    const td = await draft(onTrip(trip));
    const x = await parcel(['1']);
    okBody(await load(td.id, x.label));
    await fails(`UPDATE shipment_transfers SET status = 'READY' WHERE id = $1`, [td.id], /ocupa su bodega/);
    okBody(await act(td.id, 'ready'));
    await fails(`UPDATE shipment_transfers SET status = 'DRAFT' WHERE id = $1`, [td.id], /ocupa su bodega/);
    await fails(
      `UPDATE shipment_transfers SET status = 'IN_TRANSIT', dispatched_at = now(), dispatched_by_kind = 'MEMBERSHIP', dispatched_by_id = gen_random_uuid() WHERE id = $1`,
      [td.id],
      /sale con su parada/,
    );
    okBody(await act(td.id, 'cancel', { reason: 'Fin' }));
    // Incidencias: solo se agregan.
    okBody(await act(t.id, 'close'));
    await fails(`DELETE FROM shipment_incidents`, [], /permission denied/);
    await expect(
      seed.query(`UPDATE shipment_incidents SET notes = 'x y' WHERE transfer_id = $1`, [t.id]),
    ).rejects.toThrow(/solo se agrega/);
    await expect(seed.query(`DELETE FROM shipment_incidents WHERE transfer_id = $1`, [t.id])).rejects.toThrow(
      /solo se agrega/,
    );
    // Un almacén por sucursal.
    await fails(
      `INSERT INTO warehouses (id, tenant_id, code, name, kind, branch_id) VALUES (gen_random_uuid(), $1, 'ALM-ZZ', 'Otro', 'AGENCY', $2)`,
      [a.id, branch.pcl],
      /warehouses_one_per_branch/,
    );
    for (const table of [
      'warehouses',
      'shipment_transfers',
      'shipment_transfer_items',
      'shipment_incidents',
    ]) {
      const rows = (
        await inTenant(b, (c) => c.query(`SELECT tenant_id FROM ${table} WHERE tenant_id = $1`, [a.id]))
      ).rows;
      expect(rows).toEqual([]);
    }
    await fails(`UPDATE warehouses SET branch_id = NULL`, [], /permission denied/);
    for (const path of [`transfers/${t.id}`, `warehouses/${wh.pcl}/packages`])
      expectError(await as(b, 'get', `/api/v1/${path}`), 404, 'NOT_FOUND');
    expectError(
      await post(`transfers/${t.id}/receive`, { code: p.label, condition: 'OK', notes: null }, undefined, b),
      404,
      'NOT_FOUND',
    );
    expectError(
      await post(
        'transfers',
        {
          originWarehouseId: wh.pcl,
          destinationWarehouseId: wh.iqt,
          trip: null,
          carrier: 'Camión',
          observations: null,
        },
        undefined,
        b,
      ),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('permisos, ámbito de sucursal, módulo y estados: con la empresa suspendida se traslada y se recibe', async () => {
    const reader = await member('lee@tras-a.pe', ['shipments.read']);
    expect((await as(a, 'get', '/api/v1/transfers', undefined, reader)).status).toBe(200);
    expectError(await as(a, 'get', '/api/v1/warehouse-places', undefined, reader), 403, 'FORBIDDEN');
    const body = {
      originWarehouseId: wh.pcl,
      destinationWarehouseId: wh.iqt,
      trip: null,
      carrier: 'Camión',
      observations: null,
    };
    expectError(await post('transfers', body, reader), 403, 'FORBIDDEN');
    expectError(
      await post(
        'warehouses',
        { code: 'Z', name: 'Zeta', kind: 'DEPOT', branchId: branch.pcl, locationId: null },
        reader,
      ),
      403,
      'FORBIDDEN',
    );
    const p = await parcel(['1', '1']);
    const iqt = await member('iqt@tras-a.pe', ['transfers.manage', 'transfers.receive'], [branch.iqt]);
    const pcl = await member('pcl@tras-a.pe', ['transfers.manage', 'transfers.receive'], [branch.pcl]);
    expectError(await post('transfers', body, iqt), 403, 'FORBIDDEN', 'No trabajas en Almacén Agencia PCL');
    const t = okBody(await post('transfers', body, pcl));
    expectError(await post(`transfers/${t.id}/packages`, { code: p.label }, iqt), 403, 'FORBIDDEN');
    for (const step of ['packages', 'ready', 'dispatch'])
      okBody(await post(`transfers/${t.id}/${step}`, step === 'packages' ? { code: p.label } : {}, pcl));
    const scanBody = { code: p.packages[0]?.label, condition: 'OK', notes: null };
    expectError(
      await post(`transfers/${t.id}/receive`, scanBody, pcl),
      403,
      'FORBIDDEN',
      'No trabajas en Almacén Agencia IQT',
    );
    expectError(await post(`transfers/${t.id}/close`, {}, pcl), 403, 'FORBIDDEN');
    const to = (s: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: s, reason: 'Prueba 9.3' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      okBody(await post(`transfers/${t.id}/receive`, scanBody, iqt));
      okBody(await post(`transfers/${t.id}/close`, {}, iqt));
      expectError(
        await post(`transfers/${t.id}/packages/${p.packages[1]?.id}/lost`, { reason: 'Se perdió' }, iqt),
        403,
        'FORBIDDEN',
      );
      expect((await post('transfers', body)).status).toBe(201);
      expectError(
        await post('warehouses', {
          code: 'Z',
          name: 'Zeta',
          kind: 'DEPOT',
          branchId: branch.pcl,
          locationId: null,
        }),
        403,
        'TENANT_RESTRICTED',
      );
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
    // Sin PASSENGERS ni PARCELS, ni traslados ni horas del viaje; el embarque sigue siendo solo de pasajes.
    expectError(
      await post(`trips/${randomUUID()}/boarding/search`, { docType: 'DNI', docNumber: '1' }),
      403,
      'MODULE_NOT_ENABLED',
    );
    const off = await asStaff('post', `/api/v1/platform/tenants/${b.id}/module-overrides`, {
      moduleCode: 'PARCELS',
      effect: 'REVOKE',
      reason: 'Prueba 9.3',
    });
    expect(off.status).toBe(201);
    expectError(await as(b, 'get', '/api/v1/transfers'), 403, 'MODULE_NOT_ENABLED');
    expectError(
      await post(`trips/${randomUUID()}/stops/0/depart`, {}, undefined, b),
      403,
      'MODULE_NOT_ENABLED',
    );
  });
});
