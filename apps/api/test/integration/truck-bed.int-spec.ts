/**
 * Fase 10.4 · Tolva compartida (F10-Q12; P6). PostgreSQL y Redis reales, con `yebo_app` y RLS: una camioneta pickup cuya
 * tolva lleva 6 personas y 500 kg a la vez. Cada pasajero suma una persona y el peso por persona que fija la empresa; la
 * carga, su peso. El mismo kilo no se vende dos veces, tramo por tramo, aunque compitan un pasaje y una carga.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  CargoOrderSchema,
  DeskBoardSchema,
  emptyLayout,
  pooledZone,
  seat,
  zone,
  type CargoOrder,
  type LayoutDocument,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/common/http/configure-app';
import { parseEnv } from '../../src/config/env';
import { RedisService } from '../../src/infrastructure/redis/redis.service';
import { PERMISSION_CODES } from '../../src/modules/access/permission-catalog';
import { Clock } from '../../src/modules/identity/clock';
import { SessionService } from '../../src/modules/identity/session.service';
import { InventoryService } from '../../src/modules/inventory/inventory.service';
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
  pucallpa: { name: 'Pucallpa', kind: 'CITY', lat: -8.3791, lng: -74.5539 },
  contamana: { name: 'Contamana', kind: 'CITY', lat: -7.3333, lng: -75.0167 },
  iquitos: { name: 'Iquitos', kind: 'CITY', lat: -3.7491, lng: -73.2472 },
} as const;
type Place = keyof typeof PLACES;
type Leg = 'pcl-iqt' | 'pcl-con' | 'con-iqt';

/** Reloj de la aplicación con un desplazamiento que las pruebas mueven (vencimientos). */
let shiftMs = 0;
const clock = { now: () => new Date(Date.now() + shiftMs) };

/** Pickup de 5,5 × 2 m: un asiento en la cabina y la tolva de 6 personas y 500 kg, de 2 m de largo como mucho. */
const PICKUP: LayoutDocument = {
  ...emptyLayout('LAND', 25),
  decks: [{ index: 0, name: 'Piso 1', lengthM: 5.5, widthM: 2 }],
  zones: [
    zone({
      code: 'CABINA',
      name: 'Cabina',
      kind: 'SEATING',
      service: 'PASSENGER',
      rect: { x: 0, y: 0, w: 8, h: 14 },
    }),
    {
      ...pooledZone('TOLVA', 'Tolva', 'TRUCK_BED', 'PASSENGER', { x: 0, y: 14, w: 8, h: 8 }, [
        { dimension: 'PERSONS', value: 6 },
        { dimension: 'WEIGHT_KG', value: 500 },
      ]),
      constraints: {
        maxLengthM: 2,
        maxWidthM: null,
        maxHeightM: null,
        maxUnitKg: null,
        manualApproval: false,
      },
    },
  ],
  elements: [{ ...seat({ cellCm: 25, code: 'S1', zoneCode: 'CABINA', x: 6, y: 2 }) }],
  totalPersons: 8,
};

