/**
 * Fase 8.6a · Mostrador: lecturas para quien vende, solo con `bookings.manage` (sin viajes, tarifas, ubicaciones ni
 * clientes). PostgreSQL y Redis reales, con `yebo_app` y RLS: canales permitidos, viajes del día con sus paradas
 * cerradas, lugares libres en todo el tramo con su precio, cliente por documento y texto del consentimiento.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import request from 'supertest';
import { boatTemplate, cabin, type LayoutDocument } from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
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
const RUC = '20100047218';

type Company = { id: string; host: string; adminUserId: string };
type Method = 'get' | 'put' | 'post';

/** Reloj de la aplicación con un desplazamiento que las pruebas mueven (vencimientos). */
let shiftMs = 0;
const clock = { now: () => new Date(Date.now() + shiftMs) };

const PLACES = {
  pucallpa: { name: 'Pucallpa', kind: 'PORT', lat: -8.3791, lng: -74.5539 },
  contamana: { name: 'Contamana', kind: 'PORT', lat: -7.3352, lng: -75.0094 },
  yurimaguas: { name: 'Yurimaguas', kind: 'LANDING', lat: -5.8984, lng: -76.0911 },
  iquitos: { name: 'Iquitos', kind: 'CITY', lat: -3.7491, lng: -73.2472 },
} as const;
type Place = keyof typeof PLACES;

let docSeq = 40000000;
/** Un adulto con DNI nuevo (cada llamada, otro documento). */
const adult = (over: object = {}) => ({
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
  ...over,
});
const passenger = (place: object, over: object = {}) => ({
  person: adult(),
  age: null,
  place,
  minor: null,
  infant: null,
  pregnancy: null,
  ...over,
});

