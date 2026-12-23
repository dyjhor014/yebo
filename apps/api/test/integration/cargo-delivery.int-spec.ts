/**
 * Fase 10.3b · Entrega de la carga (main-flows F6; F10-Q7, F10-Q9, F10-Q13 y F10-Q15). PostgreSQL, Redis y el
 * almacenamiento reales, con una empresa SOLO de carga y de vehículos y la motonave de la 10.2b: entregar un pedido
 * descargado al consignatario o a quien autorizó el remitente (con la placa de cada vehículo a la vista), el cobro en
 * destino (idempotente, en el mostrador de destino), las fotos del vehículo al cargarlo y de la entrega, el
 * seguimiento público sin datos personales ni placas, reglas de la base, aislamiento y permisos.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  CargoOrderSchema,
  CargoOrdersResponseSchema,
  TripCargoSchema,
  PublicCargoTrackingSchema,
  emptyLayout,
  type CargoOrder,
  type LayoutDocument,
} from '@yebo/contracts';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/common/http/configure-app';
import { parseEnv } from '../../src/config/env';
import { RedisService } from '../../src/infrastructure/redis/redis.service';
import { ObjectStorage } from '../../src/infrastructure/storage/object-storage';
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

describe('Fase 10.3b · entrega de la carga', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;
  const loc: Record<Place, string> = { pucallpa: '', contamana: '', iquitos: '' };
  const branch = { pcl: '', con: '', iqt: '' };
  const counter = { pcl: '', con: '', iqt: '' };
  let routeId = '';
  let tableId = '';
  let vehicleId = '';
  let loader = '';
  let reader = '';
  let deliverer = '';
  let approver = '';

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
      await seedPlatformSession(seed, { email: 'entregas@yebo.pe', role: 'SUPERADMIN', now: new Date() })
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
    a = await company('entregas-a', v.body.id);
    b = await company('entregas-b', v.body.id);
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
  const contracted = async (
    items: Item[],
    leg: Leg = 'pcl-iqt',
    paymentMode: 'ORIGIN' | 'DESTINATION' = 'ORIGIN',
  ) => {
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
        paymentMode,
        payments: paymentMode === 'ORIGIN' ? [cash(total)] : [],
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
    counter.iqt = channels.find((c) => c.branchId === branch.iqt)?.id as string;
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
        allowPayAtDestination: true,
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
    loader = await member('estiba@entregas-a.pe', ['cargo.load', 'cargo.read']);
    reader = await member('consulta@entregas-a.pe', ['cargo.read', 'cargo.assign']);
    deliverer = await member('entrega@entregas-a.pe', ['cargo.deliver', 'cargo.read']);
    approver = await member('aprueba@entregas-a.pe', ['cargo.assignment.approve']);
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
  const assigned = async (
    items: Item[],
    trip: Trip,
    slots: object[],
    leg: Leg = 'pcl-iqt',
    paymentMode: 'ORIGIN' | 'DESTINATION' = 'ORIGIN',
  ) => {
    const o = await contracted(items, leg, paymentMode);
    const body = CargoOrderSchema.parse(ok(await assign(o.id, trip, slots)));
    const ids = [...body.assignments].sort((x, y) => x.itemSeq - y.itemSeq).map((x) => x.id);
    return { id: o.id, ids };
  };

  const recipient = { docType: 'DNI', docNumber: '41234567', givenNames: 'Luis', lastNames: 'Ríos' };
  const sender = { docType: 'DNI', docNumber: '45678912' };
  const ana = { docType: 'DNI', docNumber: '47777777', givenNames: 'Ana', lastNames: 'Soria' };
  const deliver = async (
    orderId: string,
    receiver: object,
    plates: string[] = [],
    userId = deliverer,
    notes: string | null = null,
  ) => as(a, 'post', `/api/v1/cargo-orders/${orderId}/deliver`, { receiver, plates, notes }, userId);
  const collect = async (orderId: string, body: object, key: string = randomUUID(), userId = deliverer) =>
    http()
      .post(`/api/v1/cargo-orders/${orderId}/collect`)
      .set('Host', a.host)
      .set('Cookie', await cookie(a, userId))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', key)
      .send(body);
  const authorize = async (orderId: string, person: object, doc: object = sender) =>
    as(
      a,
      'post',
      `/api/v1/cargo-orders/${orderId}/pickup-authorizations`,
      { sender: doc, person },
      deliverer,
    );
  const revoke = async (orderId: string, authorizationId: string, doc: object = sender) =>
    as(
      a,
      'post',
      `/api/v1/cargo-orders/${orderId}/pickup-authorizations/${authorizationId}/revoke`,
      doc,
      deliverer,
    );
  let image = Buffer.alloc(0);
  const photo = async (path: string, userId: string, body: Buffer = image, c = a) =>
    http()
      .post(`/api/v1/${path}`)
      .set('Host', c.host)
      .set('Cookie', await cookie(c, userId))
      .set('X-CSRF-Token', CSRF)
      .set('Content-Type', 'image/png')
      .send(body);
  const track = async (code: string, host = a.host) =>
    http().post('/api/v1/public/cargo-tracking').set('Host', host).send({ code });
  /** Un pedido de un camión, cargado, llevado y descargado en Iquitos. */
  const unloaded = async (plate: string, paymentMode: 'ORIGIN' | 'DESTINATION' = 'ORIGIN') => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([truck(plate)], t, [slot(1, 'VEHICULOS', 'V1')], 'pcl-iqt', paymentMode);
    const [id] = o.ids as [string];
    ok(await step(o.id, id, 'load'));
    await time(t, 0, 'depart');
    await time(t, 1, 'arrive');
    await time(t, 1, 'depart');
    await time(t, 2, 'arrive');
    ok(await step(o.id, id, 'unload'));
    return { id: o.id, assignmentId: id, trip: t };
  };

  it('entregar al consignatario: descargado, con la placa a la vista, una sola vez; seguimiento público', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([truck('ENT-001')], t, [slot(1, 'VEHICULOS', 'V1')]);
    const [id] = o.ids as [string];
    expectError(
      await deliver(o.id, recipient, ['ENT-001']),
      409,
      'CONFLICT',
      'El pedido aún no llega: se entrega cuando todo está descargado',
    );
    ok(await step(o.id, id, 'load'));
    await time(t, 0, 'depart');
    await time(t, 1, 'arrive');
    await time(t, 1, 'depart');
    await time(t, 2, 'arrive');
    expectError(await deliver(o.id, recipient, ['ENT-001']), 409, 'CONFLICT', /aún no llega/);
    ok(await step(o.id, id, 'unload'));
    const code = (await order(o.id)).label;
    // Llegó: el público ve dónde recogerlo, sin personas ni placas.
    let pub = PublicCargoTrackingSchema.parse(ok(await track(code)));
    expect([pub.status, pub.pickup?.branchName, pub.units]).toEqual([
      'ARRIVED',
      'Puerto IQT',
      [{ kind: 'TRUCK', quantity: 1 }],
    ]);
    expectError(
      await deliver(o.id, recipient, []),
      409,
      'CONFLICT',
      'Verifica la placa ENT-001 antes de entregar',
    );
    expectError(
      await deliver(o.id, recipient, ['ENT-001', 'OTR-999']),
      409,
      'CONFLICT',
      'La placa OTR-999 no es de este pedido',
    );
    expectError(
      await deliver(o.id, { ...recipient, docNumber: '40000000' }, ['ent-001']),
      409,
      'CONFLICT',
      'El documento no es el del consignatario ni el de alguien autorizado por el remitente',
    );
    expectError(await deliver(o.id, { ...recipient, docType: 'RUC' }, ['ENT-001']), 400, 'VALIDATION_FAILED');
    expectError(await deliver(o.id, recipient, ['ENT-001'], deliverer, 'ok'), 400, 'VALIDATION_FAILED');
    const body = CargoOrderSchema.parse(
      ok(await deliver(o.id, recipient, ['ent-001'], deliverer, 'Sin novedad')),
    );
    expect([body.status, body.delivery]).toEqual([
      'DELIVERED',
      {
        relationship: 'RECIPIENT',
        docType: 'DNI',
        docNumberMasked: expect.stringMatching(/567$/),
        givenNames: 'Luis',
        lastNames: 'Ríos',
        notes: 'Sin novedad',
        at: expect.any(String),
        deliveredBy: expect.stringMatching(/\S/),
        branchName: 'Puerto IQT',
      },
    ]);
    expect(body.delivery?.docNumberMasked).not.toContain('4123');
    expectError(await deliver(o.id, recipient, ['ENT-001']), 409, 'CONFLICT', 'El pedido ya fue entregado');
    expectError(await authorize(o.id, ana), 409, 'CONFLICT', 'El pedido ya fue entregado');
    // Lo que sigue al pedido entregado: la asignación no se libera.
    expectError(await act(o.id, id, 'release'), 409, 'CONFLICT', /ya se descargó/);
    const res = await track(code.toLowerCase().replace(/-/g, ' '));
    pub = PublicCargoTrackingSchema.parse(ok(res));
    expect(res.headers['cache-control']).toBe('no-store');
    expect([pub.status, pub.pickup, pub.companyName, pub.originCity, pub.destinationCity]).toEqual([
      'DELIVERED',
      null,
      'Empresa entregas-a',
      'Pucallpa',
      'Iquitos',
    ]);
    expect(pub.events.map((e) => [e.status, e.city])).toEqual([
      ['REGISTERED', 'Pucallpa'],
      ['CONTRACTED', 'Pucallpa'],
      ['SCHEDULED', 'Pucallpa'],
      ['LOADED', 'Pucallpa'],
      ['IN_TRANSIT', 'Pucallpa'],
      ['ARRIVED', 'Iquitos'],
      ['DELIVERED', 'Iquitos'],
    ]);
    const text = JSON.stringify(res.body);
    for (const secret of ['ENT-001', 'Luis', 'Rosa', '41234567', '45678912', 'Traslado', 'Volvo']) {
      expect(text).not.toContain(secret);
    }
    // Un código mal escrito y uno que no existe responden igual; en otra empresa, tampoco existe.
    const missing = 'No encontramos esa carga: revisa el código';
    expectError(await track('YC-XXXXX-XXXXX'), 404, 'NOT_FOUND', missing);
    expectError(
      await track(`${code.slice(0, -1)}${code.endsWith('2') ? '3' : '2'}`),
      404,
      'NOT_FOUND',
      missing,
    );
    expectError(await track(code, b.host), 404, 'NOT_FOUND', missing);
    expectError(
      await http().post('/api/v1/public/cargo-tracking').set('Host', a.host).send({ code: 1 }),
      404,
      'NOT_FOUND',
      missing,
    );
  });

  it('pago en destino: se cobra en el mostrador de destino (idempotente) y solo entonces se entrega', async () => {
    const paid = await unloaded('PAG-001');
    const o = await unloaded('DES-001', 'DESTINATION');
    const total = (await order(o.id)).quotes[0]?.total as string;
    const waiting = await order(o.id);
    expect([waiting.sale, waiting.toCollect, waiting.unloadedAt]).toEqual([null, total, expect.any(String)]);
    // El mostrador de entrega (10.5d): lo descargado de su sucursal, con lo que falta cobrar; primero lo más antiguo.
    const queue = async (branch: string) =>
      CargoOrdersResponseSchema.parse(
        ok(await as(a, 'get', `/api/v1/cargo-orders?status=UNLOADED&destinationBranchId=${branch}`)),
      ).orders;
    const here = await queue(waiting.destination.id);
    expect(here.map((x) => [x.id, x.toCollect]).slice(-2)).toEqual([
      [paid.id, null],
      [o.id, total],
    ]);
    expect(here.every((x) => x.status === 'UNLOADED' && x.unloadedAt !== null)).toBe(true);
    expect((await queue(waiting.origin.id)).map((x) => x.id)).not.toContain(o.id);
    expectError(await as(a, 'get', '/api/v1/cargo-orders?destinationBranchId=x'), 400, 'VALIDATION_FAILED');
    expectError(
      await deliver(o.id, recipient, ['DES-001']),
      409,
      'CONFLICT',
      `Falta cobrar S/ ${total}: no se entrega sin el pago en destino`,
    );
    const pay = { channelId: counter.iqt, payments: [cash(total)] };
    expectError(await collect(paid.id, pay), 409, 'CONFLICT', 'El pedido se pagó al contratarlo');
    expectError(
      await collect(o.id, { ...pay, channelId: counter.pcl }),
      400,
      'VALIDATION_FAILED',
      'El pago en destino se cobra en el mostrador de la sucursal de destino',
    );
    expectError(
      await collect(o.id, { ...pay, payments: [{ ...cash(total), method: 'GATEWAY' }] }),
      400,
      'VALIDATION_FAILED',
    );
    expectError(await collect(o.id, { ...pay, payments: [cash('1.00')] }), 400, 'VALIDATION_FAILED');
    expectError(await collect(o.id, pay, 'clave invalida'), 400, 'VALIDATION_FAILED');
    expectError(await collect(o.id, pay, randomUUID(), loader), 403, 'FORBIDDEN');
    const key = randomUUID();
    let res = await collect(o.id, pay, key);
    expect([res.status, res.headers['idempotent-replayed']]).toEqual([200, undefined]);
    const collected = CargoOrderSchema.parse(res.body);
    expect([collected.sale === null, collected.toCollect]).toEqual([false, null]);
    res = await collect(o.id, pay, key);
    expect([res.status, res.headers['idempotent-replayed']]).toEqual([200, 'true']);
    expectError(await collect(o.id, { ...pay, channelId: counter.con }, key), 422, 'IDEMPOTENCY_KEY_REUSED');
    expectError(await collect(o.id, pay), 409, 'CONFLICT', 'El pedido ya está pagado');
    const lines = await inTenant(a, (c) =>
      c.query(`SELECT line_total::text FROM sale_lines WHERE cargo_order_id = $1 AND status = 'ACTIVE'`, [
        o.id,
      ]),
    );
    expect(lines.rows).toEqual([{ line_total: total }]);
    expect(CargoOrderSchema.parse(ok(await deliver(o.id, recipient, ['DES-001']))).status).toBe('DELIVERED');
    expectError(await collect(o.id, pay), 409, 'CONFLICT', 'El pedido ya fue entregado');

    // También se cobra antes de que llegue (con el pedido en camino).
    const early = await contracted([car('DES-002')], 'pcl-iqt', 'DESTINATION');
    const earlyTotal = (await order(early.id)).quotes[0]?.total as string;
    ok(await collect(early.id, { channelId: counter.iqt, payments: [cash(earlyTotal)] }));
    // Sin contratar, no se cobra.
    const fresh = await requested([car('DES-003')]);
    expectError(await collect(fresh.id, pay), 409, 'CONFLICT', 'El pedido aún no está contratado');
  });

  it('bajo concurrencia: una sola entrega y un solo cobro en destino', async () => {
    const o = await unloaded('CON-001', 'DESTINATION');
    const total = (await order(o.id)).quotes[0]?.total as string;
    const pay = { channelId: counter.iqt, payments: [cash(total)] };
    // Seis cobros a la vez, cada uno con su clave: uno solo queda.
    const paid = await Promise.all(Array.from({ length: 6 }, () => collect(o.id, pay)));
    expect(paid.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    const lines = await inTenant(a, (c) =>
      c.query(`SELECT count(*)::int AS n FROM sale_lines WHERE cargo_order_id = $1 AND status = 'ACTIVE'`, [
        o.id,
      ]),
    );
    expect(lines.rows).toEqual([{ n: 1 }]);
    // Seis entregas a la vez: una sola queda.
    const done = await Promise.all(Array.from({ length: 6 }, () => deliver(o.id, recipient, ['CON-001'])));
    expect(done.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    const rows = await inTenant(a, (c) =>
      c.query(`SELECT count(*)::int AS n FROM cargo_deliveries WHERE order_id = $1`, [o.id]),
    );
    expect(rows.rows).toEqual([{ n: 1 }]);
    expect((await order(o.id)).status).toBe('DELIVERED');
  });

  it('autorizados por el remitente: con su documento, hasta 5, revocables; recoge alguien autorizado y vigente', async () => {
    const o = await unloaded('AUT-001');
    expectError(
      await authorize(o.id, ana, { docType: 'DNI', docNumber: '41234567' }),
      403,
      'FORBIDDEN',
      'Solo el remitente, con su documento, decide quién más recoge',
    );
    expectError(
      await authorize(o.id, { ...ana, docType: 'RUC', docNumber: '20123456789' }),
      400,
      'VALIDATION_FAILED',
    );
    let body = CargoOrderSchema.parse(ok(await authorize(o.id, ana)));
    const anaId = body.pickupAuthorizations[0]?.id as string;
    expect(body.pickupAuthorizations).toEqual([
      {
        id: anaId,
        docType: 'DNI',
        docNumberMasked: expect.stringMatching(/777$/),
        givenNames: 'Ana',
        lastNames: 'Soria',
        revokedAt: null,
      },
    ]);
    expectError(await authorize(o.id, ana), 409, 'CONFLICT', 'Esa persona ya está autorizada');
    for (const n of [1, 2, 3, 4]) ok(await authorize(o.id, { ...ana, docNumber: `4800000${n}` }));
    expectError(
      await authorize(o.id, { ...ana, docNumber: '48000009' }),
      409,
      'CONFLICT',
      'Hasta 5 personas autorizadas por pedido',
    );
    expectError(await revoke(o.id, anaId, { docType: 'DNI', docNumber: '41234567' }), 403, 'FORBIDDEN');
    expectError(
      await revoke(o.id, randomUUID()),
      409,
      'CONFLICT',
      'Esa autorización no existe o ya está revocada',
    );
    body = CargoOrderSchema.parse(ok(await revoke(o.id, anaId)));
    expect(body.pickupAuthorizations.find((z) => z.id === anaId)?.revokedAt).not.toBeNull();
    expectError(await revoke(o.id, anaId), 409, 'CONFLICT', 'Esa autorización no existe o ya está revocada');
    expectError(
      await deliver(o.id, ana, ['AUT-001']),
      409,
      'CONFLICT',
      'El documento no es el del consignatario ni el de alguien autorizado por el remitente',
    );
    // Revocada, se vuelve a autorizar (y ahora hay cupo).
    ok(await authorize(o.id, ana));
    body = CargoOrderSchema.parse(ok(await deliver(o.id, ana, ['AUT-001'])));
    expect([body.status, body.delivery?.relationship, body.delivery?.givenNames]).toEqual([
      'DELIVERED',
      'AUTHORIZED',
      'Ana',
    ]);
    // La entrega apunta a la autorización vigente de Ana, no a la revocada.
    const rows = await inTenant(a, (c) =>
      c.query(
        `SELECT z.revoked_at IS NULL AS active FROM cargo_deliveries d
           JOIN cargo_pickup_authorizations z ON z.id = d.pickup_authorization_id WHERE d.order_id = $1`,
        [o.id],
      ),
    );
    expect(rows.rows).toEqual([{ active: true }]);
    expectError(await revoke(o.id, anaId), 409, 'CONFLICT', 'El pedido ya fue entregado');
  });

  it('fotos: el vehículo se carga después de sus 4 fotos (si la empresa lo pide); las de la entrega; privadas y sin metadatos', async () => {
    image = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#888888' } })
      .withExif({ IFD0: { Make: 'SECRETO' } })
      .png()
      .toBuffer();
    const settings = (vehiclePhotosOnLoad: boolean) =>
      as(a, 'put', '/api/v1/cargo-settings', {
        quoteValidDays: 7,
        quoteTerms: null,
        allowPayAtDestination: true,
        vehiclePhotosOnLoad,
      });
    expect(ok(await settings(true)).vehiclePhotosOnLoad).toBe(true);
    try {
      const t = await openTrip(soon(1 + trips / 30));
      const o = await assigned([truck('FOT-001'), excavator()], t, [
        slot(1, 'VEHICULOS', 'V1'),
        slot(2, 'MAQUINARIA'),
      ]);
      const [truckId, machineId] = o.ids as [string, string];
      ok(await act(o.id, machineId, 'approve', approver));
      expectError(
        await step(o.id, truckId, 'load'),
        409,
        'CONFLICT',
        'Toma las 4 fotos del vehículo del renglón 1 antes de cargarlo (van 0)',
      );
      // La maquinaria no es un vehículo: se carga sin fotos.
      ok(await step(o.id, machineId, 'load'));
      const path = `cargo-orders/${o.id}/assignments/${truckId}/photos`;
      expectError(await photo(path, deliverer), 403, 'FORBIDDEN');
      expectError(await photo(path, loader, Buffer.from('no es una foto')), 400, 'VALIDATION_FAILED');
      expectError(
        await photo(`cargo-orders/${o.id}/assignments/${randomUUID()}/photos`, loader),
        404,
        'NOT_FOUND',
      );
      expectError(await photo(path, b.adminUserId, image, b), 404, 'NOT_FOUND');
      for (let n = 0; n < 3; n += 1) ok(await photo(path, loader));
      expectError(await step(o.id, truckId, 'load'), 409, 'CONFLICT', /\(van 3\)/);
      const body = CargoOrderSchema.parse(ok(await photo(path, loader)));
      expect(body.evidence.filter((e) => e.assignmentId === truckId)).toHaveLength(4);
      // 10.5c: la carga del viaje dice cuántas fotos se piden y cuáles ya se tomaron, en orden.
      const onTrip = TripCargoSchema.parse(ok(await as(a, 'get', `/api/v1/cargo-trips/${t.id}`)));
      expect(onTrip.vehiclePhotos).toBe(4);
      expect(onTrip.stops[0]?.load.find((l) => l.assignmentId === truckId)?.photoIds).toEqual(
        body.evidence.filter((e) => e.assignmentId === truckId).map((e) => e.id),
      );
      ok(await step(o.id, truckId, 'load'));
      // Hasta 8 por asignación, aun en paralelo.
      const all = await Promise.all(Array.from({ length: 6 }, () => photo(path, loader)));
      expect(all.filter((r) => r.status === 200)).toHaveLength(4);
      expect(all.filter((r) => r.status === 409).every((r) => r.body.error.message === 'Hasta 8 fotos')).toBe(
        true,
      );
      await time(t, 0, 'depart');
      expectError(
        await photo(`cargo-orders/${o.id}/assignments/${machineId}/photos`, loader),
        409,
        'CONFLICT',
        'El viaje ya salió de Pucallpa',
      );
      await time(t, 1, 'arrive');
      await time(t, 1, 'depart');
      await time(t, 2, 'arrive');
      ok(await step(o.id, truckId, 'unload'));
      ok(await step(o.id, machineId, 'unload'));
      expectError(
        await photo(`cargo-orders/${o.id}/delivery/photos`, deliverer),
        409,
        'CONFLICT',
        'El pedido aún no se entrega',
      );
      ok(await deliver(o.id, recipient, ['FOT-001']));
      expectError(await photo(`cargo-orders/${o.id}/delivery/photos`, loader), 403, 'FORBIDDEN');
      const done = CargoOrderSchema.parse(ok(await photo(`cargo-orders/${o.id}/delivery/photos`, deliverer)));
      const shot = done.evidence.find((e) => e.deliveryId !== null);
      expect(shot?.assignmentId).toBeNull();
      // Verla: con sesión y cargo.read; JPEG sin metadatos, sin caché compartida; otra empresa no la ve.
      const view = await as(a, 'get', `/api/v1/cargo-orders/${o.id}/photos/${shot?.id}`, undefined, reader);
      expect([view.status, view.headers['content-type'], view.headers['cache-control']]).toEqual([
        200,
        'image/jpeg',
        'private, no-store',
      ]);
      expect((view.body as Buffer).includes(Buffer.from('SECRETO'))).toBe(false);
      expectError(await as(b, 'get', `/api/v1/cargo-orders/${o.id}/photos/${shot?.id}`), 404, 'NOT_FOUND');
      expectError(
        await as(a, 'get', `/api/v1/cargo-orders/${randomUUID()}/photos/${shot?.id}`),
        404,
        'NOT_FOUND',
      );
      const files = await inTenant(a, (c) =>
        c.query<{ storage_key: string; visibility: string; mime: string }>(
          `SELECT f.storage_key, f.visibility::text, f.mime FROM file_assets f
             JOIN cargo_evidence e ON e.file_asset_id = f.id WHERE e.order_id = $1`,
          [o.id],
        ),
      );
      expect(files.rows).toHaveLength(9);
      expect(files.rows.every((f) => f.visibility === 'PRIVATE' && f.mime === 'image/jpeg')).toBe(true);
      const stored = await app.get(ObjectStorage).get(files.rows[0]?.storage_key as string);
      expect(stored?.body.includes(Buffer.from('SECRETO'))).toBe(false);
    } finally {
      ok(await settings(false));
    }
  });

  it('reglas de la base: entrega, autorizaciones y evidencia solo se agregan; entregado si y solo si tiene su entrega', async () => {
    const o = await unloaded('BAS-001');
    const d = await unloaded('BAS-002', 'DESTINATION');
    const insert = (orderId: string, over: Record<string, string | null> = {}) => {
      const v = {
        relationship: 'RECIPIENT',
        pickup: null,
        doc_type: 'DNI',
        bidx: null,
        branch: branch.iqt,
        notes: null,
        ...over,
      };
      return dbError(
        a,
        `INSERT INTO cargo_deliveries (id, tenant_id, order_id, relationship, pickup_authorization_id, doc_type,
           doc_number_ciphertext, doc_number_bidx, given_names, last_names, key_version, branch_id, notes,
           delivered_by_kind, delivered_by_id, delivered_at)
         VALUES (gen_random_uuid(), $1, $2, $3::receiver_relationship, $4, $5::party_doc_type, '\\x00', COALESCE($6::bytea, (SELECT doc_number_bidx FROM cargo_order_parties
             WHERE order_id = $2 AND role = 'RECIPIENT')),
           'X', 'Y', 1, $7, $8, 'MEMBERSHIP', gen_random_uuid(), now())`,
        [a.id, orderId, v.relationship, v.pickup, v.doc_type, v.bidx, v.branch, v.notes],
      );
    };
    expect(await insert(o.id, { bidx: '\\x00' })).toMatch(/no es el del consignatario/);
    expect(await insert(o.id, { doc_type: 'CE' })).toMatch(/no es el del consignatario/);
    expect(await insert(o.id, { branch: branch.pcl })).toMatch(/en su sucursal de destino/);
    expect(await insert(d.id)).toMatch(/se cobra antes de entregar/);
    expect(await insert(o.id, { relationship: 'AUTHORIZED', pickup: randomUUID() })).toMatch(
      /no está autorizado por el remitente/,
    );
    expect(await insert(o.id, { relationship: 'SENDER' })).toMatch(/cargo_deliveries_state/);
    expect(await insert(o.id, { notes: 'x' })).toMatch(/cargo_deliveries_state/);
    // Un pedido aún sin descargar no se entrega, aunque sea al consignatario.
    const early = await contracted([truck('BAS-003')]);
    expect(await insert(early.id)).toMatch(/Se entrega un pedido descargado/);
    // Una autorización vale mientras está vigente; revocada, no (ni en la base). Y solo se revoca una vez.
    const e = await unloaded('BAS-004');
    ok(await authorize(e.id, ana));
    const auth = (await order(e.id)).pickupAuthorizations[0]?.id as string;
    const hex = (
      await inTenant(a, (c) =>
        c.query<{ h: string }>(
          `SELECT encode(doc_number_bidx, 'hex') AS h FROM cargo_pickup_authorizations WHERE id = $1`,
          [auth],
        ),
      )
    ).rows[0]?.h as string;
    const byAna = { relationship: 'AUTHORIZED', pickup: auth, bidx: `\\x${hex}` };
    expect(await insert(e.id, byAna)).toBeNull();
    ok(await revoke(e.id, auth));
    expect(await insert(e.id, byAna)).toMatch(/no está autorizado por el remitente/);
    expect(
      await asOwner(
        `UPDATE cargo_pickup_authorizations SET revoked_at = now(), revoked_by_kind = 'MEMBERSHIP',
           revoked_by_id = gen_random_uuid() WHERE id = $1`,
        [auth],
      ),
    ).toMatch(/solo se revoca, una vez/);
    // Entregado sin entrega: lo rechaza la revisión diferida al confirmar.
    expect(
      await dbError(a, `UPDATE cargo_orders SET status = 'DELIVERED' WHERE id = $1`, [o.id], true),
    ).toMatch(/está entregado cuando tiene su entrega/);
    expect(
      await dbError(a, `UPDATE cargo_orders SET status = 'DELIVERED' WHERE id = $1`, [d.id], true),
    ).toMatch(/entregado cuando tiene su entrega|venta/);
    ok(await authorize(o.id, ana));
    ok(await deliver(o.id, recipient, ['BAS-001']));
    expect((await order(o.id)).status).toBe('DELIVERED');
    expect(await insert(o.id)).toMatch(/descargado|duplicate|único|unique/i);
    expect(
      await dbError(a, `UPDATE cargo_orders SET status = 'UNLOADED' WHERE id = $1`, [o.id]),
    ).not.toBeNull();
    expect(
      await dbError(a, `UPDATE cargo_deliveries SET notes = 'Cambio' WHERE order_id = $1`, [o.id]),
    ).toMatch(/permission denied|no cambia/);
    expect(await asOwner(`UPDATE cargo_deliveries SET notes = 'Cambio' WHERE order_id = $1`, [o.id])).toMatch(
      /no cambia ni se borra/,
    );
    expect(await asOwner(`DELETE FROM cargo_deliveries WHERE order_id = $1`, [o.id])).toMatch(
      /no cambia ni se borra/,
    );
    expect(await asOwner(`DELETE FROM cargo_pickup_authorizations WHERE order_id = $1`, [o.id])).toMatch(
      /no se borra: se revoca/,
    );
    expect(
      await asOwner(`UPDATE cargo_pickup_authorizations SET given_names = 'Otra' WHERE order_id = $1`, [
        o.id,
      ]),
    ).toMatch(/solo se revoca, una vez/);
    expect(
      await asOwner(
        `UPDATE cargo_pickup_authorizations SET revoked_at = now(), revoked_by_kind = 'MEMBERSHIP',
           revoked_by_id = gen_random_uuid() WHERE order_id = $1`,
        [o.id],
      ),
    ).toBeNull();
    expect(
      await asOwner(`UPDATE cargo_pickup_authorizations SET revoked_at = now() WHERE order_id = $1`, [o.id]),
    ).toMatch(/cargo_pickup_authorizations_state/);
    // Ya entregado, no se autoriza a nadie más (ni en la base).
    expect(
      await asOwner(
        `INSERT INTO cargo_pickup_authorizations (id, tenant_id, order_id, doc_type, doc_number_ciphertext,
           doc_number_bidx, given_names, last_names, key_version, created_by_kind, created_by_id, created_at)
         VALUES (gen_random_uuid(), $1, $2, 'DNI', '\\x00', '\\x00', 'X', 'Y', 1, 'MEMBERSHIP', gen_random_uuid(), now())`,
        [a.id, o.id],
      ),
    ).toMatch(/aún no se entregó ni se anuló/);
    // La evidencia: de su pedido, un archivo de evidencia de carga, a una asignación o a la entrega.
    const evidence = (orderId: string, assignment: string | null, file: string) =>
      asOwner(
        `INSERT INTO cargo_evidence (id, tenant_id, order_id, assignment_id, delivery_id, file_asset_id,
           created_by_kind, created_by_id, created_at)
         VALUES (gen_random_uuid(), $1, $2, $3, NULL, $4, 'MEMBERSHIP', gen_random_uuid(), now())`,
        [a.id, orderId, assignment, file],
      );
    expect(await evidence(d.id, o.assignmentId, randomUUID())).toMatch(/es de su pedido/);
    expect(await evidence(o.id, o.assignmentId, randomUUID())).toMatch(/es de su pedido/);
    // Con un archivo de evidencia válido: a la asignación de su pedido, sí; a la de otro pedido, no.
    const withFile = (orderId: string) =>
      inTenant(a, async (c) => {
        const f = await c.query<{ id: string }>(
          `INSERT INTO file_assets (id, tenant_id, kind, visibility, status, storage_key, mime, size_bytes, width,
               height, checksum_sha256, uploaded_by_kind, uploaded_by_id)
             VALUES (gen_random_uuid(), $1::uuid, 'CARGO_EVIDENCE', 'PRIVATE', 'READY',
               'tenants/' || $1::text || '/k-' || gen_random_uuid(), 'image/jpeg', 10, 1, 1,
               sha256(gen_random_uuid()::text::bytea), 'MEMBERSHIP', gen_random_uuid()) RETURNING id::text`,
          [a.id],
        );
        await c.query(
          `INSERT INTO cargo_evidence (id, tenant_id, order_id, assignment_id, delivery_id, file_asset_id,
               created_by_kind, created_by_id, created_at)
             VALUES (gen_random_uuid(), $1, $2, $3, NULL, $4, 'MEMBERSHIP', gen_random_uuid(), now())`,
          [a.id, orderId, o.assignmentId, f.rows[0]?.id],
        );
      }).then(
        () => null,
        (err: Error) => err.message,
      );
    expect(await withFile(o.id)).toBeNull();
    expect(await withFile(d.id)).toMatch(/es de su pedido/);
    // Con pago en destino: cobrado y entregado, ya no admite otra línea de venta (ni por el total aceptado).
    const dTotal = (await order(d.id)).quotes[0]?.total as string;
    ok(await collect(d.id, { channelId: counter.iqt, payments: [cash(dTotal)] }));
    ok(await deliver(d.id, recipient, ['BAS-002']));
    const by = (
      await seed.query<{ id: string }>(
        `SELECT id::text FROM tenant_memberships WHERE tenant_id = $1 LIMIT 1`,
        [a.id],
      )
    ).rows[0]?.id;
    expect(
      await inTenant(a, async (c) => {
        const sale = await c.query<{ id: string }>(
          `INSERT INTO sales (id, tenant_id, code, channel_id, status, subtotal, total, paid_total, created_by_kind,
                              created_by_id)
           VALUES (gen_random_uuid(), $1, 'ZZZZ5678', $2, 'CONFIRMED', $3, $3, $3, 'MEMBERSHIP', $4) RETURNING id`,
          [a.id, counter.iqt, dTotal, by],
        );
        await c.query(
          `INSERT INTO sale_lines (id, tenant_id, sale_id, concept, description, unit_price, line_total, cargo_order_id)
           VALUES (gen_random_uuid(), $1, $2, 'CARGO_FREIGHT', 'Carga', $3, $3, $4)`,
          [a.id, sale.rows[0]?.id, dTotal, d.id],
        );
      }).then(
        () => null,
        (err: Error) => err.message,
      ),
    ).toMatch(/por el total aceptado/);
    expect(
      await asOwner(
        `INSERT INTO file_assets (id, tenant_id, kind, visibility, status, storage_key, mime, size_bytes,
           checksum_sha256, uploaded_by_kind, uploaded_by_id)
         VALUES (gen_random_uuid(), $1, 'CARGO_EVIDENCE', 'PUBLIC', 'READY', 'k', 'image/jpeg', 10, '\\x00',
           'MEMBERSHIP', gen_random_uuid())`,
        [a.id],
      ),
    ).toMatch(/file_assets_kind_rules/);
  });

  it('permisos y aislamiento', async () => {
    const o = await unloaded('PER-001');
    expectError(await deliver(o.id, recipient, ['PER-001'], loader), 403, 'FORBIDDEN');
    expectError(await deliver(o.id, recipient, ['PER-001'], reader), 403, 'FORBIDDEN');
    expectError(
      await as(
        a,
        'post',
        `/api/v1/cargo-orders/${o.id}/pickup-authorizations`,
        { sender, person: ana },
        reader,
      ),
      403,
      'FORBIDDEN',
    );
    expectError(
      await as(b, 'post', `/api/v1/cargo-orders/${o.id}/deliver`, {
        receiver: recipient,
        plates: ['PER-001'],
        notes: null,
      }),
      404,
      'NOT_FOUND',
    );
    expectError(
      await as(b, 'post', `/api/v1/cargo-orders/${o.id}/pickup-authorizations`, { sender, person: ana }),
      404,
      'NOT_FOUND',
    );
    expectError(
      await as(
        a,
        'post',
        `/api/v1/cargo-orders/no-es-uuid/deliver`,
        { receiver: recipient, plates: [], notes: null },
        deliverer,
      ),
      404,
      'NOT_FOUND',
    );
    expect(
      await inTenant(
        b,
        async (c) => (await c.query('SELECT count(*)::int AS n FROM cargo_deliveries')).rows[0],
      ),
    ).toEqual({ n: 0 });
    expect((await order(o.id)).status).toBe('UNLOADED');
  });

  // Al final: deja cerrada a la empresa A.
  it('seguimiento público con la empresa suspendida y en cierre; cerrada, no', async () => {
    const o = await unloaded('CIE-001');
    const label = (await order(o.id)).label;
    const to = async (s: string) => {
      const r = await asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, {
        to: s,
        reason: 'Prueba 10.3b',
      });
      expect([r.status, r.body.error?.message]).toEqual([200, undefined]);
    };
    await to('PAST_DUE');
    await to('SUSPENDED');
    expect((await track(label)).status).toBe(200);
    await to('CANCELLED');
    expect((await track(label)).status).toBe(200);
    await seed.query(`UPDATE tenants SET cancelled_at = now() - interval '200 days' WHERE id = $1`, [a.id]);
    const redis = app.get(RedisService).client;
    const hosts = await redis.keys('*' + a.host + '*');
    if (hosts.length > 0) await redis.del(...hosts);
    expectError(await track(label), 404, 'NOT_FOUND', 'No encontramos esa carga: revisa el código');
  });
});