describe('Fase 10.4 · tolva compartida', () => {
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
  let engine: InventoryService;
  let cls: ClsService;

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
  const company = async (slug: string, planVersionId: string, cargo: boolean): Promise<Company> => {
    const created = await asStaff('post', '/api/v1/platform/tenants', {
      slug,
      legalName: `${slug} SAC`,
      tradeName: `Empresa ${slug}`,
      taxIdType: 'RUC',
      taxId: `20${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
      planVersionId,
      services: [
        { modality: 'LAND', service: 'PASSENGER' },
        ...(cargo ? [{ modality: 'LAND', service: 'CARGO' }] : []),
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(nest, parseEnv(process.env), { swagger: false });
    await nest.init();
    app = nest;
    engine = app.get(InventoryService);
    cls = app.get(ClsService);
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length > 0) await redis.client.del(...keys);
    staff = (await seedPlatformSession(seed, { email: 'tolva@yebo.pe', role: 'SUPERADMIN', now: new Date() }))
      .cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'tolva', name: 'Tolva' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '199.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PASSENGERS', 'CARGO'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('tolva-a', v.body.id, true);
    b = await company('tolva-b', v.body.id, false);
    for (const [key, place] of Object.entries(PLACES) as [Place, (typeof PLACES)[Place]][]) {
      loc[key] = (await post('locations', { ...place, ubigeo: null, region: null })).id;
    }
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([owner.end(), seed.end()]);
  });

  afterEach(async () => {
    shiftMs = 0;
    // §6.8: used = Σ asignaciones activas, en cada pool y tramo, tras cada prueba.
    const recon = await cls.run(async () => {
      cls.set('tenantId', a.id);
      return engine.reconciliation();
    });
    expect(recon).toEqual([]);
  });

  const day = (offset: number) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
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
  /** Carga general de `kg` kilos en un solo bulto (largo en cm). */
  const cargo = (kg: string, over: object = {}) => ({
    kind: 'GENERAL',
    description: 'Fardo de arroz',
    quantity: 1,
    unitWeightKg: kg,
    dimensions: { lengthCm: 100, widthCm: 50, heightCm: 40 },
    goodsCategoryId: null,
    priceClassCode: null,
    vehicle: null,
    ...over,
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
  /** Registrado, cotizado (con el total que calcula el servidor), aceptado y contratado con el pago en efectivo. */
  const contracted = async (items: Item[], leg: Leg = 'pcl-iqt') => {
    const o = await requested(items, leg);
    const p = { rateTableId: tableId, routeId: null };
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
  const load = async (orderId: string, trip: Trip) =>
    as(a, 'post', `/api/v1/cargo-orders/${orderId}/assignments`, {
      tripId: trip.id,
      items: [{ itemSeq: 1, zoneCode: 'TOLVA', slotCodes: [] }],
    });
  /** Contrata y asigna a la tolva: la respuesta de la asignación. */
  const ship = async (kg: string, trip: Trip, leg: Leg = 'pcl-iqt', over: object = {}) =>
    load((await contracted([cargo(kg, over)], leg)).id, trip);

  let docSeq = 50000000;
  const passenger = (place: object = { zoneCode: 'TOLVA' }) => ({
    person: {
      givenNames: 'Rosa María',
      lastNames: 'Pérez Ríos',
      docType: 'DNI',
      docNumber: String((docSeq += 1)),
      nationality: 'PE',
      sex: 'FEMALE',
      birthDate: '1990-04-12',
      phone: null,
      emergencyPhone: null,
      email: null,
    },
    age: null,
    place,
    minor: null,
    infant: null,
    pregnancy: null,
  });
  const keyed = async (path: string, body: object) =>
    http()
      .post(`/api/v1/${path}`)
      .set('Host', a.host)
      .set('Cookie', await cookie(a))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const SEQ: Record<Leg, [number, number]> = { 'pcl-iqt': [0, 2], 'pcl-con': [0, 1], 'con-iqt': [1, 2] };
  const book = (trip: Trip, people = 1, leg: Leg = 'pcl-iqt', place?: object) =>
    keyed('bookings', {
      channelId: counter.pcl,
      tripId: trip.id,
      fromSeq: SEQ[leg][0],
      toSeq: SEQ[leg][1],
      passengers: Array.from({ length: people }, () => passenger(place)),
    });
  const settings = (over: object = {}) =>
    as(a, 'put', '/api/v1/booking-settings', {
      holdMinutes: 15,
      requiredPassengerFields: [],
      infantFareAmount: '0',
      counterGraceMinutes: 0,
      ...over,
    });
  /** Lo ocupado en la tolva, por tramo: personas y kilos. */
  const used = async (trip: Trip) => {
    const body = ok(await as(a, 'get', `/api/v1/trips/${trip.id}/availability`));
    const of = (dimension: string) =>
      (body.pools as { zoneCode: string; dimension: string; used: number[] }[]).find(
        (p) => p.zoneCode === 'TOLVA' && p.dimension === dimension,
      )?.used;
    return { persons: of('PERSONS'), kg: of('WEIGHT_KG') };
  };
  /** La tolva como la ve el mostrador. */
  const bedZone = async (trip: Trip, leg: Leg = 'pcl-iqt') => {
    const board = DeskBoardSchema.parse(
      ok(
        await as(
          a,
          'get',
          `/api/v1/booking-desk/trips/${trip.id}?channelId=${counter.pcl}&fromSeq=${SEQ[leg][0]}&toSeq=${SEQ[leg][1]}`,
        ),
      ),
    );
    expect(board.zones.find((z) => z.code === 'CABINA')?.bed).toBeNull();
    return board.zones.find((z) => z.code === 'TOLVA');
  };
  /** Las plazas que el mostrador ofrece en la tolva. */
  const offered = async (trip: Trip, leg?: Leg) => (await bedZone(trip, leg))?.pooled?.free;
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
  it('preparación: sucursales, ruta con escala, pasajes, tarifario de carga y pickup con su plano', async () => {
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
        modality: 'LAND',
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
      service: 'PASSENGER',
      validFrom: day(0),
      validTo: null,
      items: [
        fare('pucallpa', 'iquitos', 'TOLVA', '40'),
        fare('pucallpa', 'contamana', 'TOLVA', '25'),
        fare('contamana', 'iquitos', 'TOLVA', '25'),
        fare('pucallpa', 'iquitos', 'GENERAL', '70'),
      ],
    });
    tableId = (await post('rate-tables', { name: 'Carga terrestre', service: 'CARGO' })).id;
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
      name: 'Pickup 4×4',
      modality: 'LAND',
      vehicleTypeId: null,
      document: PICKUP,
    });
    ok(await as(a, 'post', `/api/v1/layouts/${layout.layoutId}/publish`));
    const type = await post('vehicle-types', { name: 'Pickup', modality: 'LAND', catalogCode: null });
    vehicleId = (
      await post('vehicles', {
        code: 'PK-01',
        name: 'Pickup Selva',
        vehicleTypeId: type.id,
        registration: 'PK-01',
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
  });

  it('sin el peso por persona de la empresa no se venden pasajes en la tolva; la cabina y la carga, sí', async () => {
    const t = await openTrip();
    expect(ok(await as(a, 'get', '/api/v1/booking-settings')).passengerWeightKg).toBeNull();
    expectError(
      await book(t),
      409,
      'CONFLICT',
      'La zona TOLVA comparte su peso con la carga: fija el peso por persona en los ajustes de venta',
    );
    expect(await offered(t)).toBe(0);
    expect((await book(t, 1, 'pcl-iqt', { resourceCode: 'S1' })).status).toBe(201);
    ok(await ship('120', t));
    expect(await used(t)).toEqual({ persons: [0, 0], kg: [120, 120] });
  });

  it('ajuste: de 1 a 300 kg con 3 decimales; si no viene, se queda; null lo quita', async () => {
    expect(ok(await settings({ passengerWeightKg: '80.1' })).passengerWeightKg).toBe('80.100');
    expect(ok(await settings()).passengerWeightKg).toBe('80.100');
    for (const bad of ['0', '0.999', '300.001', '80.1234', '-5', 80]) {
      expectError(await settings({ passengerWeightKg: bad }), 400, 'VALIDATION_FAILED');
    }
    expect(ok(await settings({ passengerWeightKg: null })).passengerWeightKg).toBeNull();
    expect(ok(await settings({ passengerWeightKg: '80.1' })).passengerWeightKg).toBe('80.100');
    // La base también lo exige.
    const client = await owner.connect();
    try {
      for (const kg of ['0.999', '300.001']) {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
        await expect(
          client.query('UPDATE tenant_settings SET passenger_weight_kg = $1 WHERE tenant_id = $2', [
            kg,
            a.id,
          ]),
        ).rejects.toThrow('tenant_settings_passenger_weight');
        await client.query('ROLLBACK');
      }
    } finally {
      client.release();
    }
  });

  it('pasajes y carga suman en los mismos kilos: cabe hasta el último y ni uno más', async () => {
    const t = await openTrip();
    expect(await offered(t)).toBe(6);
    expect((await book(t, 2)).status).toBe(201);
    expect(await used(t)).toEqual({ persons: [2, 2], kg: [160.2, 160.2] });
    ok(await ship('179.6', t));
    // Quedan 160,2 kg: dos personas exactas o 160,2 kg de carga.
    expect(await offered(t)).toBe(2);
    expectError(
      await book(t, 3),
      409,
      'CAPACITY_EXCEEDED',
      'La zona TOLVA (kg) sin capacidad entre Pucallpa y Contamana',
    );
    expectError(await ship('160.201', t), 409, 'CAPACITY_EXCEEDED', /^La zona TOLVA \(kg\) sin capacidad/);
    expect(await used(t)).toEqual({ persons: [2, 2], kg: [339.8, 339.8] });
    expect((await book(t, 2)).status).toBe(201);
    expect(await used(t)).toEqual({ persons: [4, 4], kg: [500, 500] });
    expect(await offered(t)).toBe(0);
    expectError(await ship('0.001', t), 409, 'CAPACITY_EXCEEDED');
  });

  it('el mostrador cuenta en gramos: 500 − 252,8 kg son tres personas de 82,4, no dos', async () => {
    ok(await settings({ passengerWeightKg: '82.4' }));
    const t = await openTrip();
    ok(await ship('252.8', t));
    expect(await offered(t)).toBe(3);
    expect((await book(t, 3)).status).toBe(201);
    expect(await used(t)).toEqual({ persons: [3, 3], kg: [500, 500] });
    ok(await settings({ passengerWeightKg: '80.1' }));
  });

  it('el mostrador dice en qué se fueron los kilos, en el tramo con más peso (10.5b)', async () => {
    ok(await settings({ passengerWeightKg: '80' }));
    const trip = await openTrip();
    expect((await bedZone(trip))?.bed).toEqual({
      persons: { capacity: 6, free: 6 },
      weight: { capacity: 500, free: 500 },
      passengerKg: 80,
      usedKg: { passengers: 0, cargo: 0, blocked: 0 },
    });
    ok(await book(trip, 2), 201);
    ok(await ship('240.5', trip, 'pcl-con'));
    expect(await bedZone(trip)).toMatchObject({
      pooled: { free: 1 },
      bed: {
        persons: { capacity: 6, free: 4 },
        weight: { capacity: 500, free: 99.5 },
        usedKg: { passengers: 160, cargo: 240.5, blocked: 0 },
      },
    });
    // En el segundo tramo la carga ya bajó.
    expect((await bedZone(trip, 'con-iqt'))?.bed).toMatchObject({
      weight: { free: 340 },
      usedKg: { passengers: 160, cargo: 0 },
    });
    ok(await settings({ passengerWeightKg: null }));
    expect((await bedZone(trip))?.bed?.passengerKg).toBeNull();
    ok(await settings({ passengerWeightKg: '80.1' }));
  });

  it('el tope de personas sigue valiendo aunque sobren kilos', async () => {
    ok(await settings({ passengerWeightKg: '10' }));
    const t = await openTrip();
    expect(await offered(t)).toBe(6);
    expect((await book(t, 6)).status).toBe(201);
    expectError(
      await book(t),
      409,
      'CAPACITY_EXCEEDED',
      'La zona TOLVA (personas) sin capacidad entre Pucallpa y Contamana',
    );
    ok(await ship('440', t));
    ok(await settings({ passengerWeightKg: '80.1' }));
  });

  it('por tramo: la carga que baja en Contamana deja sus kilos a los pasajeros que suben ahí', async () => {
    const t = await openTrip();
    ok(await ship('450', t, 'pcl-con'));
    expect(await used(t)).toEqual({ persons: [0, 0], kg: [450, 0] });
    expect([await offered(t, 'pcl-con'), await offered(t, 'con-iqt'), await offered(t)]).toEqual([0, 6, 0]);
    expectError(await book(t), 409, 'CAPACITY_EXCEEDED');
    expect((await book(t, 6, 'con-iqt')).status).toBe(201);
    expect(await used(t)).toEqual({ persons: [0, 6], kg: [450, 480.6] });
  });

  it('anular y cambiar devuelven los kilos que se ocuparon, aunque el ajuste haya cambiado', async () => {
    const t = await openTrip();
    const other = await openTrip();
    const held = ok(await book(t, 2), 201);
    const paid = ok(await book(t), 201);
    ok(await keyed(`bookings/${paid.id}/confirm`, { payments: [cash('40.00')], discounts: [] }));
    expect(await used(t)).toEqual({ persons: [3, 3], kg: [240.3, 240.3] });
    ok(await settings({ passengerWeightKg: '100' }));
    ok(await as(a, 'post', `/api/v1/bookings/${held.id}/cancel`, { reason: 'No puede viajar' }));
    expect(await used(t)).toEqual({ persons: [1, 1], kg: [80.1, 80.1] });
    // El cambio suelta los 80,1 kg de antes y ocupa los 100 de ahora en el viaje nuevo.
    const moved = await keyed(`bookings/${paid.id}/exchange`, {
      tripId: other.id,
      fromSeq: 0,
      toSeq: 2,
      passengers: [{ itemId: paid.items[0].id, place: { zoneCode: 'TOLVA' } }],
      reason: 'Cambio de fecha',
    });
    expect([moved.status, moved.body.error]).toEqual([201, undefined]);
    expect(await used(t)).toEqual({ persons: [0, 0], kg: [0, 0] });
    expect(await used(other)).toEqual({ persons: [1, 1], kg: [100, 100] });
    ok(await settings({ passengerWeightKg: '80.1' }));
  });

  it('lo vencido no estorba: la carga ocupa los kilos de una reserva sin pagar, y el pasaje, los de un bloqueo', async () => {
    const t = await openTrip();
    expect((await book(t, 6)).status).toBe(201);
    const order = await contracted([cargo('400')]);
    expectError(await load(order.id, t), 409, 'CAPACITY_EXCEEDED');
    shiftMs = 16 * 60_000;
    ok(await load(order.id, t));
    expect(await used(t)).toEqual({ persons: [0, 0], kg: [400, 400] });
    shiftMs = 0;

    const t2 = await openTrip();
    const pools = ok(await as(a, 'get', `/api/v1/trips/${t2.id}/availability`)).pools as {
      id: string;
      zoneCode: string;
      dimension: string;
    }[];
    const kg = pools.find((p) => p.zoneCode === 'TOLVA' && p.dimension === 'WEIGHT_KG')?.id as string;
    await cls.run(async () => {
      cls.set('tenantId', a.id);
      await engine.allocate({
        tripId: t2.id,
        fromSeq: 0,
        toSeq: 2,
        holderType: 'BLOCK',
        holderId: randomUUID(),
        pools: [{ poolId: kg, quantity: 500 }],
        holdExpiresAt: new Date(Date.now() + 60_000),
      });
    });
    expectError(await book(t2), 409, 'CAPACITY_EXCEEDED');
    shiftMs = 2 * 60_000;
    expect((await book(t2)).status).toBe(201);
    expect(await used(t2)).toEqual({ persons: [1, 1], kg: [80.1, 80.1] });
  });

  it('qué entra: carga general y motos con las medidas de la zona; no lo sobredimensionado', async () => {
    const t = await openTrip();
    expectError(
      await ship('30', t, 'pcl-iqt', { dimensions: { lengthCm: 250, widthCm: 20, heightCm: 20 } }),
      409,
      'CONFLICT',
      'El renglón 1 no cabe en «Tolva»: mide 2.50 m de largo y el máximo es 2.00 m',
    );
    expectError(
      await ship('30', t, 'pcl-iqt', { kind: 'OVERSIZED' }),
      409,
      'CONFLICT',
      /^La zona «Tolva» no recibe/,
    );
    const body = CargoOrderSchema.parse(ok(await ship('30', t)));
    expect(body.assignments[0]?.fit.occupies).toEqual([{ dimension: 'WEIGHT_KG', quantity: '30.000' }]);
  });

  it('el último kilo lo gana uno: 10 pasajes y 10 cargas a la vez', async () => {
    const t = await openTrip();
    ok(await ship('419.9', t));
    const orders: CargoOrder[] = [];
    for (let i = 0; i < 10; i += 1) orders.push(await contracted([cargo('80.1')]));
    const results = await Promise.all([...orders.map((o) => load(o.id, t)), ...orders.map(() => book(t))]);
    const won = results.filter((r) => r.status < 300);
    expect(won).toHaveLength(1);
    for (const r of results.filter((x) => x.status >= 300)) expectError(r, 409, 'CAPACITY_EXCEEDED');
    const now = await used(t);
    expect(now.kg).toEqual([500, 500]);
    expect([0, 1]).toContain(now.persons?.[0]);
  });

  it('una empresa sin carga también publica la tolva; sin los kilos, no', async () => {
    const make = async (name: string, document: LayoutDocument) => {
      const created = ok(
        await as(b, 'post', '/api/v1/layouts', { name, modality: 'LAND', vehicleTypeId: null, document }),
        201,
      );
      return as(b, 'post', `/api/v1/layouts/${created.layoutId}/publish`);
    };
    ok(await make('Pickup', PICKUP));
    const onlyPersons = {
      ...PICKUP,
      zones: PICKUP.zones.map((z) =>
        z.code === 'TOLVA' ? { ...z, capacity: [{ dimension: 'PERSONS' as const, value: 6 }] } : z,
      ),
    };
    expect((await make('Pickup sin kilos', onlyPersons)).status).toBe(400);
  });
});