describe('Fase 8.6a · mostrador', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;
  const loc: Record<Place, string> = { pucallpa: '', contamana: '', yurimaguas: '', iquitos: '' };
  const channels = { counter: '', agency: '', online: '', bOnline: '' };
  let routeId = '';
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
  const as = async (
    c: Company,
    method: Method,
    path: string,
    body?: object,
    userId = c.adminUserId,
    headers: Record<string, string> = {},
  ) => {
    const agent = http();
    let req = agent[method](path)
      .set('Host', c.host)
      .set('Cookie', await cookie(c, userId));
    if (method !== 'get') req = req.set('X-CSRF-Token', CSRF);
    for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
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
        { modality: 'RIVER', service: 'PASSENGER' },
        { modality: 'RIVER', service: 'CARGO' },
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
  /** Transacción de yebo_app en el tenant, siempre revertida. */
  const inTenant = async <T>(c: Company, fn: (client: PoolClient) => Promise<T>): Promise<T> => {
    const pool = testPool('app', DB, 1);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [c.id]);
      return await fn(client);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
      await pool.end();
    }
  };
  const expectError = (res: request.Response, status: number, code: string, message?: string) => {
    expect([res.status, res.body.error?.code]).toEqual([status, code]);
    if (message !== undefined) expect(res.body.error.message).toBe(message);
  };

  const day = (offset: number) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };

  let keySeq = 0;
  const newKey = () => `prueba-${Date.now()}-${(keySeq += 1)}`;
  const book = (body: object, key: string | null = newKey(), c: Company = a, userId?: string) =>
    as(c, 'post', '/api/v1/bookings', body, userId, key === null ? {} : { 'Idempotency-Key': key });
  const bookOk = async (body: object) => {
    const res = await book(body);
    expect([res.status, res.body.error?.message]).toEqual([201, undefined]);
    return res.body;
  };

  type OpenTrip = { id: string; pools: Record<string, string> };
  let tripCount = 0;
  /** Un viaje nuevo de la lancha, abierto a la venta, con sus pools por clave. */
  const openTrip = async (): Promise<OpenTrip> => {
    tripCount += 1;
    const created = await as(a, 'post', '/api/v1/trips', {
      routeId,
      departureLocal: `${day(4 * tripCount + 1)}T08:00`,
      vehicleId,
      layout: null,
      minPassengers: null,
      confirmationDeadlineLocal: null,
    });
    expect(created.status).toBe(201);
    expect((await as(a, 'post', `/api/v1/trips/${created.body.id}/open`)).status).toBe(200);
    const pools: Record<string, string> = {};
    for (const p of created.body.inventory.pools as {
      id: string;
      zoneCode: string | null;
      dimension: string;
    }[]) {
      pools[`${p.zoneCode ?? 'UNIDAD'}:${p.dimension}`] = p.id;
    }
    return { id: created.body.id, pools };
  };
  const bookingBody = (trip: OpenTrip, passengers: object[], over: object = {}) => ({
    channelId: channels.counter,
    tripId: trip.id,
    fromSeq: 0,
    toSeq: 2,
    passengers,
    ...over,
  });

  /** La lancha con un camarote C1 de 4 camas, la zona libre de 10 personas y un aforo de 40. */
  const suiteLayout = (): LayoutDocument => {
    const doc = boatTemplate();
    doc.elements = doc.elements.filter(
      (e) => !['C1', 'C2'].includes(e.code) && !['C1', 'C2'].includes(e.parentCode ?? ''),
    );
    doc.elements.push(...cabin({ cellCm: 50, code: 'C1', zoneCode: 'CAMAROTES', x: 0, y: 2, beds: 4 }));
    const libre = doc.zones.find((z) => z.code === 'LIBRE');
    if (libre) libre.capacity = [{ dimension: 'PERSONS', value: 10 }];
    doc.totalPersons = 40;
    return doc;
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
    staff = (
      await seedPlatformSession(seed, { email: 'mostrador@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'mostrador', name: 'Mostrador' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PASSENGERS', 'AGENCIES'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('mos-a', v.body.id);
    b = await company('mos-b', v.body.id);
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

  afterEach(async () => {
    shiftMs = 0;
    // §6.8: used = Σ asignaciones activas, en cada pool y tramo, tras cada prueba.
    const recon = await cls.run(async () => {
      cls.set('tenantId', a.id);
      return engine.reconciliation();
    });
    expect(recon).toEqual([]);
  });

  let trip: OpenTrip;

  it('preparación: ruta de 4 paradas, lancha con su plano, mostrador, agencia y tarifas', async () => {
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
        stop('yurimaguas', 2160),
        stop('iquitos', 5040, { allowsBoarding: false }),
      ],
    });
    expect(route.status).toBe(201);
    routeId = route.body.id;
    const layout = await as(a, 'post', '/api/v1/layouts', {
      name: 'Lancha boletos',
      modality: 'RIVER',
      vehicleTypeId: null,
      document: suiteLayout(),
    });
    expect(layout.status).toBe(201);
    expect((await as(a, 'post', `/api/v1/layouts/${layout.body.layoutId}/publish`)).status).toBe(200);
    const type = await as(a, 'post', '/api/v1/vehicle-types', {
      name: 'Lancha',
      modality: 'RIVER',
      catalogCode: null,
    });
    const vehicle = await as(a, 'post', '/api/v1/vehicles', {
      code: 'LANCHA-01',
      name: 'Lancha 01',
      vehicleTypeId: type.body.id,
      registration: 'LANCHA-01-2026',
      status: 'ACTIVE',
      ownership: 'OWN',
      nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
      features: [],
    });
    expect(vehicle.status).toBe(201);
    vehicleId = vehicle.body.id;
    expect(
      (
        await as(a, 'post', `/api/v1/vehicles/${vehicleId}/layout-assignments`, {
          layoutId: layout.body.layoutId,
          version: 1,
          validFrom: day(0),
          validTo: null,
        })
      ).status,
    ).toBe(201);
    const branch = await as(a, 'post', '/api/v1/branches', {
      code: 'pcl-01',
      locationId: loc.pucallpa,
      name: 'Agencia Malecón',
      address: 'Jr. Ucayali 120',
      phones: [],
      isPickupPoint: false,
      isReceptionPoint: false,
    });
    expect(branch.status).toBe(201);
    const agency = await as(a, 'post', '/api/v1/agencies', {
      taxId: RUC,
      name: 'Viajes Amazonía',
      contactName: null,
      contactPhone: null,
      contactEmail: null,
    });
    expect(agency.status).toBe(201);
    const list = (await as(a, 'get', '/api/v1/sales-channels')).body.channels as {
      id: string;
      kind: string;
    }[];
    channels.counter = list.find((c) => c.kind === 'COUNTER')?.id as string;
    channels.agency = list.find((c) => c.kind === 'EXTERNAL_AGENCY')?.id as string;
    channels.online = list.find((c) => c.kind === 'ONLINE')?.id as string;
    channels.bOnline = ((await as(b, 'get', '/api/v1/sales-channels')).body.channels as { id: string }[])[0]
      ?.id as string;
    // Tarifas de todos los pares y clases, vigentes desde hoy.
    const pairs: [Place, Place][] = [
      ['pucallpa', 'contamana'],
      ['pucallpa', 'yurimaguas'],
      ['pucallpa', 'iquitos'],
      ['contamana', 'yurimaguas'],
      ['contamana', 'iquitos'],
      ['yurimaguas', 'iquitos'],
    ];
    const fares = await as(a, 'post', `/api/v1/routes/${routeId}/fares`, {
      service: 'PASSENGER',
      validFrom: day(0),
      validTo: null,
      items: pairs.flatMap(([o, d]) =>
        (['GENERAL', 'CAMA', 'CAMAROTE'] as const).map((c) => ({
          originLocationId: loc[o],
          destinationLocationId: loc[d],
          priceClassCode: c,
          amount: c === 'GENERAL' ? '80' : c === 'CAMA' ? '150' : '500',
        })),
      ),
    });
    expect(fares.status).toBe(201);
    trip = await openTrip();
    expect(Object.keys(trip.pools)).toEqual(expect.arrayContaining(['LIBRE:PERSONS', 'UNIDAD:PERSONS']));
  });
  // ---------------------------------------------------------------------------------------------------------------
  // Confirmación (8.3) y mostrador (8.6a)
  // ---------------------------------------------------------------------------------------------------------------

  type Pay = {
    method: string;
    walletBrand: string | null;
    amount: string;
    reference: string | null;
    provider: string | null;
  };
  const cash = (amount: string): Pay => ({
    method: 'CASH',
    walletBrand: null,
    amount,
    reference: null,
    provider: null,
  });
  const confirm = (
    bookingId: string,
    payments: Pay[],
    discounts: object[] = [],
    key: string | null = newKey(),
    c: Company = a,
    userId?: string,
  ) =>
    as(
      c,
      'post',
      `/api/v1/bookings/${bookingId}/confirm`,
      { payments, discounts },
      userId,
      key === null ? {} : { 'Idempotency-Key': key },
    );
  /** Una reserva retenida de uno o más asientos, en el tramo 0 → 2. */
  const holdSeats = async (t: OpenTrip, codes: string[], over: object = {}) =>
    bookOk(
      bookingBody(
        t,
        codes.map((c) => passenger(c === 'LIBRE' ? { zoneCode: 'LIBRE' } : { resourceCode: c })),
        over,
      ),
    );
  /** Una reserva ya pagada. */
  const settings = (counterGraceMinutes: number) =>
    as(a, 'put', '/api/v1/booking-settings', {
      holdMinutes: 15,
      requiredPassengerFields: [],
      infantFareAmount: '0',
      counterGraceMinutes,
    });
  const departureMs = async (t: OpenTrip) =>
    inTenant(a, async (c) =>
      Number(
        (
          await c.query<{ ms: string }>(
            `SELECT (extract(epoch FROM planned_departure_at) * 1000)::bigint::text AS ms FROM trips WHERE id = $1`,
            [t.id],
          )
        ).rows[0]?.ms,
      ),
    );

  const desk = (path: string, c: Company = a, userId?: string) =>
    as(c, 'get', `/api/v1/booking-desk/${path}`, undefined, userId);
  const dateOf = (t: OpenTrip, offset = 0) => day(4 * Number(order.get(t.id)) + 1 + offset);
  const order = new Map<string, number>();
  const newTrip = async () => {
    const t = await openTrip();
    order.set(t.id, tripCount);
    return t;
  };
  const board = async (t: OpenTrip, fromSeq = 0, toSeq = 2, channelId = channels.counter) =>
    desk(`trips/${t.id}?channelId=${channelId}&fromSeq=${fromSeq}&toSeq=${toSeq}`);
  type Board = {
    travelDate: string;
    personsFree: number;
    zones: {
      code: string;
      places: {
        code: string;
        free: boolean;
        price: string | null;
        asUnit: boolean;
        parentCode: string | null;
      }[];
      pooled: { free: number; price: string | null } | null;
    }[];
  };
  const placeIn = (b: Board, code: string) => b.zones.flatMap((z) => z.places).find((p) => p.code === code);

  it('canales: mostrador y agencia activos; sin los de otra sucursal, archivados, inactivos ni en línea', async () => {
    const all = (await desk('channels')).body.channels as { id: string; kind: string }[];
    expect(all.map((c) => c.kind).sort()).toEqual(['COUNTER', 'EXTERNAL_AGENCY']);
    expect(all.map((c) => c.id).sort()).toEqual([channels.counter, channels.agency].sort());
    await seed.query(`UPDATE sales_channels SET is_active = false WHERE id = $1`, [channels.agency]);
    expect((await desk('channels')).body.channels.map((c: { id: string }) => c.id)).toEqual([
      channels.counter,
    ]);
    await seed.query(`UPDATE sales_channels SET is_active = true WHERE id = $1`, [channels.agency]);
    expect((await desk('channels', b)).body.channels).toEqual([]);
  });

  it('viajes del día: los que salen de alguna parada de subida, con sus paradas cerradas según el canal', async () => {
    const t = await newTrip();
    const trips = async (date: string, channelId = channels.counter) =>
      (await desk(`trips?channelId=${channelId}&date=${date}`)).body.trips as {
        id: string;
        stops: { name: string; closed: boolean; departureLocal: string | null }[];
      }[];
    const [found] = await trips(dateOf(t));
    expect(found).toMatchObject({
      id: t.id,
      routeName: 'Pucallpa – Iquitos',
      vehicle: { code: 'LANCHA-01' },
    });
    expect(found?.stops.map((s) => [s.name, s.closed])).toEqual([
      ['Pucallpa', false],
      ['Contamana', false],
      ['Yurimaguas', false],
      ['Iquitos', false],
    ]);
    expect(found?.stops[0]?.departureLocal).toBe(`${dateOf(t)}T08:00`);
    // Al día siguiente sube en Yurimaguas (08:00 + 36 h = 20:00 del día siguiente); dos días antes, nada.
    expect((await trips(dateOf(t, 1))).map((x) => x.id)).toContain(t.id);
    expect((await trips(dateOf(t, -2))).map((x) => x.id)).not.toContain(t.id);
    // Pasada la salida: cerrada en la agencia; en el mostrador, con margen, no.
    expect((await settings(30)).status).toBe(200);
    shiftMs = (await departureMs(t)) + 60_000 - Date.now();
    expect((await trips(dateOf(t)))[0]?.stops[0]?.closed).toBe(false);
    expect((await trips(dateOf(t), channels.agency))[0]?.stops[0]?.closed).toBe(true);
    expect((await trips(dateOf(t), channels.agency))[0]?.stops[1]?.closed).toBe(false);
    shiftMs = 0;
    expect((await settings(0)).status).toBe(200);
    expectError(await desk(`trips?channelId=${channels.counter}&date=mañana`), 400, 'VALIDATION_FAILED');
    expectError(await desk(`trips?channelId=${randomUUID()}&date=${dateOf(t)}`), 400, 'VALIDATION_FAILED');
  });

  it('lugares: libres en todo el tramo, con su precio; cupos por personas y aforo; sin tarifa, precio nulo', async () => {
    const t = await newTrip();
    const free: Board = (await board(t)).body;
    expect(free.travelDate).toBe(dateOf(t));
    expect(placeIn(free, '1A')).toMatchObject({ free: true, price: '80.00', asUnit: false });
    const cabin = placeIn(free, 'C1');
    expect(cabin).toMatchObject({ free: true, price: '500.00', asUnit: true });
    const bed = free.zones.flatMap((z) => z.places).find((p) => p.parentCode === 'C1');
    expect(bed).toMatchObject({ free: true, price: '150.00' });
    expect(free.zones.find((z) => z.code === 'LIBRE')?.pooled).toMatchObject({ free: 10, price: '80.00' });
    expect(free.personsFree).toBe(40);
    // Ocupado solo en el primer tramo: no está libre de 0 a 2, pero sí de 1 a 2.
    await holdSeats(t, ['1A', 'LIBRE'], { toSeq: 1 });
    const after: Board = (await board(t)).body;
    expect(placeIn(after, '1A')?.free).toBe(false);
    expect(after.zones.find((z) => z.code === 'LIBRE')?.pooled?.free).toBe(9);
    expect(after.personsFree).toBe(38);
    const later: Board = (await board(t, 1, 2)).body;
    expect(placeIn(later, '1A')?.free).toBe(true);
    // Una cama ocupada: el camarote completo ya no está libre.
    await bookOk(bookingBody(t, [passenger({ resourceCode: bed?.code })]));
    expect(placeIn((await board(t)).body, 'C1')?.free).toBe(false);
    // Lo que se muestra es lo que la venta cobra y acepta.
    const held = await bookOk(bookingBody(t, [passenger({ resourceCode: '2A' })]));
    expect(held.total).toBe(placeIn(after, '2A')?.price);
    const fares = (await as(a, 'get', `/api/v1/routes/${routeId}/fares`)).body.fares as {
      id: string;
      priceClassCode: string;
    }[];
    for (const f of fares.filter((x) => x.priceClassCode === 'CAMA')) {
      expect((await as(a, 'post', `/api/v1/fares/${f.id}/end`, { validTo: day(1) })).status).toBe(200);
    }
    expect(placeIn((await board(t)).body, bed?.code ?? '')?.price).toBeNull();
    expectError(await board(t, 2, 1), 400, 'VALIDATION_FAILED');
    expectError(await board(t, 0, 9), 400, 'VALIDATION_FAILED', 'Ese tramo no es del viaje');
    expectError(
      await desk(`trips/${randomUUID()}?channelId=${channels.counter}&fromSeq=0&toSeq=1`),
      404,
      'NOT_FOUND',
    );
  });

  it('cliente por documento: propone sus datos, sin contactos; texto del consentimiento vigente', async () => {
    const t = await newTrip();
    const person = adult({ phone: '987654321', email: 'rosa@correo.pe' });
    await bookOk(bookingBody(t, [passenger({ resourceCode: '3A' }, { person })]));
    const lookup = (docNumber: string, c: Company = a, userId?: string) =>
      as(c, 'post', '/api/v1/booking-desk/customer', { docType: 'DNI', docNumber }, userId);
    const found = (await lookup(person.docNumber)).body.customer;
    expect(found).toEqual({
      givenNames: 'Rosa María',
      lastNames: 'Pérez Ríos',
      nationality: 'PE',
      sex: 'FEMALE',
      birthDate: '1990-04-12',
    });
    expect((await lookup('11111111')).body.customer).toBeNull();
    expect((await lookup(person.docNumber, b)).body.customer).toBeNull();
    expectError(await lookup('12'), 400, 'VALIDATION_FAILED');
    const consent = (await desk('care-consent')).body;
    expect(consent.consentText.length).toBeGreaterThan(20);
    expect(consent.consentTextVersion).toBeTruthy();
  });

  it('permisos: basta bookings.manage; sin él, 403; con él no se abren los de gestión; sin el módulo, no; suspendida lee', async () => {
    const t = await newTrip();
    const userId = (
      await seed.query<{ id: string }>(
        `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
         VALUES (gen_random_uuid(), 'caja@mos-a.pe', 'x', 'Caja', 'ACTIVE', now()) RETURNING id`,
      )
    ).rows[0]?.id as string;
    const membershipId = (
      await seed.query<{ id: string }>(
        `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
         VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`,
        [a.id, userId],
      )
    ).rows[0]?.id as string;
    const paths = [
      'channels',
      `trips?channelId=${channels.counter}&date=${dateOf(t)}`,
      `trips/${t.id}?channelId=${channels.counter}&fromSeq=0&toSeq=2`,
      'care-consent',
    ];
    for (const p of paths) expectError(await desk(p, a, userId), 403, 'FORBIDDEN');
    const roleId = (
      await seed.query<{ id: string }>(
        `INSERT INTO roles (id, tenant_id, name, updated_at) VALUES (gen_random_uuid(), $1, 'Cajero', now()) RETURNING id`,
        [a.id],
      )
    ).rows[0]?.id as string;
    await seed.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE code = 'bookings.manage'`,
      [a.id, roleId],
    );
    await seed.query(`INSERT INTO membership_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)`, [
      a.id,
      membershipId,
      roleId,
    ]);
    await seed.query(
      `UPDATE tenant_memberships SET permissions_version = permissions_version + 1 WHERE id = $1`,
      [membershipId],
    );
    for (const p of paths) expect([p, (await desk(p, a, userId)).status]).toEqual([p, 200]);
    for (const p of [`/api/v1/trips/${t.id}`, '/api/v1/sales-channels', `/api/v1/routes/${routeId}/fares`]) {
      expectError(await as(a, 'get', p, undefined, userId), 403, 'FORBIDDEN');
    }
    // Y vende de verdad con lo que leyó.
    const sale = await book(bookingBody(t, [passenger({ resourceCode: '4A' })]), newKey(), a, userId);
    expect(sale.status).toBe(201);
    expect((await confirm(sale.body.id, [cash('80')], [], newKey(), a, userId)).status).toBe(200);
    // Restringido a otra sucursal: su mostrador desaparece.
    const other = await as(a, 'post', '/api/v1/branches', {
      code: 'iqt-01',
      locationId: loc.iquitos,
      name: 'Agencia Iquitos',
      address: 'Jr. Putumayo 10',
      phones: [],
      isPickupPoint: false,
      isReceptionPoint: false,
    });
    expect(other.status).toBe(201);
    await seed.query(
      `INSERT INTO membership_branch_scopes (tenant_id, membership_id, branch_id) VALUES ($1, $2, $3)`,
      [a.id, membershipId, other.body.id],
    );
    const kinds = (await desk('channels', a, userId)).body.channels as { id: string }[];
    expect(kinds.map((c) => c.id)).not.toContain(channels.counter);
    expectError(await desk(paths[1] as string, a, userId), 403, 'FORBIDDEN');
    expectError(await desk(paths[2] as string, b), 404, 'NOT_FOUND');
    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 8.6' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expect((await desk('channels')).status).toBe(200);
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
  });
});
