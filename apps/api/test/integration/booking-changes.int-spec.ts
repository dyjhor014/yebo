/**
 * Fase 8.4 · Anulación y cambio de boletos (F8-Q7). PostgreSQL y Redis reales, con `yebo_app` y RLS:
 * - anular un boleto o la reserva entera antes de la salida: libera y se revende; la venta se anula con el último; los
 *   pagos no cambian;
 * - cambiar de viaje, tramo o lugar: reserva y boletos nuevos de la misma venta, sin aumento de precio, conservando el
 *   importe pagado y la copia de los datos (menor, infante y gestante);
 * - el inventario se reubica todo o nada (también en un viaje lleno y en cambios cruzados simultáneos);
 * - idempotencia, concurrencia, reglas de la base, aislamiento, permisos y estados del tenant.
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

describe('Fase 8.4 · anulación y cambio de boletos', () => {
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
      await seedPlatformSession(seed, { email: 'cambios@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'cambios', name: 'Cambios' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PASSENGERS', 'AGENCIES'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('cam-a', v.body.id);
    b = await company('cam-b', v.body.id);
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
  // Confirmación (8.3) y cambios (8.4)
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
  const allocationStatuses = (holderIds: string[]) =>
    inTenant(a, async (c) =>
      (
        await c.query<{ s: string }>(
          `SELECT status::text AS s FROM resource_allocations WHERE holder_id = ANY($1::uuid[])
             UNION ALL SELECT status::text FROM pool_allocations WHERE holder_id = ANY($1::uuid[])`,
          [holderIds],
        )
      ).rows.map((r) => r.s),
    );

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
  const get = async (id: string) => (await as(a, 'get', `/api/v1/bookings/${id}`)).body;
  const check = async (qr: string) => (await as(a, 'post', '/api/v1/tickets/verify', { qr })).body;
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
  const payments = (saleId: string) =>
    inTenant(
      a,
      async (c) =>
        (
          await c.query(
            `SELECT p.amount::text, p.status::text FROM payments p JOIN payment_allocations x ON x.payment_id = p.id
              WHERE x.sale_id = $1 ORDER BY p.amount`,
            [saleId],
          )
        ).rows,
    );

  it('anular un boleto: libera y se revende, su QR deja de valer; con el último se anulan la reserva y la venta; los pagos no cambian', async () => {
    const t = await openTrip();
    const done = await sold(t, ['1A', '1B']);
    const [first, second] = done.items;
    const res = await cancelTicket(first.ticket.id);
    expect([res.status, res.body.error?.message]).toEqual([200, undefined]);
    expect(res.body).toMatchObject({
      status: 'CONFIRMED',
      sale: { status: 'CONFIRMED', total: '160.00', paidTotal: '160.00', cancelledTotal: '80.00' },
    });
    const gone = res.body.items.find((i: { id: string }) => i.id === first.id);
    expect(gone).toMatchObject({
      status: 'CANCELLED',
      ticket: { status: 'CANCELLED', closeReason: 'No puede viajar', replacedBy: null },
    });
    expect(gone.ticket.closedAt).not.toBeNull();
    expect(await check(first.ticket.qr)).toMatchObject({ valid: false, reason: 'CANCELLED' });
    expect(await check(second.ticket.qr)).toMatchObject({ valid: true });
    expect(new Set(await allocationStatuses([first.id]))).toEqual(new Set(['RELEASED']));
    expect(new Set(await allocationStatuses([second.id]))).toEqual(new Set(['CONFIRMED']));
    expect(await freeOf(t, '1A')).toEqual([true, true, true]);
    await sold(t, ['1A']);
    expectError(await cancelTicket(first.ticket.id), 409, 'CONFLICT', 'El boleto ya está anulado o cambiado');
    // Cinco a la vez por el último: una.
    const burst = await Promise.all(Array.from({ length: 5 }, () => cancelTicket(second.ticket.id)));
    expect(burst.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect(await get(done.id)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'No puede viajar',
      sale: { status: 'CANCELLED', cancelledTotal: '160.00', paidTotal: '160.00' },
    });
    expect(await payments(done.sale.id)).toEqual([{ amount: '160.00', status: 'CONFIRMED' }]);
    expectError(await cancelTicket(randomUUID()), 404, 'NOT_FOUND');
    expectError(await cancelTicket(second.ticket.id, 'x'), 400, 'VALIDATION_FAILED');
  });

  it('anular la reserva entera: todos sus boletos y cupos (también el infante); una ya anulada, 409', async () => {
    const t = await openTrip();
    const held = await bookOk(
      bookingBody(t, [
        passenger(
          { zoneCode: 'LIBRE' },
          {
            infant: { person: adult({ birthDate: null }), age: 1, relationship: 'MOTHER' },
          },
        ),
        passenger({ resourceCode: '1A' }),
      ]),
    );
    const done = await pay(held.id, held.total);
    const persons = async () =>
      (await availability(t)).pools.find((p: { scope: string }) => p.scope === 'VEHICLE').used[0];
    expect(await persons()).toBe(3);
    expect((await cancelBooking(done.id)).body).toMatchObject({
      status: 'CANCELLED',
      sale: { status: 'CANCELLED' },
    });
    expect(await persons()).toBe(0);
    expectError(await cancelBooking(done.id), 409, 'CONFLICT');
    expectError(await cancelBooking(randomUUID()), 404, 'NOT_FOUND');
  });

  it('después de la salida no se anula ni se cambia; en el mostrador, con el margen de la empresa, sí', async () => {
    const t = await openTrip();
    const later = await openTrip();
    const online = await sold(t, ['1A'], { channelId: channels.agency }).catch(() => null);
    const counter = await sold(t, ['1B']);
    const departure = await departureMs(t);
    const CLOSED = 'Ya pasó la hora de salida desde Pucallpa: el boleto no cambia';
    shiftMs = departure + 60_000 - Date.now();
    expectError(await cancelTicket(counter.items[0].ticket.id), 409, 'CONFLICT', CLOSED);
    expectError(await cancelBooking(counter.id), 409, 'CONFLICT', CLOSED);
    expectError(
      await exchange(counter.id, later, [[counter.items[0].id, seat('1B')]]),
      409,
      'CONFLICT',
      CLOSED,
    );
    expect((await settings(30)).status).toBe(200);
    if (online) expectError(await cancelBooking(online.id), 409, 'CONFLICT', CLOSED);
    const moved = await exchange(counter.id, later, [[counter.items[0].id, seat('1B')]]);
    expect([moved.status, moved.body.error?.message]).toEqual([201, undefined]);
    shiftMs = 0;
    // Hacia un viaje que ya salió, tampoco.
    const other = await sold(later, ['2A']);
    shiftMs = departure + 31 * 60_000 - Date.now();
    expectError(
      await exchange(other.id, t, [[other.items[0].id, seat('3A')]]),
      409,
      'CONFLICT',
      'La venta desde Pucallpa cerró: ya pasó su hora de salida',
    );
    shiftMs = 0;
    expect((await settings(0)).status).toBe(200);
  });

  it('cambiar de viaje: reserva y boleto nuevos de la misma venta, lo anterior se libera y queda el historial', async () => {
    const t = await openTrip();
    const t2 = await openTrip();
    const done = await sold(t, ['1A', '1B']);
    const [mover, stays] = done.items;
    const res = await exchange(done.id, t2, [[mover.id, seat('3C')]], { toSeq: 3 });
    expect([res.status, res.body.error?.message]).toEqual([201, undefined]);
    const fresh = res.body;
    expect(fresh).toMatchObject({
      status: 'CONFIRMED',
      trip: { id: t2.id },
      fromSeq: 0,
      toSeq: 3,
      holdExpiresAt: null,
      total: '80.00',
      channel: { id: channels.counter },
      replaces: { id: done.id, code: done.code },
      replacedBy: [],
      sale: { id: done.sale.id, status: 'CONFIRMED', total: '160.00', cancelledTotal: '0.00' },
    });
    expect(fresh.items).toHaveLength(1);
    expect(fresh.items[0]).toMatchObject({
      status: 'CONFIRMED',
      resourceCode: '3C',
      passenger: mover.passenger,
      ticket: { status: 'ISSUED' },
    });
    const newTicket = fresh.items[0].ticket;
    const before = await get(done.id);
    expect(before).toMatchObject({
      status: 'CONFIRMED',
      replacedBy: [{ id: fresh.id, code: fresh.code }],
    });
    expect(before.items.find((i: { id: string }) => i.id === mover.id)).toMatchObject({
      status: 'CANCELLED',
      ticket: {
        status: 'EXCHANGED',
        closeReason: 'Cambio de fecha',
        replacedBy: { id: newTicket.id, code: newTicket.code },
      },
    });
    expect(await check(mover.ticket.qr)).toMatchObject({
      valid: false,
      reason: 'EXCHANGED',
      message: `El boleto se cambió por el ${newTicket.code}`,
    });
    expect(await check(newTicket.qr)).toMatchObject({
      valid: true,
      ticket: { trip: { id: t2.id }, toSeq: 3 },
    });
    expect(await freeOf(t, '1A')).toEqual([true, true, true]);
    expect(await freeOf(t, '1B')).toEqual([false, false, true]);
    expect(await freeOf(t2, '3C')).toEqual([false, false, false]);
    expect(await payments(done.sale.id)).toEqual([{ amount: '160.00', status: 'CONFIRMED' }]);
    // Al mover al otro, la reserva anterior se queda sin pasajeros y se anula; la venta sigue confirmada.
    const second = await exchange(done.id, t2, [[stays.id, seat('3D')]]);
    expect(second.status).toBe(201);
    const emptied = await get(done.id);
    expect(emptied).toMatchObject({ status: 'CANCELLED', sale: { status: 'CONFIRMED' } });
    expect(emptied.cancelReason).toBe(`Cambio a la reserva ${second.body.code}: Cambio de fecha`);
    expectError(
      await exchange(done.id, t2, [[stays.id, seat('4A')]]),
      409,
      'CONFLICT',
      'La reserva ya está anulada',
    );
    // Y se cambia otra vez, o se anula: con el último pasajero se anula la venta.
    const again = await exchange(second.body.id, t, [[second.body.items[0].id, seat('4B')]]);
    expect(again.status).toBe(201);
    expect((await cancelBooking(again.body.id)).body.sale).toMatchObject({
      status: 'CONFIRMED',
      cancelledTotal: '80.00',
    });
    expect((await cancelTicket(newTicket.id)).body.sale).toMatchObject({
      status: 'CANCELLED',
      cancelledTotal: '160.00',
    });
  });

  it('precio: sin aumento (409); más barato conserva lo pagado, y ese importe vale para el siguiente cambio; con descuento, también', async () => {
    const t = await openTrip();
    const cheap = await sold(t, ['1A']);
    const bed = (await availability(t)).resources.find(
      (r: { priceClassCode: string; kind: string }) => r.priceClassCode === 'CAMA',
    )?.code as string;
    expect(bed).toBeDefined();
    expectError(
      await exchange(cheap.id, t, [[cheap.items[0].id, seat(bed)]]),
      409,
      'CONFLICT',
      'El pasaje de Rosa María Pérez Ríos pasa de S/ 80.00 a S/ 150.00: todavía no se cambia con aumento de precio',
    );
    const held = await holdSeats(t, [bed]);
    const bedSold = await confirmOk(
      held.id,
      [cash('130')],
      [{ itemId: held.items[0].id, amount: '20', reason: 'Cliente frecuente' }],
    );
    const down = await exchange(bedSold.id, t, [[bedSold.items[0].id, seat('1B')]]);
    expect(down.body).toMatchObject({
      total: '80.00',
      items: [{ amount: '80.00', discount: '20.00' }],
      sale: { total: '130.00', paidTotal: '130.00', cancelledTotal: '0.00' },
    });
    expect((await as(a, 'get', `/api/v1/tickets/${down.body.items[0].ticket.id}`)).body.amount).toBe(
      '130.00',
    );
    const up = await exchange(down.body.id, t, [[down.body.items[0].id, seat(bed)]]);
    expect([up.status, up.body.error?.message]).toEqual([201, undefined]);
    expect((await cancelBooking(up.body.id)).body.sale).toMatchObject({
      status: 'CANCELLED',
      cancelledTotal: '130.00',
    });
  });

  it('en un viaje lleno se cambia de tramo y se intercambian asientos; si lo nuevo está ocupado, todo queda como estaba y la clave se reusa', async () => {
    const t = await openTrip();
    const full = await sold(
      t,
      Array.from({ length: 10 }, () => 'LIBRE'),
    );
    expectError(await book(bookingBody(t, [passenger(LIBRE)])), 409, 'CAPACITY_EXCEEDED');
    // Alarga el tramo de uno de los diez: su propio cupo cuenta como libre para él.
    const longer = await exchange(full.id, t, [[full.items[0].id, LIBRE]], { toSeq: 3 });
    expect([longer.status, longer.body.error?.message]).toEqual([201, undefined]);
    // Intercambio de asientos en una sola petición, y el mismo asiento en otro tramo.
    const pair = await sold(t, ['1A', '1B']);
    const [p1, p2] = pair.items;
    const swap = await exchange(pair.id, t, [
      [p1.id, seat(p2.resourceCode)],
      [p2.id, seat(p1.resourceCode)],
    ]);
    expect([swap.status, swap.body.error?.message]).toEqual([201, undefined]);
    const same = swap.body.items.map((i: { id: string; resourceCode: string }) => [
      i.id,
      seat(i.resourceCode),
    ]);
    expectError(
      await exchange(swap.body.id, t, same),
      400,
      'VALIDATION_FAILED',
      'Es el mismo viaje, tramo y lugar: no hay nada que cambiar',
    );
    const moved = await exchange(swap.body.id, t, same, { toSeq: 3 });
    expect(moved.status).toBe(201);
    expect(await freeOf(t, '1A')).toEqual([false, false, false]);
    // Lo nuevo, ocupado: no cambia nada.
    const other = await sold(t, ['2A']);
    const key = newKey();
    const attempt = () => exchange(other.id, t, [[other.items[0].id, seat('1A')]], {}, key);
    expectError(await attempt(), 409, 'RESOURCE_UNAVAILABLE');
    expect(await get(other.id)).toEqual(other);
    expect(await freeOf(t, '2A')).toEqual([false, false, true]);
    expectError(await exchange(other.id, t, [[other.items[0].id, LIBRE]]), 409, 'CAPACITY_EXCEEDED');
    expect(await get(other.id)).toEqual(other);
    const blocker = moved.body.items.find((i: { resourceCode: string }) => i.resourceCode === '1A');
    expect((await cancelTicket(blocker.ticket.id)).status).toBe(200);
    expect((await attempt()).status).toBe(201);
  });

  it('idempotencia y concurrencia: la misma clave, claves distintas, cambio contra anulación y cambios cruzados entre viajes', async () => {
    const t = await openTrip();
    const t2 = await openTrip();
    const one = await sold(t, ['1A']);
    const key = newKey();
    const move = (k: string | null, to = '1A') => exchange(one.id, t2, [[one.items[0].id, seat(to)]], {}, k);
    expectError(await move(null), 400, 'VALIDATION_FAILED', 'Falta la cabecera Idempotency-Key');
    const same = await Promise.all(Array.from({ length: 5 }, () => move(key)));
    expect(same.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(same.map((r) => r.body.id)).size).toBe(1);
    expectError(await move(key, '1B'), 422, 'IDEMPOTENCY_KEY_REUSED');
    expectError(await move(newKey(), '1B'), 409, 'CONFLICT');

    const two = await sold(t, ['2A']);
    const rivals = await Promise.all(
      ['2A', '2B', '2C', '2D', '2E'].map((s) => exchange(two.id, t2, [[two.items[0].id, seat(s)]])),
    );
    expect(rivals.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(
      await count(a, `SELECT count(*)::int AS n FROM bookings WHERE replaces_booking_id = $1`, [two.id]),
    ).toBe(1);

    const three = await sold(t, ['3A']);
    const [ex, ca] = await Promise.all([
      exchange(three.id, t2, [[three.items[0].id, seat('3A')]]),
      cancelTicket(three.items[0].ticket.id),
    ]);
    expect([ex.status, ca.status].sort()).toEqual(ex.status === 201 ? [201, 409] : [200, 409]);

    // Dos cambios por el mismo asiento del otro viaje: uno.
    const [r1, r2] = [await sold(t, ['4A']), await sold(t, ['4B'])];
    const fight = await Promise.all([r1, r2].map((r) => exchange(r.id, t2, [[r.items[0].id, seat('4C')]])));
    expect(fight.map((r) => r.status).sort()).toEqual([201, 409]);

    // Cruzados: t → t2 y t2 → t a la vez, con asientos y cupos; ninguno se interbloquea.
    const crossing = await Promise.all(
      Array.from({ length: 8 }, async (_, i) => {
        const from = i % 2 === 0 ? t : t2;
        return { to: from === t ? t2 : t, sale: await sold(from, ['LIBRE']) };
      }),
    );
    const crossed = await Promise.all(
      crossing.map(({ to, sale }) => exchange(sale.id, to, [[sale.items[0].id, LIBRE]])),
    );
    expect(crossed.map((r) => [r.status, r.body.error?.message])).toEqual(
      crossed.map(() => [201, undefined]),
    );
  });

  it('copia de los datos: documento recifrado, infante, gestante con consentimiento vigente y menor; edades a la fecha nueva', async () => {
    const t = await openTrip();
    const tDay = 4 * tripCount + 1;
    const t2 = await openTrip();
    const purposes = (await as(a, 'get', '/api/v1/data-processing-purposes')).body.purposes as {
      code: string;
      consentTextVersion: string;
    }[];
    const version = purposes.find((p) => p.code === 'TRAVEL_HEALTH_CARE')?.consentTextVersion;
    const yearsBefore = (date: string, years: number) =>
      `${Number(date.slice(0, 4)) - years}${date.slice(4)}`;
    const birthday = day(tDay + 2);
    const minorOf = {
      companionRelationship: 'MOTHER',
      companionName: 'Rosa María Pérez Ríos',
      authorization: null,
    };
    const held = await bookOk(
      bookingBody(t, [
        passenger(seat('1A'), {
          pregnancy: { medicalCertificate: true, consentTextVersion: version, writtenAcceptance: true },
          infant: { person: adult({ givenNames: 'Bebé', birthDate: null }), age: 2, relationship: 'MOTHER' },
        }),
        // Cumple 18 entre los dos viajes.
        passenger(seat('1B'), {
          person: adult({ givenNames: 'Luis', sex: 'MALE', birthDate: yearsBefore(birthday, 18) }),
          minor: minorOf,
        }),
        passenger(seat('1C'), {
          person: adult({ givenNames: 'Ana', birthDate: yearsBefore(day(0), 10) }),
          minor: minorOf,
        }),
      ]),
    );
    const done = await pay(held.id, held.total);
    type Item = {
      id: string;
      passenger: { givenNames: string; age: number };
      minor: unknown;
      infant: unknown;
    };
    const item = (b: { items: Item[] }, name: string) =>
      b.items.find((i) => i.passenger.givenNames === name) as Item;
    expect(item(done, 'Luis').passenger.age).toBe(17);
    const moved = await exchange(
      done.id,
      t2,
      done.items.map((i: { id: string; resourceCode: string }) => [i.id, seat(i.resourceCode)]),
    );
    expect([moved.status, moved.body.error?.message]).toEqual([201, undefined]);
    const fresh = moved.body;
    expect(item(fresh, 'Luis')).toMatchObject({ passenger: { age: 18 }, minor: null });
    expect(item(fresh, 'Ana').minor).toEqual(item(done, 'Ana').minor);
    const { passenger: p0, infant: i0 } = item(done, 'Rosa María');
    expect(item(fresh, 'Rosa María')).toMatchObject({ passenger: p0, infant: i0 });
    const rosa = item(fresh, 'Rosa María').id as string;
    const row = await inTenant(
      a,
      async (c) =>
        (
          await c.query<{ care: Buffer; v: number; consent: string }>(
            `SELECT care_ciphertext AS care, key_version AS v, care_consent_id::text AS consent FROM booking_items WHERE id = $1`,
            [rosa],
          )
        ).rows[0],
    );
    const crypto = app.get(FieldEncryption, { strict: false });
    const care = { ciphertext: row?.care as Buffer, keyVersion: row?.v as number };
    expect(JSON.parse(crypto.decrypt(care, `booking_items.care:${rosa}`).toString('utf8'))).toEqual({
      pregnant: true,
      medicalCertificate: true,
    });
    expect(() => crypto.decrypt(care, `booking_items.care:${item(done, 'Rosa María').id}`)).toThrow();
    // De vuelta, Luis sería menor sin acompañante registrado: 409 y nada cambia.
    expectError(
      await exchange(fresh.id, t, [[item(fresh, 'Luis').id, seat('1B')]]),
      409,
      'CONFLICT',
      'Luis Pérez Ríos es menor de edad en esa fecha: hace falta una venta nueva con su acompañante',
    );
    // Con el consentimiento revocado, la marca no se copia.
    await seed.query(
      `UPDATE consent_records SET revoked_at = now(), revoked_by_kind = 'MEMBERSHIP', revoked_by_id = gen_random_uuid() WHERE id = $1`,
      [row?.consent],
    );
    const back = await exchange(fresh.id, t, [[rosa, seat('2A')]]);
    expect([back.status, back.body.error?.message]).toEqual([201, undefined]);
    expect(
      await count(
        a,
        `SELECT count(*)::int AS n FROM booking_items WHERE booking_id = $1 AND care_ciphertext IS NULL`,
        [back.body.id],
      ),
    ).toBe(1);
    // Un infante que cumple 5 años antes del viaje nuevo no va en brazos.
    const withBaby = await bookOk(
      bookingBody(t, [
        passenger(seat('3A'), {
          infant: {
            person: adult({ givenNames: 'Nico', birthDate: yearsBefore(birthday, 5) }),
            age: null,
            relationship: 'MOTHER',
          },
        }),
      ]),
    );
    const baby = await pay(withBaby.id, withBaby.total);
    expectError(
      await exchange(baby.id, t2, [[baby.items[0].id, seat('3A')]]),
      409,
      'CONFLICT',
      'Nico Pérez Ríos no viaja como infante en brazos en esa fecha',
    );
  });

  it('validaciones: pasajero ajeno o repetido, lugar, tramo y viaje que no existen, retención sin pagar', async () => {
    const t = await openTrip();
    const done = await sold(t, ['1A']);
    const held = await holdSeats(t, ['1B']);
    const id = done.items[0].id as string;
    expectError(
      await exchange(done.id, t, [[held.items[0].id, seat('2A')]]),
      400,
      'VALIDATION_FAILED',
      'Uno de los pasajeros no es de la reserva',
    );
    expectError(
      await exchange(done.id, t, [
        [id, seat('2A')],
        [id, seat('2B')],
      ]),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await exchange(done.id, t, [[id, seat('99Z')]]),
      400,
      'VALIDATION_FAILED',
      'El viaje no tiene 99Z',
    );
    expectError(await exchange(done.id, t, [[id, seat('2A')]], { toSeq: 9 }), 400, 'VALIDATION_FAILED');
    expectError(
      await exchange(done.id, t, [[id, seat('2A')]], { fromSeq: 2, toSeq: 1 }),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await exchange(done.id, { ...t, id: randomUUID() }, [[id, seat('2A')]]),
      404,
      'NOT_FOUND',
      'Viaje no encontrado',
    );
    expectError(await exchange(randomUUID(), t, [[id, seat('2A')]]), 404, 'NOT_FOUND');
    expectError(
      await exchange(held.id, t, [[held.items[0].id, seat('2A')]]),
      409,
      'CONFLICT',
      'La reserva no está confirmada: no tiene boletos que cambiar',
    );
    expect(await get(done.id)).toEqual(done);
  });

  it('reglas de la base: transiciones, reemplazos de la misma venta y pasajero, y un anulado sin boleto, línea ni lugar', async () => {
    const t = await openTrip();
    const done = await sold(t, ['1A', '1B']);
    const [one, two] = done.items;
    const run = (sql: string, params: unknown[] = []) => inTenant(a, (c) => pgError(c.query(sql, params)));
    const close = `closed_at = now(), closed_by_kind = 'MEMBERSHIP', closed_by_id = gen_random_uuid(), close_reason = 'Prueba'`;
    // Anular a medias no llega al cierre de la transacción.
    const half = (extra: string[]) =>
      inTenant(a, async (c) => {
        await c.query(`UPDATE booking_items SET status = 'CANCELLED' WHERE id = $1`, [one.id]);
        for (const sql of extra) await c.query(sql);
        return pgError(c.query('SET CONSTRAINTS ALL IMMEDIATE'));
      });
    const ticketSql = `UPDATE tickets SET status = 'CANCELLED', ${close} WHERE booking_item_id = '${one.id}'`;
    const lineSql = `UPDATE sale_lines SET status = 'CANCELLED' WHERE booking_item_id = '${one.id}'`;
    const placeSql = `UPDATE resource_allocations SET status = 'RELEASED', released_at = now() WHERE holder_id = '${one.id}'`;
    const poolSql = `UPDATE pool_allocations SET status = 'RELEASED', released_at = now() WHERE holder_id = '${one.id}'`;
    expect(await half([])).toBe('23514');
    expect(await half([ticketSql, lineSql, placeSql])).toBe('23514');
    expect(await half([ticketSql, lineSql, poolSql])).toBe('23514');
    expect(await half([ticketSql, placeSql, poolSql])).toBe('23514');
    expect(await half([lineSql, placeSql, poolSql])).toBe('23514');
    expect(await half([ticketSql, lineSql, placeSql, poolSql])).toBe('ok');
    // El boleto: solo con su pasajero anulado, con motivo; cambiado, solo por uno del mismo pasajero.
    expect(await run(ticketSql)).toBe('23514');
    const afterItem = (sql: string) =>
      inTenant(a, async (c) => {
        await c.query(`UPDATE booking_items SET status = 'CANCELLED' WHERE id = $1`, [one.id]);
        return pgError(c.query(sql));
      });
    expect(
      await afterItem(`UPDATE tickets SET status = 'CANCELLED' WHERE booking_item_id = '${one.id}'`),
    ).toBe('23514');
    expect(await afterItem(`UPDATE tickets SET status = 'BOARDED' WHERE booking_item_id = '${one.id}'`)).toBe(
      '23514',
    );
    expect(
      await afterItem(
        `UPDATE tickets SET status = 'EXCHANGED', replaced_by_ticket_id = '${two.ticket.id}', ${close}
          WHERE booking_item_id = '${one.id}'`,
      ),
    ).toBe('23514');
    // Un boleto cerrado no vuelve.
    expect((await cancelTicket(one.ticket.id)).status).toBe(200);
    expect(
      await run(
        `UPDATE tickets SET status = 'ISSUED', closed_at = NULL, closed_by_kind = NULL, closed_by_id = NULL,
           close_reason = NULL WHERE id = $1`,
        [one.ticket.id],
      ),
    ).toBe('23514');
    expect(await run(`UPDATE sale_lines SET status = 'ACTIVE' WHERE booking_item_id = $1`, [one.id])).toBe(
      '23514',
    );
    expect(await run(`UPDATE sales SET status = 'OPEN' WHERE id = $1`, [done.sale.id])).toBe('23514');
    // Línea que reemplaza: el mismo importe y de una anulada.
    const line = (item: string, price: string) =>
      run(
        `INSERT INTO sale_lines (id, tenant_id, sale_id, concept, description, unit_price, line_total, booking_item_id,
           replaces_line_id)
         SELECT gen_random_uuid(), tenant_id, sale_id, concept, description, ${price}, ${price}, $2, id
           FROM sale_lines WHERE booking_item_id = $1`,
        [item, one.id],
      );
    expect(await line(one.id, '90')).toBe('23514');
    expect(await line(two.id, '80')).toBe('23514');
    expect(await line(one.id, '80')).toBe('ok');
    // Una reserva no nace confirmada por su cuenta.
    const born = (replaces: string) =>
      run(
        `INSERT INTO bookings (id, tenant_id, code, channel_id, status, total_amount, created_by_kind, created_by_id,
           sale_id, confirmed_at, confirmed_by_kind, confirmed_by_id, replaces_booking_id)
         SELECT gen_random_uuid(), tenant_id, 'ZZZZZZZZ', channel_id, 'CONFIRMED', 80, created_by_kind, created_by_id,
           sale_id, confirmed_at, confirmed_by_kind, confirmed_by_id, ${replaces} FROM bookings WHERE id = $1`,
        [done.id],
      );
    expect(await born('NULL')).toBe('23514');
    expect(await born('id')).toBe('ok');
    const gone = await sold(t, ['2A']);
    await cancelBooking(gone.id);
    expect(await born(`'${gone.id}'`)).toBe('23514');
  });

  it('aislamiento, permisos y estados: otra empresa 404; tickets.cancel y tickets.exchange; suspendida anula y cambia', async () => {
    const t = await openTrip();
    const t2 = await openTrip();
    const done = await sold(t, ['1A', '1B', '1C']);
    const [one, two] = done.items;
    expectError(await cancelTicket(one.ticket.id, 'Ajena', b), 404, 'NOT_FOUND');
    expectError(await cancelBooking(done.id, 'Ajena', b), 404, 'NOT_FOUND');
    expectError(await exchange(done.id, t2, [[one.id, seat('1A')]], {}, newKey(), b), 404, 'NOT_FOUND');

    const without = async (code: string, fn: () => Promise<void>) => {
      const removed = await seed.query<{ tenant_id: string; role_id: string; permission_id: string }>(
        `DELETE FROM role_permissions rp USING permissions p
          WHERE rp.permission_id = p.id AND p.code = $2 AND rp.tenant_id = $1
        RETURNING rp.tenant_id, rp.role_id, rp.permission_id`,
        [a.id, code],
      );
      const bump = () =>
        seed.query(
          `UPDATE tenant_memberships SET permissions_version = permissions_version + 1 WHERE tenant_id = $1`,
          [a.id],
        );
      await bump();
      try {
        await fn();
      } finally {
        for (const r of removed.rows) {
          await seed.query(
            `INSERT INTO role_permissions (tenant_id, role_id, permission_id) VALUES ($1, $2, $3)`,
            [r.tenant_id, r.role_id, r.permission_id],
          );
        }
        await bump();
      }
    };
    await without('tickets.cancel', async () => {
      expectError(await cancelTicket(one.ticket.id), 403, 'FORBIDDEN');
      expectError(await cancelBooking(done.id), 403, 'FORBIDDEN');
      // Una retención sin pagar sí se anula con bookings.manage.
      const held = await holdSeats(t, ['2A']);
      expect((await cancelBooking(held.id)).status).toBe(200);
    });
    await without('tickets.exchange', async () => {
      expectError(await exchange(done.id, t2, [[one.id, seat('1A')]]), 403, 'FORBIDDEN');
    });

    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 8.4' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expect((await cancelTicket(one.ticket.id)).status).toBe(200);
      expect((await exchange(done.id, t2, [[two.id, seat('1A')]])).status).toBe(201);
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
  });
});
