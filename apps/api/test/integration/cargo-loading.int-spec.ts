/**
 * Fase 10.3a · Carga, descarga y seguimiento de la carga (main-flows F6; F10-Q11 y F10-Q15). PostgreSQL y Redis reales,
 * con una empresa SOLO de carga y de vehículos y la motonave de la 10.2b: cargar en la parada de origen (con el viaje
 * ahí y antes de que salga), deshacer la carga, descargar en la de destino (con el viaje ya llegado), el estado del
 * pedido según sus renglones (el más atrasado manda), la salida que libera lo no cargado, las reversiones de las horas
 * reales, el seguimiento interno, la carga del viaje parada por parada, una sola carga bajo concurrencia, reglas de la
 * base, aislamiento y permisos.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  CargoOrderSchema,
  CargoTrackingSchema,
  TripCargoSchema,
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

describe('Fase 10.3a · carga, descarga y seguimiento de la carga', () => {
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
  let loader = '';
  let reader = '';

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
      await seedPlatformSession(seed, { email: 'cargas@yebo.pe', role: 'SUPERADMIN', now: new Date() })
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
    a = await company('cargas-a', v.body.id);
    b = await company('cargas-b', v.body.id);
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
  let boat = { typeId: '', layoutId: '' };
  /** Una motonave con el plano de carga: cada viaje que sale pronto lleva la suya (no se cruzan en el horario). */
  const newBoat = async (code: string): Promise<string> => {
    const id = (
      await post('vehicles', {
        code,
        name: `Motonave ${code}`,
        vehicleTypeId: boat.typeId,
        registration: code,
        status: 'ACTIVE',
        ownership: 'OWN',
        nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
        features: [],
      })
    ).id as string;
    await post(`vehicles/${id}/layout-assignments`, {
      layoutId: boat.layoutId,
      version: 1,
      validFrom: day(0),
      validTo: null,
    });
    return id;
  };
  let trips = 0;
  const openTrip = async (departure?: string, route = routeId): Promise<Trip> => {
    trips += 1;
    const trip = await post('trips', {
      routeId: route,
      departureLocal: departure ?? `${day(5 * trips + 5)}T08:00`,
      vehicleId: departure ? await newBoat(`MN-${String(trips + 1).padStart(2, '0')}`) : vehicleId,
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
    boat = { typeId: type.id, layoutId: layout.layoutId };
    vehicleId = await newBoat('MN-01');
    loader = await member('estiba@cargas-a.pe', ['cargo.load', 'cargo.read']);
    reader = await member('consulta@cargas-a.pe', ['cargo.read', 'cargo.assign']);
  });

  const step = async (
    orderId: string,
    assignmentId: string,
    action: 'load' | 'unload' | 'revert-load',
    body: object = {},
    userId = loader,
    c = a,
  ) => as(c, 'post', `/api/v1/cargo-orders/${orderId}/assignments/${assignmentId}/${action}`, body, userId);
  const time = async (trip: Trip, seq: number, what: 'arrive' | 'depart') =>
    ok(await as(a, 'post', `/api/v1/trips/${trip.id}/stops/${seq}/${what}`));
  const revertLast = async (trip: Trip) =>
    as(a, 'post', `/api/v1/trips/${trip.id}/stops/revert-last`, { reason: 'Hora mal registrada' });
  const assigned = async (items: Item[], trip: Trip, slots: object[], leg: Leg = 'pcl-iqt') => {
    const o = await contracted(items, leg);
    const body = CargoOrderSchema.parse(ok(await assign(o.id, trip, slots)));
    const ids = [...body.assignments].sort((x, y) => x.itemSeq - y.itemSeq).map((x) => x.id);
    return { id: o.id, ids };
  };
  const tracking = async (orderId: string) =>
    CargoTrackingSchema.parse(ok(await as(a, 'get', `/api/v1/cargo-orders/${orderId}/tracking`)));

  it('cargar y descargar: transiciones, estado del pedido, horas del viaje y seguimiento', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([truck('LLL-001')], t, [slot(1, 'VEHICULOS', 'V1')]);
    const [id] = o.ids as [string];
    expectError(await step(o.id, id, 'unload'), 409, 'CONFLICT', 'El renglón 1 no se cargó');
    expectError(
      await step(o.id, id, 'revert-load', { reason: 'Error' }),
      409,
      'CONFLICT',
      'El renglón 1 no está cargado',
    );
    let body = CargoOrderSchema.parse(
      ok(await step(o.id, id, 'load', { notes: 'Rayón en la puerta izquierda' })),
    );
    expect([body.status, body.assignments[0]?.loadedAt !== null, body.assignments[0]?.unloadedAt]).toEqual([
      'LOADED',
      true,
      null,
    ]);
    expectError(await step(o.id, id, 'load'), 409, 'CONFLICT', 'El renglón 1 ya está cargado');
    expectError(await step(o.id, id, 'unload'), 409, 'CONFLICT', 'El viaje aún no llega a Iquitos');
    expectError(
      await act(o.id, id, 'release'),
      409,
      'CONFLICT',
      'El renglón 1 ya está cargado: deshaz la carga antes de liberarlo',
    );
    await time(t, 0, 'depart');
    expect((await order(o.id)).status).toBe('IN_TRANSIT');
    expectError(
      await step(o.id, id, 'revert-load', { reason: 'Se bajó en el muelle' }),
      409,
      'CONFLICT',
      'El viaje ya salió de Pucallpa: la carga ya no se deshace',
    );
    await time(t, 1, 'arrive');
    await time(t, 1, 'depart');
    expect((await order(o.id)).status).toBe('IN_TRANSIT');
    await time(t, 2, 'arrive');
    body = CargoOrderSchema.parse(ok(await step(o.id, id, 'unload', { notes: 'Sin novedad' })));
    expect([body.status, body.assignments[0]?.unloadedAt !== null]).toEqual(['UNLOADED', true]);
    expectError(await step(o.id, id, 'unload'), 409, 'CONFLICT', 'El renglón 1 ya está descargado');
    expectError(
      await act(o.id, id, 'release'),
      409,
      'CONFLICT',
      'El renglón 1 ya se descargó: la asignación no se libera',
    );
    expectError(
      await revertLast(t),
      409,
      'CONFLICT',
      'Ya se descargó carga en Iquitos: la llegada no se revierte',
    );
    const h = await tracking(o.id);
    expect(h.events.map((e) => [e.seq, e.status ?? e.event, e.itemSeq, e.city, e.tripCode])).toEqual([
      [1, 'REQUESTED', null, 'Pucallpa', null],
      [2, 'QUOTED', null, 'Pucallpa', null],
      [3, 'APPROVED', null, 'Pucallpa', null],
      [4, 'CONTRACTED', null, 'Pucallpa', null],
      [5, 'SCHEDULED', null, 'Pucallpa', null],
      [6, 'LOADED', 1, 'Pucallpa', t.code],
      [7, 'LOADED', null, 'Pucallpa', null],
      [8, 'IN_TRANSIT', null, 'Pucallpa', null],
      [9, 'UNLOADED', 1, 'Iquitos', t.code],
      [10, 'UNLOADED', null, 'Iquitos', null],
    ]);
    expect(h.loadings.map((l) => [l.itemSeq, l.event, l.stopName, l.notes, l.tripCode])).toEqual([
      [1, 'LOADED', 'Pucallpa', 'Rayón en la puerta izquierda', t.code],
      [1, 'UNLOADED', 'Iquitos', 'Sin novedad', t.code],
    ]);
  });

  it('dos renglones: el más atrasado manda; deshacer la carga; la salida libera lo no cargado y revertirla no lo restituye', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([truck('MMM-001'), car('MMM-002')], t, [
      slot(1, 'VEHICULOS', 'V1'),
      slot(2, 'VEHICULOS', 'V2'),
    ]);
    const [i1, i2] = o.ids as [string, string];
    expect(CargoOrderSchema.parse(ok(await step(o.id, i1, 'load'))).status).toBe('SCHEDULED');
    expectError(await step(o.id, i1, 'revert-load', {}), 400, 'VALIDATION_FAILED');
    expect(
      CargoOrderSchema.parse(
        ok(await step(o.id, i1, 'revert-load', { reason: 'Se cargó en el espacio equivocado' })),
      ).assignments.find((x) => x.id === i1)?.loadedAt,
    ).toBeNull();
    ok(await step(o.id, i1, 'load'));
    expect(CargoOrderSchema.parse(ok(await step(o.id, i2, 'load'))).status).toBe('LOADED');
    // Otro pedido asignado y sin cargar, y una excavadora que espera aprobación.
    const late = await assigned([car('MMM-003')], t, [slot(1, 'VEHICULOS', 'V3')]);
    const pending = await assigned([excavator()], t, [slot(1, 'MAQUINARIA')]);
    expectError(
      await step(pending.id, pending.ids[0] as string, 'load'),
      409,
      'CONFLICT',
      'La asignación espera aprobación: aún no se carga',
    );
    await time(t, 0, 'depart');
    expect((await order(o.id)).status).toBe('IN_TRANSIT');
    const l = await order(late.id);
    expect([l.status, l.assignments[0]?.status, l.assignments[0]?.release?.reason]).toEqual([
      'CONTRACTED',
      'RELEASED',
      'El viaje salió de Pucallpa sin cargarlo',
    ]);
    expect((await order(pending.id)).assignments[0]?.release?.reason).toBe(
      'El viaje salió de Pucallpa sin la aprobación',
    );
    expect((await availability(t)).free('V3')).toEqual([true, true]);
    expectError(
      await step(late.id, late.ids[0] as string, 'load'),
      409,
      'CONFLICT',
      'La asignación está liberada',
    );
    ok(await revertLast(t));
    expect([(await order(o.id)).status, (await order(late.id)).status]).toEqual(['LOADED', 'CONTRACTED']);
    await time(t, 0, 'depart');
    expect((await order(o.id)).status).toBe('IN_TRANSIT');
    const h = await tracking(o.id);
    expect(h.loadings.map((x) => [x.itemSeq, x.event, x.notes])).toEqual([
      [1, 'LOADED', null],
      [1, 'LOAD_REVERTED', 'Se cargó en el espacio equivocado'],
      [1, 'LOADED', null],
      [2, 'LOADED', null],
    ]);
    expect(h.events.filter((e) => e.itemSeq === null).map((e) => e.status)).toEqual([
      'REQUESTED',
      'QUOTED',
      'APPROVED',
      'CONTRACTED',
      'SCHEDULED',
      'LOADED',
      'IN_TRANSIT',
      'LOADED',
      'IN_TRANSIT',
    ]);
  });

  it('parada intermedia: se carga en Contamana con el viaje ahí; la llegada con carga no se revierte', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([truck('NNN-001')], t, [slot(1, 'VEHICULOS', 'V1')], 'con-iqt');
    const [id] = o.ids as [string];
    expectError(await step(o.id, id, 'load'), 409, 'CONFLICT', 'El viaje aún no llega a Contamana');
    await time(t, 0, 'depart');
    expect((await order(o.id)).status).toBe('SCHEDULED');
    await time(t, 1, 'arrive');
    ok(await step(o.id, id, 'load'));
    expectError(
      await revertLast(t),
      409,
      'CONFLICT',
      'Ya se cargó carga en Contamana: la llegada no se revierte',
    );
    ok(await step(o.id, id, 'revert-load', { reason: 'Falta el permiso de la carga' }));
    ok(await revertLast(t));
    expectError(await step(o.id, id, 'load'), 409, 'CONFLICT', 'El viaje aún no llega a Contamana');
    await time(t, 1, 'arrive');
    ok(await step(o.id, id, 'load'));
    await time(t, 1, 'depart');
    expect((await order(o.id)).status).toBe('IN_TRANSIT');
    const h = await tracking(o.id);
    expect(h.events.filter((e) => e.itemSeq !== null).map((e) => [e.event, e.city])).toEqual([
      ['LOADED', 'Contamana'],
      ['LOAD_REVERTED', 'Contamana'],
      ['LOADED', 'Contamana'],
    ]);
  });

  it('la carga del viaje, parada por parada: qué sube y qué baja en cada una, con su estado', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const through = await assigned([truck('PPP-001')], t, [slot(1, 'VEHICULOS', 'V1')]);
    const short = await assigned([truck('PPP-002')], t, [slot(1, 'VEHICULOS', 'V2')], 'pcl-con');
    const later = await assigned([truck('PPP-003')], t, [slot(1, 'VEHICULOS', 'V2')], 'con-iqt');
    ok(await step(through.id, through.ids[0] as string, 'load'));
    const body = TripCargoSchema.parse(
      ok(await as(a, 'get', `/api/v1/cargo-trips/${t.id}`, undefined, reader)),
    );
    const at = (seq: number, side: 'load' | 'unload') =>
      body.stops[seq]?.[side]
        .map((x) => [x.plate, x.slotCodes.join(','), x.loadedAt !== null])
        .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
    expect(body.stops.map((s) => s.name)).toEqual(['Pucallpa', 'Contamana', 'Iquitos']);
    expect([at(0, 'load'), at(1, 'unload'), at(1, 'load'), at(2, 'unload'), at(0, 'unload')]).toEqual([
      [
        ['PPP-001', 'V1', true],
        ['PPP-002', 'V2', false],
      ],
      [['PPP-002', 'V2', false]],
      [['PPP-003', 'V2', false]],
      [
        ['PPP-001', 'V1', true],
        ['PPP-003', 'V2', false],
      ],
      [],
    ]);
    expect(body.stops[0]?.load[0]?.orderLabel).toMatch(/^YC-[A-Z0-9]{5}-[A-Z0-9]{5}$/);
    void short;
    void later;
    // 10.5c: lo que la pantalla del muelle necesita sin abrir cada pedido.
    expect([body.trip.code, body.trip.status, body.vehiclePhotos]).toEqual([t.code, 'OPEN_FOR_SALE', 0]);
    expect(body.trip.vehicleCode).toMatch(/^MN-/);
    expect(body.stops[0]?.load.find((x) => x.plate === 'PPP-001')).toMatchObject({
      vehicle: { brand: 'Volvo', model: 'FH', color: 'Blanco' },
      totalWeightKg: '18000.000',
      zoneName: 'Cubierta de vehículos',
      photoIds: [],
    });
    // Dos camiones en cada tramo: el segundo espacio se usa dos veces, en tramos distintos.
    expect(body.zones).toEqual([
      {
        code: 'VEHICULOS',
        name: 'Cubierta de vehículos',
        capacityKg: 60000,
        usedKg: 36000,
        tightest: { from: 'Pucallpa', to: 'Contamana' },
      },
    ]);
    const empty = await openTrip();
    expect(TripCargoSchema.parse(ok(await as(a, 'get', `/api/v1/cargo-trips/${empty.id}`))).zones).toEqual(
      [],
    );
    expectError(await as(a, 'get', `/api/v1/cargo-trips/${randomUUID()}`), 404, 'NOT_FOUND');
  });

  it('una sola carga bajo concurrencia: 8 intentos a la vez, uno anota la carga', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([truck('QQQ-001')], t, [slot(1, 'VEHICULOS', 'V1')]);
    const [id] = o.ids as [string];
    const results = await Promise.all(Array.from({ length: 8 }, () => step(o.id, id, 'load')));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409, 409, 409, 409]);
    const { rows } = await seed.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM cargo_loadings WHERE assignment_id = $1`,
      [id],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('reglas de la base: el seguimiento y la carga los escribe la base; solo lo confirmado se carga; el estado sale de los renglones', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([truck('RRR-001')], t, [slot(1, 'VEHICULOS', 'V1')]);
    const [id] = o.ids as [string];
    const pending = await assigned([excavator()], t, [slot(1, 'MAQUINARIA')]);
    expect(
      await dbError(
        a,
        `INSERT INTO cargo_tracking_events (id, tenant_id, order_id, seq, order_status, occurred_at)
         VALUES (gen_random_uuid(), $1, $2, 99, 'DELIVERED', now())`,
        [a.id, o.id],
      ),
    ).toMatch(/El seguimiento de la carga lo escribe la base/);
    expect(await dbError(a, `UPDATE cargo_assignments SET loaded_at = now() WHERE id = $1`, [id])).toMatch(
      /La carga y la descarga se anotan en cargo_loadings/,
    );
    const loading = (assignmentId: string, orderId: string, stop: number, event: string) =>
      dbError(
        a,
        `INSERT INTO cargo_loadings (id, tenant_id, assignment_id, order_id, trip_id, stop_seq, event, recorded_by_kind,
                                     recorded_by_id, occurred_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, 'USER', $1, now())`,
        [a.id, assignmentId, orderId, t.id, stop, event],
      );
    expect(await loading(pending.ids[0] as string, pending.id, 0, 'LOADED')).toMatch(
      /Solo se carga y se descarga una asignación confirmada/,
    );
    expect(await loading(id, o.id, 1, 'LOADED')).toMatch(/Se carga en la parada de origen/);
    expect(await loading(id, o.id, 2, 'UNLOADED')).toMatch(/Se descarga una vez lo cargado/);
    expect(await loading(id, pending.id, 0, 'LOADED')).toMatch(/del pedido y del viaje de su asignación/);
    // El estado del pedido no se adelanta a sus renglones (comprobación diferida, al confirmar).
    expect(await dbError(a, `UPDATE cargo_orders SET status = 'LOADED' WHERE id = $1`, [o.id], true)).toMatch(
      /no coincide con el de sus renglones/,
    );
    ok(await step(o.id, id, 'load'));
    expect(await loading(id, o.id, 0, 'LOADED')).toMatch(/Se carga una vez/);
    // Deshacer la carga exige el motivo.
    expect(
      await dbError(
        a,
        `INSERT INTO cargo_loadings (id, tenant_id, assignment_id, order_id, trip_id, stop_seq, event, recorded_by_kind,
                                     recorded_by_id, occurred_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 0, 'LOAD_REVERTED', 'USER', $1, now())`,
        [a.id, id, o.id, t.id],
      ),
    ).toMatch(/cargo_loadings_state/);
    expect(await asOwner(`UPDATE cargo_loadings SET notes = 'otra' WHERE assignment_id = $1`, [id])).toMatch(
      /no cambia ni se borra/,
    );
    expect(await asOwner(`DELETE FROM cargo_loadings WHERE assignment_id = $1`, [id])).toMatch(
      /no cambia ni se borra/,
    );
    expect(
      await asOwner(
        `UPDATE cargo_assignments SET status = 'RELEASED', released_at = now(), released_by_kind = 'USER',
                released_by_id = $2, release_reason = 'Prueba de la base' WHERE id = $1`,
        [id, a.id],
      ),
    ).toMatch(/cargo_assignments_loading/);
    expect(await asOwner(`DELETE FROM cargo_tracking_events WHERE order_id = $1`, [o.id])).toMatch(
      /lo escribe la base y solo se agrega/,
    );
  });

  it('aislamiento y permisos: otra empresa no ve ni carga; sin cargo.load no se carga', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([truck('SSS-001')], t, [slot(1, 'VEHICULOS', 'V1')]);
    const [id] = o.ids as [string];
    expectError(await step(o.id, id, 'load', {}, reader), 403, 'FORBIDDEN');
    expectError(await step(o.id, id, 'load', {}, b.adminUserId, b), 404, 'NOT_FOUND');
    expectError(await as(b, 'get', `/api/v1/cargo-orders/${o.id}/tracking`), 404, 'NOT_FOUND');
    expectError(await as(b, 'get', `/api/v1/cargo-trips/${t.id}`), 404, 'NOT_FOUND');
    expect(
      await inTenant(
        b,
        async (cl) => (await cl.query(`SELECT count(*)::int AS n FROM cargo_tracking_events`)).rows[0],
      ),
    ).toEqual({ n: 0 });
    ok(await step(o.id, id, 'load', { notes: null }));
    expectError(await step(o.id, id, 'unload', { notes: 'ab' }), 400, 'VALIDATION_FAILED');
  });
});
