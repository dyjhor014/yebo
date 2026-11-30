/**
 * Fase 8.6b · Boleto para el pasajero (vista, enlace público) y búsqueda de reservas. PostgreSQL y Redis reales, con
 * `yebo_app` y RLS: lo que se imprime, el enlace (uno por boleto, cifrado, revocable, con vencimiento y sin datos si se
 * cierra), y la búsqueda por código o documento.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import request from 'supertest';
import { boatTemplate, cabin, type LayoutDocument } from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { AppModule } from '../../src/app.module';
import { FieldEncryption } from '../../src/common/crypto/field-encryption';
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

describe('Fase 8.6b · boleto del pasajero y búsqueda', () => {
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

  /** Una reserva ya pagada, con sus boletos. */
  const sold = async (t: OpenTrip, codes: string[], over: object = {}) => {
    const held = await holdSeats(t, codes, over);
    const res = await confirm(held.id, [cash(held.total)]);
    expect([res.status, res.body.error?.message]).toEqual([200, undefined]);
    return res.body as {
      id: string;
      code: string;
      items: { id: string; ticket: { id: string; code: string; qr: string } }[];
    };
  };
  const ticketOf = (b: { items: { ticket: { id: string; code: string; qr: string } }[] }, i = 0) =>
    b.items[i]?.ticket as { id: string; code: string; qr: string };
  const share = (ticketId: string, c: Company = a, userId?: string) =>
    as(c, 'post', `/api/v1/tickets/${ticketId}/link`, {}, userId);
  const revoke = (ticketId: string, c: Company = a, userId?: string) =>
    as(c, 'post', `/api/v1/tickets/${ticketId}/link/revoke`, {}, userId);
  const shareOk = async (ticketId: string) => {
    const res = await share(ticketId);
    expect([res.status, res.body.error?.message]).toEqual([200, undefined]);
    expect(res.body.path).toMatch(/^\/boleto#[A-Za-z0-9_-]{43}$/);
    return (res.body.path as string).split('#')[1] as string;
  };
  /** El pasajero: sin sesión, cookies ni CSRF. */
  const open = (token: unknown, c: Company = a) =>
    http().post('/api/v1/public/tickets').set('Host', c.host).send({ token });
  const GONE = 'Este enlace no es válido o ya venció';
  const search = (body: object, c: Company = a, userId?: string) =>
    as(c, 'post', '/api/v1/booking-desk/search', body, userId);
  const codes = (res: request.Response) => (res.body.bookings as { code: string }[]).map((b) => b.code);
  /** Una persona de la empresa con un único permiso (o ninguno). */
  const clerk = async (email: string, permission: string | null) => {
    const one = async (sql: string, params: unknown[]) =>
      (await seed.query<{ id: string }>(sql, params)).rows[0]?.id as string;
    const userId = await one(
      `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
       VALUES (gen_random_uuid(), $1, 'x', 'Caja', 'ACTIVE', now()) RETURNING id`,
      [email],
    );
    const membershipId = await one(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`,
      [a.id, userId],
    );
    if (permission) {
      const roleId = await one(
        `INSERT INTO roles (id, tenant_id, name, updated_at) VALUES (gen_random_uuid(), $1, $2, now()) RETURNING id`,
        [a.id, `Rol ${email}`],
      );
      await seed.query(
        `INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE code = $3`,
        [a.id, roleId, permission],
      );
      await seed.query(
        `INSERT INTO membership_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)`,
        [a.id, membershipId, roleId],
      );
      await seed.query(
        `UPDATE tenant_memberships SET permissions_version = permissions_version + 1 WHERE id = $1`,
        [membershipId],
      );
    }
    return userId;
  };

  it('vista del boleto: operador, unidad, horas locales del tramo, lugar con su nombre e infante; sin documento completo', async () => {
    const t = await openTrip();
    const infant = {
      person: adult({ givenNames: 'Mateo', lastNames: 'Pérez', sex: 'MALE', birthDate: day(-400) }),
      age: null,
      relationship: 'MOTHER',
    };
    const mother = adult();
    const held = await bookOk(
      bookingBody(t, [
        passenger({ resourceCode: '1A' }, { person: mother, infant }),
        passenger({ zoneCode: 'LIBRE' }),
      ]),
    );
    const done = await confirm(held.id, [cash(held.total)]);
    expect(done.status).toBe(200);
    const view = (await as(a, 'get', `/api/v1/tickets/${ticketOf(done.body).id}`)).body;
    const d = view.travelDate as string;
    const at = (hours: number) =>
      new Date(Date.parse(`${d}T08:00:00Z`) + hours * 3_600_000).toISOString().slice(0, 16);
    expect(view.face).toMatchObject({
      code: ticketOf(done.body).code,
      status: 'ISSUED',
      qr: ticketOf(done.body).qr,
      company: {
        tradeName: 'Empresa bol-a',
        legalName: 'bol-a SAC',
        taxId: expect.stringMatching(/^20\d{9}$/),
      },
      modality: 'RIVER',
      vehicle: { name: 'Lancha 01', registration: 'LANCHA-01-2026' },
      bookingCode: held.code,
      tripCancelled: false,
      origin: 'Pucallpa',
      destination: 'Yurimaguas',
      departureLocal: at(0),
      arrivalLocal: at(36),
      durationMinutes: 2160,
      stops: [
        { seq: 0, name: 'Pucallpa', arrivalLocal: null, departureLocal: at(0) },
        { seq: 1, name: 'Contamana', arrivalLocal: at(12), departureLocal: at(12) },
        { seq: 2, name: 'Yurimaguas', arrivalLocal: at(36), departureLocal: null },
      ],
      infant: { givenNames: 'Mateo', age: 1 },
      place: 'Asiento 1A',
      amount: '80.00',
    });
    expect(JSON.stringify(view)).not.toContain(mother.docNumber);
    expect(view.face.passenger.docNumberMasked.endsWith(mother.docNumber.slice(-4))).toBe(true);
    const zone = (await as(a, 'get', `/api/v1/tickets/${ticketOf(done.body, 1).id}`)).body.face;
    expect(zone.place).not.toBe('LIBRE');
    expect(zone.place.length).toBeGreaterThan(3);
    const cabin = await sold(t, ['C1']);
    const bed = await sold(await openTrip(), ['C1-B1']);
    expect((await as(a, 'get', `/api/v1/tickets/${ticketOf(bed).id}`)).body.face.place).toBe('Cama C1-B1');
    expect((await as(a, 'get', `/api/v1/tickets/${ticketOf(cabin).id}`)).body.face.place).toBe('Camarote C1');
  });

  it('enlace: uno por boleto y el mismo al volver a pedirlo; abre sin sesión y sin identificadores internos', async () => {
    const t = await openTrip();
    const b1 = await sold(t, ['1A', '2A']);
    const [one, two] = [ticketOf(b1), ticketOf(b1, 1)];
    const token = await shareOk(one.id);
    expect(await shareOk(one.id)).toBe(token);
    expect(await shareOk(two.id)).not.toBe(token);
    // Sin relación con el código ni con el QR.
    expect(one.qr).not.toContain(token);
    const res = await open(token);
    expect([res.status, res.body.state]).toEqual([200, 'VALID']);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.ticket.code).toBe(one.code);
    expect(res.body.ticket).toEqual((await as(a, 'get', `/api/v1/tickets/${one.id}`)).body.face);
    const { qr, ...rest } = res.body.ticket;
    expect(qr).toBe(one.qr);
    expect(JSON.stringify(rest)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    // Simultáneas: comparten el mismo.
    const b2 = await sold(t, ['3A']);
    const many = await Promise.all(Array.from({ length: 6 }, () => share(ticketOf(b2).id)));
    expect(many.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(new Set(many.map((r) => r.body.path)).size).toBe(1);
  });

  it('el token no se guarda en claro y su cifrado está ligado a su fila', async () => {
    const b1 = await sold(await openTrip(), ['1A', '2A']);
    const token = await shareOk(ticketOf(b1).id);
    await shareOk(ticketOf(b1, 1).id);
    const rows = await inTenant(
      a,
      async (c) =>
        (
          await c.query<{ id: string; h: Buffer; ct: Buffer; v: number }>(
            `SELECT id, token_hash AS h, token_ciphertext AS ct, key_version AS v FROM ticket_links
              WHERE ticket_id = ANY($1::uuid[])`,
            [b1.items.map((i) => i.ticket.id)],
          )
        ).rows,
    );
    expect(rows).toHaveLength(2);
    const mine = rows.find((r) => r.h.equals(createHash('sha256').update(token).digest()));
    const other = rows.find((r) => r !== mine);
    expect(mine && other).toBeTruthy();
    if (!mine || !other) return;
    expect(mine.ct.includes(Buffer.from(token))).toBe(false);
    const crypto = app.get(FieldEncryption);
    const field = { ciphertext: mine.ct, keyVersion: mine.v };
    expect(crypto.decrypt(field, `ticket_links.token:${mine.id}`).toString()).toBe(token);
    expect(() => crypto.decrypt(field, `ticket_links.token:${other.id}`)).toThrow();
  });

  it('revocar: el enlace deja de abrirse, el siguiente es otro y revocar de nuevo no cambia nada', async () => {
    const b1 = await sold(await openTrip(), ['1A']);
    const id = ticketOf(b1).id;
    const first = await shareOk(id);
    expect((await revoke(id)).body).toEqual({ revoked: true });
    expectError(await open(first), 404, 'NOT_FOUND', GONE);
    expect((await revoke(id)).body).toEqual({ revoked: false });
    const second = await shareOk(id);
    expect(second).not.toBe(first);
    expect((await open(second)).status).toBe(200);
    expectError(await open(first), 404, 'NOT_FOUND', GONE);
  });

  it('anulado o cambiado: avisa sin datos del pasajero ni QR, y ya no se comparte', async () => {
    const t = await openTrip();
    const b1 = await sold(t, ['1A', '2A']);
    const [one, two] = [ticketOf(b1), ticketOf(b1, 1)];
    const tokens = [await shareOk(one.id), await shareOk(two.id)];
    expect((await as(a, 'post', `/api/v1/tickets/${one.id}/cancel`, { reason: 'No viaja' })).status).toBe(
      200,
    );
    const swap = await as(
      a,
      'post',
      `/api/v1/bookings/${b1.id}/exchange`,
      {
        tripId: t.id,
        fromSeq: 0,
        toSeq: 2,
        passengers: [{ itemId: b1.items[1]?.id, place: { resourceCode: '3A' } }],
        reason: 'Cambio de asiento',
      },
      undefined,
      { 'Idempotency-Key': newKey() },
    );
    expect([swap.status, swap.body.error?.message]).toEqual([201, undefined]);
    for (const [token, ticket, status] of [
      [tokens[0], one, 'CANCELLED'],
      [tokens[1], two, 'EXCHANGED'],
    ] as const) {
      const res = await open(token);
      expect([res.status, res.body]).toEqual([
        200,
        { state: 'CLOSED', status, code: ticket.code, company: { tradeName: 'Empresa bol-a' } },
      ]);
      expectError(await share(ticket.id), 409, 'CONFLICT');
    }
    // El nuevo se comparte con su propio enlace; y en la vista del panel, el anulado va sin QR.
    const fresh = await shareOk(ticketOf(swap.body).id);
    expect(tokens).not.toContain(fresh);
    expect((await open(fresh)).body.ticket.place).toBe('Asiento 3A');
    expect((await as(a, 'get', `/api/v1/tickets/${one.id}`)).body.face.qr).toBeNull();
  });

  it('vence 30 días después de la llegada programada; desde entonces no se abre ni se comparte', async () => {
    const t = await openTrip();
    const b1 = await sold(t, ['1A']);
    const id = ticketOf(b1).id;
    const link = (await share(id)).body;
    const token = link.path.split('#')[1];
    const arrival = (await departureMs(t)) + 36 * 3_600_000;
    expect(Date.parse(link.expiresAt)).toBe(arrival + 30 * 86_400_000);
    shiftMs = arrival + 30 * 86_400_000 - 60_000 - Date.now();
    expect((await open(token)).status).toBe(200);
    shiftMs += 120_000;
    expectError(await open(token), 404, 'NOT_FOUND', GONE);
    expectError(await share(id), 409, 'CONFLICT');
  });

  it('no presentado: se ve, sin QR', async () => {
    const t = await openTrip();
    const b1 = await sold(t, ['1A']);
    const token = await shareOk(ticketOf(b1).id);
    shiftMs = (await departureMs(t)) - Date.now();
    expect((await as(a, 'post', `/api/v1/trips/${t.id}/stops/0/depart`)).status).toBe(200);
    const res = await open(token);
    expect([res.status, res.body.ticket.status, res.body.ticket.qr]).toEqual([200, 'NO_SHOW', null]);
    expect((await open(token)).body.ticket.passenger.givenNames).toBe('Rosa María');
  });

  it('aislamiento, formato y límite: otra empresa y un token falso responden igual; se limita por dirección', async () => {
    const b1 = await sold(await openTrip(), ['1A']);
    const id = ticketOf(b1).id;
    const token = await shareOk(id);
    expectError(await open(token, b), 404, 'NOT_FOUND', GONE);
    expectError(await share(id, b), 404, 'NOT_FOUND');
    expectError(await revoke(id, b), 404, 'NOT_FOUND');
    for (const bad of ['', 'x', null, 5, `${token}a`, token.slice(1), 'A'.repeat(43), ticketOf(b1).code]) {
      expectError(await open(bad), 404, 'NOT_FOUND', GONE);
    }
    expectError(await share(randomUUID()), 404, 'NOT_FOUND');
    expectError(await share('no-es'), 404, 'NOT_FOUND');
    const redis = app.get(RedisService).client;
    for (const k of await redis.keys('rl:ticket-link:*')) await redis.set(k, '120', 'KEEPTTL');
    expectError(await open(token), 429, 'RATE_LIMITED');
    const keys = await redis.keys('rl:ticket-link:*');
    if (keys.length > 0) await redis.del(...keys);
    expect((await open(token)).status).toBe(200);
  });

  it('permisos y estados: sin bookings.manage, 403; con él comparte y revoca; suspendida, el pasajero sigue viendo su boleto', async () => {
    const b1 = await sold(await openTrip(), ['1A']);
    const id = ticketOf(b1).id;
    const none = await clerk('nadie@bol-a.pe', null);
    const seller = await clerk('caja@bol-a.pe', 'bookings.manage');
    for (const call of [share(id, a, none), revoke(id, a, none), search({ code: b1.code }, a, none)]) {
      expectError(await call, 403, 'FORBIDDEN');
    }
    expect((await share(id, a, seller)).status).toBe(200);
    expect((await revoke(id, a, seller)).status).toBe(200);
    expect(codes(await search({ code: b1.code }, a, seller))).toEqual([b1.code]);
    const token = await shareOk(id);
    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 8.6b' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expect((await open(token)).status).toBe(200);
      expect((await share(id)).status).toBe(200);
      expect((await search({ code: b1.code })).status).toBe(200);
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
  });

  it('búsqueda: por código de reserva o boleto (con o sin YB y guiones) y por documento del pasajero o del infante', async () => {
    const t = await openTrip();
    const mother = adult();
    const baby = adult({ givenNames: 'Mateo', lastNames: 'Pérez', sex: 'MALE', birthDate: day(-400) });
    const held = await bookOk(
      bookingBody(t, [
        passenger(
          { resourceCode: '1A' },
          { person: mother, infant: { person: baby, age: null, relationship: 'MOTHER' } },
        ),
      ]),
    );
    const paid = (await confirm(held.id, [cash(held.total)])).body;
    const code = ticketOf(paid).code;
    for (const text of [
      held.code,
      held.code.toLowerCase(),
      code,
      `YB-${code.slice(0, 5)}-${code.slice(5)}`,
      ` yb ${code.slice(0, 5)} ${code.slice(5)} `,
    ]) {
      expect([text, codes(await search({ code: text }))]).toEqual([text, [held.code]]);
    }
    expect(codes(await search({ docType: 'DNI', docNumber: mother.docNumber }))).toEqual([held.code]);
    expect(codes(await search({ docType: 'DNI', docNumber: baby.docNumber }))).toEqual([held.code]);
    // Otro viaje de la misma persona: las más recientes primero.
    const t2 = await openTrip();
    const again = await bookOk(bookingBody(t2, [passenger({ resourceCode: '2A' }, { person: mother })]));
    const found = await search({ docType: 'DNI', docNumber: mother.docNumber });
    expect(codes(found)).toEqual([again.code, held.code]);
    expect(found.body.bookings[0]).toMatchObject({ trip: { id: t2.id }, origin: 'Pucallpa', status: 'HOLD' });
    expect(JSON.stringify(found.body)).not.toContain(mother.docNumber);
    // Cambiado: el código del boleto anterior encuentra su reserva.
    expect(codes(await search({ docType: 'DNI', docNumber: '99999999' }))).toEqual([]);
    expect(codes(await search({ code: 'ZZZZZZZZ' }))).toEqual([]);
    expect(codes(await search({ code: held.code }, b))).toEqual([]);
    expect(codes(await search({ docType: 'DNI', docNumber: mother.docNumber }, b))).toEqual([]);
    for (const bad of [{ code: '123' }, { code: 'K7M2PQ9O' }, { docType: 'DNI', docNumber: '12' }, {}]) {
      expectError(await search(bad), 400, 'VALIDATION_FAILED');
    }
  });

  it('reglas de la base: un vigente por boleto, solo se revoca y no se borra; sin acceso del personal de YEBO', async () => {
    const b1 = await sold(await openTrip(), ['1A']);
    const id = ticketOf(b1).id;
    await shareOk(id);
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
    const insert = (
      ticketId: string,
      hash = `decode(repeat('ab', 32), 'hex')`,
      ct = `decode(repeat('cd', 60), 'hex')`,
    ) =>
      run(
        `INSERT INTO ticket_links (id, tenant_id, ticket_id, token_hash, token_ciphertext, key_version, created_by_kind, created_by_id)
         VALUES (gen_random_uuid(), $1, $2, ${hash}, ${ct}, 1, 'MEMBERSHIP', gen_random_uuid())`,
        [a.id, ticketId],
      );
    expect(await insert(id)).toBe('23505');
    await revoke(id);
    expect(await insert(id)).toBe('ok');
    expect(await insert(id, `decode('ab', 'hex')`)).toBe('23514');
    expect(await insert(id, undefined, `decode('cd', 'hex')`)).toBe('23514');
    expect(await insert(randomUUID())).toBe('23503');
    expect(await run(`DELETE FROM ticket_links`)).toBe('42501');
    expect(await run(`UPDATE ticket_links SET token_hash = token_hash`)).toBe('42501');
    await shareOk(id);
    expect(await asOwner(`DELETE FROM ticket_links`)).toBe('42501');
    expect(
      await asOwner(`UPDATE ticket_links SET created_at = now() - interval '1 day' WHERE revoked_at IS NULL`),
    ).toBe('42501');
    expect(
      await run(
        `UPDATE ticket_links SET revoked_at = NULL, revoked_by_kind = NULL, revoked_by_id = NULL WHERE revoked_at IS NOT NULL`,
      ),
    ).toBe('42501');
    expect(await run(`UPDATE ticket_links SET revoked_at = now() WHERE revoked_at IS NULL`)).toBe('23514');
    expect(
      (
        await owner.query(
          `SELECT has_table_privilege('yebo_backoffice', 'ticket_links', 'SELECT') AS b, has_table_privilege('yebo_platform', 'ticket_links', 'SELECT') AS p`,
        )
      ).rows,
    ).toEqual([{ b: false, p: false }]);
  });
});
