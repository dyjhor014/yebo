/**
 * Fase 8.5 · Embarque y manifiesto (F8-Q8, F8-Q9 y F8-Q12; F7-Q4; P10). PostgreSQL y Redis reales, con `yebo_app` y RLS:
 * - embarcar por QR o por documento, con equipaje; denegar y deshacer; un embarque por boleto aunque se lea a la vez;
 * - horas reales por parada: la salida cierra la venta y el embarque y marca los no presentados; estados del viaje;
 * - lista de atención y manifiesto versionado, cifrado y con registro de accesos;
 * - reglas de la base, aislamiento, permisos y estados del tenant.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import request from 'supertest';
import { boatTemplate, cabin, type LayoutDocument } from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { FieldEncryption } from '../../src/common/crypto/field-encryption';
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

describe('Fase 8.5 · embarque y manifiesto', () => {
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
      await seedPlatformSession(seed, { email: 'embarque@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'embarque', name: 'Embarque' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PASSENGERS', 'AGENCIES'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('emb-a', v.body.id);
    b = await company('emb-b', v.body.id);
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
  // Confirmación (8.3) y embarque (8.5)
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
  const confirmOk = async (bookingId: string, payments: Pay[], discounts: object[] = []) => {
    const res = await confirm(bookingId, payments, discounts);
    expect([res.status, res.body.error?.message]).toEqual([200, undefined]);
    return res.body;
  };
  /** Una reserva retenida de uno o más asientos, en el tramo 0 → 2. */
  const holdSeats = async (t: OpenTrip, codes: string[], over: object = {}) =>
    bookOk(
      bookingBody(
        t,
        codes.map((c) => passenger(c === 'LIBRE' ? { zoneCode: 'LIBRE' } : { resourceCode: c })),
        over,
      ),
    );
  const count = async (c: Company, sql: string, params: unknown[] = []) =>
    inTenant(c, async (client) => (await client.query<{ n: number }>(sql, params)).rows[0]?.n);
  const pay = async (bookingId: string, total: string) => confirmOk(bookingId, [cash(total)]);
  /** Una reserva ya pagada. */
  const sold = async (t: OpenTrip, codes: string[], over: object = {}) => {
    const held = await holdSeats(t, codes, over);
    return pay(held.id, held.total);
  };
  const cancelTicket = (id: string, reason = 'No puede viajar', c: Company = a, userId?: string) =>
    as(c, 'post', `/api/v1/tickets/${id}/cancel`, { reason }, userId);
  const cancelBooking = (id: string, reason = 'No puede viajar', c: Company = a, userId?: string) =>
    as(c, 'post', `/api/v1/bookings/${id}/cancel`, { reason }, userId);
  type Place2 = { resourceCode: string } | { zoneCode: string };
  const exchange = (
    bookingId: string,
    t: OpenTrip,
    moves: [string, Place2][],
    over: object = {},
    key: string | null = newKey(),
    c: Company = a,
    userId?: string,
  ) =>
    as(
      c,
      'post',
      `/api/v1/bookings/${bookingId}/exchange`,
      {
        tripId: t.id,
        fromSeq: 0,
        toSeq: 2,
        passengers: moves.map(([itemId, place]) => ({ itemId, place })),
        reason: 'Cambio de fecha',
        ...over,
      },
      userId,
      key === null ? {} : { 'Idempotency-Key': key },
    );
  const seat = (resourceCode: string): Place2 => ({ resourceCode });
  const LIBRE: Place2 = { zoneCode: 'LIBRE' };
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
  const LUG = { pieces: 0, weightKg: null as string | null };
  const board = (
    t: OpenTrip,
    ticket: { qr: string } | { ticketId: string },
    stopSeq = 0,
    luggage = LUG,
    c: Company = a,
    userId?: string,
  ) => as(c, 'post', `/api/v1/trips/${t.id}/boarding`, { stopSeq, ticket, luggage }, userId);
  const deny = (t: OpenTrip, ticketId: string, reason = 'Sin documento', stopSeq = 0) =>
    as(a, 'post', `/api/v1/trips/${t.id}/boarding/deny`, { stopSeq, ticketId, reason });
  const undo = (t: OpenTrip, ticketId: string, reason = 'Error de lectura') =>
    as(a, 'post', `/api/v1/trips/${t.id}/boarding/undo`, { ticketId, reason });
  const depart = (t: OpenTrip, seq: number) => as(a, 'post', `/api/v1/trips/${t.id}/stops/${seq}/depart`);
  const arrive = (t: OpenTrip, seq: number) => as(a, 'post', `/api/v1/trips/${t.id}/stops/${seq}/arrive`);
  const boarding = async (t: OpenTrip, query = '') =>
    (await as(a, 'get', `/api/v1/trips/${t.id}/boarding${query}`)).body;
  const issue = (t: OpenTrip, over: object = {}, c: Company = a, userId?: string) =>
    as(c, 'post', `/api/v1/trips/${t.id}/manifests`, { stopSeq: null, crew: [], ...over }, userId);
  const tripStatus = async (t: OpenTrip) => (await as(a, 'get', `/api/v1/trips/${t.id}`)).body.status;
  /** El reloj, a `minutes` de la salida programada del viaje (negativo, antes). */
  const atDeparture = async (t: OpenTrip, minutes: number) => {
    shiftMs = (await departureMs(t)) + minutes * 60_000 - Date.now();
  };
  const ticketOf = async (id: string) => (await as(a, 'get', `/api/v1/tickets/${id}`)).body;

  it('embarcar con QR y por la lista, con equipaje; doble lectura simultánea: uno; otro viaje, otra parada, antes de tiempo, anulado o falso: no', async () => {
    const t = await openTrip();
    const other = await openTrip();
    const done = await sold(t, ['1A', '1B', '1C']);
    const [one, two, three] = done.items;
    const elsewhere = (await sold(other, ['1A'])).items[0].ticket;
    expectError(
      await board(t, { qr: one.ticket.qr }),
      409,
      'CONFLICT',
      'El embarque en Pucallpa se registra desde 24 horas antes de la salida programada',
    );
    await atDeparture(t, -60);
    const res = await board(t, { qr: one.ticket.qr }, 0, { pieces: 2, weightKg: '18.5' });
    expect([res.status, res.body.error?.message]).toEqual([200, undefined]);
    expect(res.body).toMatchObject({
      ticketId: one.ticket.id,
      ticketStatus: 'BOARDED',
      bookingCode: done.code,
      docNumberMasked: one.passenger.docNumberMasked,
      origin: 'Pucallpa',
      destination: 'Yurimaguas',
      resourceCode: '1A',
      lastEvent: { event: 'BOARDED', method: 'QR', reason: null },
      luggage: { pieces: 2, weightKg: '18.50' },
    });
    expect((await ticketOf(one.ticket.id)).status).toBe('BOARDED');
    expectError(await board(t, { qr: one.ticket.qr }), 409, 'CONFLICT', 'El pasajero ya embarcó');
    const burst = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        board(t, i % 2 ? { qr: two.ticket.qr } : { ticketId: two.ticket.id }),
      ),
    );
    expect(burst.map((r) => r.status).sort()).toEqual([200, ...Array.from({ length: 9 }, () => 409)]);
    expect(
      await count(a, `SELECT count(*)::int AS n FROM boarding_records WHERE ticket_id = $1`, [two.ticket.id]),
    ).toBe(1);
    const otherCode = (await as(a, 'get', `/api/v1/trips/${other.id}`)).body.code;
    const thisCode = (await as(a, 'get', `/api/v1/trips/${t.id}`)).body.code;
    expectError(
      await board(t, { qr: elsewhere.qr }),
      409,
      'CONFLICT',
      `El boleto es del viaje ${otherCode}, no del ${thisCode}`,
    );
    expectError(
      await board(t, { ticketId: three.ticket.id }, 1),
      409,
      'CONFLICT',
      'El pasajero sube en Pucallpa, no en Contamana',
    );
    expectError(await board(t, { qr: 'hola' }), 409, 'CONFLICT', 'No es un QR de boleto válido');
    expectError(await board(t, { qr: `${three.ticket.qr.slice(0, -4)}AAAA` }), 409, 'CONFLICT');
    expectError(await board(t, { ticketId: randomUUID() }), 404, 'NOT_FOUND');
    expectError(
      await board(t, { ticketId: three.ticket.id }, 0, { pieces: 0, weightKg: '3' }),
      400,
      'VALIDATION_FAILED',
    );
    expect((await cancelTicket(three.ticket.id)).status).toBe(200);
    expectError(await board(t, { qr: three.ticket.qr }), 409, 'CONFLICT', 'El boleto está anulado');
    expectError(
      await board(t, { ticketId: three.ticket.id }),
      409,
      'CONFLICT',
      'El boleto ya no está vigente',
    );
    // Embarcado: ni se anula ni se cambia.
    expectError(await cancelTicket(one.ticket.id), 409, 'CONFLICT');
    expectError(await cancelBooking(done.id), 409, 'CONFLICT');
    expectError(await exchange(done.id, other, [[one.id, seat('5A')]]), 409, 'CONFLICT');
    expect(await freeOf(t, '1A')).toEqual([false, false, true]);
  });

  it('buscar por documento (también el del infante), denegar, deshacer y volver a embarcar; el historial queda', async () => {
    const t = await openTrip();
    const adultDoc = adult();
    const baby = adult({ givenNames: 'Bebé', birthDate: null });
    const held = await bookOk(
      bookingBody(t, [
        passenger(seat('1A'), {
          person: adultDoc,
          infant: { person: baby, age: 1, relationship: 'MOTHER' },
        }),
        passenger(seat('1B')),
      ]),
    );
    const done = await pay(held.id, held.total);
    const id = done.items.find((i: { resourceCode: string }) => i.resourceCode === '1A').ticket.id as string;
    const search = async (docNumber: string, trip = t) =>
      (await as(a, 'post', `/api/v1/trips/${trip.id}/boarding/search`, { docType: 'DNI', docNumber })).body
        .passengers as { ticketId: string }[];
    expect((await search(adultDoc.docNumber)).map((p) => p.ticketId)).toEqual([id]);
    expect((await search(baby.docNumber)).map((p) => p.ticketId)).toEqual([id]);
    expect(await search('99999999')).toEqual([]);
    expect(await search(adultDoc.docNumber, await openTrip())).toEqual([]);

    await atDeparture(t, -30);
    const denied = await deny(t, id, 'Sin el documento del infante');
    expect(denied.body).toMatchObject({
      ticketStatus: 'ISSUED',
      lastEvent: { event: 'DENIED', reason: 'Sin el documento del infante' },
    });
    expect((await boarding(t)).stops[0]).toMatchObject({ pending: 1, denied: 1, boarded: 0, noShow: 0 });
    expectError(await undo(t, id), 409, 'CONFLICT', 'El pasajero no ha embarcado');
    expect((await board(t, { ticketId: id }, 0, { pieces: 1, weightKg: null })).body).toMatchObject({
      ticketStatus: 'BOARDED',
      infant: { givenNames: 'Bebé', age: 1 },
      lastEvent: { event: 'BOARDED', method: 'MANUAL' },
      luggage: { pieces: 1, weightKg: null },
    });
    expectError(await deny(t, id), 409, 'CONFLICT', 'El pasajero ya embarcó');
    expect((await undo(t, id)).body).toMatchObject({
      ticketStatus: 'ISSUED',
      luggage: null,
      lastEvent: { event: 'UNBOARDED', reason: 'Error de lectura' },
    });
    expect((await board(t, { ticketId: id })).status).toBe(200);
    const history = await inTenant(a, async (c) =>
      (
        await c.query<{ event: string }>(
          `SELECT event::text FROM boarding_records WHERE ticket_id = $1 ORDER BY seq`,
          [id],
        )
      ).rows.map((r) => r.event),
    );
    expect(history).toEqual(['DENIED', 'BOARDED', 'UNBOARDED', 'BOARDED']);
    expectError(await deny(t, id, 'x'), 400, 'VALIDATION_FAILED');
  });

  it('horas reales: la salida cierra venta y embarque de su parada y marca no presentados; las siguientes venden; al final, ARRIVED', async () => {
    const t = await openTrip();
    const t2 = await openTrip();
    const done = await sold(t, ['1A', '1B', '1C']);
    const [boards, absent, rejected] = done.items;
    const next = await sold(t, ['2A'], { fromSeq: 1, toSeq: 2 });
    expectError(
      await depart(t, 0),
      409,
      'CONFLICT',
      'La salida de Pucallpa se registra desde 24 horas antes de la salida programada',
    );
    await atDeparture(t, -20);
    const held = await holdSeats(t, ['3A']);
    await board(t, { qr: boards.ticket.qr });
    await deny(t, rejected.ticket.id);
    expectError(await depart(t, 1), 409, 'CONFLICT', 'Antes registra la salida de Pucallpa');
    expectError(await arrive(t, 1), 409, 'CONFLICT', 'Antes registra la salida de Pucallpa');
    expectError(await arrive(t, 0), 409, 'CONFLICT');
    expectError(await depart(t, 3), 409, 'CONFLICT', 'Iquitos es el destino: registra su llegada');
    expectError(await depart(t, 9), 400, 'VALIDATION_FAILED');
    const out = await depart(t, 0);
    expect([out.status, out.body.error?.message]).toEqual([200, undefined]);
    expect(out.body.trip.status).toBe('DEPARTED');
    expect(out.body.stops[0]).toMatchObject({ pending: 0, boarded: 1, denied: 1, noShow: 1 });
    expect(out.body.stops[0].actualDepartureAt).not.toBeNull();
    expect((await ticketOf(absent.ticket.id)).status).toBe('NO_SHOW');
    expect((await ticketOf(rejected.ticket.id)).status).toBe('ISSUED');
    expectError(await depart(t, 0), 409, 'CONFLICT', 'La salida de Pucallpa ya está registrada');
    // Cerrado para todos, aunque falte para la hora programada y el mostrador tenga margen.
    expect((await settings(60)).status).toBe(200);
    const CLOSED = 'La venta desde Pucallpa cerró: ya pasó su hora de salida';
    expectError(await book(bookingBody(t, [passenger(seat('4A'))])), 409, 'CONFLICT', CLOSED);
    expectError(await confirm(held.id, [cash('80')]), 409, 'CONFLICT', CLOSED);
    expectError(await cancelTicket(rejected.ticket.id), 409, 'CONFLICT');
    expectError(await cancelTicket(absent.ticket.id), 409, 'CONFLICT');
    expectError(await exchange(done.id, t2, [[rejected.id, seat('1C')]]), 409, 'CONFLICT');
    expect((await settings(0)).status).toBe(200);
    const closed = 'El embarque en Pucallpa cerró: el viaje ya salió';
    expectError(await board(t, { ticketId: absent.ticket.id }), 409, 'CONFLICT', closed);
    expectError(await undo(t, boards.ticket.id), 409, 'CONFLICT', closed);
    // Ya no se cancela ni vuelve a planificado.
    expectError(await as(a, 'post', `/api/v1/trips/${t.id}/cancel`, { reason: 'Prueba' }), 409, 'CONFLICT');
    // La parada siguiente vende, embarca y sale.
    const late = await sold(t, ['5A'], { fromSeq: 1, toSeq: 2 });
    expect((await arrive(t, 1)).status).toBe(200);
    expectError(await arrive(t, 1), 409, 'CONFLICT', 'La llegada a Contamana ya está registrada');
    expect((await board(t, { qr: next.items[0].ticket.qr }, 1)).status).toBe(200);
    expect((await board(t, { qr: late.items[0].ticket.qr }, 1)).status).toBe(200);
    expect((await depart(t, 1)).body.stops[1]).toMatchObject({ boarded: 2, noShow: 0 });
    expectError(await arrive(t, 3), 409, 'CONFLICT', 'Antes registra la salida de Yurimaguas');
    await atDeparture(t, 36 * 60);
    expect((await depart(t, 2)).status).toBe(200);
    const end = await arrive(t, 3);
    expect(end.body.trip.status).toBe('ARRIVED');
    expect(await tripStatus(t)).toBe('ARRIVED');
    expectError(await arrive(t, 3), 409, 'CONFLICT', 'El viaje ya terminó');
    expectError(
      await board(t, { ticketId: next.items[0].ticket.id }, 1),
      409,
      'CONFLICT',
      'El viaje ya terminó',
    );
  });

  it('revertir (P19): solo la última hora, con motivo y permiso; reabre la parada y devuelve a los no presentados', async () => {
    const t = await openTrip();
    const revert = (reason = 'Salida marcada por error', c: Company = a, userId?: string) =>
      as(c, 'post', `/api/v1/trips/${t.id}/stops/revert-last`, { reason }, userId);
    const done = await sold(t, ['1A', '1B', '1C']);
    const [boards, absent, rejected] = done.items;
    await atDeparture(t, -40);
    const NONE = 'El viaje no tiene horas registradas que revertir';
    expectError(await revert(), 409, 'CONFLICT', NONE);
    await board(t, { qr: boards.ticket.qr });
    await deny(t, rejected.ticket.id);
    expect((await depart(t, 0)).status).toBe(200);
    expectError(await revert('x'), 400, 'VALIDATION_FAILED');
    expectError(await revert('Ajena', b), 404, 'NOT_FOUND');
    const back = await revert();
    expect([back.status, back.body.error?.message]).toEqual([200, undefined]);
    expect(back.body.trip.status).toBe('OPEN_FOR_SALE');
    expect(back.body.stops[0]).toMatchObject({
      actualDepartureAt: null,
      pending: 1,
      boarded: 1,
      denied: 1,
      noShow: 0,
    });
    expect(
      back.body.timeEvents.map((e: { event: string; reason: string | null }) => [e.event, e.reason]),
    ).toEqual([
      ['DEPARTED', null],
      ['DEPARTURE_REVERTED', 'Salida marcada por error'],
    ]);
    expect((await ticketOf(absent.ticket.id)).status).toBe('ISSUED');
    expectError(await revert(), 409, 'CONFLICT', NONE);
    // Reabierta: se vende, se embarca (el denegado y el que había quedado no presentado) y vuelve a salir.
    await sold(t, ['5A']);
    expect((await board(t, { qr: absent.ticket.qr })).status).toBe(200);
    expect((await board(t, { qr: rejected.ticket.qr })).status).toBe(200);
    expect((await depart(t, 0)).body.stops[0]).toMatchObject({ boarded: 3, noShow: 1 });
    // Se deshace de la última hacia atrás, también la llegada final.
    for (const seq of [1, 2]) {
      await atDeparture(t, seq === 1 ? 0 : 36 * 60);
      expect((await arrive(t, seq)).status).toBe(200);
      expect((await depart(t, seq)).status).toBe(200);
    }
    expect((await arrive(t, 3)).body.trip.status).toBe('ARRIVED');
    expect((await revert()).body.trip.status).toBe('DEPARTED');
    expect((await revert()).body.stops[2]).toMatchObject({ actualDepartureAt: null });
    const arrival = await revert();
    expect(arrival.body.stops[2].actualArrivalAt).toBeNull();
    expect(arrival.body.trip.status).toBe('DEPARTED');
    expect(arrival.body.stops[1].actualDepartureAt).not.toBeNull();
    const both = await Promise.all([revert(), revert()]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const last = await boarding(t);
    expect(last.stops[1]).toMatchObject({ actualArrivalAt: null, actualDepartureAt: null });
    expect(last.stops[0].actualDepartureAt).not.toBeNull();
    // Sin boarding.correct, 403 (aunque tenga boarding.manage).
    const removed = await seed.query<{ tenant_id: string; role_id: string; permission_id: string }>(
      `DELETE FROM role_permissions rp USING permissions p
        WHERE rp.permission_id = p.id AND p.code = 'boarding.correct' AND rp.tenant_id = $1
      RETURNING rp.tenant_id, rp.role_id, rp.permission_id`,
      [a.id],
    );
    const bump = () =>
      seed.query(
        `UPDATE tenant_memberships SET permissions_version = permissions_version + 1 WHERE tenant_id = $1`,
        [a.id],
      );
    await bump();
    try {
      expectError(await revert(), 403, 'FORBIDDEN');
    } finally {
      for (const r of removed.rows) {
        await seed.query(
          `INSERT INTO role_permissions (tenant_id, role_id, permission_id) VALUES ($1, $2, $3)`,
          [r.tenant_id, r.role_id, r.permission_id],
        );
      }
      await bump();
    }
    // La base: no se quita una hora sin su registro, ni una que no sea la última; el historial no cambia.
    const run = (sql: string) => inTenant(a, (c) => pgError(c.query(sql)));
    const clear = `UPDATE trip_stops SET actual_departure_at = NULL WHERE trip_id = '${t.id}' AND seq = 0`;
    expect(await run(clear)).toBe('P0001');
    expect(await run(`UPDATE trips SET status = 'OPEN_FOR_SALE' WHERE id = '${t.id}'`)).toBe('P0001');
    expect(await run(`UPDATE tickets SET status = 'ISSUED' WHERE status = 'NO_SHOW'`)).toBe('23514');
    expect(await run(`UPDATE trip_stop_events SET reason = 'x'`)).toBe('42501');
    expect(await run(`DELETE FROM trip_stop_events`)).toBe('42501');
    const withEvent = (event: string) =>
      inTenant(a, async (c) => {
        await c.query(
          `INSERT INTO trip_stop_events (id, tenant_id, trip_id, stop_seq, event, reason, recorded_by_kind,
             recorded_by_id, occurred_at)
           VALUES (gen_random_uuid(), $1, $2, 0, $3::trip_stop_event, 'Prueba', 'MEMBERSHIP', gen_random_uuid(), now())`,
          [a.id, t.id, event],
        );
        return pgError(c.query(clear));
      });
    expect(await withEvent('ARRIVAL_REVERTED')).toBe('P0001');
    expect(await withEvent('DEPARTURE_REVERTED')).toBe('ok');
    expect((await arrive(t, 1)).status).toBe(200);
    expect(await withEvent('DEPARTURE_REVERTED')).toBe('P0001');
    expect(await count(b, `SELECT count(*)::int AS n FROM trip_stop_events`)).toBe(0);
  });

  it('concurrencia: embarques, anulaciones, confirmaciones y la salida a la vez quedan coherentes', async () => {
    const t = await openTrip();
    const sales = [];
    for (const s of ['1A', '1B', '1C', '1D', '1E', '1F']) sales.push(await sold(t, [s]));
    await atDeparture(t, -10);
    const holds = [];
    for (const s of ['2A', '2B', '2C']) holds.push(await holdSeats(t, [s]));
    const results = await Promise.all([
      ...sales.slice(0, 3).map((s) => board(t, { qr: s.items[0].ticket.qr })),
      ...sales.slice(3).map((s) => cancelTicket(s.items[0].ticket.id)),
      ...holds.map((h) => confirm(h.id, [cash('80')])),
      depart(t, 0),
    ]);
    for (const r of results) expect([200, 409]).toContain(r.status);
    expect(results.at(-1)?.status).toBe(200);
    // Tras la salida, ningún boleto de la parada queda emitido sin resolver.
    const view = await boarding(t);
    expect(view.stops[0].pending).toBe(0);
    const boardedOk = results.slice(0, 3).filter((r) => r.status === 200).length;
    expect(view.stops[0].boarded).toBe(boardedOk);
    const twice = await Promise.all([depart(t, 1), depart(t, 1), depart(t, 1)]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  });

  it('lista de atención: solo con consentimiento vigente, y cada consulta queda en el registro de accesos', async () => {
    const t = await openTrip();
    const purposes = (await as(a, 'get', '/api/v1/data-processing-purposes')).body.purposes as {
      code: string;
      consentTextVersion: string;
    }[];
    const version = purposes.find((p) => p.code === 'TRAVEL_HEALTH_CARE')?.consentTextVersion;
    const held = await bookOk(
      bookingBody(t, [
        passenger(seat('1A'), {
          pregnancy: { medicalCertificate: true, consentTextVersion: version, writtenAcceptance: true },
        }),
        passenger(seat('1B')),
      ]),
    );
    const done = await pay(held.id, held.total);
    const care = async () => (await as(a, 'get', `/api/v1/trips/${t.id}/boarding/care`)).body.passengers;
    const mom = done.items.find((i: { resourceCode: string }) => i.resourceCode === '1A');
    expect(await care()).toEqual([
      expect.objectContaining({ ticketId: mom.ticket.id, pregnant: true, medicalCertificate: true }),
    ]);
    const log = async () =>
      (await as(a, 'get', `/api/v1/customers/${mom.passenger.customerId}/access-log`)).body.entries.filter(
        (e: { field: string }) => e.field === 'care',
      );
    expect(await log()).toEqual([expect.objectContaining({ purpose: 'BOARDING' })]);
    // Ni la lista de embarque ni el manifiesto llevan la marca.
    expect(JSON.stringify(await boarding(t))).not.toMatch(/pregnan|care/i);
    expect(JSON.stringify((await issue(t)).body)).not.toMatch(/pregnan|care"/i);
    await seed.query(
      `UPDATE consent_records SET revoked_at = now(), revoked_by_kind = 'MEMBERSHIP', revoked_by_id = gen_random_uuid()
        WHERE customer_id = $1`,
      [mom.passenger.customerId],
    );
    expect(await care()).toEqual([]);
    expect(await log()).toHaveLength(1);
  });

  it('manifiesto: versiones por viaje y parada, documentos completos cifrados, menores, infantes y tripulación; accesos registrados', async () => {
    const t = await openTrip();
    expectError(await issue(t), 409, 'CONFLICT', 'No hay pasajeros que listar en el manifiesto');
    const person = adult();
    const baby = adult({ givenNames: 'Bebé', birthDate: null });
    const held = await bookOk(
      bookingBody(t, [
        passenger(seat('1A'), { person, infant: { person: baby, age: 1, relationship: 'MOTHER' } }),
        passenger(LIBRE, {
          person: adult({ givenNames: 'Ana', birthDate: null }),
          age: 12,
          minor: {
            companionRelationship: 'RELATIVE',
            companionName: 'Tía Carmen',
            authorization: { kind: 'NOTARIAL', number: 'N-123', issuer: 'Notaría Ríos', date: day(-5) },
          },
        }),
        passenger(seat('1C')),
      ]),
    );
    const done = await pay(held.id, held.total);
    await sold(t, ['2A'], { fromSeq: 1, toSeq: 2 });
    await holdSeats(t, ['2B']);
    const crew = [{ name: 'Juan Tuesta', role: 'CAPTAIN', license: 'PAT-778' }];
    const first = await issue(t, { crew });
    expect([first.status, first.body.error?.message]).toEqual([201, undefined]);
    expect(first.body).toMatchObject({ version: 1, current: true, passengerCount: 4, stopSeq: null });
    const content = first.body.content;
    expect(content).toMatchObject({
      company: { legalName: 'emb-a SAC', tradeName: 'Empresa emb-a' },
      trip: { route: 'Pucallpa – Iquitos', modality: 'RIVER', stop: null },
      vehicle: { code: 'LANCHA-01', registration: 'LANCHA-01-2026' },
      crew,
      persons: 5,
    });
    expect(content.company.taxId).toMatch(/^20\d{9}$/);
    const row = (docNumber: string) =>
      content.passengers.find((p: { docNumber: string }) => p.docNumber === docNumber);
    expect(row(person.docNumber)).toMatchObject({
      place: '1A',
      origin: 'Pucallpa',
      destination: 'Yurimaguas',
      nationality: 'PE',
      sex: 'FEMALE',
      boarded: false,
      minor: null,
      infant: { givenNames: 'Bebé', docNumber: baby.docNumber, age: 1, relationship: 'MOTHER' },
    });
    expect(content.passengers.find((p: { givenNames: string }) => p.givenNames === 'Ana')).toMatchObject({
      age: 12,
      place: 'LIBRE',
      minor: {
        companionRelationship: 'RELATIVE',
        companionName: 'Tía Carmen',
        authorization: { kind: 'NOTARIAL', number: 'N-123', issuer: 'Notaría Ríos' },
      },
    });
    // Por parada, con sus propias versiones; la versión nueva reemplaza a la anterior, que no cambia.
    expect((await issue(t, { stopSeq: 1 })).body).toMatchObject({
      version: 1,
      passengerCount: 1,
      stopSeq: 1,
    });
    const again = await Promise.all([issue(t), issue(t), issue(t)]);
    expect(again.map((r) => r.body.version).sort()).toEqual([2, 3, 4]);
    const list = (await as(a, 'get', `/api/v1/trips/${t.id}/manifests`)).body.manifests as {
      stopSeq: number | null;
      version: number;
      current: boolean;
    }[];
    expect(list.filter((m) => m.current).map((m) => [m.stopSeq, m.version])).toEqual(
      expect.arrayContaining([
        [null, 4],
        [1, 1],
      ]),
    );
    expect(list).toHaveLength(5);
    const stored = await as(a, 'get', `/api/v1/manifests/${first.body.id}`);
    expect(stored.body).toEqual({ ...first.body, current: false });
    expectError(await issue(t, { stopSeq: 9 }), 400, 'VALIDATION_FAILED', 'Esa parada no es del viaje');
    expectError(
      await issue(t, { crew: [{ name: 'X', role: 'CAPTAIN', license: null }] }),
      400,
      'VALIDATION_FAILED',
    );
    // Accesos: 4 emisiones del viaje y una consulta.
    const customerId = done.items.find((i: { resourceCode: string }) => i.resourceCode === '1A').passenger
      .customerId as string;
    const entries = (await as(a, 'get', `/api/v1/customers/${customerId}/access-log`)).body.entries as {
      field: string;
      purpose: string;
    }[];
    expect(entries.filter((e) => e.field === 'docNumber' && e.purpose === 'MANIFEST')).toHaveLength(5);
    // Nada en claro en la base, y ligado a su fila.
    const raw = await inTenant(
      a,
      async (c) =>
        (
          await c.query<{ ct: Buffer; v: number }>(
            `SELECT content_ciphertext AS ct, key_version AS v FROM manifests WHERE id = $1`,
            [first.body.id],
          )
        ).rows[0],
    );
    expect(raw?.ct.includes(Buffer.from(person.docNumber))).toBe(false);
    const crypto = app.get(FieldEncryption, { strict: false });
    const field = { ciphertext: raw?.ct as Buffer, keyVersion: raw?.v as number };
    expect(() => crypto.decrypt(field, `manifests.content:${randomUUID()}`)).toThrow();

    // Tras salir: solo embarcados de esa parada, y los que aún suben en las siguientes.
    await atDeparture(t, -15);
    const ana = done.items.find(
      (i: { passenger: { givenNames: string } }) => i.passenger.givenNames === 'Ana',
    );
    expect((await board(t, { qr: ana.ticket.qr })).status).toBe(200);
    // Un denegado sigue emitido, pero no viaja: tampoco sale en el manifiesto.
    const rejected = done.items.find((i: { resourceCode: string }) => i.resourceCode === '1C');
    expect((await deny(t, rejected.ticket.id)).status).toBe(200);
    expect((await depart(t, 0)).status).toBe(200);
    const after = (await issue(t)).body;
    expect(after).toMatchObject({ version: 5, passengerCount: 2 });
    expect(
      after.content.passengers.map((p: { boarded: boolean; origin: string }) => [p.origin, p.boarded]),
    ).toEqual([
      ['Pucallpa', true],
      ['Contamana', false],
    ]);
  });

  it('reglas de la base: registros, boletos, horas y manifiestos no se alteran ni se saltan', async () => {
    const t = await openTrip();
    const done = await sold(t, ['1A', '1B']);
    const [one, two] = done.items;
    await atDeparture(t, -30);
    expect((await board(t, { qr: one.ticket.qr })).status).toBe(200);
    const m = (await issue(t)).body;
    const run = (sql: string, params: unknown[] = []) => inTenant(a, (c) => pgError(c.query(sql, params)));
    const asOwner = async (sql: string) => {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
        return await pgError(client.query(sql));
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    };
    const rec = (ticket: string, event: string, over = `NULL, NULL, 0`, stop = 0) =>
      `INSERT INTO boarding_records (id, tenant_id, trip_id, ticket_id, stop_seq, event, method, reason, luggage_pieces,
         recorded_by_kind, recorded_by_id, occurred_at)
       VALUES (gen_random_uuid(), '${a.id}', '${t.id}', '${ticket}', ${stop}, '${event}', ${over}, 'MEMBERSHIP',
         gen_random_uuid(), now())`;
    // Un registro sin el estado del boleto, o el estado sin el registro, no se confirma.
    const both = (...sqls: string[]) =>
      inTenant(a, async (c) => {
        for (const sql of sqls) {
          const code = await pgError(c.query(sql));
          if (code !== 'ok') return code;
        }
        return pgError(c.query('SET CONSTRAINTS ALL IMMEDIATE'));
      });
    const boardSql = rec(two.ticket.id, 'BOARDED', `'QR', NULL, 0`);
    const set = (status: string, id = two.ticket.id) =>
      `UPDATE tickets SET status = '${status}' WHERE id = '${id}'`;
    expect(await both(boardSql)).toBe('23514');
    expect(await both(set('BOARDED'))).toBe('23514');
    expect(await both(set('NO_SHOW'))).toBe('23514');
    expect(await both(boardSql, set('NO_SHOW'))).toBe('23514');
    expect(await both(boardSql, set('BOARDED'))).toBe('ok');
    expect(await both(set('ISSUED', one.ticket.id))).toBe('23514');
    expect(await both(rec(one.ticket.id, 'BOARDED', `'QR', NULL, 0`))).toBe('23514');
    expect(
      await both(rec(one.ticket.id, 'UNBOARDED', `NULL, 'Prueba', 0`), set('ISSUED', one.ticket.id)),
    ).toBe('ok');
    // Método, motivo, equipaje y parada.
    expect(await run(rec(two.ticket.id, 'BOARDED'))).toBe('23514');
    expect(await run(rec(two.ticket.id, 'DENIED'))).toBe('23514');
    expect(await run(rec(two.ticket.id, 'DENIED', `NULL, 'Prueba', 2`))).toBe('23514');
    expect(await run(rec(two.ticket.id, 'DENIED', `NULL, 'Prueba', 0`, 1))).toBe('23514');
    expect(await run(rec(two.ticket.id, 'DENIED', `NULL, 'Prueba', 0`))).toBe('ok');
    // No se cambian ni se borran, tampoco con el dueño.
    expect(await run(`UPDATE boarding_records SET stop_seq = 1`)).toBe('42501');
    expect(await run(`DELETE FROM boarding_records`)).toBe('42501');
    expect(await asOwner(`UPDATE boarding_records SET reason = 'x'`)).toBe('42501');
    expect(await asOwner(`DELETE FROM manifests`)).toBe('42501');
    expect(await run(`UPDATE manifests SET version = 9`)).toBe('42501');
    expect(
      await run(
        `INSERT INTO manifests (id, tenant_id, trip_id, version, passenger_count, content_ciphertext, key_version,
           issued_by_kind, issued_by_id, issued_at)
         SELECT gen_random_uuid(), tenant_id, trip_id, 3, passenger_count, content_ciphertext, key_version,
           issued_by_kind, issued_by_id, issued_at FROM manifests WHERE id = $1`,
        [m.id],
      ),
    ).toBe('23514');
    // Horas reales: en orden y una vez; el estado del viaje las sigue.
    expect(
      await run(`UPDATE trip_stops SET actual_departure_at = now() WHERE trip_id = $1 AND seq = 1`, [t.id]),
    ).toBe('P0001');
    expect(
      await run(`UPDATE trip_stops SET actual_arrival_at = now() WHERE trip_id = $1 AND seq = 0`, [t.id]),
    ).toBe('P0001');
    expect(
      await run(`UPDATE trip_stops SET planned_departure_at = now() WHERE trip_id = $1 AND seq = 0`, [t.id]),
    ).toBe('P0001');
    expect(await run(`UPDATE trips SET status = 'DEPARTED' WHERE id = $1`, [t.id])).toBe('P0001');
    expect(await run(`UPDATE trips SET status = 'ARRIVED' WHERE id = $1`, [t.id])).toBe('P0001');
    expect((await depart(t, 0)).status).toBe(200);
    expect(
      await run(`UPDATE trip_stops SET actual_departure_at = now() WHERE trip_id = $1 AND seq = 0`, [t.id]),
    ).toBe('P0001');
    expect(await run(rec(one.ticket.id, 'UNBOARDED', `NULL, 'Prueba', 0`))).toBe('23514');
    expect(await run(`UPDATE trips SET status = 'ARRIVED' WHERE id = $1`, [t.id])).toBe('P0001');
    expect(await run(`UPDATE trips SET status = 'OPEN_FOR_SALE' WHERE id = $1`, [t.id])).toBe('P0001');
    // El panel de YEBO no los ve.
    const { rows } = await owner.query<{ can: boolean }>(
      `SELECT has_table_privilege('yebo_backoffice', t, 'SELECT') AS can FROM unnest(ARRAY['boarding_records','manifests']) t`,
    );
    expect(rows.map((r) => r.can)).toEqual([false, false]);
  });

  it('8.6c · viajes del día, leer sin embarcar y quién registró: basta boarding.manage; leer no deja registro', async () => {
    const t = await openTrip();
    const other = await openTrip();
    const done = await sold(t, ['1A', '1B']);
    const [one, two] = done.items;
    const elsewhere = (await sold(other, ['1A'])).items[0].ticket;
    const info = (await as(a, 'get', `/api/v1/trips/${t.id}`)).body;
    const date = info.departureLocal.slice(0, 10) as string;
    // Quien solo embarca: un miembro con un rol que no gestiona viajes.
    const userId = (
      await seed.query<{ id: string }>(
        `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
         VALUES (gen_random_uuid(), 'embarque@emb-a.pe', 'x', 'Carla Torres', 'ACTIVE', now()) RETURNING id`,
      )
    ).rows[0]?.id as string;
    const membershipId = (
      await seed.query<{ id: string }>(
        `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
         VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`,
        [a.id, userId],
      )
    ).rows[0]?.id as string;
    const roleId = (
      await seed.query<{ id: string }>(
        `INSERT INTO roles (id, tenant_id, name, updated_at)
         VALUES (gen_random_uuid(), $1, 'Muelle', now()) RETURNING id`,
        [a.id],
      )
    ).rows[0]?.id as string;
    await seed.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
       SELECT $1, $2, id FROM permissions WHERE code IN ('boarding.manage', 'manifests.issue')`,
      [a.id, roleId],
    );
    await seed.query(`INSERT INTO membership_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)`, [
      a.id,
      membershipId,
      roleId,
    ]);
    const day = (d: string, c: Company = a, u: string | undefined = userId) =>
      as(c, 'get', `/api/v1/boarding/trips?date=${d}`, undefined, u);
    const scan = (qr: string, stopSeq = 0, c: Company = a, u: string | undefined = userId) =>
      as(c, 'post', `/api/v1/trips/${t.id}/boarding/scan`, { qr, stopSeq }, u);

    expectError(await as(a, 'get', `/api/v1/trips/${t.id}`, undefined, userId), 403, 'FORBIDDEN');
    const list = await day(date);
    expect(list.status).toBe(200);
    expect(list.body.trips).toEqual([
      {
        id: t.id,
        code: info.code,
        status: 'OPEN_FOR_SALE',
        routeName: info.routeName ?? expect.any(String),
        vehicle: { code: info.vehicle.code, name: info.vehicle.name },
        plannedDepartureAt: expect.any(String),
        origin: 'Pucallpa',
        destination: 'Iquitos',
      },
    ]);
    // El día de la llegada también; un día sin paradas, no.
    const arrival = info.arrivalLocal.slice(0, 10) as string;
    expect((await day(arrival)).body.trips.map((x: { id: string }) => x.id)).toContain(t.id);
    expect((await day('2020-01-01')).body.trips).toEqual([]);
    expectError(await day('ayer'), 400, 'VALIDATION_FAILED');
    expect((await day(date, b, b.adminUserId)).body.trips).toEqual([]);

    expectError(
      await scan(one.ticket.qr),
      409,
      'CONFLICT',
      'El embarque en Pucallpa se registra desde 24 horas antes de la salida programada',
    );
    await atDeparture(t, -60);
    const records = () =>
      count(a, `SELECT count(*)::int AS n FROM boarding_records WHERE ticket_id = $1`, [one.ticket.id]);
    const read = await scan(one.ticket.qr);
    expect([read.status, read.body.error?.message]).toEqual([200, undefined]);
    expect(read.body).toMatchObject({
      ticketId: one.ticket.id,
      ticketStatus: 'ISSUED',
      place: 'Asiento 1A',
      docNumberMasked: one.passenger.docNumberMasked,
      lastEvent: null,
      luggage: null,
    });
    expect(JSON.stringify(read.body)).not.toContain('docNumberCiphertext');
    expect(await records()).toBe(0);
    expect((await ticketOf(one.ticket.id)).status).toBe('ISSUED');
    // Rechaza lo mismo que embarcar.
    expectError(
      await scan(one.ticket.qr, 1),
      409,
      'CONFLICT',
      'El pasajero sube en Pucallpa, no en Contamana',
    );
    expect((await scan(elsewhere.qr)).body.error.message).toMatch(/^El boleto es del viaje /);
    expectError(await scan('hola'), 409, 'CONFLICT', 'No es un QR de boleto válido');
    expectError(await scan(`${two.ticket.qr.slice(0, -4)}AAAA`), 409, 'CONFLICT');
    expectError(
      await scan(one.ticket.qr, 0, b, b.adminUserId),
      409,
      'CONFLICT',
      'El boleto es de otra empresa',
    );
    const put = (path: string, body?: object) => as(a, 'post', `/api/v1/trips/${t.id}/${path}`, body, userId);
    const boarded = await put('boarding', {
      stopSeq: 0,
      ticket: { qr: one.ticket.qr },
      luggage: { pieces: 0, weightKg: null },
    });
    expect(boarded.status).toBe(200);
    expectError(await scan(one.ticket.qr), 409, 'CONFLICT', 'El pasajero ya embarcó');
    expect((await cancelTicket(two.ticket.id)).status).toBe(200);
    expectError(await scan(two.ticket.qr), 409, 'CONFLICT', 'El boleto está anulado');

    const m = await put('manifests', { stopSeq: null, crew: [] });
    expect(m.body.issuedBy).toBe('Carla Torres');
    expect((await as(a, 'get', `/api/v1/trips/${t.id}/manifests`)).body.manifests[0].issuedBy).toBe(
      'Carla Torres',
    );
    expect((await as(a, 'get', `/api/v1/manifests/${m.body.id}`)).body.issuedBy).toBe('Carla Torres');
    expect((await put('stops/0/depart')).status).toBe(200);
    const view = await boarding(t);
    expect(view.trip).toMatchObject({
      status: 'DEPARTED',
      modality: 'RIVER',
      vehicle: info.vehicle && { code: info.vehicle.code },
    });
    expect(view.timeEvents).toEqual([
      { stopSeq: 0, event: 'DEPARTED', reason: null, by: 'Carla Torres', at: expect.any(String) },
    ]);
    expectError(
      await scan(one.ticket.qr),
      409,
      'CONFLICT',
      'El embarque en Pucallpa cerró: el viaje ya salió',
    );
    // Sin el permiso, nada; y corregir horas sigue siendo otro permiso.
    expectError(await put('stops/revert-last', { reason: 'Error de hora' }), 403, 'FORBIDDEN');
    await seed.query(`DELETE FROM membership_roles WHERE membership_id = $1`, [membershipId]);
    await seed.query(
      `UPDATE tenant_memberships SET permissions_version = permissions_version + 1 WHERE id = $1`,
      [membershipId],
    );
    expectError(await day(date), 403, 'FORBIDDEN');
    expectError(await scan(one.ticket.qr), 403, 'FORBIDDEN');
  });

  it('aislamiento, permisos y estados: otra empresa 404; sin permiso 403; suspendida embarca, sale y emite', async () => {
    const t = await openTrip();
    const done = await sold(t, ['1A', '1B']);
    const [one, two] = done.items;
    await atDeparture(t, -30);
    expectError(await as(b, 'get', `/api/v1/trips/${t.id}/boarding`), 404, 'NOT_FOUND');
    expectError(await board(t, { ticketId: one.ticket.id }, 0, LUG, b), 404, 'NOT_FOUND');
    expectError(
      await board(t, { qr: one.ticket.qr }, 0, LUG, b),
      409,
      'CONFLICT',
      'El boleto es de otra empresa',
    );
    expectError(await as(b, 'post', `/api/v1/trips/${t.id}/stops/0/depart`), 404, 'NOT_FOUND');
    expectError(await issue(t, {}, b), 404, 'NOT_FOUND');
    const m = (await issue(t)).body;
    expectError(await as(b, 'get', `/api/v1/manifests/${m.id}`), 404, 'NOT_FOUND');
    for (const table of ['boarding_records', 'manifests']) {
      expect(await count(b, `SELECT count(*)::int AS n FROM ${table}`)).toBe(0);
    }
    const userId = (
      await seed.query<{ id: string }>(
        `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
         VALUES (gen_random_uuid(), 'muelle@emb-a.pe', 'x', 'Muelle', 'ACTIVE', now()) RETURNING id`,
      )
    ).rows[0]?.id as string;
    await seed.query(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now())`,
      [a.id, userId],
    );
    expectError(await as(a, 'get', `/api/v1/trips/${t.id}/boarding`, undefined, userId), 403, 'FORBIDDEN');
    expectError(
      await as(a, 'get', `/api/v1/trips/${t.id}/boarding/care`, undefined, userId),
      403,
      'FORBIDDEN',
    );
    expectError(await board(t, { qr: one.ticket.qr }, 0, LUG, a, userId), 403, 'FORBIDDEN');
    expectError(await issue(t, {}, a, userId), 403, 'FORBIDDEN');
    expectError(await as(a, 'get', `/api/v1/manifests/${m.id}`, undefined, userId), 403, 'FORBIDDEN');
    // La sesión del staff no sigue al reloj desplazado.
    const to = async (status: string) => {
      const shift = shiftMs;
      shiftMs = 0;
      const res = await asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, {
        to: status,
        reason: 'Prueba 8.5',
      });
      shiftMs = shift;
      return res;
    };
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expect((await board(t, { qr: one.ticket.qr })).status).toBe(200);
      expect((await deny(t, two.ticket.id)).status).toBe(200);
      expect((await issue(t)).status).toBe(201);
      expect((await depart(t, 0)).status).toBe(200);
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
    const planned = await as(a, 'post', '/api/v1/trips', {
      routeId,
      departureLocal: `${day(4 * (tripCount += 1) + 1)}T08:00`,
      vehicleId,
      layout: null,
      minPassengers: null,
      confirmationDeadlineLocal: null,
    });
    expectError(
      await depart({ id: planned.body.id, pools: {} }, 0),
      409,
      'CONFLICT',
      'El viaje aún no está a la venta',
    );
    expectError(await issue({ id: planned.body.id, pools: {} }), 409, 'CONFLICT');
  });
});
