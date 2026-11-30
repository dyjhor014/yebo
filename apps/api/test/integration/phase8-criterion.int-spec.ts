/**
 * Criterio de aceptación de la Fase 8 (plan, etapa 8.7): «venta multicanal sin doble venta bajo concurrencia».
 *
 * Por la API de la empresa, en la CI: DOS instancias de la API (dos grupos de conexiones sobre el mismo PostgreSQL y
 * Redis) y cuatro vendedores que solo tienen permisos de venta: dos mostradores de sucursales distintas, una agencia y el
 * canal en línea. Compiten por los mismos lugares y cupos de la lancha y el bus de dos pisos de la 6.6. Las cifras
 * esperadas están escritas a mano.
 *
 * Después de cada prueba, la auditoría mira la base con el rol que salta RLS y NO usa los contadores del motor: cuenta a
 * los pasajeros vendidos por lugar y por tramo, y compara con el plano. La mitad de las pantallas: E2E 19-criterio-fase8.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { LayoutDocument } from '@yebo/contracts';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/common/http/configure-app';
import { parseEnv } from '../../src/config/env';
import { RedisService } from '../../src/infrastructure/redis/redis.service';
import { PERMISSION_CODES } from '../../src/modules/access/permission-catalog';
import { BookingExpiryRunner } from '../../src/modules/bookings/booking-expiry.runner';
import { Clock } from '../../src/modules/identity/clock';
import { SessionService } from '../../src/modules/identity/session.service';
import { bus, lancha } from '../support/criterion-layouts';
import { RESET_TENANT_DATA, testBypassPool, testPool } from '../support/db';
import { STAFF_CSRF, seedPlatformSession } from '../support/platform-session';

const DB = 'yebo_test';
const ADMIN = 'admin.yebo.pe';
const HUB = 'cuentas.yebo.pe';
const CSRF = 'csrf-de-prueba-0123456789abcdef';
const PASSWORD = 'rios-claros-del-amazonas-2026';
const RUC = '20100047218';

type Method = 'get' | 'put' | 'post';
type Res = request.Response;
type Trip = { id: string; pools: Record<string, string> };
type PlaceRef = { resourceCode: string } | { zoneCode: string };
type Board = {
  personsFree: number;
  zones: {
    code: string;
    places: { code: string; free: boolean; asUnit: boolean; price: string | null }[];
    pooled: { free: number; price: string | null } | null;
  }[];
};
const SELLERS = ['mostradorPucallpa', 'mostradorIquitos', 'agencia', 'enLinea'] as const;
type Seller = (typeof SELLERS)[number];

/** Reloj de las dos instancias, con un desplazamiento que mueve la prueba del vencimiento. */
let shiftMs = 0;
const clock = { now: () => new Date(Date.now() + shiftMs) };

