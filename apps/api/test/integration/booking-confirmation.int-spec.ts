/**
 * Fase 8.3 · Confirmación con pago y boletos (main-flows F2; F8-Q1, F8-Q6 y F8-Q10; ADR-011). PostgreSQL y Redis
 * reales, con `yebo_app` y RLS:
 * - confirmar una retención solo con el pago completo (uno o varios medios): venta, pasajeros y lugares confirmados
 *   (el vencimiento ya no los libera) y un boleto ISSUED por pasajero con su QR firmado (Ed25519);
 * - idempotencia de la confirmación y doble emisión: reintentos, claves distintas a la vez, la misma clave a la vez;
 * - medios por canal, pasarela no repetida, descuento manual con `sales.discount` en el mostrador;
 * - verificación del QR: válido, alterado, de otra empresa, con otra clave o de un boleto inexistente;
 * - reglas de la base, clave privada cifrada, aislamiento, permisos y estados del tenant.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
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

describe('Fase 8.3 · confirmación con pago y boletos', () => {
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
      await seedPlatformSession(seed, { email: 'boletos@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'boletos', name: 'Boletos' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PASSENGERS', 'AGENCIES'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('bol-a', v.body.id);
    b = await company('bol-b', v.body.id);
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
  // Confirmación (8.3)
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
  const yape = (amount: string, reference = `YP-${(keySeq += 1)}`): Pay => ({
    method: 'WALLET',
    walletBrand: 'YAPE',
    amount,
    reference,
    provider: null,
  });
  const gateway = (amount: string, reference = `ch_${(keySeq += 1)}`): Pay => ({
    method: 'GATEWAY',
    walletBrand: null,
    amount,
    reference,
    provider: 'niubiz',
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
  const decodeQr = (qr: string) => {
    const [prefix, body, sig] = qr.split('.') as [string, string, string];
    return {
      signed: Buffer.from(`${prefix}.${body}`, 'ascii'),
      payload: JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>,
      signature: Buffer.from(sig, 'base64url'),
    };
  };
  /** Un QR firmado con la clave PRIVADA de la empresa (descifrada como lo hace la API): para probar el servidor. */
  const signWithCompanyKey = async (c: Company, payload: Record<string, unknown>) => {
    const row = await inTenant(
      c,
      async (client) =>
        (
          await client.query<{ id: string; ct: Buffer; v: number }>(
            `SELECT id::text, private_key_ciphertext AS ct, key_version AS v FROM ticket_signing_keys
              WHERE status = 'ACTIVE'`,
          )
        ).rows[0],
    );
    const der = app
      .get(FieldEncryption, { strict: false })
      .decrypt(
        { ciphertext: row?.ct as Buffer, keyVersion: row?.v as number },
        `ticket_signing_keys.private_key:${row?.id}`,
      );
    const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    const body = Buffer.from(JSON.stringify({ ...payload, k: row?.id }), 'utf8').toString('base64url');
    return `YB1.${body}.${sign(null, Buffer.from(`YB1.${body}`, 'ascii'), key).toString('base64url')}`;
  };

  it('confirmar: pago completo (efectivo y Yape) → venta, pasajeros y lugares confirmados y un boleto firmado por pasajero', async () => {
    const t = await openTrip();
    const held = await holdSeats(t, ['1A', 'LIBRE']);
    const total = Number(held.total);
    const res = await confirm(held.id, [cash('100'), yape((total - 100).toFixed(2), 'YAPE-778899')]);
    expect([res.status, res.body.error?.message]).toEqual([200, undefined]);
    expect(res.headers['idempotent-replayed']).toBeUndefined();
    const done = res.body;
    expect(done).toMatchObject({
      id: held.id,
      status: 'CONFIRMED',
      holdExpiresAt: held.holdExpiresAt,
      total: held.total,
      sale: {
        status: 'CONFIRMED',
        currency: 'PEN',
        subtotal: held.total,
        discountTotal: '0.00',
        total: held.total,
        paidTotal: held.total,
      },
    });
    expect(done.confirmedAt).not.toBeNull();
    expect(done.sale.code).toMatch(/^[2-9A-HJ-NP-Z]{8}$/);
    expect(
      done.sale.payments.map((p: Pay) => [p.method, p.walletBrand, p.amount, p.reference, p.provider]),
    ).toEqual([
      ['CASH', null, '100.00', null, null],
      ['WALLET', 'YAPE', (total - 100).toFixed(2), 'YAPE-778899', null],
    ]);
    const itemIds = done.items.map((i: { id: string }) => i.id) as string[];
    for (const item of done.items) {
      expect(item).toMatchObject({ status: 'CONFIRMED', discount: '0.00', ticket: { status: 'ISSUED' } });
      expect(item.ticket.code).toMatch(/^[2-9A-HJ-NP-Z]{10}$/);
      expect(item.ticket.qr).toMatch(/^YB1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    }
    expect(new Set(done.items.map((i: { ticket: { code: string } }) => i.ticket.code)).size).toBe(2);
    // Ver la reserva devuelve lo mismo.
    expect((await as(a, 'get', `/api/v1/bookings/${held.id}`)).body).toEqual(done);
    // Inventario: todas sus asignaciones confirmadas (asiento, zona libre y aforo de la unidad).
    const statuses = await allocationStatuses(itemIds);
    expect(statuses).toHaveLength(4);
    expect(new Set(statuses)).toEqual(new Set(['CONFIRMED']));
    // Pasado el vencimiento de la retención, ni el job ni la venta la liberan: está pagada.
    shiftMs = 20 * 60_000;
    await app.get(BookingExpiryRunner).runDue();
    expect((await as(a, 'get', `/api/v1/bookings/${held.id}`)).body.status).toBe('CONFIRMED');
    expect(await freeOf(t, '1A')).toEqual([false, false, true]);
    expectError(await book(bookingBody(t, [passenger({ resourceCode: '1A' })])), 409, 'RESOURCE_UNAVAILABLE');
    shiftMs = 0;

    // El QR está firmado con la clave pública que publica la empresa, y su carga es la del boleto.
    const keys = (await as(a, 'get', '/api/v1/ticket-signing-keys')).body.keys;
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ algorithm: 'Ed25519', status: 'ACTIVE' });
    const publicKey = createPublicKey({
      key: Buffer.from(keys[0].publicKey, 'base64'),
      format: 'der',
      type: 'spki',
    });
    for (const item of done.items) {
      const qr = decodeQr(item.ticket.qr);
      expect(verify(null, qr.signed, publicKey, qr.signature)).toBe(true);
      expect(qr.payload).toEqual({
        v: 1,
        t: a.id,
        k: keys[0].id,
        i: item.ticket.id,
        c: item.ticket.code,
        r: t.id,
        o: 0,
        d: 2,
      });
    }
    // El boleto para imprimir: sin el documento completo.
    const [seat] = done.items;
    const view = await as(a, 'get', `/api/v1/tickets/${seat.ticket.id}`);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({
      id: seat.ticket.id,
      code: seat.ticket.code,
      qr: seat.ticket.qr,
      status: 'ISSUED',
      company: { tradeName: 'Empresa bol-a' },
      booking: { id: held.id, code: held.code },
      trip: { id: t.id },
      fromSeq: 0,
      toSeq: 2,
      origin: 'Pucallpa',
      destination: 'Yurimaguas',
      travelDate: held.travelDate,
      passenger: {
        givenNames: seat.passenger.givenNames,
        docNumberMasked: seat.passenger.docNumberMasked,
        age: seat.passenger.age,
      },
      infant: null,
      resourceCode: '1A',
      zoneCode: null,
      priceClassCode: 'GENERAL',
      currency: 'PEN',
      amount: seat.amount,
      channel: { name: expect.any(String) },
    });
    // Verificar el QR (lo usará el embarque).
    const verified = await as(a, 'post', '/api/v1/tickets/verify', { qr: seat.ticket.qr });
    expect(verified.status).toBe(200);
    expect(verified.body).toMatchObject({
      valid: true,
      ticket: { id: seat.ticket.id, code: seat.ticket.code },
    });
    // Otra venta de la empresa usa la misma clave.
    const other = await confirmOk((await holdSeats(t, ['2A'])).id, [cash('80')]);
    expect(decodeQr(other.items[0].ticket.qr).payload.k).toBe(keys[0].id);
    expect((await as(a, 'get', '/api/v1/ticket-signing-keys')).body.keys).toHaveLength(1);
  });

  it('pago completo: de menos, de más o sin pagos → 400 sin dejar nada; la clave del intento fallido se puede reusar', async () => {
    const t = await openTrip();
    const held = await holdSeats(t, ['1A', '1B']);
    expect(held.total).toBe('160.00');
    const sales = () => count(a, `SELECT count(*)::int AS n FROM sales`);
    const before = await sales();
    const key = newKey();
    expectError(
      await confirm(held.id, [cash('100')], [], key),
      400,
      'VALIDATION_FAILED',
      'Los pagos suman S/ 100.00 y el total es S/ 160.00: se confirma solo con el pago completo',
    );
    expectError(await confirm(held.id, [cash('100'), yape('100')]), 400, 'VALIDATION_FAILED');
    expectError(await confirm(held.id, []), 400, 'VALIDATION_FAILED');
    expect(await sales()).toBe(before);
    expect((await as(a, 'get', `/api/v1/bookings/${held.id}`)).body.status).toBe('HOLD');
    expect(new Set(await allocationStatuses(held.items.map((i: { id: string }) => i.id)))).toEqual(
      new Set(['HELD']),
    );
    // Sin clave o con una clave mal formada, 400.
    expectError(await confirm(held.id, [cash('160')], [], null), 400, 'VALIDATION_FAILED');
    expectError(await confirm(held.id, [cash('160')], [], 'corta'), 400, 'VALIDATION_FAILED');
    // El intento fallido no dejó la clave: la misma clave con el pago completo confirma.
    const ok = await confirm(held.id, [cash('60'), yape('100')], [], key);
    expect([ok.status, ok.body.status]).toEqual([200, 'CONFIRMED']);
    expect(await sales()).toBe((before ?? 0) + 1);
  });

  it('medios por canal: en línea sin efectivo y con pasarela (un pago de la pasarela no se registra dos veces); la pasarela no es del mostrador', async () => {
    const t = await openTrip();
    const online = await holdSeats(t, ['1A'], { channelId: channels.online });
    expectError(
      await confirm(online.id, [cash('80')]),
      400,
      'VALIDATION_FAILED',
      'En la venta en línea no se cobra en efectivo',
    );
    const counter = await holdSeats(t, ['1B']);
    expectError(
      await confirm(counter.id, [gateway('80')]),
      400,
      'VALIDATION_FAILED',
      'La pasarela de pago es solo de la venta en línea',
    );
    // Contrato: la referencia es obligatoria salvo en efectivo; la billetera, con su marca.
    expectError(await confirm(counter.id, [{ ...yape('80'), reference: null }]), 400, 'VALIDATION_FAILED');
    expectError(await confirm(counter.id, [{ ...yape('80'), walletBrand: null }]), 400, 'VALIDATION_FAILED');
    const paid = await confirmOk(online.id, [gateway('80', 'ch_unico_001')]);
    expect(paid.sale.payments[0]).toMatchObject({
      method: 'GATEWAY',
      provider: 'niubiz',
      reference: 'ch_unico_001',
    });
    const again = await holdSeats(t, ['2A'], { channelId: channels.online });
    expectError(
      await confirm(again.id, [gateway('80', 'ch_unico_001')]),
      409,
      'CONFLICT',
      'El pago ch_unico_001 de niubiz ya está registrado',
    );
    // Por la agencia, con tarjeta.
    const agency = await holdSeats(t, ['2B'], { channelId: channels.agency });
    const card = await confirmOk(agency.id, [
      { method: 'CARD', walletBrand: null, amount: '80', reference: 'VOUCHER-123', provider: null },
    ]);
    expect(card.channel.kind).toBe('EXTERNAL_AGENCY');
    expect(card.items[0].ticket.status).toBe('ISSUED');
  });

  it('idempotencia y doble emisión: el reintento devuelve lo mismo; otra clave sobre una confirmada, 409; a la vez, un solo cobro y un boleto por pasajero', async () => {
    const t = await openTrip();
    const held = await holdSeats(t, ['1A', '1B']);
    const key = newKey();
    const first = await confirm(held.id, [cash('160')], [], key);
    expect(first.status).toBe(200);
    const retry = await confirm(held.id, [cash('160')], [], key);
    expect([retry.status, retry.headers['idempotent-replayed']]).toEqual([200, 'true']);
    expect(retry.body).toEqual(first.body);
    expectError(await confirm(held.id, [cash('100'), yape('60')], [], key), 422, 'IDEMPOTENCY_KEY_REUSED');
    expectError(await confirm(held.id, [cash('160')]), 409, 'CONFLICT', 'La reserva ya está confirmada');
    // La clave de reservar no se confunde con la de confirmar (otra operación).
    const sameKeyOtherScope = newKey();
    const another = await book(bookingBody(t, [passenger({ resourceCode: '2A' })]), sameKeyOtherScope);
    expect(another.status).toBe(201);
    expect((await confirm(another.body.id, [cash('80')], [], sameKeyOtherScope)).status).toBe(200);

    // 10 confirmaciones simultáneas con claves distintas: una gana; las demás, 409. Un cobro y un boleto por pasajero.
    const race = await holdSeats(t, ['3A', '3B']);
    const results = await Promise.all(Array.from({ length: 10 }, () => confirm(race.id, [cash('160')])));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(9);
    const raceItems = race.items.map((i: { id: string }) => i.id);
    expect(
      await count(a, `SELECT count(*)::int AS n FROM sale_lines WHERE booking_item_id = ANY($1::uuid[])`, [
        raceItems,
      ]),
    ).toBe(2);
    expect(
      await count(a, `SELECT count(*)::int AS n FROM tickets WHERE booking_item_id = ANY($1::uuid[])`, [
        raceItems,
      ]),
    ).toBe(2);
    // La misma clave a la vez: una confirma y las demás devuelven la misma reserva.
    const twin = await holdSeats(t, ['3E']);
    const twinKey = newKey();
    const twins = await Promise.all(
      Array.from({ length: 5 }, () => confirm(twin.id, [cash('80')], [], twinKey)),
    );
    expect(twins.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(twins.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(4);
    expect(new Set(twins.map((r) => r.body.items[0].ticket.id)).size).toBe(1);
  });

  it('vencida o anulada: no se confirma (409) y no queda venta; sus lugares siguen libres para otro', async () => {
    const t = await openTrip();
    const late = await holdSeats(t, ['1A']);
    shiftMs = 16 * 60_000;
    expectError(
      await confirm(late.id, [cash('80')]),
      409,
      'CONFLICT',
      'La retención ya venció: sus lugares quedaron libres',
    );
    expect(await freeOf(t, '1A')).toEqual([true, true, true]);
    const resold = await holdSeats(t, ['1A']);
    // Expirada por el job, también.
    await app.get(BookingExpiryRunner).runDue();
    expectError(await confirm(late.id, [cash('80')]), 409, 'CONFLICT');
    expect((await confirm(resold.id, [cash('80')])).status).toBe(200);
    shiftMs = 0;
    const cancelled = await holdSeats(t, ['1B']);
    expect(
      (await as(a, 'post', `/api/v1/bookings/${cancelled.id}/cancel`, { reason: 'Cambió de planes' })).status,
    ).toBe(200);
    expectError(await confirm(cancelled.id, [cash('80')]), 409, 'CONFLICT', 'La reserva está anulada');
    expect(
      await count(
        a,
        `SELECT count(*)::int AS n FROM bookings WHERE id = ANY($1::uuid[]) AND sale_id IS NOT NULL`,
        [[late.id, cancelled.id]],
      ),
    ).toBe(0);
    expectError(await confirm(randomUUID(), [cash('80')]), 404, 'NOT_FOUND');
  });

  it('salida (P12): en línea y agencia cierran a la hora programada de la parada de subida; el mostrador, con el margen de la empresa', async () => {
    const t = await openTrip();
    const settings = (counterGraceMinutes: number) =>
      as(a, 'put', '/api/v1/booking-settings', {
        holdMinutes: 15,
        requiredPassengerFields: [],
        infantFareAmount: '0',
        counterGraceMinutes,
      });
    const departures = await inTenant(a, async (c) =>
      (
        await c.query<{ ms: string }>(
          `SELECT (extract(epoch FROM planned_departure_at) * 1000)::bigint::text AS ms FROM trip_stops
              WHERE trip_id = $1 AND planned_departure_at IS NOT NULL ORDER BY seq`,
          [t.id],
        )
      ).rows.map((r) => Number(r.ms)),
    );
    /** Minutos respecto de la salida de la parada (negativo, antes). */
    const at = (seq: number, minutes: number) => {
      shiftMs = (departures[seq] as number) + minutes * 60_000 - Date.now();
    };
    const CLOSED = 'La venta desde Pucallpa cerró: ya pasó su hora de salida';
    const attempt = (seat: string, channelId: string | undefined, over: object = {}) =>
      book(bookingBody(t, [passenger({ resourceCode: seat })], { channelId, ...over }));

    // Sin margen (por defecto): hasta la hora de salida, todos; desde ella, nadie desde esa parada.
    at(0, -1);
    const held = await holdSeats(t, ['1A'], { channelId: channels.online });
    const agencyHeld = await holdSeats(t, ['1B'], { channelId: channels.agency });
    const counterHeld = await holdSeats(t, ['1C']);
    at(0, 1);
    for (const channel of [channels.counter, channels.agency, channels.online]) {
      expectError(await attempt('2A', channel), 409, 'CONFLICT', CLOSED);
    }
    // Retenidas antes de salir, tampoco se confirman después (siguen dentro de sus 15 minutos).
    expectError(await confirm(held.id, [gateway('80')]), 409, 'CONFLICT', CLOSED);
    expectError(await confirm(agencyHeld.id, [yape('80')]), 409, 'CONFLICT', CLOSED);
    const counterKey = newKey();
    expectError(await confirm(counterHeld.id, [cash('80')], [], counterKey), 409, 'CONFLICT', CLOSED);
    // La parada siguiente aún no sale: desde allí se vende por todos los canales.
    expect((await attempt('2B', channels.online, { fromSeq: 1 })).status).toBe(201);

    // Con margen: solo el mostrador, y solo hasta que se cumple.
    expect((await settings(30)).body.counterGraceMinutes).toBe(30);
    expect((await confirm(counterHeld.id, [cash('80')], [], counterKey)).status).toBe(200);
    expectError(await confirm(held.id, [gateway('80')]), 409, 'CONFLICT', CLOSED);
    at(0, 29);
    const lateHeld = await holdSeats(t, ['2C']);
    expectError(await attempt('2D', channels.online), 409, 'CONFLICT', CLOSED);
    expectError(await attempt('2D', channels.agency), 409, 'CONFLICT', CLOSED);
    at(0, 31);
    expectError(await confirm(lateHeld.id, [cash('80')]), 409, 'CONFLICT', CLOSED);
    expectError(await attempt('2D', channels.counter), 409, 'CONFLICT', CLOSED);
    shiftMs = 0;
    expectError(await settings(721), 400, 'VALIDATION_FAILED');
    expect((await settings(0)).status).toBe(200);
  });

  it('descuento manual: con sales.discount, en el mostrador y con motivo; no supera el precio; no en la agencia; sin el permiso, 403', async () => {
    const t = await openTrip();
    const held = await holdSeats(t, ['1A', '1B']);
    const [rosa, otro] = held.items as { id: string }[];
    expectError(
      await confirm(held.id, [cash('70')], [{ itemId: rosa?.id, amount: '90', reason: 'Convenio' }]),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await confirm(held.id, [cash('70')], [{ itemId: randomUUID(), amount: '10', reason: 'Convenio' }]),
      400,
      'VALIDATION_FAILED',
      'El descuento es de un pasajero que no está en la reserva',
    );
    expectError(
      await confirm(held.id, [cash('150')], [{ itemId: rosa?.id, amount: '10', reason: 'no' }]),
      400,
      'VALIDATION_FAILED',
    );
    const done = await confirmOk(
      held.id,
      [cash('130')],
      [{ itemId: rosa?.id, amount: '30', reason: 'Convenio con el colegio' }],
    );
    expect(done.sale).toMatchObject({
      subtotal: '160.00',
      discountTotal: '30.00',
      total: '130.00',
      paidTotal: '130.00',
    });
    expect(done.items.map((i: { discount: string }) => i.discount)).toEqual(['30.00', '0.00']);
    const line = await inTenant(
      a,
      async (c) =>
        (
          await c.query<{ unit: string; discount: string; total: string; reason: string }>(
            `SELECT unit_price::text AS unit, discount::text, line_total::text AS total, discount_reason AS reason
               FROM sale_lines WHERE booking_item_id = $1`,
            [rosa?.id],
          )
        ).rows,
    );
    expect(line).toEqual([
      { unit: '80.00', discount: '30.00', total: '50.00', reason: 'Convenio con el colegio' },
    ]);
    expect((await as(a, 'get', `/api/v1/tickets/${done.items[0].ticket.id}`)).body.amount).toBe('50.00');
    expect(otro).toBeDefined();
    // Todo con descuento: sin pagos.
    const free = await holdSeats(t, ['2A']);
    const gift = await confirmOk(
      free.id,
      [],
      [{ itemId: free.items[0].id, amount: '80', reason: 'Cortesía de gerencia' }],
    );
    expect(gift.sale).toMatchObject({ total: '0.00', paidTotal: '0.00', payments: [] });
    // En la agencia, no.
    const agency = await holdSeats(t, ['2B'], { channelId: channels.agency });
    expectError(
      await confirm(
        agency.id,
        [cash('70')],
        [{ itemId: agency.items[0].id, amount: '10', reason: 'Convenio' }],
      ),
      400,
      'VALIDATION_FAILED',
      'El descuento manual es solo de la venta en el mostrador',
    );
    // Sin el permiso sales.discount (se quita al rol Administrador durante la prueba): 403; sin descuento, confirma.
    const removed = await seed.query(
      `DELETE FROM role_permissions rp USING permissions p
        WHERE rp.permission_id = p.id AND p.code = 'sales.discount' AND rp.tenant_id = $1
        RETURNING rp.tenant_id, rp.role_id, rp.permission_id`,
      [a.id],
    );
    try {
      const noPerm = await holdSeats(t, ['3A']);
      expectError(
        await confirm(
          noPerm.id,
          [cash('70')],
          [{ itemId: noPerm.items[0].id, amount: '10', reason: 'Convenio' }],
        ),
        403,
        'FORBIDDEN',
      );
      expect((await confirm(noPerm.id, [cash('80')])).status).toBe(200);
    } finally {
      for (const r of removed.rows) {
        await seed.query(
          `INSERT INTO role_permissions (tenant_id, role_id, permission_id) VALUES ($1, $2, $3)`,
          [r.tenant_id, r.role_id, r.permission_id],
        );
      }
    }
  });

  it('QR: alterado, de otra empresa, con una clave que no existe, de un boleto inexistente o sin formato → valid:false con su motivo', async () => {
    const t = await openTrip();
    const done = await confirmOk((await holdSeats(t, ['1A'])).id, [cash('80')]);
    const ticket = done.items[0].ticket;
    const check = async (c: Company, qr: string) =>
      (await as(c, 'post', '/api/v1/tickets/verify', { qr })).body;
    expect(await check(a, ticket.qr)).toMatchObject({ valid: true });
    // Alterado: otro tramo con la firma original.
    const { payload, signature } = decodeQr(ticket.qr);
    const tampered = `YB1.${Buffer.from(JSON.stringify({ ...payload, d: 3 })).toString('base64url')}.${signature.toString('base64url')}`;
    expect(await check(a, tampered)).toMatchObject({ valid: false, reason: 'BAD_SIGNATURE' });
    // Firma de un bit distinto.
    const flipped = Buffer.from(signature);
    flipped[10] = (flipped[10] as number) ^ 0x40;
    expect(
      await check(a, `${ticket.qr.split('.').slice(0, 2).join('.')}.${flipped.toString('base64url')}`),
    ).toMatchObject({
      valid: false,
      reason: 'BAD_SIGNATURE',
    });
    // En otra empresa.
    expect(await check(b, ticket.qr)).toMatchObject({ valid: false, reason: 'OTHER_COMPANY' });
    // Con una clave que la empresa no tiene.
    const unknown = `YB1.${Buffer.from(JSON.stringify({ ...payload, k: randomUUID() })).toString('base64url')}.${signature.toString('base64url')}`;
    expect(await check(a, unknown)).toMatchObject({ valid: false, reason: 'UNKNOWN_KEY' });
    // Bien firmado con la clave de la empresa, pero de un boleto que no existe o con otros datos.
    expect(await check(a, await signWithCompanyKey(a, { ...payload, i: randomUUID() }))).toMatchObject({
      valid: false,
      reason: 'NOT_FOUND',
    });
    expect(await check(a, await signWithCompanyKey(a, { ...payload, d: 3 }))).toMatchObject({
      valid: false,
      reason: 'NOT_FOUND',
    });
    expect(await check(a, await signWithCompanyKey(a, payload))).toMatchObject({ valid: true });
    // Sin formato.
    for (const qr of ['hola', `YB1.${ticket.qr.split('.')[1]}`, ticket.qr.replace('YB1.', 'YB2.')]) {
      expect(await check(a, qr)).toMatchObject({ valid: false, reason: 'MALFORMED' });
    }
    expectError(await as(a, 'post', '/api/v1/tickets/verify', { qr: '' }), 400, 'VALIDATION_FAILED');
  });

  it('reglas de la base: una línea y un boleto vigentes por pasajero, boleto solo de un confirmado, montos fijos, venta pagada, clave privada cifrada y privilegios', async () => {
    const t = await openTrip();
    const done = await confirmOk((await holdSeats(t, ['1A'])).id, [cash('50'), yape('30')]);
    const held = await holdSeats(t, ['1B']);
    const itemId = done.items[0].id as string;
    const run = (sql: string, params: unknown[] = []) => inTenant(a, (c) => pgError(c.query(sql, params)));
    const asOwner = async (sql: string, params: unknown[] = []) => {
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
    const copyTicket = (item: string) =>
      run(
        `INSERT INTO tickets (id, tenant_id, booking_item_id, code, signing_key_id, qr_payload_version, qr_signature,
           issued_at, issued_by_kind, issued_by_id)
         SELECT gen_random_uuid(), tenant_id, $2, 'ZZZZZZZZZZ', signing_key_id, qr_payload_version, qr_signature,
           issued_at, issued_by_kind, issued_by_id FROM tickets WHERE booking_item_id = $1`,
        [itemId, item],
      );
    // Doble emisión: un boleto vigente por pasajero; y solo de un pasajero confirmado.
    expect(await copyTicket(itemId)).toBe('23505');
    expect(await copyTicket(held.items[0].id)).toBe('23514');
    // Una línea activa por pasajero.
    expect(
      await run(
        `INSERT INTO sale_lines (id, tenant_id, sale_id, concept, description, unit_price, line_total, booking_item_id)
         SELECT gen_random_uuid(), tenant_id, sale_id, concept, description, unit_price, line_total, booking_item_id
           FROM sale_lines WHERE booking_item_id = $1`,
        [itemId],
      ),
    ).toBe('23505');
    // Venta confirmada: pagada por completo y con el total que cuadra.
    const sale = (paid: string, total = '80') =>
      run(
        `INSERT INTO sales (id, tenant_id, code, channel_id, status, subtotal, total, paid_total, created_by_kind,
           created_by_id)
         SELECT gen_random_uuid(), tenant_id, 'ZZZZZZZZ', channel_id, 'CONFIRMED', 80, ${total}, ${paid},
           created_by_kind, created_by_id FROM sales WHERE id = $1`,
        [done.sale.id],
      );
    expect(await sale('50')).toBe('23514');
    expect(await sale('70', '70')).toBe('23514');
    expect(await sale('80')).toBe('ok');
    // Pagos: la referencia salvo en efectivo; la billetera con su marca; monto positivo.
    const payment = (method: string, brand: string, ref: string, amount = '10') =>
      run(
        `INSERT INTO payments (id, tenant_id, method, wallet_brand, amount, reference, received_by_kind, received_by_id,
           received_at)
         VALUES (gen_random_uuid(), $1, '${method}', ${brand}, ${amount}, ${ref}, 'MEMBERSHIP', gen_random_uuid(), now())`,
        [a.id],
      );
    expect(await payment('CARD', 'NULL', 'NULL')).toBe('23514');
    expect(await payment('WALLET', 'NULL', `'123'`)).toBe('23514');
    expect(await payment('CASH', `'YAPE'`, 'NULL')).toBe('23514');
    expect(await payment('CASH', 'NULL', 'NULL', '0')).toBe('23514');
    expect(await payment('CASH', 'NULL', 'NULL')).toBe('ok');
    // yebo_app no cambia ni borra montos, pagos ni boletos.
    expect(await run(`UPDATE sales SET total = 1 WHERE id = $1`, [done.sale.id])).toBe('42501');
    expect(await run(`UPDATE payments SET amount = 1`)).toBe('42501');
    expect(await run(`UPDATE tickets SET code = 'ZZZZZZZZZZ'`)).toBe('42501');
    // Desde la 8.4 sí anula boletos, pero no el de un pasajero confirmado (trigger).
    expect(await run(`UPDATE tickets SET status = 'CANCELLED'`)).toBe('23514');
    expect(await run(`DELETE FROM tickets`)).toBe('42501');
    expect(await run(`UPDATE ticket_signing_keys SET status = 'RETIRED', retired_at = now()`)).toBe('42501');
    // La venta de la reserva solo se pone al confirmar.
    expect(await run(`UPDATE bookings SET sale_id = NULL WHERE id = $1`, [done.id])).toBe('23514');
    expect(
      await run(
        `UPDATE bookings SET sale_id = $2, confirmed_at = now(), confirmed_by_kind = 'MEMBERSHIP',
           confirmed_by_id = gen_random_uuid() WHERE id = $1`,
        [held.id, done.sale.id],
      ),
    ).toBe('23514');
    // Con el dueño, los triggers siguen: nada fijo cambia ni se borra.
    expect(await asOwner(`UPDATE sales SET total = 1, subtotal = 1 WHERE id = $1`, [done.sale.id])).toBe(
      '23514',
    );
    expect(await asOwner(`DELETE FROM sales WHERE id = $1`, [done.sale.id])).toBe('42501');
    expect(await asOwner(`UPDATE payments SET amount = 99`)).toBe('23514');
    expect(await asOwner(`UPDATE payments SET status = 'REVERSED'`)).toBe('ok');
    expect(await asOwner(`DELETE FROM payment_allocations`)).toBe('42501');
    expect(await asOwner(`UPDATE sale_lines SET discount = 1`)).toBe('23514');
    expect(await asOwner(`UPDATE tickets SET code = 'ZZZZZZZZZZ'`)).toBe('23514');
    expect(await asOwner(`DELETE FROM tickets`)).toBe('42501');
    expect(await asOwner(`UPDATE ticket_signing_keys SET public_key = public_key || '\\x00'::bytea`)).toBe(
      '23514',
    );
    expect(await asOwner(`DELETE FROM ticket_signing_keys`)).toBe('42501');
    // Una sola clave vigente por empresa.
    expect(
      await run(
        `INSERT INTO ticket_signing_keys (id, tenant_id, public_key, private_key_ciphertext, key_version)
         SELECT gen_random_uuid(), tenant_id, public_key, private_key_ciphertext, key_version FROM ticket_signing_keys`,
      ),
    ).toBe('23505');
    // La clave privada solo cifrada y ligada a su fila (AAD): en claro no es una clave PKCS#8.
    const key = await inTenant(
      a,
      async (c) =>
        (
          await c.query<{ id: string; ct: Buffer; v: number }>(
            `SELECT id::text, private_key_ciphertext AS ct, key_version AS v FROM ticket_signing_keys`,
          )
        ).rows[0],
    );
    expect(() => createPrivateKey({ key: key?.ct as Buffer, format: 'der', type: 'pkcs8' })).toThrow();
    const fe = app.get(FieldEncryption, { strict: false });
    expect(() =>
      fe.decrypt(
        { ciphertext: key?.ct as Buffer, keyVersion: key?.v as number },
        `ticket_signing_keys.private_key:${randomUUID()}`,
      ),
    ).toThrow();
    // El panel de YEBO no ve ventas, pagos ni boletos.
    const { rows } = await owner.query<{ t: string; can: boolean }>(
      `SELECT t, has_table_privilege('yebo_backoffice', t, 'SELECT') AS can
         FROM unnest(ARRAY['sales', 'sale_lines', 'payments', 'payment_allocations', 'tickets',
                           'ticket_signing_keys']) t`,
    );
    expect(rows.filter((r) => r.can)).toEqual([]);
  });

  it('aislamiento: otra empresa no confirma, no ve el boleto ni sus claves; RLS sin filas ajenas', async () => {
    const t = await openTrip();
    const held = await holdSeats(t, ['1A']);
    expectError(await confirm(held.id, [cash('80')], [], newKey(), b), 404, 'NOT_FOUND');
    const done = await confirmOk(held.id, [cash('80')]);
    expectError(await as(b, 'get', `/api/v1/tickets/${done.items[0].ticket.id}`), 404, 'NOT_FOUND');
    expect((await as(b, 'get', '/api/v1/ticket-signing-keys')).body.keys).toEqual([]);
    for (const table of [
      'sales',
      'sale_lines',
      'payments',
      'payment_allocations',
      'tickets',
      'ticket_signing_keys',
    ]) {
      expect(await count(b, `SELECT count(*)::int AS n FROM ${table}`)).toBe(0);
    }
  });

  it('permisos y estados: sin bookings.manage → 403; sin sesión → 401; suspendida no confirma, pero ve y verifica sus boletos', async () => {
    const t = await openTrip();
    const done = await confirmOk((await holdSeats(t, ['1A'])).id, [cash('80')]);
    const ticket = done.items[0].ticket;
    const held = await holdSeats(t, ['1B']);
    const userId = (
      await seed.query<{ id: string }>(
        `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
         VALUES (gen_random_uuid(), 'cajera@bol-a.pe', 'x', 'Cajera', 'ACTIVE', now()) RETURNING id`,
      )
    ).rows[0]?.id as string;
    await seed.query(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now())`,
      [a.id, userId],
    );
    expectError(await confirm(held.id, [cash('80')], [], newKey(), a, userId), 403, 'FORBIDDEN');
    expectError(await as(a, 'get', `/api/v1/tickets/${ticket.id}`, undefined, userId), 403, 'FORBIDDEN');
    expectError(await as(a, 'post', '/api/v1/tickets/verify', { qr: ticket.qr }, userId), 403, 'FORBIDDEN');
    expect((await http().get(`/api/v1/tickets/${ticket.id}`).set('Host', a.host)).status).toBe(401);

    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 8.3' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expectError(await confirm(held.id, [cash('80')]), 403, 'TENANT_RESTRICTED');
      expect((await as(a, 'get', `/api/v1/tickets/${ticket.id}`)).status).toBe(200);
      expect((await as(a, 'post', '/api/v1/tickets/verify', { qr: ticket.qr })).body.valid).toBe(true);
      expect(
        (await as(a, 'post', `/api/v1/bookings/${held.id}/cancel`, { reason: 'Empresa suspendida' })).status,
      ).toBe(200);
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
  });
});
