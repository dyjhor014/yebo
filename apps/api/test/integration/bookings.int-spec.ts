/**
 * Fase 8.2 · Reservas y retenciones (main-flows F2; capacity-and-inventory §5–6; F8-Q2 a F8-Q5 y F8-Q11 a F8-Q13).
 * PostgreSQL y Redis reales, con `yebo_app` y RLS:
 * - reservar por los canales (mostrador y agencia), con los datos del pasajero obligatorios, el precio copiado de la
 *   tarifa en la fecha del viaje y la ocupación de cada lugar y del aforo; idempotencia de `POST /bookings`;
 * - menores (con quién viajan y autorización), infantes en brazos (aforo y cobro), gestante (cifrado, consentimiento);
 * - suite §6 con ventas: el mismo asiento a la vez, la zona libre a la vez, la misma clave a la vez;
 * - vencimiento (en la venta y con el job) y reventa; anular una retención;
 * - reglas de la base, nada en claro, aislamiento, permisos y estados del tenant.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Pool, PoolClient } from 'pg';
import request from 'supertest';
import { boatTemplate, cabin, type LayoutDocument } from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/common/http/configure-app';
import { parseEnv } from '../../src/config/env';
import { RedisService } from '../../src/infrastructure/redis/redis.service';
import { PERMISSION_CODES } from '../../src/modules/access/permission-catalog';
import { BookingExpiryRunner } from '../../src/modules/bookings/booking-expiry.runner';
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

describe('Fase 8.2 · reservas y retenciones', () => {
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
  const pgError = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p;
      return 'ok';
    } catch (e) {
      return (e as { code?: string; message: string }).code ?? (e as Error).message;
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
  const availability = async (trip: OpenTrip) =>
    (await as(a, 'get', `/api/v1/trips/${trip.id}/availability`)).body;
  const freeOf = async (trip: OpenTrip, code: string) =>
    (await availability(trip)).resources.find((r: { code: string }) => r.code === code).free as boolean[];
  const usedOf = async (trip: OpenTrip, key: string) =>
    (await availability(trip)).pools.find((p: { id: string }) => p.id === trip.pools[key]).used as number[];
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
      await seedPlatformSession(seed, { email: 'reservas@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'reservas', name: 'Reservas' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PASSENGERS', 'AGENCIES'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('res-a', v.body.id);
    b = await company('res-b', v.body.id);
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
      name: 'Lancha reservas',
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

  it('reservar: retención con vencimiento, precio de la tarifa, documentos enmascarados y ocupación del tramo', async () => {
    const rosa = adult();
    const body = bookingBody(trip, [
      passenger({ resourceCode: '1A' }, { person: rosa }),
      passenger(
        { resourceCode: '1B' },
        {
          person: adult({ givenNames: 'Lucía', birthDate: null, sex: 'FEMALE' }),
          age: 12,
          minor: {
            companionRelationship: 'MOTHER',
            companionName: 'Rosa María Pérez Ríos',
            authorization: null,
          },
        },
      ),
    ]);
    const before = Date.now();
    const created = await bookOk(body);
    expect(created).toMatchObject({
      status: 'HOLD',
      channel: { id: channels.counter, kind: 'COUNTER' },
      trip: { id: trip.id },
      fromSeq: 0,
      toSeq: 2,
      origin: 'Pucallpa',
      destination: 'Yurimaguas',
      travelDate: day(5),
      currency: 'PEN',
      total: '160.00',
    });
    expect(created.code).toMatch(/^[2-9A-HJ-NP-Z]{8}$/);
    // 15 minutos por defecto (F8-Q5).
    const expires = new Date(created.holdExpiresAt).getTime();
    expect(expires - before).toBeGreaterThan(14.9 * 60_000);
    expect(expires - before).toBeLessThan(15.1 * 60_000);
    expect(created.items).toHaveLength(2);
    expect(created.items[0]).toMatchObject({
      status: 'HELD',
      resourceCode: '1A',
      zoneCode: null,
      priceClassCode: 'GENERAL',
      fareAmount: '80.00',
      amount: '80.00',
      minor: null,
      infant: null,
      passenger: { givenNames: 'Rosa María', docNumberMasked: `****${rosa.docNumber.slice(-4)}` },
    });
    // La edad a la fecha del viaje (1990-04-12 → 36 años en 2026, salvo antes de abril).
    expect(created.items[0].passenger.age).toBe(
      Number(day(5).slice(0, 4)) - 1990 - (day(5).slice(5) < '04-12' ? 1 : 0),
    );
    expect(created.items[1]).toMatchObject({
      resourceCode: '1B',
      passenger: { age: 12 },
      minor: { companionRelationship: 'MOTHER', companionName: 'Rosa María Pérez Ríos', authorization: null },
    });
    expect(await freeOf(trip, '1A')).toEqual([false, false, true]);
    expect(await usedOf(trip, 'UNIDAD:PERSONS')).toEqual([2, 2, 0]);
    // Ver y listar.
    expect((await as(a, 'get', `/api/v1/bookings/${created.id}`)).body).toEqual(created);
    const listed = await as(a, 'get', `/api/v1/bookings?tripId=${trip.id}`);
    expect(listed.body.bookings.map((x: { id: string }) => x.id)).toContain(created.id);
    // F8-Q4: el mismo documento es el mismo cliente (sus datos no cambian con la venta).
    const again = await bookOk(
      bookingBody(trip, [passenger({ resourceCode: '2A' }, { person: { ...rosa, givenNames: 'Rosa' } })], {
        fromSeq: 2,
        toSeq: 3,
      }),
    );
    expect(again.items[0].passenger.customerId).toBe(created.items[0].passenger.customerId);
    expect(again.items[0].passenger.givenNames).toBe('Rosa');
    const customer = await as(a, 'get', `/api/v1/customers/${created.items[0].passenger.customerId}`);
    expect(customer.body.givenNames).toBe('Rosa María');
    // Por la agencia (F8-Q2) y en línea.
    const byAgency = await bookOk(
      bookingBody(trip, [passenger({ resourceCode: '3A' })], { channelId: channels.agency }),
    );
    expect(byAgency.channel.kind).toBe('EXTERNAL_AGENCY');
    const online = await bookOk(
      bookingBody(trip, [passenger({ resourceCode: '3B' })], { channelId: channels.online }),
    );
    expect(online.channel.kind).toBe('ONLINE');
  });

  it('idempotencia: el reintento devuelve la misma reserva; otra petición con la clave, 422; sin clave, 400', async () => {
    const key = newKey();
    const body = bookingBody(trip, [passenger({ resourceCode: '4A' })]);
    const first = await book(body, key);
    expect(first.status).toBe(201);
    const retry = await book(body, key);
    expect([retry.status, retry.headers['idempotent-replayed']]).toEqual([200, 'true']);
    expect(retry.body).toEqual(first.body);
    expectError(
      await book(bookingBody(trip, [passenger({ resourceCode: '4B' })]), key),
      422,
      'IDEMPOTENCY_KEY_REUSED',
    );
    expectError(await book(body, null), 400, 'VALIDATION_FAILED', 'Falta la cabecera Idempotency-Key');
    expectError(await book(body, 'corta'), 400, 'VALIDATION_FAILED');
    // La misma clave en otra empresa es otra clave.
    const tripB = await as(b, 'get', `/api/v1/bookings?tripId=${trip.id}`);
    expect(tripB.status).toBe(404);
    // Un fallo no deja la clave: tras liberar el lugar, la misma clave reserva.
    const failKey = newKey();
    const failing = bookingBody(trip, [passenger({ resourceCode: '4A' })]);
    expectError(await book(failing, failKey), 409, 'RESOURCE_UNAVAILABLE');
    await as(a, 'post', `/api/v1/bookings/${first.body.id}/cancel`, { reason: 'Prueba de idempotencia' });
    expect((await book(failing, failKey)).status).toBe(201);
    expect((await book(failing, failKey)).status).toBe(200);
  });

  it('suite §6 con ventas: 30 reservas del mismo asiento a la vez (1 gana), 25 en la zona libre de 10 y la misma clave a la vez', async () => {
    const t = await openTrip();
    const seat = await Promise.all(
      Array.from({ length: 30 }, () => book(bookingBody(t, [passenger({ resourceCode: '5A' })]))),
    );
    expect(seat.filter((r) => r.status === 201)).toHaveLength(1);
    expect(seat.filter((r) => r.status === 409 && r.body.error.code === 'RESOURCE_UNAVAILABLE')).toHaveLength(
      29,
    );
    expect(seat.find((r) => r.status === 409)?.body.error.message).toBe(
      'Ocupado entre Pucallpa y Yurimaguas: 5A',
    );

    const zone = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        book(bookingBody(t, [passenger({ zoneCode: 'LIBRE' })], { fromSeq: i % 2, toSeq: 2 + (i % 2) })),
      ),
    );
    expect(zone.filter((r) => r.status === 201).length).toBeLessThanOrEqual(10);
    expect(zone.every((r) => r.status === 201 || r.body.error.code === 'CAPACITY_EXCEEDED')).toBe(true);
    const libre = await usedOf(t, 'LIBRE:PERSONS');
    expect(Math.max(...libre)).toBeLessThanOrEqual(10);
    expect(libre[1]).toBe(10);
    expect(zone.find((r) => r.status === 201)?.body.items[0]).toMatchObject({
      zoneCode: 'LIBRE',
      resourceCode: null,
      priceClassCode: 'GENERAL',
    });

    const key = newKey();
    const same = await Promise.all(
      Array.from({ length: 6 }, () => book(bookingBody(t, [passenger({ resourceCode: '6A' })]), key)),
    );
    // El mismo cuerpo: todos con la misma reserva (una creada y el resto repetidas).
    const sameBody = bookingBody(t, [passenger({ resourceCode: '6B' })]);
    const k2 = newKey();
    const twins = await Promise.all(Array.from({ length: 6 }, () => book(sameBody, k2)));
    expect(twins.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 201]);
    expect(new Set(twins.map((r) => r.body.id)).size).toBe(1);
    // Con cuerpos distintos (otro pasajero cada vez): una creada; las otras, 422.
    expect(same.filter((r) => r.status === 201)).toHaveLength(1);
    expect(same.filter((r) => r.status === 422)).toHaveLength(5);
  });

  it('lugares: camarote completo, zona libre, aforo con el infante, lugar inexistente, sin tarifa y paradas sin subida', async () => {
    const t = await openTrip();
    const suite = await bookOk(bookingBody(t, [passenger({ resourceCode: 'C1' })]));
    expect(suite.items[0]).toMatchObject({
      resourceCode: 'C1',
      priceClassCode: 'CAMAROTE',
      amount: '500.00',
    });
    const beds = (await availability(t)).resources.filter((r: { code: string }) => r.code.startsWith('C1-'));
    expect(beds.map((r: { free: boolean[] }) => r.free)).toEqual(Array(4).fill([false, false, true]));
    expectError(
      await book(bookingBody(t, [passenger({ resourceCode: 'C1-B2' })], { fromSeq: 1, toSeq: 3 })),
      409,
      'RESOURCE_UNAVAILABLE',
      'Ocupado entre Contamana y Yurimaguas: C1-B2',
    );
    expectError(
      await book(bookingBody(t, [passenger({ resourceCode: 'ZZ9' })])),
      400,
      'VALIDATION_FAILED',
      'El viaje no tiene ZZ9',
    );
    expectError(
      await book(bookingBody(t, [passenger({ zoneCode: 'CUBIERTA' })])),
      400,
      'VALIDATION_FAILED',
      'El viaje no tiene la zona CUBIERTA para pasajeros',
    );
    expectError(
      await book(bookingBody(t, [passenger({ resourceCode: '1A' })], { fromSeq: 3, toSeq: 3 })),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await book(bookingBody(t, [passenger({ resourceCode: '1A' })], { fromSeq: 1, toSeq: 4 })),
      400,
      'VALIDATION_FAILED',
      'Ese tramo no es del viaje',
    );
    // Sin tarifa de la clase en el par: 409 con el par y la fecha. (La de CAMA de Contamana a Iquitos termina mañana.)
    const cama = (await as(a, 'get', `/api/v1/routes/${routeId}/fares`)).body.fares.find(
      (f: { priceClassCode: string; originLocationId: string; destinationLocationId: string }) =>
        f.priceClassCode === 'CAMA' &&
        f.originLocationId === loc.contamana &&
        f.destinationLocationId === loc.iquitos,
    );
    expect((await as(a, 'post', `/api/v1/fares/${cama.id}/end`, { validTo: day(1) })).status).toBe(200);
    expectError(
      await book(bookingBody(t, [passenger({ resourceCode: 'C3-B1' })], { fromSeq: 1, toSeq: 3 })),
      409,
      'CONFLICT',
      `No hay tarifa CAMA de Contamana a Iquitos el ${day(4 * tripCount + 1)
        .split('-')
        .reverse()
        .join('/')}`,
    );
    // Aforo: el infante en brazos cuenta (2 personas por ese pasajero) y se cobra el monto de la empresa.
    expect(
      (
        await as(a, 'put', '/api/v1/booking-settings', {
          holdMinutes: 15,
          requiredPassengerFields: [],
          infantFareAmount: '10',
          counterGraceMinutes: 0,
        })
      ).status,
    ).toBe(200);
    const withInfant = await bookOk(
      bookingBody(t, [
        passenger(
          { zoneCode: 'LIBRE' },
          {
            infant: {
              person: adult({
                givenNames: 'Mateo',
                docType: 'BIRTH_CERT',
                docNumber: `PN${docSeq}`,
                birthDate: day(-400),
                sex: 'MALE',
              }),
              age: null,
              relationship: 'MOTHER',
            },
          },
        ),
      ]),
    );
    expect(withInfant.items[0]).toMatchObject({
      fareAmount: '80.00',
      infantAmount: '10.00',
      amount: '90.00',
      infant: { givenNames: 'Mateo', age: 1, relationship: 'MOTHER', docType: 'BIRTH_CERT' },
    });
    expect(withInfant.total).toBe('90.00');
    expect(await usedOf(t, 'UNIDAD:PERSONS')).toEqual([3, 3, 0]);
    expect(await usedOf(t, 'LIBRE:PERSONS')).toEqual([1, 1, 0]);
    // Aforo lleno (40): aunque el asiento esté libre, no se reserva nada.
    await cls.run(async () => {
      cls.set('tenantId', a.id);
      await engine.allocate({
        tripId: t.id,
        fromSeq: 0,
        toSeq: 3,
        holderType: 'BLOCK',
        holderId: crypto.randomUUID(),
        pools: [{ poolId: t.pools['UNIDAD:PERSONS'] as string, quantity: 37 }],
      });
    });
    expectError(
      await book(bookingBody(t, [passenger({ resourceCode: '6F' })])),
      409,
      'CAPACITY_EXCEEDED',
      'El aforo de la unidad sin capacidad entre Pucallpa y Contamana',
    );
    expect(await freeOf(t, '6F')).toEqual([true, true, true]);
    await as(a, 'put', '/api/v1/booking-settings', {
      holdMinutes: 15,
      requiredPassengerFields: [],
      infantFareAmount: '0',
      counterGraceMinutes: 0,
    });
  });

  it('precio copiado: una tarifa nueva vale para las reservas nuevas, no para las ya hechas', async () => {
    const t = await openTrip();
    const old = await bookOk(bookingBody(t, [passenger({ resourceCode: '1C' })]));
    const fares = await as(a, 'post', `/api/v1/routes/${routeId}/fares`, {
      service: 'PASSENGER',
      validFrom: day(1),
      validTo: null,
      items: [
        {
          originLocationId: loc.pucallpa,
          destinationLocationId: loc.yurimaguas,
          priceClassCode: 'GENERAL',
          amount: '95.50',
        },
      ],
    });
    expect(fares.status).toBe(201);
    const fresh = await bookOk(bookingBody(t, [passenger({ resourceCode: '1D' })]));
    expect(fresh.items[0].fareAmount).toBe('95.50');
    expect((await as(a, 'get', `/api/v1/bookings/${old.id}`)).body.items[0].fareAmount).toBe('80.00');
  });

  it('datos del pasajero: edad, menores con autorización, infantes, datos exigidos por la empresa y gestante', async () => {
    const t = await openTrip();
    const seat = (code: string, over: object) => bookingBody(t, [passenger({ resourceCode: code }, over)]);
    expectError(await book(seat('2A', { person: adult({ birthDate: null }) })), 400, 'VALIDATION_FAILED');
    expectError(
      await book(seat('2A', { person: adult({ birthDate: day(-3650) }) })),
      400,
      'VALIDATION_FAILED',
      'Rosa María Pérez Ríos es menor de edad: indica con quién viaja',
    );
    expectError(
      await book(seat('2A', { person: adult({ birthDate: '1990-01-01' }), age: 20 })),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await book(
        seat('2A', {
          person: adult({ birthDate: null }),
          age: 30,
          minor: { companionRelationship: 'MOTHER', companionName: 'X', authorization: null },
        }),
      ),
      400,
      'VALIDATION_FAILED',
      'Rosa María Pérez Ríos es mayor de edad',
    );
    // Sin su padre ni su madre: la autorización de viaje (la exige el contrato).
    expectError(
      await book(
        seat('2A', {
          person: adult({ birthDate: null }),
          age: 15,
          minor: { companionRelationship: 'RELATIVE', companionName: 'Tía Carmen', authorization: null },
        }),
      ),
      400,
      'VALIDATION_FAILED',
    );
    const alone = await bookOk(
      seat('2A', {
        person: adult({ birthDate: null }),
        age: 16,
        minor: {
          companionRelationship: 'NONE',
          companionName: null,
          authorization: {
            kind: 'NOTARIAL',
            number: '1234-2026',
            issuer: 'Notaría Pérez de Pucallpa',
            date: day(-5),
          },
        },
      }),
    );
    expect(alone.items[0].minor).toEqual({
      companionRelationship: 'NONE',
      companionName: null,
      authorization: {
        kind: 'NOTARIAL',
        number: '1234-2026',
        issuer: 'Notaría Pérez de Pucallpa',
        date: day(-5),
      },
    });
    // Infante: con un adulto y menor de 5 años.
    const infant = (age: number) => ({
      person: adult({ givenNames: 'Mateo', birthDate: null, sex: 'MALE' }),
      age,
      relationship: 'FATHER',
    });
    expectError(
      await book(
        seat('2B', {
          person: adult({ birthDate: null }),
          age: 16,
          minor: { companionRelationship: 'MOTHER', companionName: 'Mamá', authorization: null },
          infant: infant(1),
        }),
      ),
      400,
      'VALIDATION_FAILED',
      'Un infante en brazos viaja con un adulto, no con Rosa María Pérez Ríos',
    );
    expectError(await book(seat('2B', { infant: infant(5) })), 400, 'VALIDATION_FAILED');
    expectError(
      await book(
        seat('2B', {
          infant: {
            person: adult({ givenNames: 'Mateo', birthDate: day(-6 * 366), sex: 'MALE' }),
            age: null,
            relationship: 'FATHER',
          },
        }),
      ),
      400,
      'VALIDATION_FAILED',
      'Mateo Pérez Ríos tiene 6 años: desde los 5 viaja en su propio lugar',
    );
    // La misma persona dos veces en la reserva.
    const twin = adult();
    expectError(
      await book(
        bookingBody(t, [
          passenger({ resourceCode: '2C' }, { person: twin }),
          passenger({ resourceCode: '2D' }, { person: twin }),
        ]),
      ),
      400,
      'VALIDATION_FAILED',
    );
    // Datos que la empresa vuelve obligatorios (F8-Q3).
    expect(
      (
        await as(a, 'put', '/api/v1/booking-settings', {
          holdMinutes: 10,
          requiredPassengerFields: ['phone'],
          infantFareAmount: '0',
          counterGraceMinutes: 0,
        })
      ).body,
    ).toEqual({
      holdMinutes: 10,
      requiredPassengerFields: ['phone'],
      infantFareAmount: '0.00',
      counterGraceMinutes: 0,
      passengerWeightKg: null,
    });
    expectError(
      await book(seat('2C', {})),
      400,
      'VALIDATION_FAILED',
      'Falta el teléfono de Rosa María Pérez Ríos',
    );
    const withPhone = await bookOk(seat('2C', { person: adult({ phone: '987 111 222' }) }));
    expect(new Date(withPhone.holdExpiresAt).getTime() - Date.now()).toBeLessThan(10.1 * 60_000);
    await as(a, 'put', '/api/v1/booking-settings', {
      holdMinutes: 15,
      requiredPassengerFields: [],
      infantFareAmount: '0',
      counterGraceMinutes: 0,
    });

    // Gestante (F8-Q12): solo una pasajera, con el consentimiento escrito de la versión vigente; queda cifrado.
    const purposes = (await as(a, 'get', '/api/v1/data-processing-purposes')).body.purposes as {
      code: string;
      consentTextVersion: string | null;
    }[];
    const version = purposes.find((p) => p.code === 'TRAVEL_HEALTH_CARE')?.consentTextVersion as string;
    const pregnancy = { medicalCertificate: true, consentTextVersion: version, writtenAcceptance: true };
    expectError(
      await book(seat('2D', { person: adult({ sex: 'MALE' }), pregnancy })),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await book(seat('2D', { pregnancy: { ...pregnancy, consentTextVersion: '0' } })),
      400,
      'VALIDATION_FAILED',
      'El texto aceptado no es la versión vigente: vuelve a mostrarlo',
    );
    const ana = adult({ givenNames: 'Ana' });
    const pregnant = await bookOk(seat('2D', { person: ana, pregnancy }));
    expect(JSON.stringify(pregnant)).not.toMatch(/pregnan|gestante|certific/i);
    const consents = (
      await as(a, 'get', `/api/v1/customers/${pregnant.items[0].passenger.customerId}/consents`)
    ).body.consents;
    expect(consents).toEqual([
      expect.objectContaining({ purposeCode: 'TRAVEL_HEALTH_CARE', revokedAt: null }),
    ]);
    const stored = await inTenant(
      a,
      async (c) =>
        (
          await c.query<{ care: Buffer; consent: string }>(
            `SELECT care_ciphertext AS care, care_consent_id::text AS consent FROM booking_items WHERE id = $1`,
            [pregnant.items[0].id],
          )
        ).rows[0],
    );
    expect(stored?.consent).toBe(consents[0].id);
    expect(stored?.care.toString('latin1')).not.toMatch(/pregnant|true/);
    // Otra reserva de la misma pasajera reutiliza su consentimiento vigente.
    await bookOk(seat('3D', { person: ana, pregnancy }));
    expect(
      (await as(a, 'get', `/api/v1/customers/${pregnant.items[0].passenger.customerId}/consents`)).body
        .consents,
    ).toHaveLength(1);
  });

  it('vencimiento: la venta vence las retenciones del viaje y revende; el job vence las demás; anular libera', async () => {
    const t = await openTrip();
    const held = await bookOk(
      bookingBody(t, [passenger({ resourceCode: '4C' }), passenger({ zoneCode: 'LIBRE' })]),
    );
    // Aún vigente: el lugar está ocupado.
    expectError(await book(bookingBody(t, [passenger({ resourceCode: '4C' })])), 409, 'RESOURCE_UNAVAILABLE');
    shiftMs = 16 * 60_000;
    expect((await as(a, 'get', `/api/v1/bookings/${held.id}`)).body).toMatchObject({
      status: 'EXPIRED',
      items: [{ status: 'EXPIRED' }, { status: 'EXPIRED' }],
    });
    const resold = await bookOk(bookingBody(t, [passenger({ resourceCode: '4C' })]));
    const row = await inTenant(
      a,
      async (c) =>
        (
          await c.query<{ status: string; expired: boolean }>(
            `SELECT status::text, expired_at IS NOT NULL AS expired FROM bookings WHERE id = $1`,
            [held.id],
          )
        ).rows[0],
    );
    expect(row).toEqual({ status: 'EXPIRED', expired: true });
    expect(await usedOf(t, 'LIBRE:PERSONS')).toEqual([0, 0, 0]);
    expect(await usedOf(t, 'UNIDAD:PERSONS')).toEqual([1, 1, 0]);

    // El job: otra retención que vence sin que nadie venda.
    const other = await bookOk(bookingBody(t, [passenger({ resourceCode: '5C' })], { fromSeq: 2, toSeq: 3 }));
    shiftMs += 16 * 60_000;
    const summary = await app.get(BookingExpiryRunner).runDue();
    expect(summary.expired).toBeGreaterThanOrEqual(2);
    expect(summary.failed).toBe(0);
    expect(await freeOf(t, '5C')).toEqual([true, true, true]);
    expect((await app.get(BookingExpiryRunner).runDue()).expired).toBe(0);
    // Anular una vencida: 409.
    expectError(
      await as(a, 'post', `/api/v1/bookings/${other.id}/cancel`, { reason: 'Ya no viaja' }),
      409,
      'CONFLICT',
      'La retención ya venció: sus lugares quedaron libres',
    );
    expect(resold.status).toBe('HOLD');

    // Anular una vigente: libera sus lugares, guarda el motivo y el autor; no se anula dos veces.
    shiftMs = 0;
    const live = await bookOk(bookingBody(t, [passenger({ resourceCode: '6C' })]));
    const cancelled = await as(a, 'post', `/api/v1/bookings/${live.id}/cancel`, {
      reason: 'El pasajero desistió',
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'El pasajero desistió',
      items: [{ status: 'CANCELLED' }],
    });
    expect(await freeOf(t, '6C')).toEqual([true, true, true]);
    expectError(
      await as(a, 'post', `/api/v1/bookings/${live.id}/cancel`, { reason: 'Otra vez' }),
      409,
      'CONFLICT',
      'La reserva ya está anulada',
    );
    expectError(
      await as(a, 'post', `/api/v1/bookings/${live.id}/cancel`, { reason: 'x' }),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('reglas de la base: transiciones, campos fijos, consentimiento de la gestante, infante con un adulto, CHECK y privilegios', async () => {
    const t = await openTrip();
    const minorRes = await bookOk(
      bookingBody(t, [
        passenger(
          { resourceCode: '3E' },
          {
            person: adult({ birthDate: null }),
            age: 10,
            minor: { companionRelationship: 'FATHER', companionName: 'Papá', authorization: null },
          },
        ),
        passenger({ resourceCode: '3F' }),
      ]),
    );
    const [minorItem, adultItem] = minorRes.items as { id: string }[];
    const run = (sql: string, params: unknown[] = []) => inTenant(a, (c) => pgError(c.query(sql, params)));
    // Transiciones y campos que no cambian.
    expect(await run(`UPDATE bookings SET status = 'HOLD' WHERE id = $1`, [minorRes.id])).toBe('23514');
    expect(
      await run(
        `UPDATE bookings SET total_amount = 1, status = 'EXPIRED', expired_at = now() WHERE id = $1`,
        [minorRes.id],
      ),
    ).toBe('42501');
    expect(await run(`UPDATE bookings SET status = 'EXPIRED' WHERE id = $1`, [minorRes.id])).toBe('23514');
    expect(
      await run(`UPDATE bookings SET status = 'EXPIRED', expired_at = now() WHERE id = $1`, [minorRes.id]),
    ).toBe('ok');
    expect(await run(`DELETE FROM bookings WHERE id = $1`, [minorRes.id])).toBe('42501');
    expect(await run(`UPDATE booking_items SET age = 30 WHERE id = $1`, [minorItem?.id])).toBe('42501');
    expect(await run(`UPDATE booking_items SET status = 'HELD' WHERE id = $1`, [minorItem?.id])).toBe(
      '23514',
    );
    expect(await run(`UPDATE idempotency_keys SET resource_id = gen_random_uuid()`)).toBe('42501');
    // Con el dueño (sin privilegios de por medio), el trigger sigue: no se borra ni cambia lo fijo.
    const asOwner = async (sql: string, params: unknown[]) => {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
        return await pgError(client.query(sql, params));
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    };
    expect(await asOwner(`DELETE FROM booking_items WHERE id = $1`, [adultItem?.id])).toBe('42501');
    expect(await asOwner(`DELETE FROM bookings WHERE id = $1`, [minorRes.id])).toBe('42501');
    expect(
      await asOwner(
        `UPDATE bookings SET code = 'ZZZZZZZZ', status = 'EXPIRED', expired_at = now() WHERE id = $1`,
        [minorRes.id],
      ),
    ).toBe('23514');
    // CHECK del menor: un menor sin acompañante; uno sin padre ni madre sin autorización.
    const copy = (age: string, relationship: string, name: string) =>
      run(
        `INSERT INTO booking_items (id, tenant_id, booking_id, trip_id, origin_seq, destination_seq, customer_id,
           given_names, last_names, doc_type, doc_number_ciphertext, key_version, nationality, sex, age, resource_code,
           price_class_code, fare_id, fare_amount, amount, companion_relationship, companion_name)
         SELECT gen_random_uuid(), tenant_id, booking_id, trip_id, origin_seq, destination_seq, customer_id,
           given_names, last_names, doc_type, doc_number_ciphertext, key_version, nationality, sex, ${age}, resource_code,
           price_class_code, fare_id, fare_amount, amount, ${relationship}, ${name}
         FROM booking_items WHERE id = $1`,
        [minorItem?.id],
      );
    expect(await copy('age', 'NULL', 'NULL')).toBe('23514');
    expect(await copy('age', `'RELATIVE'`, `'Tía'`)).toBe('23514');
    expect(await copy('30', `'FATHER'`, `'Papá'`)).toBe('23514');
    expect(await copy('age', `'FATHER'`, `'Papá'`)).toBe('ok');
    // Gestante sin consentimiento vigente: el trigger lo rechaza.
    expect(
      await run(
        `INSERT INTO booking_items (id, tenant_id, booking_id, trip_id, origin_seq, destination_seq, customer_id,
           given_names, last_names, doc_type, doc_number_ciphertext, key_version, nationality, sex, age, resource_code,
           price_class_code, fare_id, fare_amount, amount, care_ciphertext, care_consent_id)
         SELECT gen_random_uuid(), tenant_id, booking_id, trip_id, origin_seq, destination_seq, customer_id,
           given_names, last_names, doc_type, doc_number_ciphertext, key_version, nationality, 'FEMALE', age, resource_code,
           price_class_code, fare_id, fare_amount, amount, doc_number_ciphertext, gen_random_uuid()
         FROM booking_items WHERE id = $1`,
        [adultItem?.id],
      ),
    ).toMatch(/23503|23514/);
    // Infante con un menor: el trigger lo rechaza.
    expect(
      await run(
        `INSERT INTO booking_item_infants (id, tenant_id, booking_item_id, customer_id, given_names, last_names, doc_type,
           doc_number_ciphertext, key_version, nationality, sex, age, relationship)
         SELECT gen_random_uuid(), tenant_id, id, customer_id, 'Bebé', last_names, doc_type, doc_number_ciphertext,
           key_version, nationality, sex, 1, 'FATHER' FROM booking_items WHERE id = $1`,
        [minorItem?.id],
      ),
    ).toBe('23514');
    // Ajustes: la retención de 5 a 60 minutos, el margen del mostrador y solo los campos conocidos.
    expect(await run(`UPDATE tenant_settings SET counter_grace_minutes = 721`)).toBe('23514');
    expect(await run(`UPDATE tenant_settings SET counter_grace_minutes = -1`)).toBe('23514');
    expect(await run(`UPDATE tenant_settings SET booking_hold_minutes = 4`)).toBe('23514');
    expect(await run(`UPDATE tenant_settings SET passenger_required_fields = ARRAY['sex']`)).toBe('23514');
    expectError(
      await as(a, 'put', '/api/v1/booking-settings', {
        holdMinutes: 61,
        requiredPassengerFields: [],
        infantFareAmount: '0',
        counterGraceMinutes: 0,
      }),
      400,
      'VALIDATION_FAILED',
    );
    // Nada en claro: el documento del pasajero solo cifrado, ligado a su fila (AAD).
    const docs = await inTenant(
      a,
      async (c) =>
        (
          await c.query<{ doc: Buffer }>(
            `SELECT doc_number_ciphertext AS doc FROM booking_items WHERE booking_id = $1`,
            [minorRes.id],
          )
        ).rows,
    );
    for (const d of docs) expect(d.doc.toString('latin1')).not.toMatch(/\d{8}/);
    // El panel de YEBO no ve reservas.
    const { rows } = await owner.query<{ t: string; can: boolean }>(
      `SELECT t, has_table_privilege('yebo_backoffice', t, 'SELECT') AS can
         FROM unnest(ARRAY['bookings', 'booking_items', 'booking_item_infants', 'idempotency_keys']) t`,
    );
    expect(rows.filter((r) => r.can)).toEqual([]);
  });

  it('aislamiento: otra empresa no ve ni reserva en el viaje; RLS sin filas ajenas', async () => {
    const t = await openTrip();
    const mine = await bookOk(bookingBody(t, [passenger({ resourceCode: '1E' })]));
    expectError(await as(b, 'get', `/api/v1/bookings/${mine.id}`), 404, 'NOT_FOUND');
    expectError(
      await as(b, 'post', `/api/v1/bookings/${mine.id}/cancel`, { reason: 'Ajena' }),
      404,
      'NOT_FOUND',
    );
    expectError(
      await book(
        bookingBody(t, [passenger({ resourceCode: '1F' })], { channelId: channels.bOnline }),
        newKey(),
        b,
      ),
      404,
      'NOT_FOUND',
    );
    expectError(
      await book(bookingBody(t, [passenger({ resourceCode: '1F' })]), newKey(), b),
      400,
      'VALIDATION_FAILED',
      'Ese canal de venta no es de la empresa',
    );
    const seen = await inTenant(
      b,
      async (c) => (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM bookings`)).rows[0]?.n,
    );
    expect(seen).toBe(0);
  });

  it('permisos y estados: sin bookings.manage → 403; sin sesión → 401; suspendida no reserva, pero ve y anula', async () => {
    const t = await openTrip();
    const userId = (
      await seed.query<{ id: string }>(
        `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
         VALUES (gen_random_uuid(), 'cajera@res-a.pe', 'x', 'Cajera', 'ACTIVE', now()) RETURNING id`,
      )
    ).rows[0]?.id as string;
    await seed.query(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now())`,
      [a.id, userId],
    );
    expectError(
      await book(bookingBody(t, [passenger({ resourceCode: '2E' })]), newKey(), a, userId),
      403,
      'FORBIDDEN',
    );
    expectError(await as(a, 'get', `/api/v1/bookings?tripId=${t.id}`, undefined, userId), 403, 'FORBIDDEN');
    expectError(await as(a, 'get', '/api/v1/booking-settings', undefined, userId), 403, 'FORBIDDEN');
    expect((await http().get(`/api/v1/bookings?tripId=${t.id}`).set('Host', a.host)).status).toBe(401);

    const held = await bookOk(bookingBody(t, [passenger({ resourceCode: '2E' })]));
    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 8.2' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expectError(await book(bookingBody(t, [passenger({ resourceCode: '2F' })])), 403, 'TENANT_RESTRICTED');
      expectError(
        await as(a, 'put', '/api/v1/booking-settings', {
          holdMinutes: 20,
          requiredPassengerFields: [],
          infantFareAmount: '0',
          counterGraceMinutes: 0,
        }),
        403,
        'TENANT_RESTRICTED',
      );
      expect((await as(a, 'get', `/api/v1/bookings/${held.id}`)).status).toBe(200);
      expect(
        (await as(a, 'post', `/api/v1/bookings/${held.id}/cancel`, { reason: 'Empresa suspendida' })).status,
      ).toBe(200);
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
  });
});