const day = (offset: number) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
  return new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
};
const times = <T>(n: number, fn: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => fn(i));
/** Pseudoaleatorio con semilla (mulberry32): lo que intenta cada vendedor se puede repetir. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const PLACES = {
  pucallpa: { name: 'Puerto Pucallpa', kind: 'PORT', lat: -8.3791, lng: -74.5539 },
  contamana: { name: 'Contamana', kind: 'PORT', lat: -7.3352, lng: -75.0094 },
  yurimaguas: { name: 'Yurimaguas', kind: 'LANDING', lat: -5.8984, lng: -76.0911 },
  iquitos: { name: 'Iquitos', kind: 'PORT', lat: -3.7491, lng: -73.2472 },
  terminal: { name: 'Terminal Pucallpa', kind: 'TERMINAL', lat: -8.3929, lng: -74.5826 },
  aguaytia: { name: 'Aguaytía', kind: 'TERMINAL', lat: -9.0367, lng: -75.5089 },
  tingo: { name: 'Tingo María', kind: 'TERMINAL', lat: -9.2953, lng: -75.9975 },
} as const;
type Place = keyof typeof PLACES;

let docSeq = 40000000;
const person = (over: object = {}) => ({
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
const passenger = (place: PlaceRef, over: object = {}) => ({
  person: person(),
  age: null,
  place,
  minor: null,
  infant: null,
  pregnancy: null,
  ...over,
});
const seat = (resourceCode: string): PlaceRef => ({ resourceCode });
const LIBRE: PlaceRef = { zoneCode: 'LIBRE' };
const withInfant = () => ({
  infant: {
    person: person({
      givenNames: 'Mateo',
      docType: 'BIRTH_CERT',
      docNumber: `PN${(docSeq += 1)}`,
      birthDate: day(-400),
      sex: 'MALE',
    }),
    age: null,
    relationship: 'MOTHER',
  },
});

describe('Fase 8 · criterio de aceptación: venta multicanal sin doble venta bajo concurrencia', () => {
  const apps: NestExpressApplication[] = [];
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let host = '';
  let tenantId = '';
  let adminUserId = '';
  const userOf = {} as Record<Seller, string>;
  const channelOf = {} as Record<Seller, string>;
  /** Sesiones abiertas antes de cada carrera: así todas las peticiones salen a la vez. */
  const cookies = new Map<string, string>();
  const loc = {} as Record<Place, string>;
  const vehicle = { lancha: '', bus: '' };
  const route = { rio: '', carretera: '' };
  const trips: string[] = [];

  let turn = 0;
  /** Cada petición va a la otra instancia de la API. */
  const http = () => request((apps[(turn += 1) % apps.length] as NestExpressApplication).getHttpServer());
  const asStaff = (method: 'get' | 'post', path: string, body?: object) => {
    let req = http()[method](path).set('Host', ADMIN).set('Cookie', staff);
    if (method !== 'get') req = req.set('X-CSRF-Token', STAFF_CSRF);
    return body ? req.send(body) : req;
  };
  const login = async (userId: string) => {
    const sessions = (apps[0] as NestExpressApplication).get(SessionService);
    const identity = (await sessions.createIdentitySession({ userId, authMethods: ['pwd'] })).id;
    const token = (await sessions.openTenantSession({ identitySessionId: identity, host })).accessToken;
    cookies.set(userId, `__Host-yebo_at=${token}; __Host-yebo_csrf=${CSRF}`);
  };
  const call = async (
    userId: string,
    method: Method,
    path: string,
    body?: object,
    key?: string,
  ): Promise<Res> => {
    const agent = http();
    let req = agent[method](path)
      .set('Host', host)
      .set('Cookie', cookies.get(userId) as string);
    if (method !== 'get') req = req.set('X-CSRF-Token', CSRF);
    if (key !== undefined) req = req.set('Idempotency-Key', key);
    return body ? req.send(body) : req;
  };
  const ok = async (method: Method, path: string, body?: object, status = 201) => {
    const res = await call(adminUserId, method, path, body);
    if (res.status !== status) throw new Error(`${path} → ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
  };

  // --- Ventas ----------------------------------------------------------------------------------------------------
  let keySeq = 0;
  const newKey = () => `criterio8-${Date.now()}-${(keySeq += 1)}`;
  const bookBody = (seller: Seller, t: Trip, fromSeq: number, toSeq: number, passengers: object[]) => ({
    channelId: channelOf[seller],
    tripId: t.id,
    fromSeq,
    toSeq,
    passengers,
  });
  const send = (seller: Seller, body: object, key = newKey()) =>
    call(userOf[seller], 'post', '/api/v1/bookings', body, key);
  const book = (
    seller: Seller,
    t: Trip,
    fromSeq: number,
    toSeq: number,
    places: PlaceRef[],
    over: object = {},
  ) =>
    send(
      seller,
      bookBody(
        seller,
        t,
        fromSeq,
        toSeq,
        places.map((p) => passenger(p, over)),
      ),
    );
  let refSeq = 0;
  /** El medio de pago propio de cada canal. */
  const payment = (seller: Seller, amount: string, reference = `op-${(refSeq += 1)}`) =>
    seller === 'enLinea'
      ? { method: 'GATEWAY', walletBrand: null, amount, reference, provider: 'niubiz' }
      : seller === 'agencia'
        ? { method: 'CARD', walletBrand: null, amount, reference, provider: null }
        : { method: 'CASH', walletBrand: null, amount, reference: null, provider: null };
  const confirm = (seller: Seller, b: { id: string; total: string }, key = newKey(), reference?: string) =>
    call(
      userOf[seller],
      'post',
      `/api/v1/bookings/${b.id}/confirm`,
      { payments: [payment(seller, b.total, reference)], discounts: [] },
      key,
    );
  const sell = async (seller: Seller, t: Trip, fromSeq: number, toSeq: number, places: PlaceRef[]) => {
    const held = await book(seller, t, fromSeq, toSeq, places);
    expect([held.status, held.body.error?.message]).toEqual([201, undefined]);
    const paid = await confirm(seller, held.body);
    expect([paid.status, paid.body.error?.message]).toEqual([200, undefined]);
    return paid.body;
  };
  const outcome = (r: Res) => (r.status < 400 ? String(r.status) : `${r.status} ${r.body.error?.code}`);
  const tally = (rs: Res[]) =>
    rs.reduce<Record<string, number>>((acc, r) => ({ ...acc, [outcome(r)]: (acc[outcome(r)] ?? 0) + 1 }), {});
  const won = (rs: Res[]) => rs.filter((r) => r.status === 201);
  const messages = (rs: Res[]) => [
    ...new Set(rs.filter((r) => r.status >= 400).map((r) => r.body.error?.message as string)),
  ];
  const availability = async (t: Trip) =>
    (await ok('get', `/api/v1/trips/${t.id}/availability`, undefined, 200)) as {
      resources: { code: string; free: boolean[] }[];
      pools: { id: string; used: number[]; free: number[] }[];
    };
  const usedOf = async (t: Trip, key: string) =>
    (await availability(t)).pools.find((p) => p.id === t.pools[key])?.used;

  let tripSeq = 0;
  const openTrip = async (kind: 'lancha' | 'bus'): Promise<Trip> => {
    tripSeq += 1;
    const trip = await ok('post', '/api/v1/trips', {
      routeId: kind === 'lancha' ? route.rio : route.carretera,
      departureLocal: `${day(4 * tripSeq + 1)}T08:00`,
      vehicleId: vehicle[kind],
      layout: null,
      minPassengers: null,
      confirmationDeadlineLocal: null,
    });
    const opened = await ok('post', `/api/v1/trips/${trip.id}/open`, undefined, 200);
    const pools: Record<string, string> = {};
    for (const p of opened.inventory.pools as { id: string; zoneCode: string | null; dimension: string }[]) {
      pools[`${p.zoneCode ?? 'UNIDAD'}:${p.dimension}`] = p.id;
    }
    trips.push(trip.id);
    return { id: trip.id, pools };
  };

  // --- Auditoría -------------------------------------------------------------------------------------------------
  const rows = async <T extends object>(sql: string) => (await seed.query<T>(sql, [trips])).rows;
  /** Reservas vivas: retenidas sin vencer (según el reloj de la prueba) o confirmadas. */
  const LIVE = `i.trip_id = ANY($1::uuid[]) AND i.status IN ('HELD', 'CONFIRMED')`;
  async function audit() {
    // 1) Doble venta, sin mirar el motor: dos pasajeros vivos en el mismo lugar (o en un camarote y una de sus camas)
    //    con tramos que se cruzan.
    const doubles = await rows(
      `SELECT x.trip_id, x.resource_code AS a, y.resource_code AS b
         FROM (SELECT i.*, r.id AS rid, r.parent_trip_resource_id AS parent FROM booking_items i
                 JOIN trip_resources r ON r.trip_id = i.trip_id AND r.code = i.resource_code WHERE ${LIVE}) x
         JOIN (SELECT i.*, r.id AS rid, r.parent_trip_resource_id AS parent FROM booking_items i
                 JOIN trip_resources r ON r.trip_id = i.trip_id AND r.code = i.resource_code WHERE ${LIVE}) y
           ON y.trip_id = x.trip_id AND y.id <> x.id AND (y.rid = x.rid OR y.parent = x.rid)
          AND int4range(x.origin_seq, x.destination_seq) && int4range(y.origin_seq, y.destination_seq)`,
    );
    expect(doubles).toEqual([]);
    // 2) Aforo y zonas: personas vivas (con sus infantes en brazos, en el aforo) por tramo, frente al plano.
    const over = await rows(
      `WITH seg AS (
         SELECT p.trip_id, p.scope::text AS scope, p.zone_code, p.capacity, u.segment_seq
           FROM trip_capacity_pools p JOIN trip_pool_segment_usage u ON u.pool_id = p.id
          WHERE p.trip_id = ANY($1::uuid[]) AND p.dimension = 'PERSONS')
       SELECT seg.*, count(i.id) AS sold FROM seg
         JOIN (SELECT i.trip_id, i.id, i.zone_code, i.resource_code, i.origin_seq, i.destination_seq, false AS infant
                 FROM booking_items i WHERE ${LIVE}
               UNION ALL
               SELECT i.trip_id, i.id, NULL, NULL, i.origin_seq, i.destination_seq, true
                 FROM booking_items i JOIN booking_item_infants f ON f.booking_item_id = i.id WHERE ${LIVE}) i
           ON i.trip_id = seg.trip_id AND seg.segment_seq >= i.origin_seq AND seg.segment_seq < i.destination_seq
          AND (seg.scope <> 'ZONE' OR (i.zone_code = seg.zone_code AND i.resource_code IS NULL))
        GROUP BY seg.trip_id, seg.scope, seg.zone_code, seg.capacity, seg.segment_seq
       HAVING count(i.id) > seg.capacity`,
    );
    expect(over).toEqual([]);
    // 3) Contadores = suma de lo asignado y, en el aforo, también = las personas vivas contadas arriba.
    const [counters] = await rows<{ rows: number; wrong: number }>(
      `SELECT count(*)::int AS rows, count(*) FILTER (WHERE u.used <> x.expected OR u.used > p.capacity)::int AS wrong
         FROM trip_pool_segment_usage u JOIN trip_capacity_pools p ON p.id = u.pool_id
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(a.quantity), 0) AS expected FROM pool_allocations a
           WHERE a.pool_id = u.pool_id AND a.status <> 'RELEASED' AND a.stop_range @> u.segment_seq) x
        WHERE p.trip_id = ANY($1::uuid[])`,
    );
    expect(counters?.wrong).toBe(0);
    // 6 cupos × 3 tramos en cada lancha y 3 × 2 en cada bus: la comprobación no pasa en vacío.
    expect(counters?.rows).toBeGreaterThanOrEqual(trips.length * 6);
    const aforo = await rows(
      `SELECT p.trip_id, u.segment_seq, u.used::int AS used, x.people::int AS people
         FROM trip_capacity_pools p JOIN trip_pool_segment_usage u ON u.pool_id = p.id
        CROSS JOIN LATERAL (
          SELECT count(i.id) + count(f.booking_item_id) AS people FROM booking_items i
            LEFT JOIN booking_item_infants f ON f.booking_item_id = i.id
           WHERE i.trip_id = p.trip_id AND i.status IN ('HELD', 'CONFIRMED')
             AND u.segment_seq >= i.origin_seq AND u.segment_seq < i.destination_seq) x
        WHERE p.trip_id = ANY($1::uuid[]) AND p.scope = 'VEHICLE' AND p.dimension = 'PERSONS' AND u.used <> x.people`,
    );
    expect(aforo).toEqual([]);
    // 4) Un boleto vigente por pasajero confirmado, y ninguno para quien no lo está.
    const tickets = await rows(
      `SELECT i.id, i.status::text AS status, count(t.id)::int AS issued
         FROM booking_items i LEFT JOIN tickets t ON t.booking_item_id = i.id AND t.status = 'ISSUED'
        WHERE i.trip_id = ANY($1::uuid[]) GROUP BY i.id, i.status
       HAVING count(t.id) <> CASE WHEN i.status = 'CONFIRMED' THEN 1 ELSE 0 END`,
    );
    expect(tickets).toEqual([]);
    // 5) Cada pasajero confirmado tiene su lugar o cupo asignado y confirmado; ningún liberado conserva el suyo.
    const unplaced = await rows(
      `SELECT i.id, i.status::text AS status FROM booking_items i
        WHERE i.trip_id = ANY($1::uuid[]) AND (i.status = 'CONFIRMED') <> EXISTS (
          SELECT 1 FROM pool_allocations a WHERE a.holder_id = i.id AND a.status = 'CONFIRMED')`,
    );
    expect(unplaced).toEqual([]);
    const leftovers = await rows(
      `SELECT i.id FROM booking_items i JOIN resource_allocations a ON a.holder_id = i.id AND a.status <> 'RELEASED'
        WHERE i.trip_id = ANY($1::uuid[]) AND i.status NOT IN ('HELD', 'CONFIRMED')`,
    );
    expect(leftovers).toEqual([]);
    // 6) El dinero: cada venta tiene el canal de su reserva, está pagada justo una vez y suma sus líneas.
    const money = await rows(
      `SELECT s.code FROM sales s
         JOIN (SELECT DISTINCT b.sale_id, b.channel_id FROM bookings b JOIN booking_items i ON i.booking_id = b.id
                WHERE i.trip_id = ANY($1::uuid[]) AND b.sale_id IS NOT NULL) b ON b.sale_id = s.id
        WHERE s.channel_id <> b.channel_id OR s.paid_total <> s.total
           OR s.paid_total <> (SELECT sum(a.amount) FROM payment_allocations a WHERE a.sale_id = s.id)
           OR s.subtotal - s.discount_total <> (SELECT sum(l.line_total) FROM sale_lines l
                                                 WHERE l.sale_id = s.id AND l.replaces_line_id IS NULL)`,
    );
    expect(money).toEqual([]);
  }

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
    for (let i = 0; i < 2; i += 1) {
      const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(Clock)
        .useValue(clock)
        .compile();
      const nest = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
      configureApp(nest, parseEnv(process.env), { swagger: false });
      await nest.listen(0, '127.0.0.1');
      apps.push(nest);
    }
    const redis = (apps[0] as NestExpressApplication).get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length > 0) await redis.client.del(...keys);
    staff = (
      await seedPlatformSession(seed, { email: 'criterio8@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'multicanal', name: 'Multicanal' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 10,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PASSENGERS', 'AGENCIES'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    const created = await asStaff('post', '/api/v1/platform/tenants', {
      slug: 'rios-multicanal',
      legalName: 'Ríos Multicanal SAC',
      tradeName: 'Ríos Multicanal',
      taxIdType: 'RUC',
      taxId: `20${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
      planVersionId: v.body.id,
      services: [
        { modality: 'RIVER', service: 'PASSENGER' },
        { modality: 'RIVER', service: 'PARCEL' },
        { modality: 'RIVER', service: 'CARGO' },
        { modality: 'LAND', service: 'PASSENGER' },
      ],
      firstAdminEmail: 'operaciones@rios-multicanal.pe',
    });
    expect(created.status).toBe(201);
    const reg = await http()
      .post('/api/v1/hub/invitations/register')
      .set('Host', HUB)
      .set('Cookie', `__Host-yebo_csrf=${CSRF}`)
      .set('X-CSRF-Token', CSRF)
      .send({
        token: (created.body.firstAdminInvitation.link as string).split('#')[1],
        fullName: 'Operaciones',
        password: PASSWORD,
      });
    expect(reg.status).toBe(200);
    tenantId = created.body.id;
    host = created.body.primaryHost;
    adminUserId = (
      await seed.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [
        'operaciones@rios-multicanal.pe',
      ])
    ).rows[0]?.id as string;
    await login(adminUserId);
  });

  afterAll(async () => {
    await Promise.all(apps.map((a) => a.close()));
    await Promise.all([owner.end(), seed.end()]);
  });

  beforeEach(async () => {
    for (const id of cookies.keys()) await login(id);
  });

  afterEach(async () => {
    shiftMs = 0;
    if (trips.length > 0) await audit();
  });

  it('preparación: la lancha y el bus de la 6.6, sus rutas y tarifas, y un vendedor por canal con permisos de venta', async () => {
    for (const [key, place] of Object.entries(PLACES) as [Place, (typeof PLACES)[Place]][]) {
      loc[key] = (await ok('post', '/api/v1/locations', { ...place, ubigeo: null, region: null })).id;
    }
    const units: [keyof typeof vehicle, 'RIVER' | 'LAND', LayoutDocument, string][] = [
      ['lancha', 'RIVER', lancha, 'LANCHA-01'],
      ['bus', 'LAND', bus, 'BUS-2P'],
    ];
    for (const [key, modality, document, code] of units) {
      const layout = await ok('post', '/api/v1/layouts', {
        name: code,
        modality,
        vehicleTypeId: null,
        document,
      });
      await ok('post', `/api/v1/layouts/${layout.layoutId}/publish`, undefined, 200);
      const type = await ok('post', '/api/v1/vehicle-types', {
        name: `Tipo ${code}`,
        modality,
        catalogCode: null,
      });
      vehicle[key] = (
        await ok('post', '/api/v1/vehicles', {
          code,
          name: code,
          vehicleTypeId: type.id,
          registration: `${code}-PE`,
          status: 'ACTIVE',
          ownership: 'OWN',
          nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
          features: [],
        })
      ).id;
      await ok('post', `/api/v1/vehicles/${vehicle[key]}/layout-assignments`, {
        layoutId: layout.layoutId,
        version: 1,
        validFrom: day(0),
        validTo: null,
      });
    }
    const line = async (code: string, modality: 'RIVER' | 'LAND', stops: [Place, number][]) => {
      const id = (
        await ok('post', '/api/v1/routes', {
          code,
          name: code,
          modality,
          stops: stops.map(([place, offsetMinutes], i) => ({
            locationId: loc[place],
            offsetMinutes,
            dwellMinutes: 0,
            allowsBoarding: i < stops.length - 1,
            allowsAlighting: i > 0,
            pathToNext: null,
          })),
        })
      ).id as string;
      await ok('post', `/api/v1/routes/${id}/fares`, {
        service: 'PASSENGER',
        validFrom: day(0),
        validTo: null,
        items: stops.flatMap(([o], i) =>
          stops.slice(i + 1).flatMap(([d]) =>
            (['GENERAL', 'CAMA', 'CAMAROTE'] as const).map((c) => ({
              originLocationId: loc[o],
              destinationLocationId: loc[d],
              priceClassCode: c,
              amount: c === 'GENERAL' ? '80' : c === 'CAMA' ? '150' : '280',
            })),
          ),
        ),
      });
      return id;
    };
    route.rio = await line('PCL-IQT', 'RIVER', [
      ['pucallpa', 0],
      ['contamana', 12 * 60],
      ['yurimaguas', 36 * 60],
      ['iquitos', 84 * 60],
    ]);
    route.carretera = await line('PCL-TGM', 'LAND', [
      ['terminal', 0],
      ['aguaytia', 180],
      ['tingo', 360],
    ]);

    const branch = async (code: string, place: Place) =>
      (
        await ok('post', '/api/v1/branches', {
          code,
          locationId: loc[place],
          name: `Agencia ${PLACES[place].name}`,
          address: 'Jr. Ucayali 120',
          phones: [],
          isPickupPoint: false,
          isReceptionPoint: false,
        })
      ).id as string;
    const branches = {
      mostradorPucallpa: await branch('pcl-01', 'pucallpa'),
      mostradorIquitos: await branch('iqt-01', 'iquitos'),
    };
    await ok('post', '/api/v1/agencies', {
      taxId: RUC,
      name: 'Viajes Amazonía',
      contactName: null,
      contactPhone: null,
      contactEmail: null,
    });
    const channels = (await ok('get', '/api/v1/sales-channels', undefined, 200)).channels as {
      id: string;
      kind: string;
    }[];
    const branchOf = async (id: string) =>
      (
        await seed.query<{ branch_id: string | null }>('SELECT branch_id FROM sales_channels WHERE id = $1', [
          id,
        ])
      ).rows[0]?.branch_id;
    for (const c of channels) {
      if (c.kind === 'EXTERNAL_AGENCY') channelOf.agencia = c.id;
      else if (c.kind === 'ONLINE') channelOf.enLinea = c.id;
      else
        channelOf[
          (await branchOf(c.id)) === branches.mostradorIquitos ? 'mostradorIquitos' : 'mostradorPucallpa'
        ] = c.id;
    }
    expect(new Set(SELLERS.map((s) => channelOf[s])).size).toBe(4);

    // Cada vendedor, solo con permisos de venta; los de mostrador, solo en su sucursal.
    const roleId = (
      await seed.query<{ id: string }>(
        `INSERT INTO roles (id, tenant_id, name, updated_at) VALUES (gen_random_uuid(), $1, 'Vendedor', now()) RETURNING id`,
        [tenantId],
      )
    ).rows[0]?.id;
    await seed.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
         SELECT $1, $2, id FROM permissions WHERE code IN ('bookings.manage', 'tickets.cancel', 'tickets.exchange')`,
      [tenantId, roleId],
    );
    for (const s of SELLERS) {
      userOf[s] = (
        await seed.query<{ id: string }>(
          `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
           VALUES (gen_random_uuid(), $1, 'x', $2, 'ACTIVE', now()) RETURNING id`,
          [`${s.toLowerCase()}@rios-multicanal.pe`, s],
        )
      ).rows[0]?.id as string;
      const membershipId = (
        await seed.query<{ id: string }>(
          `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
           VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`,
          [tenantId, userOf[s]],
        )
      ).rows[0]?.id;
      await seed.query(
        `INSERT INTO membership_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)`,
        [tenantId, membershipId, roleId],
      );
      if (s === 'mostradorPucallpa' || s === 'mostradorIquitos') {
        await seed.query(
          `INSERT INTO membership_branch_scopes (tenant_id, membership_id, branch_id) VALUES ($1, $2, $3)`,
          [tenantId, membershipId, branches[s]],
        );
      }
      await login(userOf[s]);
    }
    // Un mostrador no vende por el otro.
    const t = await openTrip('bus');
    const foreign = await send('mostradorIquitos', {
      ...bookBody('mostradorPucallpa', t, 0, 2, [passenger(seat('1A'))]),
    });
    expect([foreign.status, foreign.body.error?.code]).toEqual([403, 'FORBIDDEN']);
  });

  it('el mismo asiento: 40 ventas a la vez desde los cuatro canales; gana una y las otras 39 saben por qué', async () => {
    const t = await openTrip('bus');
    const all = await Promise.all(times(40, (i) => book(SELLERS[i % 4] as Seller, t, 0, 2, [seat('1A')])));
    expect(tally(all)).toEqual({ '201': 1, '409 RESOURCE_UNAVAILABLE': 39 });
    expect(messages(all)).toEqual(['Ocupado entre Terminal Pucallpa y Tingo María: 1A']);
    expect(await usedOf(t, 'UNIDAD:PERSONS')).toEqual([1, 1]);
  });

  it('tramos: en cada asiento quedan los dos contiguos o el completo, nunca los tres', async () => {
    const t = await openTrip('bus');
    const seats = ['2A', '2B', '2C', '2D', '5A', '5B'];
    const ranges = [
      [0, 1],
      [1, 2],
      [0, 2],
    ] as const;
    const all = await Promise.all(
      seats.flatMap((s, k) =>
        times(9, (i) => {
          const [from, to] = ranges[(i + k) % 3] as (typeof ranges)[number];
          return book(SELLERS[(i + k) % 4] as Seller, t, from, to, [seat(s)]);
        }),
      ),
    );
    expect(Object.keys(tally(all)).sort()).toEqual(['201', '409 RESOURCE_UNAVAILABLE']);
    for (const s of seats) {
      const got = won(all)
        .filter((r) => r.body.items[0].resourceCode === s)
        .map((r) => `${r.body.fromSeq}-${r.body.toSeq}`)
        .sort()
        .join(' ');
      expect(['0-1 1-2', '0-2']).toContain(got);
    }
    // Se vendió todo lo que se podía: ningún asiento perdió un tramo por la carrera.
    const free = (await availability(t)).resources.filter((r) => seats.includes(r.code));
    expect(free.map((r) => r.free)).toEqual(seats.map(() => [false, false]));
  });

  it('camarote completo frente a sus camas: se vende el camarote o sus dos camas, nunca ambos', async () => {
    const t = await openTrip('lancha');
    for (const c of ['C1', 'C2', 'C3']) {
      const all = await Promise.all(
        times(16, (i) =>
          book(SELLERS[i % 4] as Seller, t, 0, 3, [
            seat([c, `${c}-B1`, c, `${c}-B2`][(i >> 2) % 4] as string),
          ]),
        ),
      );
      const got = won(all)
        .map((r) => r.body.items[0].resourceCode as string)
        .sort();
      expect([[c], [`${c}-B1`, `${c}-B2`]]).toContainEqual(got);
      expect(won(all).length + all.filter((r) => outcome(r) === '409 RESOURCE_UNAVAILABLE').length).toBe(16);
      const beds = (await availability(t)).resources.filter((r) => r.code.startsWith(`${c}-`));
      expect(beds.map((r) => r.free)).toEqual([
        [false, false, false],
        [false, false, false],
      ]);
    }
  });

  it('cupo: 45 ventas a la vez en la zona libre de 30; y el aforo de 36 cuenta a los infantes de todos los canales', async () => {
    const t = await openTrip('lancha');
    const zone = await Promise.all(times(45, (i) => book(SELLERS[i % 4] as Seller, t, 0, 3, [LIBRE])));
    expect(tally(zone)).toEqual({ '201': 30, '409 CAPACITY_EXCEEDED': 15 });
    // El aviso de un cupo nombra el primer tramo sin capacidad.
    expect(messages(zone)).toEqual([
      'La zona LIBRE (personas) sin capacidad entre Puerto Pucallpa y Contamana',
    ]);
    expect(await usedOf(t, 'LIBRE:PERSONS')).toEqual([30, 30, 30]);
    // Quedan 6 de aforo y 6 camas: 6 adultos con un infante en brazos serían 12 personas. Caben 3.
    const beds = ['C1-B1', 'C1-B2', 'C2-B1', 'C2-B2', 'C3-B1', 'C3-B2'];
    const families = await Promise.all(
      beds.map((b, i) =>
        send(
          SELLERS[i % 4] as Seller,
          bookBody(SELLERS[i % 4] as Seller, t, 0, 3, [passenger(seat(b), withInfant())]),
        ),
      ),
    );
    expect(tally(families)).toEqual({ '201': 3, '409 CAPACITY_EXCEEDED': 3 });
    expect(await usedOf(t, 'UNIDAD:PERSONS')).toEqual([36, 36, 36]);
  });

  it('grupos con los mismos asientos en otro orden: todo o nada, y ningún interbloqueo', async () => {
    const t = await openTrip('bus');
    const row = ['3A', '3B', '3C', '3D'];
    const groups = [
      row,
      [...row].reverse(),
      ['3B', '4A', '4B'],
      ['4B', '4A', '3C'],
      ['4C', '4D'],
      ['4D', '4C'],
    ];
    const all = await Promise.all(
      times(36, (i) => book(SELLERS[i % 4] as Seller, t, 0, 2, (groups[i % 6] as string[]).map(seat))),
    );
    expect(Object.keys(tally(all)).sort()).toEqual(['201', '409 RESOURCE_UNAVAILABLE']);
    // Cada grupo ganador tiene todos sus asientos y lo vendido es exactamente su suma.
    const seats = won(all).flatMap((r) =>
      (r.body.items as { resourceCode: string }[]).map((i) => i.resourceCode),
    );
    expect(new Set(seats).size).toBe(seats.length);
    expect(seats.filter((s) => s === '4C' || s === '4D')).toHaveLength(2);
    const busy = (await availability(t)).resources.filter((r) => !r.free[0]).map((r) => r.code);
    expect(busy.sort()).toEqual(seats.sort());
  });

  it('reintentos: la misma venta enviada 6 veces a las dos instancias, por cada canal; una reserva, un cobro y un boleto', async () => {
    const t = await openTrip('bus');
    for (const [i, s] of SELLERS.entries()) {
      const body = bookBody(s, t, 0, 2, [passenger(seat(`${6 + i}A`))]);
      const key = newKey();
      const sent = await Promise.all(times(6, () => send(s, body, key)));
      expect(tally(sent)).toEqual({ '201': 1, '200': 5 });
      expect(new Set(sent.map((r) => r.body.id)).size).toBe(1);
      const payKey = newKey();
      const held = sent[0]?.body as { id: string; total: string };
      const reference = `reintento-${i}`;
      const paid = await Promise.all(times(6, () => confirm(s, held, payKey, reference)));
      expect(tally(paid)).toEqual({ '200': 6 });
      expect(new Set(paid.map((r) => r.body.items[0].ticket.id)).size).toBe(1);
      expect(paid[0]?.body.sale.payments).toHaveLength(1);
      // La misma clave con otra venta no la reemplaza.
      const reused = await send(s, bookBody(s, t, 0, 2, [passenger(seat(`${6 + i}B`))]), key);
      expect(outcome(reused)).toBe('422 IDEMPOTENCY_KEY_REUSED');
    }
    // Un mismo pago de la pasarela no confirma dos reservas aunque lleguen a la vez.
    const two = await Promise.all(['10A', '10B'].map((s) => book('enLinea', t, 0, 2, [seat(s)])));
    const same = await Promise.all(two.map((r) => confirm('enLinea', r.body, newKey(), 'ch_compartido')));
    expect(tally(same)).toEqual({ '200': 1, '409 CONFLICT': 1 });
  });

  it('retención vencida: quien la tenía paga a la vez que los otros canales revenden y el job la vence; un solo boleto', async () => {
    const t = await openTrip('bus');
    const seats = ['7A', '7B', '7C', '7D', '8A'];
    const held = [];
    for (const c of seats) held.push((await book('agencia', t, 0, 2, [seat(c)])).body);
    expect(held.map((h) => h.status)).toEqual(seats.map(() => 'HOLD'));
    shiftMs = 16 * 60_000;
    for (const id of cookies.keys()) await login(id);
    const expired = 'La retención ya venció: sus lugares quedaron libres';
    // Sin rivales: el pago tardío tampoco entra, aunque nadie haya tomado el lugar.
    const alone = await confirm('agencia', held[0]);
    expect([outcome(alone), alone.body.error?.message]).toEqual(['409 CONFLICT', expired]);
    // En carrera: el pago sale primero; gana siempre la reventa, y una sola por asiento.
    const rivals: Seller[] = ['mostradorPucallpa', 'mostradorIquitos', 'enLinea'];
    const [late, resale, jobs] = await Promise.all([
      Promise.all(held.slice(1).flatMap((h) => times(2, () => confirm('agencia', h)))),
      Promise.all(
        seats.slice(1).flatMap((c) => times(6, (i) => book(rivals[i % 3] as Seller, t, 0, 2, [seat(c)]))),
      ),
      Promise.all(apps.map((a) => a.get(BookingExpiryRunner).runDue())),
    ]);
    expect(tally(late)).toEqual({ '409 CONFLICT': 8 });
    expect(tally(resale)).toEqual({ '201': 4, '409 RESOURCE_UNAVAILABLE': 20 });
    expect(jobs.map((j) => j.failed)).toEqual([0, 0]);
    for (const r of won(resale)) {
      const seller = SELLERS.find((s) => channelOf[s] === r.body.channel.id) as Seller;
      expect((await confirm(seller, r.body)).status).toBe(200);
    }
    expect((await confirm('agencia', held[1])).body.error.message).toBe(expired);
  });

  it('posventa en carrera: el lugar anulado se revende una vez, y un cambio y una venta no toman el mismo', async () => {
    const t = await openTrip('bus');
    const sold = await sell('agencia', t, 0, 2, [seat('8A')]);
    const ticket = sold.items[0].ticket.id as string;
    const [cancelled, resale] = await Promise.all([
      Promise.all(
        times(3, () =>
          call(userOf.agencia, 'post', `/api/v1/tickets/${ticket}/cancel`, { reason: 'No puede viajar' }),
        ),
      ),
      Promise.all(times(12, (i) => book(SELLERS[i % 4] as Seller, t, 0, 2, [seat('8A')]))),
    ]);
    expect(tally(cancelled)).toEqual({ '200': 1, '409 CONFLICT': 2 });
    expect(won(resale).length).toBeLessThanOrEqual(1);
    expect(resale.every((r) => ['201', '409 RESOURCE_UNAVAILABLE'].includes(outcome(r)))).toBe(true);
    // Si nadie llegó después de la anulación, ahora está libre y se vende; si alguien llegó, está ocupado.
    expect((await book('enLinea', t, 0, 2, [seat('8A')])).status).toBe(won(resale).length === 1 ? 409 : 201);

    const own = await sell('mostradorPucallpa', t, 0, 2, [seat('8B')]);
    const race = await Promise.all([
      ...times(2, () =>
        call(
          userOf.mostradorPucallpa,
          'post',
          `/api/v1/bookings/${own.id}/exchange`,
          {
            tripId: t.id,
            fromSeq: 0,
            toSeq: 2,
            passengers: [{ itemId: own.items[0].id, place: seat('8C') }],
            reason: 'Quiere ventana',
          },
          newKey(),
        ),
      ),
      ...times(6, (i) => book(SELLERS[1 + (i % 3)] as Seller, t, 0, 2, [seat('8C')])),
    ]);
    expect(won(race)).toHaveLength(1);
    // Con el cambio hecho, 8B quedó libre; si ganó una venta, el boleto original sigue en 8B.
    const exchanged = race.slice(0, 2).some((r) => r.status === 201);
    const free = (await availability(t)).resources.find((r) => r.code === '8B')?.free;
    expect(free).toEqual(exchanged ? [true, true] : [false, false]);
  });

  /**
   * Doce vendedores (tres por canal) venden hasta agotar el viaje: miran el plano, eligen entre los primeros lugares
   * libres (para chocar), pagan, y a veces sueltan la retención o anulan el boleto. Terminan cuando no queda nada por
   * vender en ningún tramo.
   */
  async function sellOut(
    t: Trip,
    ranges: [number, number][],
    choose: (b: Board, rnd: () => number) => object[],
  ) {
    const stats = {
      sold: 0,
      conflicts: 0,
      released: 0,
      cancelled: 0,
      bySeller: {} as Record<Seller, number>,
    };
    const worker = async (seller: Seller, n: number) => {
      const rnd = random(1000 + n);
      for (let idle = 0, turns = 0; idle < ranges.length; turns += 1) {
        if (turns > 200) throw new Error('El vendedor no termina');
        // Primero al azar; cuando un tramo ya no tiene nada, el siguiente.
        const [from, to] = ranges[
          (Math.floor(rnd() * ranges.length) * Number(idle === 0) + idle) % ranges.length
        ] as [number, number];
        const res = await call(
          userOf[seller],
          'get',
          `/api/v1/booking-desk/trips/${t.id}?channelId=${channelOf[seller]}&fromSeq=${from}&toSeq=${to}`,
        );
        if (res.status !== 200) throw new Error(`plano → ${res.status}: ${JSON.stringify(res.body)}`);
        const passengers = choose(res.body as Board, rnd);
        if (passengers.length === 0) {
          idle += 1;
          continue;
        }
        idle = 0;
        const held = await send(seller, bookBody(seller, t, from, to, passengers));
        if (held.status !== 201) {
          if (!['409 RESOURCE_UNAVAILABLE', '409 CAPACITY_EXCEEDED'].includes(outcome(held))) {
            throw new Error(`venta → ${held.status}: ${JSON.stringify(held.body)}`);
          }
          stats.conflicts += 1;
          continue;
        }
        if (turns < 4 && rnd() < 0.15) {
          const freed = await call(userOf[seller], 'post', `/api/v1/bookings/${held.body.id}/cancel`, {
            reason: 'Desistió',
          });
          expect(freed.status).toBe(200);
          stats.released += 1;
          continue;
        }
        const paid = await confirm(seller, held.body);
        if (paid.status !== 200) throw new Error(`pago → ${paid.status}: ${JSON.stringify(paid.body)}`);
        if (turns < 4 && rnd() < 0.15) {
          const annulled = await call(
            userOf[seller],
            'post',
            `/api/v1/tickets/${paid.body.items[0].ticket.id}/cancel`,
            {
              reason: 'No puede viajar',
            },
          );
          expect(annulled.status).toBe(200);
          stats.cancelled += 1;
        }
        stats.sold += 1;
        stats.bySeller[seller] = (stats.bySeller[seller] ?? 0) + 1;
      }
    };
    await Promise.all(times(12, (i) => worker(SELLERS[i % 4] as Seller, i)));
    // Una anulación tardía pudo dejar algo libre cuando los demás ya habían terminado: lo vende el último.
    await worker('mostradorPucallpa', 99);
    return stats;
  }
  const pick = <T>(list: T[], rnd: () => number, max: number) => {
    const first = list.slice(0, 6);
    return times(
      Math.min(first.length, 1 + Math.floor(rnd() * max)),
      () => first.splice(Math.floor(rnd() * first.length), 1)[0] as T,
    );
  };
  /** Lugares-tramo con un boleto vigente, por código de lugar o de zona. */
  const segmentsSold = async (t: Trip) =>
    (
      await seed.query<{ seats: number; zone: number; passengers: number; infants: number }>(
        `SELECT coalesce(sum(i.destination_seq - i.origin_seq) FILTER (WHERE i.resource_code IS NOT NULL), 0)::int AS seats,
                coalesce(sum(i.destination_seq - i.origin_seq) FILTER (WHERE i.resource_code IS NULL), 0)::int AS zone,
                count(*)::int AS passengers, count(f.booking_item_id)::int AS infants
           FROM booking_items i JOIN tickets k ON k.booking_item_id = i.id AND k.status = 'ISSUED'
           LEFT JOIN booking_item_infants f ON f.booking_item_id = i.id
          WHERE i.trip_id = $1`,
        [t.id],
      )
    ).rows[0];

  it('bus agotado por doce vendedores de los cuatro canales: 56 asientos × 2 tramos = 112 vendidos, ni uno más ni uno menos', async () => {
    const t = await openTrip('bus');
    const stats = await sellOut(
      t,
      [
        [0, 2],
        [0, 1],
        [1, 2],
      ],
      (b, rnd) =>
        b.personsFree <= 0
          ? []
          : pick(
              b.zones.flatMap((z) => z.places).filter((p) => p.free),
              rnd,
              3,
            )
              .slice(0, b.personsFree)
              .map((p) => passenger(seat(p.code))),
    );
    // Hubo competencia de verdad y vendieron los cuatro.
    expect(stats.conflicts).toBeGreaterThan(0);
    expect(Object.keys(stats.bySeller).sort()).toEqual([...SELLERS].sort());
    expect(await segmentsSold(t)).toMatchObject({ seats: 112, zone: 0 });
    expect(await usedOf(t, 'UNIDAD:PERSONS')).toEqual([56, 56]);
    expect((await availability(t)).resources.filter((r) => r.free.some(Boolean))).toEqual([]);
    const late = await Promise.all(SELLERS.map((s) => book(s, t, 0, 1, [seat('14D')])));
    expect(tally(late)).toEqual({ '409 RESOURCE_UNAVAILABLE': 4 });
  });

  it('lancha agotada por doce vendedores: camas, camarotes, zona libre e infantes sin pasar de 30 ni del aforo de 36', async () => {
    const t = await openTrip('lancha');
    const stats = await sellOut(
      t,
      [
        [0, 3],
        [0, 2],
        [1, 3],
        [0, 1],
        [1, 2],
        [2, 3],
      ],
      (b, rnd) => {
        if (b.personsFree <= 0) return [];
        const cabins = b.zones.flatMap((z) => z.places).filter((p) => p.free && p.price !== null);
        const free = b.zones.find((z) => z.code === 'LIBRE')?.pooled?.free ?? 0;
        if (free > 0 && (cabins.length === 0 || rnd() < 0.7)) {
          const n = Math.min(free, b.personsFree, 1 + Math.floor(rnd() * 3));
          return times(n, (i) =>
            passenger(LIBRE, i === 0 && b.personsFree > n && rnd() < 0.2 ? withInfant() : {}),
          );
        }
        return pick(cabins, rnd, 1).map((p) => passenger(seat(p.code)));
      },
    );
    expect(stats.conflicts).toBeGreaterThan(0);
    expect(Object.keys(stats.bySeller).sort()).toEqual([...SELLERS].sort());
    const a = await availability(t);
    const libre = a.pools.find((p) => p.id === t.pools['LIBRE:PERSONS'])?.used ?? [];
    const aforo = a.pools.find((p) => p.id === t.pools['UNIDAD:PERSONS'])?.used ?? [];
    expect(Math.max(...libre)).toBeLessThanOrEqual(30);
    expect(Math.max(...aforo)).toBeLessThanOrEqual(36);
    // Agotada: en cada tramo, el aforo está lleno o no queda cama ni zona libre.
    for (const s of [0, 1, 2]) {
      const beds = a.resources.filter((r) => r.free[s]).length;
      expect([s, aforo[s] === 36 || (libre[s] === 30 && beds === 0)]).toEqual([s, true]);
    }
  });
});
