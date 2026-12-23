/**
 * Fase 10.3c · Anulación con devolución y manifiesto de la carga (main-flows F6; F10-Q14 y F10-Q15). PostgreSQL, Redis y
 * el almacenamiento reales, con la empresa solo de carga y la motonave de la 10.2b: anular un pedido contratado antes de
 * cargarlo, con lo que decide quien tiene cargo.refund (libera el espacio y anula la venta), y el manifiesto de carga y de
 * vehículos por viaje o parada, versionado, cifrado y con los accesos registrados; reglas de la base y permisos.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  CargoManifestSchema,
  CargoManifestsResponseSchema,
  CargoOrderSchema,
  PublicCargoTrackingSchema,
  type CargoManifestLine,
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

describe('Fase 10.3c · anulación con devolución y manifiesto de la carga', () => {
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
  let deliverer = '';
  let refunder = '';
  let manifester = '';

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
        { modality: 'RIVER', service: 'PASSENGER' },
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
      await seedPlatformSession(seed, { email: 'cierre@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'carga', name: 'Carga' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '199.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      // Con pasajeros también: los manifiestos de pasajeros y de carga no se mezclan.
      modules: ['CARGO', 'VEHICLE_TRANSPORT', 'PASSENGERS'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('cierre-a', v.body.id);
    b = await company('cierre-b', v.body.id);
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
    loader = await member('estiba@cierre-a.pe', ['cargo.load', 'cargo.read']);
    deliverer = await member('entrega@cierre-a.pe', ['cargo.deliver', 'cargo.read']);
    refunder = await member('devuelve@cierre-a.pe', ['cargo.refund', 'cargo.read']);
    manifester = await member('manifiesto@cierre-a.pe', ['cargo.manifest']);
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
  const deliver = async (
    orderId: string,
    receiver: object,
    plates: string[] = [],
    userId = deliverer,
    notes: string | null = null,
  ) => as(a, 'post', `/api/v1/cargo-orders/${orderId}/deliver`, { receiver, plates, notes }, userId);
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

  const refund = async (
    orderId: string,
    refundAmount: string,
    userId = refunder,
    reason = 'El cliente desistió',
  ) => as(a, 'post', `/api/v1/cargo-orders/${orderId}/refund`, { reason, refundAmount }, userId);
  const issue = async (trip: Trip, stopSeq: number | null, userId = manifester, c = a) =>
    as(c, 'post', `/api/v1/trips/${trip.id}/cargo-manifests`, { stopSeq }, userId);
  const activeLines = async (orderId: string) =>
    (
      await inTenant(a, (c) =>
        c.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM sale_lines WHERE cargo_order_id = $1 AND status = 'ACTIVE'`,
          [orderId],
        ),
      )
    ).rows[0]?.n;

  it('anular con devolución: antes de cargar, lo que decide quien tiene cargo.refund; libera el espacio y anula la venta', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([truck('DEV-001')], t, [slot(1, 'VEHICULOS', 'V1')]);
    const [id] = o.ids as [string];
    const total = (await order(o.id)).quotes[0]?.total as string;
    expectError(await refund(o.id, '10', deliverer), 403, 'FORBIDDEN');
    expectError(await refund(o.id, '10', refunder, 'x'), 400, 'VALIDATION_FAILED');
    expectError(await refund(o.id, '-1'), 400, 'VALIDATION_FAILED');
    expectError(
      await refund(o.id, '999999'),
      409,
      'CONFLICT',
      `Se devuelve como mucho lo cobrado: S/ ${total}`,
    );
    // Cargado, no se anula; deshecha la carga, sí.
    ok(await step(o.id, id, 'load'));
    expectError(await refund(o.id, '10'), 409, 'CONFLICT', /se anula solo antes de cargar/);
    ok(await step(o.id, id, 'revert-load', { reason: 'Se bajó en el muelle' }));
    const half = (Number(total) / 2).toFixed(2);
    const body = CargoOrderSchema.parse(ok(await refund(o.id, half)));
    expect([body.status, body.cancellation]).toEqual([
      'CANCELLED',
      { reason: 'El cliente desistió', at: expect.any(String), paidAmount: total, refundAmount: half },
    ]);
    expect(body.assignments.map((x) => [x.status, x.release?.reason])).toEqual([
      ['RELEASED', 'Pedido anulado con devolución'],
    ]);
    expect(await activeLines(o.id)).toBe(0);
    expect(body.sale?.status).toBe('CANCELLED');
    expectError(await refund(o.id, '0'), 409, 'CONFLICT', 'El pedido ya está anulado');
    // El espacio quedó libre: otro pedido ocupa el mismo lugar del mismo viaje.
    await assigned([truck('DEV-002')], t, [slot(1, 'VEHICULOS', 'V1')]);
    // El público lo ve anulado.
    const pub = PublicCargoTrackingSchema.parse(ok(await track(body.label)));
    expect(pub.status).toBe('CANCELLED');

    // Con un renglón cargado y otro no (el pedido sigue programado), tampoco.
    const t2 = await openTrip(soon(1 + trips / 30));
    const two = await assigned([truck('DEV-007'), truck('DEV-008')], t2, [
      slot(1, 'VEHICULOS', 'V1'),
      slot(2, 'VEHICULOS', 'V2'),
    ]);
    ok(await step(two.id, two.ids[0] as string, 'load'));
    expect((await order(two.id)).status).toBe('SCHEDULED');
    expectError(
      await refund(two.id, '0'),
      409,
      'CONFLICT',
      'El renglón 1 ya está cargado: se anula solo antes de cargar (deshaz la carga primero)',
    );
    // Sin contratar, se anula sin devolución; contratado, solo con ella.
    const fresh = await requested([truck('DEV-003')]);
    expectError(
      await refund(fresh.id, '0'),
      409,
      'CONFLICT',
      'El pedido aún no está contratado: se anula sin devolución',
    );
    const paid = await contracted([truck('DEV-004')]);
    expectError(
      await as(a, 'post', `/api/v1/cargo-orders/${paid.id}/cancel`, { reason: 'Desiste' }),
      409,
      'CONFLICT',
      'El pedido ya está contratado: se anula con su devolución',
    );
    // Contratado sin viaje y cobrado: se devuelve todo.
    const whole = (await order(paid.id)).quotes[0]?.total as string;
    expect(CargoOrderSchema.parse(ok(await refund(paid.id, whole))).cancellation?.refundAmount).toBe(whole);
    // Con pago en destino sin cobrar, no hay nada que devolver.
    const later = await contracted([truck('DEV-005')], 'pcl-iqt', 'DESTINATION');
    expectError(await refund(later.id, '1'), 409, 'CONFLICT', 'Se devuelve como mucho lo cobrado: S/ 0.00');
    expect(CargoOrderSchema.parse(ok(await refund(later.id, '0'))).cancellation).toMatchObject({
      paidAmount: '0.00',
      refundAmount: '0.00',
    });
    // Entregado, tampoco.
    const done = await unloaded('DEV-006');
    ok(await deliver(done.id, recipient, ['DEV-006']));
    expectError(await refund(done.id, '0'), 409, 'CONFLICT', 'El pedido ya fue entregado');
  });

  it('bajo concurrencia: una sola anulación; la carga y la anulación a la vez no dejan nada a medias', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([truck('CON-101')], t, [slot(1, 'VEHICULOS', 'V2')]);
    const results = await Promise.all(Array.from({ length: 6 }, () => refund(o.id, '0')));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    const rows = await inTenant(a, (c) =>
      c.query(`SELECT count(*)::int AS n FROM cargo_cancellations WHERE order_id = $1`, [o.id]),
    );
    expect(rows.rows).toEqual([{ n: 1 }]);
    // Cargar y anular a la vez: o queda cargado y sin anular, o anulado y sin cargar.
    const p = await assigned([truck('CON-102')], t, [slot(1, 'VEHICULOS', 'V3')]);
    const [pid] = p.ids as [string];
    const [loadRes, refundRes] = await Promise.all([step(p.id, pid, 'load'), refund(p.id, '0')]);
    const after = await order(p.id);
    if (refundRes.status === 200) {
      expect([after.status, loadRes.status]).toEqual(['CANCELLED', 409]);
    } else {
      expect([after.status, loadRes.status, refundRes.status]).toEqual(['LOADED', 200, 409]);
    }
  });

  it('manifiesto: por viaje y por parada, versionado, con los documentos completos cifrados; accesos registrados', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    expectError(
      await issue(t, null),
      409,
      'CONFLICT',
      'No hay carga ni vehículos que listar en el manifiesto',
    );
    const truckOrder = await assigned([truck('MAN-001')], t, [slot(1, 'VEHICULOS', 'V4')]);
    const carOrder = await assigned([car('MAN-002')], t, [slot(1, 'VEHICULOS', 'V6')]);
    const fromCon = await assigned([truck('MAN-003')], t, [slot(1, 'VEHICULOS', 'V5')], 'con-iqt');
    await assigned([sacks()], t, [slot(1, 'BODEGA')]);
    // Tres manifiestos de pasajeros del mismo viaje: cada tipo lleva su propia numeración.
    for (const version of [1, 2, 3]) {
      await seed.query(
        `INSERT INTO manifests (id, tenant_id, type, trip_id, stop_seq, version, passenger_count, content_ciphertext,
           key_version, issued_by_kind, issued_by_id, issued_at)
         VALUES (gen_random_uuid(), $1, 'PASSENGER', $2, NULL, $3, 1, decode(repeat('00', 40), 'hex'), 1,
           'MEMBERSHIP', gen_random_uuid(), now())`,
        [a.id, t.id, version],
      );
    }
    ok(await step(truckOrder.id, truckOrder.ids[0] as string, 'load'));
    expectError(await issue(t, null, deliverer), 403, 'FORBIDDEN');
    expectError(await issue(t, 7), 400, 'VALIDATION_FAILED');
    const first = CargoManifestSchema.parse(ok(await issue(t, null), 201));
    expect([first.version, first.current, first.lineCount, first.stopSeq]).toEqual([1, true, 4, null]);
    expect(first.content.totals).toEqual({ lines: 4, units: 43, vehicles: 3, weightKg: '39300.000' });
    // Por parada de subida y, en cada una, por pedido.
    expect(first.content.lines.map((l) => l.origin)).toEqual([
      'Pucallpa',
      'Pucallpa',
      'Pucallpa',
      'Contamana',
    ]);
    const goods = first.content.lines.find((l) => l.kind === 'GENERAL');
    expect([
      goods?.quantity,
      goods?.unitWeightKg,
      goods?.totalWeightKg,
      goods?.zone,
      goods?.slots,
      goods?.vehicle,
    ]).toEqual([40, '50.000', '2000.000', 'Bodega', [], null]);
    const line = (plate: string) =>
      first.content.lines.find((l) => l.vehicle?.plate === plate) as CargoManifestLine;
    const [l1, l2, l3] = [line('MAN-001'), line('MAN-002'), line('MAN-003')];
    expect([l1.vehicle?.plate, l1.origin, l1.destination, l1.zone, l1.slots, l1.loaded]).toEqual([
      'MAN-001',
      'Pucallpa',
      'Iquitos',
      'Cubierta de vehículos',
      ['V4'],
      true,
    ]);
    expect([l2.kind, l2.origin, l2.slots, l2.loaded]).toEqual(['CAR', 'Pucallpa', ['V6'], false]);
    expect([l3.origin, l3.destination, l3.loaded]).toEqual(['Contamana', 'Iquitos', false]);
    // Documentos completos (el contenido va cifrado en la base).
    expect([l1.sender.docNumber, l1.recipient.docNumber, l1.recipient.givenNames]).toEqual([
      '45678912',
      '41234567',
      'Luis',
    ]);
    const raw = await inTenant(a, (c) =>
      c.query<{ bytes: Buffer; type: string; passengers: number; lines: number }>(
        `SELECT content_ciphertext AS bytes, type::text, passenger_count AS passengers, cargo_line_count AS lines
           FROM manifests WHERE id = $1`,
        [first.id],
      ),
    );
    const row = raw.rows[0];
    expect([row?.type, row?.passengers, row?.lines]).toEqual(['CARGO', 0, 4]);
    expect(row?.bytes.toString('latin1')).not.toContain('41234567');
    expect(row?.bytes.toString('latin1')).not.toContain('MAN-001');
    // Una fila por remitente y consignatario listado.
    const logs = async () =>
      (
        await inTenant(a, (c) =>
          c.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM personal_data_access_logs
              WHERE cargo_order_party_id IS NOT NULL AND purpose = 'MANIFEST' AND field = 'DOC_NUMBER'`,
          ),
        )
      ).rows[0]?.n;
    expect(await logs()).toBe(8);
    // Por parada: solo lo que sube en Contamana. La parada tiene su propia numeración.
    const atCon = CargoManifestSchema.parse(ok(await issue(t, 1), 201));
    expect([atCon.version, atCon.lineCount, atCon.content.trip.stop?.name]).toEqual([1, 1, 'Contamana']);
    expect(atCon.content.lines.map((l) => l.vehicle?.plate)).toEqual(['MAN-003']);
    expect(await logs()).toBe(10);
    // Una nueva versión del viaje reemplaza a la anterior; leer una deja su registro.
    const second = CargoManifestSchema.parse(ok(await issue(t, null), 201));
    expect(second.version).toBe(2);
    const latest = CargoManifestSchema.parse(
      ok(await as(a, 'get', `/api/v1/cargo-manifests/${second.id}`, undefined, manifester)),
    );
    expect(latest.current).toBe(true);
    const list = CargoManifestsResponseSchema.parse(
      ok(await as(a, 'get', `/api/v1/trips/${t.id}/cargo-manifests`, undefined, manifester)),
    );
    expect(list.manifests.map((m) => [m.stopSeq, m.version, m.current])).toEqual([
      [null, 2, true],
      [1, 1, true],
      [null, 1, false],
    ]);
    const old = CargoManifestSchema.parse(
      ok(await as(a, 'get', `/api/v1/cargo-manifests/${first.id}`, undefined, manifester)),
    );
    expect([old.current, old.content.lines.length]).toEqual([false, 4]);
    expect(await logs()).toBe(34);
    // El de pasajeros no los ve, ni el de carga los de pasajeros.
    const pax = ok(await as(a, 'get', `/api/v1/trips/${t.id}/manifests`)).manifests as {
      id: string;
      version: number;
    }[];
    expect(pax.map((m) => m.version).sort()).toEqual([1, 2, 3]);
    expect(pax.map((m) => m.id)).not.toContain(first.id);
    expectError(await as(a, 'get', `/api/v1/manifests/${first.id}`), 404, 'NOT_FOUND');
    // Lo anulado y lo liberado ya no sale.
    ok(await refund(carOrder.id, '0'));
    const third = CargoManifestSchema.parse(ok(await issue(t, null), 201));
    expect(third.content.lines.map((l) => l.vehicle?.plate ?? l.kind).sort()).toEqual([
      'GENERAL',
      'MAN-001',
      'MAN-003',
    ]);
    expect(fromCon.ids).toHaveLength(1);
    // Otra empresa no lo ve.
    expectError(await as(b, 'get', `/api/v1/cargo-manifests/${first.id}`), 404, 'NOT_FOUND');
    expectError(await issue(t, null, b.adminUserId, b), 404, 'NOT_FOUND');
  });

  it('reglas de la base: la anulación solo se agrega, antes de cargar y por lo cobrado; contratado y anulado solo con ella', async () => {
    const t = await openTrip(soon(1 + trips / 30));
    const o = await assigned([car('BAS-101')], t, [slot(1, 'VEHICULOS', 'V6')]);
    const [id] = o.ids as [string];
    const total = (await order(o.id)).quotes[0]?.total as string;
    const insert = (orderId: string, paid: string, refundAmount: string, reason = 'Desiste el cliente') =>
      asOwner(
        `INSERT INTO cargo_cancellations (id, tenant_id, order_id, reason, paid_amount, refund_amount,
           cancelled_by_kind, cancelled_by_id, cancelled_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'MEMBERSHIP', gen_random_uuid(), now())`,
        [a.id, orderId, reason, paid, refundAmount],
      );
    expect(await insert(o.id, '1.00', '0')).toMatch(/Lo cobrado de la anulación es lo de la venta/);
    expect(await insert(o.id, total, '999999')).toMatch(/cargo_cancellations_amounts/);
    expect(await insert(o.id, total, '0', 'x')).toMatch(/cargo_cancellations_amounts/);
    expect(await insert(o.id, total, '0')).toBeNull();
    // Cargado, ni en la base.
    ok(await step(o.id, id, 'load'));
    expect(await insert(o.id, total, '0')).toMatch(/aún no se cargó/);
    expect(
      await asOwner(
        `UPDATE cargo_orders SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = 'Desiste el cliente',
           cancelled_by_kind = 'MEMBERSHIP', cancelled_by_id = gen_random_uuid() WHERE id = $1`,
        [o.id],
      ),
    ).toMatch(/no pasa de LOADED a CANCELLED/);
    // Con un renglón cargado y otro no (programado), tampoco.
    const t2 = await openTrip(soon(1 + trips / 30));
    const two = await assigned([truck('BAS-104'), truck('BAS-105')], t2, [
      slot(1, 'VEHICULOS', 'V1'),
      slot(2, 'VEHICULOS', 'V2'),
    ]);
    ok(await step(two.id, two.ids[0] as string, 'load'));
    const twoTotal = (await order(two.id)).quotes[0]?.total as string;
    expect(await insert(two.id, twoTotal, '0')).toMatch(/aún no se cargó/);
    ok(await step(o.id, id, 'revert-load', { reason: 'Se bajó en el muelle' }));
    // Sin contratar, tampoco.
    const fresh = await requested([truck('BAS-102')]);
    expect(await insert(fresh.id, '0', '0')).toMatch(/aún no se cargó/);
    // Contratado y anulado sin su anulación: lo rechaza la revisión diferida.
    const p = await contracted([truck('BAS-103')], 'pcl-iqt', 'DESTINATION');
    expect(
      await dbError(
        a,
        `UPDATE cargo_orders SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = 'Sin devolución',
           cancelled_by_kind = 'MEMBERSHIP', cancelled_by_id = gen_random_uuid() WHERE id = $1`,
        [p.id],
        true,
      ),
    ).toMatch(/se anula con su devolución/);
    // Con su anulación pero con la venta activa: tampoco.
    expect(
      await dbError(
        a,
        `WITH c AS (
           INSERT INTO cargo_cancellations (id, tenant_id, order_id, reason, paid_amount, refund_amount,
             cancelled_by_kind, cancelled_by_id, cancelled_at)
           VALUES (gen_random_uuid(), $1, $2, 'Desiste el cliente', $3, 0, 'MEMBERSHIP', gen_random_uuid(), now())
           RETURNING order_id)
         UPDATE cargo_orders SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = 'Desiste el cliente',
           cancelled_by_kind = 'MEMBERSHIP', cancelled_by_id = gen_random_uuid() WHERE id = (SELECT order_id FROM c)`,
        [a.id, o.id, total],
        true,
      ),
    ).toMatch(/venta del pedido de carga no coincide|asignación de carga/);
    // Anulado: la anulación no cambia ni se borra, y el pedido ya no vuelve.
    ok(await refund(o.id, '0'));
    expect(
      await asOwner(`UPDATE cargo_cancellations SET refund_amount = 0 WHERE order_id = $1`, [o.id]),
    ).toMatch(/no cambia ni se borra/);
    expect(await asOwner(`DELETE FROM cargo_cancellations WHERE order_id = $1`, [o.id])).toMatch(
      /no cambia ni se borra/,
    );
    expect(
      await dbError(a, `UPDATE cargo_cancellations SET reason = 'Otro motivo' WHERE order_id = $1`, [o.id]),
    ).toMatch(/permission denied|no cambia/);
    expect(await asOwner(`UPDATE cargo_orders SET status = 'SCHEDULED' WHERE id = $1`, [o.id])).toMatch(
      /anulado no cambia/,
    );
    // El manifiesto de carga lleva renglones y no pasajeros; el de pasajeros, al revés.
    expect(
      await asOwner(
        `INSERT INTO manifests (id, tenant_id, type, trip_id, stop_seq, version, passenger_count, cargo_line_count,
           content_ciphertext, key_version, issued_by_kind, issued_by_id, issued_at)
         VALUES (gen_random_uuid(), $1, 'CARGO', $2, NULL, 1, 1, 1, decode(repeat('00', 40), 'hex'), 1, 'MEMBERSHIP',
           gen_random_uuid(), now())`,
        [a.id, t.id],
      ),
    ).toMatch(/manifests_version/);
    expect(
      await asOwner(
        `INSERT INTO manifests (id, tenant_id, type, trip_id, stop_seq, version, passenger_count, cargo_line_count,
           content_ciphertext, key_version, issued_by_kind, issued_by_id, issued_at)
         VALUES (gen_random_uuid(), $1, 'PASSENGER', $2, NULL, 1, 1, 1, decode(repeat('00', 40), 'hex'), 1, 'MEMBERSHIP',
           gen_random_uuid(), now())`,
        [a.id, t.id],
      ),
    ).toMatch(/manifests_version/);
    // El registro de accesos: de una sola persona.
    expect(
      await asOwner(
        `INSERT INTO personal_data_access_logs (id, tenant_id, customer_id, cargo_order_party_id, field, purpose,
           actor_kind, actor_id)
         SELECT gen_random_uuid(), $1, gen_random_uuid(), p.id, 'DOC_NUMBER', 'MANIFEST', 'MEMBERSHIP', gen_random_uuid()
           FROM cargo_order_parties p WHERE p.order_id = $2 LIMIT 1`,
        [a.id, o.id],
      ),
    ).toMatch(/personal_data_access_logs_subject|foreign key/);
  });

  it('permisos y aislamiento', async () => {
    const o = await contracted([truck('PER-101')]);
    expectError(await refund(o.id, '0', deliverer), 403, 'FORBIDDEN');
    expectError(await refund(o.id, '0', manifester), 403, 'FORBIDDEN');
    expectError(
      await as(b, 'post', `/api/v1/cargo-orders/${o.id}/refund`, { reason: 'Desiste', refundAmount: '0' }),
      404,
      'NOT_FOUND',
    );
    expectError(await refund('no-es-uuid', '0'), 404, 'NOT_FOUND');
    expectError(
      await as(a, 'get', `/api/v1/cargo-manifests/${randomUUID()}`, undefined, manifester),
      404,
      'NOT_FOUND',
    );
    expectError(
      await as(a, 'get', `/api/v1/trips/${randomUUID()}/cargo-manifests`, undefined, manifester),
      404,
      'NOT_FOUND',
    );
    expect((await order(o.id)).status).toBe('CONTRACTED');
  });
});
