/**
 * Fase 10.2b · Asignación de la carga a un viaje (capacity-and-inventory, ejemplo G; F10-Q2, Q10 y Q11). PostgreSQL y
 * Redis reales, con una empresa SOLO de carga y de vehículos (módulos CARGO y VEHICLE_TRANSPORT): una motonave con
 * cubierta de vehículos (espacios V1–V6, 60 t y 40 m lineales por tramo), cubierta de maquinaria con aprobación manual y
 * bodega de carga. El ejemplo G completo, compatibilidad física, todo o nada, tramos, aprobación con cuatro ojos,
 * liberación, salida del viaje, 20 asignaciones a la vez por el último espacio y por el último cupo, venta rápida,
 * reglas de la base, aislamiento, permisos, módulos y empresa suspendida.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  CargoApprovalsResponseSchema,
  CargoDeskBoardSchema,
  CargoDeskSchema,
  CargoDeskTripsResponseSchema,
  CargoOrderSchema,
  emptyLayout,
  type CargoOrder,
  type LayoutDocument,
} from '@yebo/contracts';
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
type Trip = { id: string; code: string };

const PLACES = {
  pucallpa: { name: 'Pucallpa', kind: 'PORT', lat: -8.3791, lng: -74.5539 },
  contamana: { name: 'Contamana', kind: 'PORT', lat: -7.3333, lng: -75.0167 },
  iquitos: { name: 'Iquitos', kind: 'CITY', lat: -3.7491, lng: -73.2472 },
} as const;
type Place = keyof typeof PLACES;
type Leg = 'pcl-iqt' | 'pcl-con' | 'con-iqt';

/** Motonave a escala de 50 cm: cubierta de 40 × 10 m. */
const MOTONAVE: LayoutDocument = (() => {
  const base = emptyLayout('RIVER', 50);
  const slot = (code: string, x: number, y: number, h = 20) => ({
    code,
    kind: 'VEHICLE_SLOT' as const,
    zoneCode: 'VEHICULOS',
    parentCode: null,
    deck: 0,
    x,
    y,
    w: 6,
    h,
    rotation: 0 as const,
    capacity: 1,
    priceClassCode: null,
    sellableAsUnit: false,
    label: null,
  });
  return {
    ...base,
    decks: [{ index: 0, name: 'Cubierta principal', lengthM: 40, widthM: 10 }],
    zones: [
      {
        code: 'VEHICULOS',
        name: 'Cubierta de vehículos',
        kind: 'VEHICLE_DECK',
        service: 'VEHICLE_TRANSPORT',
        deck: 0,
        rect: { x: 0, y: 0, w: 18, h: 40 },
        priceClassCode: null,
        capacity: [
          { dimension: 'WEIGHT_KG', value: 60000 },
          { dimension: 'LINEAR_M', value: 40 },
        ],
        constraints: {
          maxLengthM: 10,
          maxWidthM: 2.8,
          maxHeightM: 4.2,
          maxUnitKg: 30000,
          manualApproval: false,
        },
      },
      {
        code: 'MAQUINARIA',
        name: 'Maquinaria',
        kind: 'CARGO_DECK',
        service: 'CARGO',
        deck: 0,
        rect: { x: 0, y: 40, w: 20, h: 30 },
        priceClassCode: null,
        capacity: [
          { dimension: 'WEIGHT_KG', value: 50000 },
          { dimension: 'LINEAR_M', value: 30 },
        ],
        constraints: {
          maxLengthM: 12,
          maxWidthM: 3.5,
          maxHeightM: 4,
          maxUnitKg: 40000,
          manualApproval: true,
        },
      },
      {
        code: 'BODEGA',
        name: 'Bodega',
        kind: 'HOLD',
        service: 'CARGO',
        deck: 0,
        rect: { x: 0, y: 70, w: 20, h: 10 },
        priceClassCode: null,
        capacity: [
          { dimension: 'WEIGHT_KG', value: 5000 },
          { dimension: 'VOLUME_M3', value: 20 },
          { dimension: 'UNITS', value: 200 },
        ],
        constraints: null,
      },
    ],
    // Dos filas de tres espacios de 3 × 10 m; V6, de 3 × 6 m.
    elements: [
      slot('V1', 0, 0),
      slot('V2', 6, 0),
      slot('V3', 12, 0),
      slot('V4', 0, 20),
      slot('V5', 6, 20),
      slot('V6', 12, 20, 12),
    ],
  } as LayoutDocument;
})();

describe('Fase 10.2b · asignación de la carga a un viaje', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;
  const loc: Record<Place, string> = { pucallpa: '', contamana: '', iquitos: '' };
  const branch = { pcl: '', con: '', iqt: '' };
  const counter = { pcl: '', con: '' };
  let routeId = '';
  let tableId = '';
  let vehicleId = '';
  let approver = '';
  let approver2 = '';
  let assigner = '';
  let reader = '';
  let t1: Trip;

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
  const ok = (res: request.Response, status = 200) => {
    expect([res.status, res.body.error]).toEqual([status, undefined]);
    return res.body;
  };
  const post = async (path: string, body?: object) => ok(await as(a, 'post', `/api/v1/${path}`, body), 201);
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
  /** Como el dueño de las tablas (yebo_owner), en el tenant `a` y revertido: el error, o null. */
  const asOwner = async (sql: string, args: unknown[] = []) => {
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
      await client.query(sql, args);
      return null;
    } catch (e) {
      return (e as Error).message;
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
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
    staff = (
      await seedPlatformSession(seed, { email: 'asignaciones@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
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
    a = await company('asignaciones-a', v.body.id);
    b = await company('asignaciones-b', v.body.id);
    for (const [key, place] of Object.entries(PLACES) as [Place, (typeof PLACES)[Place]][]) {
      loc[key] = (await post('locations', { ...place, ubigeo: null, region: null })).id;
    }
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([owner.end(), seed.end()]);
  });

  const day = (offset: number) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  /** Local de Lima a `hours` horas de ahora (`AAAA-MM-DDTHH:mm`). */
  const soon = (hours: number) => new Date(Date.now() + (hours - 5) * 3_600_000).toISOString().slice(0, 16);
  const expectError = (res: request.Response, status: number, code: string, message?: string | RegExp) => {
    expect([res.status, res.body.error?.code]).toEqual([status, code]);
    if (typeof message === 'string') expect(res.body.error.message).toBe(message);
    if (message instanceof RegExp) expect(res.body.error.message).toMatch(message);
  };
  const party = {
    docType: 'DNI',
    docNumber: '45678912',
    givenNames: 'Rosa',
    lastNames: 'Pinedo',
    phone: '987654321',
  };
  const vehicle = (kind: string, priceClassCode: string, plate: string, over: object = {}) => ({
    kind,
    description: `${kind} ${plate}`,
    quantity: 1,
    goodsCategoryId: null,
    priceClassCode,
    vehicle: { plate, brand: 'Volvo', model: 'FH', color: 'Blanco', vin: null, ownershipCard: null },
    ...over,
  });
  const truck = (plate: string, dims: object = {}) =>
    vehicle('TRUCK', 'CAMION', plate, {
      unitWeightKg: '18000',
      dimensions: { lengthCm: 950, widthCm: 250, heightCm: 380, ...dims },
    });
  const car = (plate: string) =>
    vehicle('CAR', 'AUTO', plate, {
      unitWeightKg: '1300',
      dimensions: { lengthCm: 450, widthCm: 180, heightCm: 150 },
    });
  const excavator = () => ({
    kind: 'HEAVY_MACHINERY',
    description: 'Excavadora CAT 320',
    quantity: 1,
    unitWeightKg: '22000',
    dimensions: { lengthCm: 980, widthCm: 300, heightCm: 320 },
    goodsCategoryId: null,
    priceClassCode: null,
    vehicle: null,
  });
  const sacks = () => ({
    kind: 'GENERAL',
    description: 'Sacos de cemento',
    quantity: 40,
    unitWeightKg: '50',
    dimensions: { lengthCm: 80, widthCm: 50, heightCm: 20 },
    goodsCategoryId: null,
    priceClassCode: null,
    vehicle: null,
  });
  const LEG: Record<Leg, [keyof typeof branch, keyof typeof branch]> = {
    'pcl-iqt': ['pcl', 'iqt'],
    'pcl-con': ['pcl', 'con'],
    'con-iqt': ['con', 'iqt'],
  };
  type Item = { kind: string };
  /** Un pedido registrado (REQUESTED). */
  const requested = async (items: Item[], leg: Leg = 'pcl-iqt') => {
    const [from, to] = LEG[leg];
    const res = await http()
      .post('/api/v1/cargo-orders')
      .set('Host', a.host)
      .set('Cookie', await cookie(a))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', randomUUID())
      .send({
        channelId: from === 'pcl' ? counter.pcl : counter.con,
        originBranchId: branch[from],
        destinationBranchId: branch[to],
        sender: party,
        recipient: { ...party, docNumber: '41234567', givenNames: 'Luis', lastNames: 'Ríos' },
        description: 'Traslado a la selva',
        specialConditions: null,
        declaredValue: null,
        items,
      });
    return ok(res, 201) as CargoOrder;
  };
  const isVehicle = (i: Item) => ['MOTORCYCLE', 'CAR', 'PICKUP', 'TRUCK', 'TRACTOR'].includes(i.kind);
  const pricing = (items: Item[]) => ({
    rateTableId: items.some((i) => !isVehicle(i)) ? tableId : null,
    routeId: items.some(isVehicle) ? routeId : null,
  });
  /** Registrado, cotizado (con el total que calcula el servidor), aceptado y contratado con el pago en efectivo. */
  const contracted = async (items: Item[], leg: Leg = 'pcl-iqt') => {
    const o = await requested(items, leg);
    const p = pricing(items);
    const preview = ok(await as(a, 'post', `/api/v1/cargo-orders/${o.id}/quotes/preview`, p));
    const total = preview.computedTotal as string;
    ok(
      await as(a, 'post', `/api/v1/cargo-orders/${o.id}/quotes`, {
        ...p,
        expectedComputedTotal: total,
        finalTotal: null,
        overrideReason: null,
      }),
    );
    ok(
      await as(a, 'post', `/api/v1/cargo-orders/${o.id}/quotes/1/accept`, {
        via: 'IN_PERSON',
        acceptedBy: { docType: 'DNI', docNumber: '45678912', givenNames: 'Rosa', lastNames: 'Pinedo' },
        expectedTotal: total,
      }),
    );
    const res = await http()
      .post(`/api/v1/cargo-orders/${o.id}/contract`)
      .set('Host', a.host)
      .set('Cookie', await cookie(a))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', randomUUID())
      .send({
        channelId: leg === 'con-iqt' ? counter.con : counter.pcl,
        expectedTotal: total,
        paymentMode: 'ORIGIN',
        payments: [cash(total)],
      });
    expect([res.status, res.body.status]).toEqual([200, 'CONTRACTED']);
    return res.body as CargoOrder;
  };
  const cash = (amount: string) => ({
    method: 'CASH',
    walletBrand: null,
    amount,
    reference: null,
    provider: null,
  });
  const slot = (itemSeq: number, zoneCode: string, ...slotCodes: string[]) => ({
    itemSeq,
    zoneCode,
    slotCodes,
  });
  const assign = async (orderId: string, trip: Trip, items: object[], userId?: string, c = a) =>
    as(c, 'post', `/api/v1/cargo-orders/${orderId}/assignments`, { tripId: trip.id, items }, userId);
  const act = async (
    orderId: string,
    assignmentId: string,
    action: 'approve' | 'reject' | 'release',
    userId?: string,
    reason = 'Revisión de la cubierta',
  ) =>
    as(
      a,
      'post',
      `/api/v1/cargo-orders/${orderId}/assignments/${assignmentId}/${action}`,
      action === 'approve' ? {} : { reason },
      userId,
    );
  const order = async (id: string) =>
    CargoOrderSchema.parse(ok(await as(a, 'get', `/api/v1/cargo-orders/${id}`)));
  const availability = async (trip: Trip) => {
    const body = ok(await as(a, 'get', `/api/v1/trips/${trip.id}/availability`));
    const free = (code: string) =>
      (body.resources as { code: string; free: boolean[] }[]).find((r) => r.code === code)?.free;
    const used = (zone: string, dimension: string) =>
      (body.pools as { zoneCode: string; dimension: string; used: number[] }[]).find(
        (p) => p.zoneCode === zone && p.dimension === dimension,
      )?.used;
    return { free, used };
  };
  let trips = 0;
  const openTrip = async (departure?: string, route = routeId): Promise<Trip> => {
    trips += 1;
    const trip = await post('trips', {
      routeId: route,
      departureLocal: departure ?? `${day(5 * trips + 5)}T08:00`,
      vehicleId,
      layout: null,
      minPassengers: null,
      confirmationDeadlineLocal: null,
    });
    ok(await as(a, 'post', `/api/v1/trips/${trip.id}/open`));
    return { id: trip.id, code: trip.code };
  };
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
    return userId;
  };

  it('preparación: sucursales, ruta con escala, tarifas de vehículos, tarifario de carga, motonave y viaje', async () => {
    const make = async (code: string, place: Place, isReceptionPoint: boolean, isPickupPoint: boolean) =>
      (
        await post('branches', {
          code,
          name: `Puerto ${code}`,
          locationId: loc[place],
          address: 'Malecón 123',
          phones: [],
          isPickupPoint,
          isReceptionPoint,
        })
      ).id as string;
    branch.pcl = await make('PCL', 'pucallpa', true, false);
    branch.con = await make('CON', 'contamana', true, true);
    branch.iqt = await make('IQT', 'iquitos', false, true);
    const channels = ok(await as(a, 'get', '/api/v1/sales-channels')).channels as {
      id: string;
      branchId: string | null;
    }[];
    counter.pcl = channels.find((c) => c.branchId === branch.pcl)?.id as string;
    counter.con = channels.find((c) => c.branchId === branch.con)?.id as string;
    const stop = (place: Place, offsetMinutes: number, over: object = {}) => ({
      locationId: loc[place],
      offsetMinutes,
      dwellMinutes: 0,
      allowsBoarding: true,
      allowsAlighting: true,
      pathToNext: null,
      ...over,
    });
    routeId = (
      await post('routes', {
        code: 'PCL-IQT',
        name: 'Pucallpa – Iquitos',
        modality: 'RIVER',
        stops: [
          stop('pucallpa', 0, { allowsAlighting: false }),
          stop('contamana', 720),
          stop('iquitos', 2160, { allowsBoarding: false }),
        ],
      })
    ).id;
    const fare = (from: Place, to: Place, priceClassCode: string, amount: string) => ({
      originLocationId: loc[from],
      destinationLocationId: loc[to],
      priceClassCode,
      amount,
    });
    await post(`routes/${routeId}/fares`, {
      service: 'VEHICLE_TRANSPORT',
      validFrom: day(0),
      validTo: null,
      items: [
        fare('pucallpa', 'iquitos', 'CAMION', '1500'),
        fare('pucallpa', 'iquitos', 'AUTO', '400'),
        fare('pucallpa', 'contamana', 'CAMION', '900'),
        fare('contamana', 'iquitos', 'CAMION', '900'),
      ],
    });
    tableId = (await post('rate-tables', { name: 'Carga fluvial', service: 'CARGO' })).id;
    ok(
      await as(a, 'put', `/api/v1/rate-tables/${tableId}/draft`, {
        revision: null,
        draft: {
          chargeBasis: 'LINEAR',
          volumetricFactor: null,
          weightStep: '0.001',
          volumeStep: '0.000001',
          amountStep: '0.01',
          linearStep: '0.10',
          minCharge: null,
          rules: [
            {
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
            },
          ],
        },
      }),
    );
    ok(
      await as(a, 'post', `/api/v1/rate-tables/${tableId}/draft/publish`, { revision: 1, validFrom: day(0) }),
    );
    ok(
      await as(a, 'put', '/api/v1/cargo-settings', {
        quoteValidDays: 7,
        quoteTerms: null,
        allowPayAtDestination: false,
      }),
    );
    const layout = await post('layouts', {
      name: 'Motonave de carga',
      modality: 'RIVER',
      vehicleTypeId: null,
      document: MOTONAVE,
    });
    ok(await as(a, 'post', `/api/v1/layouts/${layout.layoutId}/publish`));
    const type = await post('vehicle-types', { name: 'Motonave', modality: 'RIVER', catalogCode: null });
    vehicleId = (
      await post('vehicles', {
        code: 'MN-01',
        name: 'Motonave Amazonas',
        vehicleTypeId: type.id,
        registration: 'MN-01',
        status: 'ACTIVE',
        ownership: 'OWN',
        nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
        features: [],
      })
    ).id;
    await post(`vehicles/${vehicleId}/layout-assignments`, {
      layoutId: layout.layoutId,
      version: 1,
      validFrom: day(0),
      validTo: null,
    });
    approver = await member('jefe-cubierta@asignaciones-a.pe', ['cargo.assignment.approve', 'cargo.read']);
    approver2 = await member('capitan@asignaciones-a.pe', ['cargo.assignment.approve', 'cargo.read']);
    assigner = await member('estiba@asignaciones-a.pe', ['cargo.assign', 'cargo.read']);
    reader = await member('consulta@asignaciones-a.pe', ['cargo.read', 'cargo.quote']);
    t1 = await openTrip();
    const { free, used } = await availability(t1);
    expect([free('V3'), used('VEHICULOS', 'WEIGHT_KG'), used('MAQUINARIA', 'LINEAR_M')]).toEqual([
      [true, true],
      [0, 0],
      [0, 0],
    ]);
  });

  it('ejemplo G: el camión ocupa V3, 18 000 kg y 9,50 m por tramo; V3 no se da dos veces; el peso tope rechaza el cuarto', async () => {
    const o1 = await contracted([truck('AAA-001')]);
    const body = CargoOrderSchema.parse(ok(await assign(o1.id, t1, [slot(1, 'vehiculos', 'v3')])));
    expect(body.status).toBe('SCHEDULED');
    expect(body.assignments).toHaveLength(1);
    const [g] = body.assignments;
    expect(g).toMatchObject({
      itemSeq: 1,
      trip: { id: t1.id, code: t1.code },
      fromSeq: 0,
      toSeq: 2,
      zoneCode: 'VEHICULOS',
      slotCodes: ['V3'],
      status: 'CONFIRMED',
      needsApproval: false,
      decision: null,
      release: null,
    });
    expect(g?.fit.occupies).toEqual([
      { dimension: 'WEIGHT_KG', quantity: '18000.000' },
      { dimension: 'LINEAR_M', quantity: '9.50' },
    ]);
    expect(g?.fit.checks.map((c) => [c.measure, c.limit, c.value, c.max])).toEqual([
      ['LENGTH', 'ZONE', 950, 1000],
      ['WIDTH', 'ZONE', 250, 280],
      ['HEIGHT', 'ZONE', 380, 420],
      ['UNIT_WEIGHT', 'ZONE', 18000, 30000],
      ['LENGTH', 'SLOT', 950, 1000],
      ['WIDTH', 'SLOT', 250, 300],
    ]);
    let av = await availability(t1);
    expect([av.free('V3'), av.used('VEHICULOS', 'WEIGHT_KG'), av.used('VEHICULOS', 'LINEAR_M')]).toEqual([
      [false, false],
      [18000, 18000],
      [9.5, 9.5],
    ]);
    const allocations = await seed.query(
      `SELECT holder_type::text, status::text, lower(stop_range) AS lo, upper(stop_range) AS hi
         FROM resource_allocations WHERE holder_id = $1`,
      [g?.id],
    );
    expect(allocations.rows).toEqual([
      { holder_type: 'CARGO_ASSIGNMENT', status: 'CONFIRMED', lo: 0, hi: 2 },
    ]);

    // Un segundo camión simultáneo que pide V3 falla por la exclusión.
    const o2 = await contracted([truck('AAA-002')]);
    expectError(
      await assign(o2.id, t1, [slot(1, 'VEHICULOS', 'V3')]),
      409,
      'RESOURCE_UNAVAILABLE',
      'Ocupado entre Pucallpa y Iquitos: V3',
    );
    expect((await order(o2.id)).assignments).toEqual([]);
    ok(await assign(o2.id, t1, [slot(1, 'VEHICULOS', 'V1')]));
    const o3 = await contracted([truck('AAA-003')]);
    ok(await assign(o3.id, t1, [slot(1, 'VEHICULOS', 'V2')]));
    // Pide V4, que está libre, pero 54 000 + 18 000 kg superan las 60 t del tramo: falla por el cupo.
    const o4 = await contracted([truck('AAA-004')]);
    expectError(
      await assign(o4.id, t1, [slot(1, 'VEHICULOS', 'V4')]),
      409,
      'CAPACITY_EXCEEDED',
      'La zona VEHICULOS (kg) sin capacidad entre Pucallpa y Contamana',
    );
    av = await availability(t1);
    expect([av.free('V4'), av.used('VEHICULOS', 'WEIGHT_KG')]).toEqual([
      [true, true],
      [54000, 54000],
    ]);
    expect((await order(o4.id)).status).toBe('CONTRACTED');

    // Todo o nada: un auto (cabe) y un camión (no cabe por el peso) en la misma llamada: no se asigna ninguno.
    const o5 = await contracted([car('BBB-001'), truck('BBB-002')]);
    expectError(
      await assign(o5.id, t1, [slot(1, 'VEHICULOS', 'V5'), slot(2, 'VEHICULOS', 'V4')]),
      409,
      'CAPACITY_EXCEEDED',
    );
    av = await availability(t1);
    expect([av.free('V5'), av.used('VEHICULOS', 'WEIGHT_KG')]).toEqual([
      [true, true],
      [54000, 54000],
    ]);
    // Solo el auto: queda asignado ese renglón y el pedido sigue esperando viaje para el camión.
    const partial = CargoOrderSchema.parse(ok(await assign(o5.id, t1, [slot(1, 'VEHICULOS', 'V5')])));
    expect([partial.status, partial.assignments.map((x) => x.itemSeq)]).toEqual(['CONTRACTED', [1]]);
    expectError(
      await assign(o5.id, t1, [slot(1, 'VEHICULOS', 'V6')]),
      409,
      'CONFLICT',
      `El renglón 1 ya va en el viaje ${t1.code}`,
    );
    expectError(
      await assign(o1.id, t1, [slot(1, 'VEHICULOS', 'V4')]),
      409,
      'CONFLICT',
      `El renglón 1 ya va en el viaje ${t1.code}`,
    );
  });

  it('tramos: el del pedido; los que no se tocan no compiten por el mismo espacio', async () => {
    const t2 = await openTrip();
    const first = await contracted([truck('CCC-001')], 'pcl-con');
    const second = await contracted([truck('CCC-002')], 'con-iqt');
    const one = CargoOrderSchema.parse(ok(await assign(first.id, t2, [slot(1, 'VEHICULOS', 'V4')])));
    const two = CargoOrderSchema.parse(ok(await assign(second.id, t2, [slot(1, 'VEHICULOS', 'V4')])));
    expect([one.assignments[0]?.fromSeq, one.assignments[0]?.toSeq]).toEqual([0, 1]);
    expect([two.assignments[0]?.fromSeq, two.assignments[0]?.toSeq]).toEqual([1, 2]);
    const av = await availability(t2);
    expect([av.free('V4'), av.used('VEHICULOS', 'WEIGHT_KG')]).toEqual([
      [false, false],
      [18000, 18000],
    ]);
    const through = await contracted([truck('CCC-003')]);
    expectError(
      await assign(through.id, t2, [slot(1, 'VEHICULOS', 'V4')]),
      409,
      'RESOURCE_UNAVAILABLE',
      'Ocupado entre Pucallpa y Iquitos: V4',
    );
    // Escalas donde la carga solo sube o solo baja: el viaje no hace los otros trayectos.
    const place = (p: Place, offsetMinutes: number, over: object = {}) => ({
      locationId: loc[p],
      offsetMinutes,
      dwellMinutes: 0,
      allowsBoarding: true,
      allowsAlighting: true,
      pathToNext: null,
      ...over,
    });
    const tripVia = async (code: string, contamana: object) => {
      const route = await post('routes', {
        code,
        name: `Pucallpa – Iquitos ${code}`,
        modality: 'RIVER',
        stops: [
          place('pucallpa', 0, { allowsAlighting: false }),
          place('contamana', 720, contamana),
          place('iquitos', 2160, { allowsBoarding: false }),
        ],
      });
      return openTrip(undefined, route.id);
    };
    const boardOnly = await tripVia('PCL-IQT-S', { allowsAlighting: false });
    const toCon = await contracted([truck('CCC-004')], 'pcl-con');
    expectError(
      await assign(toCon.id, boardOnly, [slot(1, 'VEHICULOS', 'V1')]),
      409,
      'CONFLICT',
      `El viaje ${boardOnly.code} no lleva carga de Pucallpa a Contamana`,
    );
    ok(await assign(through.id, boardOnly, [slot(1, 'VEHICULOS', 'V1')]));
    const alightOnly = await tripVia('PCL-IQT-B', { allowsBoarding: false });
    const fromCon = await contracted([truck('CCC-005')], 'con-iqt');
    expectError(
      await assign(fromCon.id, alightOnly, [slot(1, 'VEHICULOS', 'V1')]),
      409,
      'CONFLICT',
      `El viaje ${alightOnly.code} no lleva carga de Contamana a Iquitos`,
    );
  });

  it('compatibilidad física: espacio corto, demasiado alto, zona que no recibe ese tipo, espacios y datos mal pedidos', async () => {
    const o = await contracted([truck('DDD-001')]);
    expectError(
      await assign(o.id, t1, [slot(1, 'VEHICULOS', 'V6')]),
      409,
      'CONFLICT',
      'El renglón 1 no cabe en el espacio V6: mide 9.50 m de largo y el espacio, 6.00 m',
    );
    const tall = await contracted([truck('DDD-002', { heightCm: 450 })]);
    expectError(
      await assign(tall.id, t1, [slot(1, 'VEHICULOS', 'V4')]),
      409,
      'CONFLICT',
      'El renglón 1 no cabe en «Cubierta de vehículos»: mide 4.50 m de alto y el máximo es 4.20 m',
    );
    expectError(
      await assign(o.id, t1, [slot(1, 'BODEGA')]),
      409,
      'CONFLICT',
      'La zona «Bodega» no recibe camión (el renglón 1)',
    );
    expectError(
      await assign(o.id, t1, [slot(1, 'VEHICULOS')]),
      409,
      'CONFLICT',
      'Elige un espacio de «Cubierta de vehículos» para el renglón 1',
    );
    expectError(
      await assign(o.id, t1, [slot(1, 'NOPE')]),
      400,
      'VALIDATION_FAILED',
      'El viaje no tiene la zona NOPE',
    );
    expectError(
      await assign(o.id, t1, [slot(1, 'VEHICULOS', 'V9')]),
      400,
      'VALIDATION_FAILED',
      'V9 no es un espacio de la zona «Cubierta de vehículos»',
    );
    expectError(
      await assign(o.id, t1, [slot(2, 'VEHICULOS', 'V4')]),
      400,
      'VALIDATION_FAILED',
      'El pedido no tiene el renglón 2',
    );
    expectError(
      await assign(o.id, t1, [slot(1, 'VEHICULOS', 'V4'), slot(1, 'VEHICULOS', 'V5')]),
      400,
      'VALIDATION_FAILED',
    );
    const goods = await contracted([sacks()]);
    expectError(
      await assign(goods.id, t1, [slot(1, 'VEHICULOS', 'V4')]),
      409,
      'CONFLICT',
      'La zona «Cubierta de vehículos» no recibe carga general (el renglón 1)',
    );
    const stored = CargoOrderSchema.parse(ok(await assign(goods.id, t1, [slot(1, 'BODEGA')])));
    expect(stored.assignments[0]?.fit.occupies).toEqual([
      { dimension: 'WEIGHT_KG', quantity: '2000.000' },
      { dimension: 'VOLUME_M3', quantity: '3.200' },
      { dimension: 'UNITS', quantity: '40' },
    ]);
    // Sin contratar no se asigna.
    const quoted = await requested([truck('DDD-003')]);
    expectError(
      await assign(quoted.id, t1, [slot(1, 'VEHICULOS', 'V4')]),
      409,
      'CONFLICT',
      'El pedido aún no está contratado: contrátalo antes de asignarlo a un viaje',
    );
    expectError(
      await as(a, 'post', `/api/v1/cargo-orders/${o.id}/assignments`, {
        tripId: randomUUID(),
        items: [slot(1, 'VEHICULOS', 'V4')],
      }),
      400,
      'VALIDATION_FAILED',
      'Ese viaje no es de la empresa',
    );
  });

  it('aprobación con cuatro ojos: la maquinaria queda PLANNED ocupando; quien pidió no aprueba ni rechaza; rechazada libera', async () => {
    const e1 = await contracted([excavator()]);
    const planned = CargoOrderSchema.parse(ok(await assign(e1.id, t1, [slot(1, 'MAQUINARIA')])));
    const [p] = planned.assignments;
    expect([planned.status, p?.status, p?.needsApproval]).toEqual(['SCHEDULED', 'PLANNED', true]);
    expect((await availability(t1)).used('MAQUINARIA', 'WEIGHT_KG')).toEqual([22000, 22000]);
    const id = p?.id as string;
    expectError(
      await act(e1.id, id, 'approve'),
      403,
      'FORBIDDEN',
      'La aprobación la da otra persona: quien pidió la asignación no la aprueba ni la rechaza',
    );
    expectError(await act(e1.id, id, 'approve', assigner), 403, 'FORBIDDEN');
    const approved = CargoOrderSchema.parse(ok(await act(e1.id, id, 'approve', approver)));
    expect(approved.assignments[0]).toMatchObject({
      status: 'CONFIRMED',
      decision: { approved: true, reason: null },
    });
    expectError(
      await act(e1.id, id, 'approve', approver2),
      409,
      'CONFLICT',
      'La asignación ya está aprobada',
    );
    // Una que no necesita aprobación (en otro viaje: la cubierta de vehículos de t1 ya lleva 55,3 t).
    const truckOrder = (await contracted([truck('EEE-001')])).id;
    const t = await openTrip();
    const plain = CargoOrderSchema.parse(ok(await assign(truckOrder, t, [slot(1, 'VEHICULOS', 'V1')])));
    expectError(
      await act(truckOrder, plain.assignments[0]?.id as string, 'approve', approver),
      409,
      'CONFLICT',
      'La asignación no necesita aprobación',
    );

    // Rechazo: quien pidió no rechaza; otra persona, con motivo; libera y el pedido vuelve a esperar viaje.
    const e2 = await contracted([excavator()]);
    const p2 = CargoOrderSchema.parse(ok(await assign(e2.id, t1, [slot(1, 'MAQUINARIA')], assigner)));
    const id2 = p2.assignments[0]?.id as string;
    expect((await availability(t1)).used('MAQUINARIA', 'WEIGHT_KG')).toEqual([44000, 44000]);
    expectError(await act(e2.id, id2, 'reject', assigner), 403, 'FORBIDDEN');
    const rejected = CargoOrderSchema.parse(
      ok(await act(e2.id, id2, 'reject', undefined, 'La rampa no soporta ese peso')),
    );
    expect([rejected.status, rejected.assignments[0]?.status, rejected.assignments[0]?.decision]).toEqual([
      'CONTRACTED',
      'REJECTED',
      expect.objectContaining({ approved: false, reason: 'La rampa no soporta ese peso' }),
    ]);
    expect((await availability(t1)).used('MAQUINARIA', 'WEIGHT_KG')).toEqual([22000, 22000]);
    expectError(await act(e2.id, id2, 'reject', approver), 409, 'CONFLICT', 'La asignación ya fue rechazada');
    expectError(
      await act(e2.id, id2, 'release'),
      409,
      'CONFLICT',
      'La asignación fue rechazada: ya no ocupa',
    );

    // Dos aprobaciones a la vez: una sola gana.
    const p3 = CargoOrderSchema.parse(ok(await assign(e2.id, t1, [slot(1, 'MAQUINARIA')])));
    const id3 = p3.assignments.find((x) => x.status === 'PLANNED')?.id as string;
    const both = await Promise.all([
      act(e2.id, id3, 'approve', approver),
      act(e2.id, id3, 'approve', approver2),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const after = await order(e2.id);
    expect(after.assignments.map((x) => x.status)).toEqual(['CONFIRMED', 'REJECTED']);
    expect((await availability(t1)).used('MAQUINARIA', 'WEIGHT_KG')).toEqual([44000, 44000]);
  });

  it('liberar: deja de ocupar y el pedido vuelve a CONTRACTED; se puede volver a asignar; queda la historia', async () => {
    const o = await contracted([truck('FFF-001')]);
    const t = await openTrip();
    const assigned = CargoOrderSchema.parse(
      ok(await assign(o.id, t, [slot(1, 'VEHICULOS', 'V2')], assigner)),
    );
    const id = assigned.assignments[0]?.id as string;
    expectError(await act(o.id, id, 'release', reader), 403, 'FORBIDDEN');
    expectError(await act(randomUUID(), id, 'release'), 404, 'NOT_FOUND', 'Asignación no encontrada');
    const released = CargoOrderSchema.parse(
      ok(await act(o.id, id, 'release', assigner, 'El cliente cambió de fecha')),
    );
    expect([
      released.status,
      released.assignments[0]?.status,
      released.assignments[0]?.release?.reason,
    ]).toEqual(['CONTRACTED', 'RELEASED', 'El cliente cambió de fecha']);
    let av = await availability(t);
    expect([av.free('V2'), av.used('VEHICULOS', 'WEIGHT_KG')]).toEqual([
      [true, true],
      [0, 0],
    ]);
    expectError(await act(o.id, id, 'release'), 409, 'CONFLICT', 'La asignación ya está liberada');
    const again = CargoOrderSchema.parse(ok(await assign(o.id, t, [slot(1, 'VEHICULOS', 'V2')])));
    expect([again.status, again.assignments.map((x) => x.status)]).toEqual([
      'SCHEDULED',
      ['CONFIRMED', 'RELEASED'],
    ]);
    av = await availability(t);
    expect(av.free('V2')).toEqual([false, false]);
  });

  it('la salida del viaje libera la carga que sube ahí sin aprobar o sin cargar (10.3a); después no se asigna', async () => {
    const t = await openTrip(soon(2));
    const confirmed = await contracted([truck('GGG-001')]);
    const ca = CargoOrderSchema.parse(ok(await assign(confirmed.id, t, [slot(1, 'VEHICULOS', 'V1')])));
    const pending = await contracted([excavator()]);
    ok(await assign(pending.id, t, [slot(1, 'MAQUINARIA')]));
    // Sube en Contamana: no la libera la salida de Pucallpa.
    const later = await contracted([excavator()], 'con-iqt');
    const la = CargoOrderSchema.parse(ok(await assign(later.id, t, [slot(1, 'MAQUINARIA')])));
    expect((await availability(t)).used('MAQUINARIA', 'WEIGHT_KG')).toEqual([22000, 44000]);
    ok(await as(a, 'post', `/api/v1/trips/${t.id}/stops/0/depart`));
    const p = await order(pending.id);
    expect([p.status, p.assignments[0]?.status, p.assignments[0]?.release?.reason]).toEqual([
      'CONTRACTED',
      'RELEASED',
      'El viaje salió de Pucallpa sin la aprobación',
    ]);
    expect((await availability(t)).used('MAQUINARIA', 'WEIGHT_KG')).toEqual([0, 22000]);
    const c = await order(confirmed.id);
    expect([c.status, c.assignments[0]?.status, c.assignments[0]?.release?.reason]).toEqual([
      'CONTRACTED',
      'RELEASED',
      'El viaje salió de Pucallpa sin cargarlo',
    ]);
    expect((await order(later.id)).assignments[0]?.status).toBe('PLANNED');
    ok(await act(later.id, la.assignments[0]?.id as string, 'approve', approver));
    expectError(
      await assign(pending.id, t, [slot(1, 'MAQUINARIA')]),
      409,
      'CONFLICT',
      'El viaje ya salió de Pucallpa',
    );
    expectError(
      await act(confirmed.id, ca.assignments[0]?.id as string, 'release'),
      409,
      'CONFLICT',
      'La asignación ya está liberada',
    );
  });

  it('20 asignaciones a la vez por el último espacio y 20 por el último cupo de peso: gana exactamente una', async () => {
    const t = await openTrip();
    for (const [i, code] of ['V1', 'V2', 'V3', 'V4', 'V5'].entries()) {
      ok(await assign((await contracted([car(`HHH-00${i}`)])).id, t, [slot(1, 'VEHICULOS', code)]));
    }
    const cars = [];
    for (let i = 0; i < 20; i += 1) cars.push(await contracted([car(`JJJ-${String(i).padStart(3, '0')}`)]));
    const slotRace = await Promise.all(cars.map((o) => assign(o.id, t, [slot(1, 'VEHICULOS', 'V6')])));
    expect(slotRace.filter((r) => r.status === 200)).toHaveLength(1);
    const lost = slotRace.filter((r) => r.status !== 200);
    expect(lost.map((r) => [r.status, r.body.error?.code, r.body.error?.message])).toEqual(
      Array.from({ length: 19 }, () => [409, 'RESOURCE_UNAVAILABLE', 'Ocupado entre Pucallpa y Iquitos: V6']),
    );

    ok(await assign((await contracted([excavator()])).id, t, [slot(1, 'MAQUINARIA')]));
    const machines = [];
    for (let i = 0; i < 20; i += 1) machines.push(await contracted([excavator()]));
    const weightRace = await Promise.all(machines.map((o) => assign(o.id, t, [slot(1, 'MAQUINARIA')])));
    expect(weightRace.filter((r) => r.status === 200)).toHaveLength(1);
    expect(weightRace.filter((r) => r.status !== 200).map((r) => r.body.error?.message)).toEqual(
      Array.from({ length: 19 }, () => 'La zona MAQUINARIA (kg) sin capacidad entre Pucallpa y Contamana'),
    );
    const av = await availability(t);
    expect([av.used('VEHICULOS', 'WEIGHT_KG'), av.used('MAQUINARIA', 'WEIGHT_KG')]).toEqual([
      [7800, 7800],
      [44000, 44000],
    ]);
    // Conciliación (capacity-and-inventory §6.8): cada contador es la suma de lo asignado que cubre su tramo.
    const drift = await seed.query(
      `SELECT u.pool_id FROM trip_pool_segment_usage u
         LEFT JOIN pool_allocations p ON p.pool_id = u.pool_id AND p.status <> 'RELEASED' AND p.stop_range @> u.segment_seq
        GROUP BY u.pool_id, u.segment_seq, u.used HAVING u.used <> coalesce(sum(p.quantity), 0)`,
    );
    expect(drift.rows).toEqual([]);
  });

  it('venta rápida (F10-Q2): cotiza, acepta, contrata y asigna en un paso; si algo falla no queda nada; idempotente', async () => {
    const t = await openTrip();
    const quick = async (orderId: string, over: object = {}, key = randomUUID(), userId?: string) =>
      http()
        .post(`/api/v1/cargo-orders/${orderId}/quick-sale`)
        .set('Host', a.host)
        .set('Cookie', await cookie(a, userId ?? a.adminUserId))
        .set('X-CSRF-Token', CSRF)
        .set('Idempotency-Key', key)
        .send({
          channelId: counter.pcl,
          routeId,
          expectedTotal: '400',
          acceptedBy: { docType: 'DNI', docNumber: '45678912', givenNames: 'Rosa', lastNames: 'Pinedo' },
          payments: [cash('400')],
          tripId: t.id,
          items: [slot(1, 'VEHICULOS', 'V1')],
          ...over,
        });
    const o = await requested([car('KKK-001')]);
    expectError(
      await quick(o.id, { expectedTotal: '350' }),
      409,
      'CONFLICT',
      'El precio calculado cambió: ahora es S/ 400.00. Revísalo antes de cotizar',
    );
    const untouched = await order(o.id);
    expect([untouched.status, untouched.quotes, untouched.sale, untouched.assignments]).toEqual([
      'REQUESTED',
      [],
      null,
      [],
    ]);
    expectError(
      await quick(o.id, {}, randomUUID(), reader),
      403,
      'FORBIDDEN',
      'La venta rápida exige también el permiso para contratar',
    );
    const key = randomUUID();
    const res = await quick(o.id, {}, key);
    const sold = CargoOrderSchema.parse(ok(res));
    expect(res.headers['idempotent-replayed']).toBeUndefined();
    expect([
      sold.status,
      sold.quotes.map((q) => [q.version, q.phase, q.total]),
      sold.contract?.paymentMode,
    ]).toEqual(['SCHEDULED', [[1, 'ACCEPTED', '400.00']], 'ORIGIN']);
    expect(sold.sale).toMatchObject({ total: '400.00', paidTotal: '400.00' });
    expect(sold.assignments.map((x) => [x.status, x.slotCodes])).toEqual([['CONFIRMED', ['V1']]]);
    const replay = await quick(o.id, {}, key);
    expect([replay.status, replay.headers['idempotent-replayed'], replay.body.sale.id]).toEqual([
      200,
      'true',
      sold.sale?.id,
    ]);
    expectError(
      await quick(o.id),
      409,
      'CONFLICT',
      'La venta rápida es para un pedido recién registrado, aún sin cotizar',
    );
    // La zona exige aprobación: no se vende en un paso y no queda nada.
    const machineDeck = await requested([car('KKK-002')]);
    expectError(
      await quick(machineDeck.id, { items: [slot(1, 'MAQUINARIA')] }),
      409,
      'CONFLICT',
      'La zona «Maquinaria» exige aprobación: cotiza, contrata y asigna el renglón 1 por separado',
    );
    const left = await order(machineDeck.id);
    expect([left.status, left.quotes, left.sale]).toEqual(['REQUESTED', [], null]);
    // No cabe: tampoco queda nada.
    expectError(
      await quick(machineDeck.id),
      409,
      'RESOURCE_UNAVAILABLE',
      'Ocupado entre Pucallpa y Iquitos: V1',
    );
    expect((await order(machineDeck.id)).status).toBe('REQUESTED');
    const goods = await requested([sacks()]);
    expectError(
      await quick(goods.id, { items: [slot(1, 'BODEGA')] }),
      409,
      'CONFLICT',
      'La venta rápida es solo para vehículos: la carga se cotiza y se contrata aparte',
    );
  });

  it('lecturas del mostrador (10.5a): canales, tarifas de hoy, viajes del trayecto y lo libre en todo el tramo', async () => {
    const desk = CargoDeskSchema.parse(ok(await as(a, 'get', '/api/v1/cargo-desk', undefined, reader)));
    expect(desk.settings.quoteValidDays).toBe(7);
    expect(desk.channels.map((c) => [c.kind, c.branchId]).sort()).toEqual(
      [branch.pcl, branch.con, branch.iqt].map((id) => ['COUNTER', id]).sort(),
    );
    expect(desk.origins.map((b) => b.code)).toEqual(['CON', 'PCL']);
    expect(desk.destinations.map((b) => [b.code, b.locationId])).toEqual([
      ['CON', loc.contamana],
      ['IQT', loc.iquitos],
    ]);
    expect(desk.rateTables).toEqual([
      { id: tableId, name: 'Carga fluvial', chargeBasis: 'LINEAR', needsDimensions: true },
    ]);
    expect(
      desk.vehicleFares
        .filter((f) => f.originLocationId === loc.pucallpa && f.destinationLocationId === loc.iquitos)
        .map((f) => [f.routeCode, f.priceClassCode, f.amount]),
    ).toEqual([
      ['PCL-IQT', 'AUTO', '400.00'],
      ['PCL-IQT', 'CAMION', '1500.00'],
    ]);
    expect(desk.company.legalName).toBe('asignaciones-a SAC');

    const t = await openTrip();
    const o = await contracted([truck('OOO-001')], 'con-iqt');
    ok(await assign(o.id, t, [slot(1, 'VEHICULOS', 'V3')]));
    const leg = (from: string, to: string) => `originBranchId=${from}&destinationBranchId=${to}`;
    const trips = async (from: string, to: string) =>
      CargoDeskTripsResponseSchema.parse(
        ok(await as(a, 'get', `/api/v1/cargo-desk/trips?${leg(from, to)}`, undefined, reader)),
      ).trips;
    const whole = await trips(branch.pcl, branch.iqt);
    expect(whole.find((x) => x.id === t.id)).toMatchObject({
      code: t.code,
      routeId,
      fromSeq: 0,
      toSeq: 2,
      vehicle: { code: 'MN-01', name: 'Motonave Amazonas' },
    });
    expect(whole.map((x) => x.departureAt)).toEqual([...whole.map((x) => x.departureAt)].sort());
    // En el sentido contrario no para ninguno.
    expect(await trips(branch.iqt, branch.pcl)).toEqual([]);

    const board = async (from: string, to: string) =>
      CargoDeskBoardSchema.parse(
        ok(await as(a, 'get', `/api/v1/cargo-desk/trips/${t.id}?${leg(from, to)}`, undefined, reader)),
      );
    const view = (b: Awaited<ReturnType<typeof board>>) => {
      const deck = b.zones.find((z) => z.code === 'VEHICULOS');
      return [
        deck?.slots.filter((s) => !s.free).map((s) => s.code),
        deck?.pools.map((p) => [p.dimension, p.capacity, p.free]),
      ];
    };
    const full = await board(branch.pcl, branch.iqt);
    expect([
      full.cellCm,
      full.zones.map((z) => [z.code, z.slots.length, z.constraints?.manualApproval]),
    ]).toEqual([
      50,
      [
        ['VEHICULOS', 6, false],
        ['MAQUINARIA', 0, true],
        ['BODEGA', 0, undefined],
      ],
    ]);
    // De Pucallpa a Iquitos manda el tramo más ocupado; hasta Contamana, la cubierta está vacía.
    expect(view(full)).toEqual([
      ['V3'],
      [
        ['WEIGHT_KG', 60000, 42000],
        ['LINEAR_M', 40, 30.5],
      ],
    ]);
    expect(full.zones[0]?.pools[0]?.tightest).toEqual({ from: 'Contamana', to: 'Iquitos' });
    // La lista dice lo mismo de cada zona, sin abrir el viaje (10.5b).
    const space = async (from: string, to: string) =>
      (await trips(from, to)).find((x) => x.id === t.id)?.space.map((z) => [z.code, z.slots, z.weight]);
    expect(await space(branch.pcl, branch.iqt)).toEqual([
      ['BODEGA', null, { free: 5000, capacity: 5000 }],
      ['MAQUINARIA', null, { free: 50000, capacity: 50000 }],
      ['VEHICULOS', { free: 5, total: 6 }, { free: 42000, capacity: 60000 }],
    ]);
    expect((await space(branch.pcl, branch.con))?.[2]).toEqual([
      'VEHICULOS',
      { free: 6, total: 6 },
      { free: 60000, capacity: 60000 },
    ]);
    expect(view(await board(branch.pcl, branch.con))).toEqual([
      [],
      [
        ['WEIGHT_KG', 60000, 60000],
        ['LINEAR_M', 40, 40],
      ],
    ]);

    expectError(await as(a, 'get', '/api/v1/cargo-desk/trips'), 400, 'VALIDATION_FAILED');
    expectError(
      await as(a, 'get', `/api/v1/cargo-desk/trips/${t.id}?${leg(branch.iqt, branch.pcl)}`),
      404,
      'NOT_FOUND',
    );
    // Otra empresa: ni las sucursales ni el viaje; y sin cargo.read, nada.
    expect(CargoDeskSchema.parse(ok(await as(b, 'get', '/api/v1/cargo-desk')))).toMatchObject({
      channels: [],
      origins: [],
      rateTables: [],
      vehicleFares: [],
    });
    expectError(
      await as(b, 'get', `/api/v1/cargo-desk/trips/${t.id}?${leg(branch.pcl, branch.iqt)}`),
      400,
      'VALIDATION_FAILED',
      'Una de las sucursales no es de la empresa',
    );
    const nobody = await member('sin-carga@asignaciones-a.pe', ['trips.manage']);
    expectError(await as(a, 'get', '/api/v1/cargo-desk', undefined, nobody), 403, 'FORBIDDEN');
  });

  it('por aprobar (10.5b): quién pidió, qué ocupa y cuánto queda; lo propio va marcado; solo para quien aprueba', async () => {
    const list = async (userId?: string) =>
      CargoApprovalsResponseSchema.parse(
        ok(await as(a, 'get', '/api/v1/cargo-desk/approvals', undefined, userId)),
      );
    const before = (await list()).total;
    const t = await openTrip();
    const o = await contracted([truck('APR-001'), excavator()]);
    ok(await assign(o.id, t, [slot(1, 'VEHICULOS', 'V1'), slot(2, 'MAQUINARIA')]));
    const approver = await member('aprueba-lista@asignaciones-a.pe', ['cargo.assignment.approve']);

    const own = await list();
    expect(own.total).toBe(before + 1);
    // El camión no espera a nadie.
    const mine = own.approvals.filter((x) => x.order.id === o.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      order: { label: o.label, senderName: 'Rosa Pinedo', specialConditions: null },
      item: { seq: 2, kind: 'HEAVY_MACHINERY', quantity: 1, unitWeightKg: '22000.000', plate: null },
      requestedBy: { name: 'Gerencia General', mine: true },
      trip: {
        id: t.id,
        code: t.code,
        vehicleCode: 'MN-01',
        originName: 'Pucallpa',
        destinationName: 'Iquitos',
      },
      zoneName: 'Maquinaria',
      slotCodes: [],
      pools: [
        { dimension: 'WEIGHT_KG', capacity: 50000, used: 22000, own: 22000 },
        { dimension: 'LINEAR_M', capacity: 30, used: 9.8, own: 9.8 },
      ],
    });
    const departures = own.approvals.map((x) => x.trip.departureAt);
    expect(departures).toEqual([...departures].sort());
    // Ni documentos ni teléfonos.
    expect(JSON.stringify(own)).not.toMatch(/45678912|987654321/);

    const theirs = (await list(approver)).approvals.find((x) => x.order.id === o.id);
    expect(theirs?.requestedBy).toEqual({ name: 'Gerencia General', mine: false });
    ok(await act(o.id, theirs?.id as string, 'approve', approver));
    expect((await list(approver)).approvals.some((x) => x.order.id === o.id)).toBe(false);

    expectError(await as(a, 'get', '/api/v1/cargo-desk/approvals', undefined, reader), 403, 'FORBIDDEN');
    expect(
      CargoApprovalsResponseSchema.parse(ok(await as(b, 'get', '/api/v1/cargo-desk/approvals'))),
    ).toEqual({ approvals: [], total: 0 });
  });

  it('reglas de la base: ocupa lo suyo, no se borra, solo cambia su estado, cuatro ojos, una activa por renglón, programado', async () => {
    const o = await contracted([truck('LLL-001')]);
    const t = await openTrip();
    const assigned = CargoOrderSchema.parse(ok(await assign(o.id, t, [slot(1, 'VEHICULOS', 'V3')])));
    const id = assigned.assignments[0]?.id as string;
    const item = o.lines[0]?.id as string;
    const membership = (
      await seed.query<{ id: string }>(`SELECT id FROM tenant_memberships WHERE tenant_id = $1 LIMIT 1`, [
        a.id,
      ])
    ).rows[0]?.id as string;
    const insert = (status: string, needsApproval: boolean, itemId = item, orderId = o.id) =>
      `INSERT INTO cargo_assignments (id, tenant_id, order_id, item_id, trip_id, from_seq, to_seq, zone_code, slot_codes,
                                      status, needs_approval, fit, created_by_kind, created_by_id)
       VALUES (gen_random_uuid(), '${a.id}', '${orderId}', '${itemId}', '${t.id}', 0, 2, 'VEHICULOS', '{}',
               '${status}', ${needsApproval}, '{}', 'MEMBERSHIP', '${membership}')`;
    // Una segunda activa para el mismo renglón.
    expect(await dbError(a, insert('CONFIRMED', false))).toMatch(/cargo_assignments_one_active/);
    // Activa sin ocupar nada (otro pedido, sin asignación): al confirmar, la comprobación diferida la rechaza.
    const other = await contracted([truck('LLL-002')]);
    expect(await dbError(a, insert('CONFIRMED', false, other.lines[0]?.id, other.id), [], true)).toMatch(
      /ocupa sus espacios y los cupos de su zona/,
    );
    expect(await dbError(a, insert('PLANNED', false, other.lines[0]?.id, other.id))).toMatch(
      /nace planificada si exige aprobación/,
    );
    // yebo_app no tiene DELETE ni UPDATE de esas columnas (ADR-034); ni el dueño de las tablas se salta el guardián.
    expect(await dbError(a, `DELETE FROM cargo_assignments WHERE id = $1`, [id])).toMatch(
      /permission denied/,
    );
    expect(await dbError(a, `UPDATE cargo_assignments SET zone_code = 'BODEGA' WHERE id = $1`, [id])).toMatch(
      /permission denied/,
    );
    expect(await asOwner(`DELETE FROM cargo_assignments WHERE id = $1`, [id])).toMatch(/no se borra/);
    expect(await asOwner(`UPDATE cargo_assignments SET zone_code = 'BODEGA' WHERE id = $1`, [id])).toMatch(
      /solo cambian su estado, su decisión, su liberación, su carga y su descarga/,
    );
    expect(await asOwner(`UPDATE cargo_assignments SET fit = '{}' WHERE id = $1`, [id])).toMatch(
      /solo cambian su estado, su decisión, su liberación, su carga y su descarga/,
    );
    // Liberarla sin soltar lo que ocupa: al confirmar, no cuadra.
    expect(
      await dbError(
        a,
        `UPDATE cargo_assignments SET status = 'RELEASED', released_at = now(), released_by_kind = 'MEMBERSHIP',
                released_by_id = $2, release_reason = 'Prueba de la base' WHERE id = $1`,
        [id, membership],
        true,
      ),
    ).toMatch(/rechazada o liberada no ocupa nada/);
    // El pedido no deja de estar programado mientras todos sus renglones tengan viaje.
    expect(
      await dbError(a, `UPDATE cargo_orders SET status = 'CONTRACTED' WHERE id = $1`, [o.id], true),
    ).toMatch(/no coincide con el de sus renglones/);
    // Cuatro ojos y transiciones, en una de maquinaria pendiente.
    const e = await contracted([excavator()]);
    const pe = CargoOrderSchema.parse(ok(await assign(e.id, t, [slot(1, 'MAQUINARIA')])));
    const pid = pe.assignments[0]?.id as string;
    expect(
      await dbError(
        a,
        `UPDATE cargo_assignments SET status = 'CONFIRMED', decided_at = now(), decided_by_kind = created_by_kind,
                decided_by_id = created_by_id WHERE id = $1`,
        [pid],
      ),
    ).toMatch(/cargo_assignments_state/);
    expect(
      await dbError(a, `UPDATE cargo_assignments SET status = 'CONFIRMED' WHERE id = $1`, [pid]),
    ).toMatch(/cargo_assignments_state/);
    ok(await act(e.id, pid, 'reject', approver));
    expect(
      await dbError(a, `UPDATE cargo_assignments SET status = 'CONFIRMED' WHERE id = $1`, [pid]),
    ).toMatch(/no pasa de REJECTED a CONFIRMED/);
  });

  it('aislamiento: otra empresa no ve ni toca las asignaciones', async () => {
    const o = await contracted([truck('MMM-001')]);
    const t = await openTrip();
    const assigned = CargoOrderSchema.parse(ok(await assign(o.id, t, [slot(1, 'VEHICULOS', 'V5')])));
    const id = assigned.assignments[0]?.id as string;
    expectError(await as(b, 'get', `/api/v1/cargo-orders/${o.id}`), 404, 'NOT_FOUND');
    expectError(
      await as(b, 'post', `/api/v1/cargo-orders/${o.id}/assignments/${id}/release`, { reason: 'Intruso' }),
      404,
      'NOT_FOUND',
      'Asignación no encontrada',
    );
    expectError(
      await assign(o.id, t, [slot(1, 'VEHICULOS', 'V6')], b.adminUserId, b),
      400,
      'VALIDATION_FAILED',
      'Ese viaje no es de la empresa',
    );
    const seen = await inTenant(b, (cl) => cl.query(`SELECT count(*)::int AS n FROM cargo_assignments`));
    expect(seen.rows[0]).toEqual({ n: 0 });
  });

  it('permisos, empresa suspendida (asignar es cumplir lo contratado) y módulo del renglón', async () => {
    const o = await contracted([truck('NNN-001')]);
    const fresh = await requested([car('NNN-002')]);
    const t = await openTrip();
    expectError(await assign(o.id, t, [slot(1, 'VEHICULOS', 'V1')], reader), 403, 'FORBIDDEN');
    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 10.2b' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      const res = await assign(o.id, t, [slot(1, 'VEHICULOS', 'V1')], assigner);
      expect([res.status, res.body.status]).toEqual([200, 'SCHEDULED']);
      const quick = await http()
        .post(`/api/v1/cargo-orders/${fresh.id}/quick-sale`)
        .set('Host', a.host)
        .set('Cookie', await cookie(a))
        .set('X-CSRF-Token', CSRF)
        .set('Idempotency-Key', randomUUID())
        .send({
          channelId: counter.pcl,
          routeId,
          expectedTotal: '400',
          acceptedBy: { docType: 'DNI', docNumber: '45678912', givenNames: 'Rosa', lastNames: 'Pinedo' },
          payments: [cash('400')],
          tripId: t.id,
          items: [slot(1, 'VEHICULOS', 'V2')],
        });
      expectError(quick, 403, 'TENANT_RESTRICTED');
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
    const pending = await contracted([truck('NNN-003')]);
    const revoked = await asStaff('post', `/api/v1/platform/tenants/${a.id}/module-overrides`, {
      moduleCode: 'VEHICLE_TRANSPORT',
      effect: 'REVOKE',
      reason: 'Prueba 10.2b',
    });
    expect(revoked.status).toBe(201);
    expectError(
      await assign(pending.id, t, [slot(1, 'VEHICULOS', 'V2')]),
      403,
      'MODULE_NOT_ENABLED',
      /«Camión»/,
    );
    expect((await order(pending.id)).assignments).toEqual([]);
  });
});
