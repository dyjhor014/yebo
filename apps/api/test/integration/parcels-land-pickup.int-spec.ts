/**
 * Fase 9.9 · Recogida terrestre en dos camiones (caso planteado por el responsable, 2026-12-02). PostgreSQL y Redis reales.
 * Una empresa de transporte terrestre, solo con `PARCELS`: un camión de recojo pasa por sus agencias (Los Olivos y Ate),
 * recoge las encomiendas ya rotuladas y las lleva a la sede central; de ahí un camión más grande hace el traslado final a
 * Huancayo, donde se entregan con la clave. También el recojo sin viaje («en otro vehículo»). Sin código nuevo: comprueba
 * que lo de la Fase 9 cubre el caso (traslados por tramo, salida por parada, almacén intermedio, seguimiento y entrega).
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { SENDER_DECLARATION, emptyLayout, pooledZone } from '@yebo/contracts';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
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
const HUB_HOST = 'cuentas.yebo.pe';
const CSRF = 'csrf-de-prueba-0123456789abcdef';
const PASSWORD = 'carreteras-del-centro-2026';
const PIN = '0517';

type Company = { id: string; host: string; adminUserId: string };
type Method = 'get' | 'put' | 'post';
type Parcel = { id: string; label: string; packages: { id: string; label: string }[] };

const PLACES = {
  olivos: { name: 'Los Olivos', kind: 'CITY', lat: -11.9906, lng: -77.0705 },
  ate: { name: 'Ate', kind: 'CITY', lat: -12.0262, lng: -76.9187 },
  sede: { name: 'Cercado de Lima', kind: 'CITY', lat: -12.0464, lng: -77.0428 },
  huancayo: { name: 'Huancayo', kind: 'CITY', lat: -12.0651, lng: -75.2049 },
} as const;
type Place = keyof typeof PLACES;
type Key = 'oli' | 'ate' | 'sed' | 'hyo';
const BRANCHES: [Key, Place, string][] = [
  ['oli', 'olivos', 'Agencia Los Olivos'],
  ['ate', 'ate', 'Agencia Ate'],
  ['sed', 'sede', 'Sede central'],
  ['hyo', 'huancayo', 'Agencia Huancayo'],
];

describe('Fase 9.9 · recogida terrestre: camión de recojo por las agencias, sede central y camión grande al destino', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;

  const http = () => request(app.getHttpServer());
  const asStaff = (method: 'get' | 'post', path: string, body?: object) => {
    let req = http()[method](path).set('Host', ADMIN).set('Cookie', staff);
    if (method !== 'get') req = req.set('X-CSRF-Token', STAFF_CSRF);
    return body ? req.send(body) : req;
  };
  const cookie = async (userId = a.adminUserId) => {
    const sessions = app.get(SessionService);
    const identity = (await sessions.createIdentitySession({ userId, authMethods: ['pwd'] })).id;
    const token = (await sessions.openTenantSession({ identitySessionId: identity, host: a.host }))
      .accessToken;
    return `__Host-yebo_at=${token}; __Host-yebo_csrf=${CSRF}`;
  };
  const as = async (method: Method, path: string, body?: object, userId?: string) => {
    const agent = http();
    let req = agent[method](`/api/v1/${path}`)
      .set('Host', a.host)
      .set('Cookie', await cookie(userId));
    if (method !== 'get') req = req.set('X-CSRF-Token', CSRF);
    return body ? req.send(body) : req;
  };
  const okBody = (res: request.Response) => {
    expect([res.status < 300, res.body.error?.message]).toEqual([true, undefined]);
    return res.body;
  };
  const expectError = (res: request.Response, status: number, code: string, message?: string) => {
    expect([res.status, res.body.error?.code]).toEqual([status, code]);
    if (message !== undefined) expect(res.body.error.message).toBe(message);
  };
  const post = (path: string, body: object = {}, userId?: string) => as('post', path, body, userId);
  const put = (path: string, body: object) => as('put', path, body);
  const get = async (path: string, userId?: string) => okBody(await as('get', path, undefined, userId));
  const day = (offset: number) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  /** Local de Lima a `hours` horas de ahora (`AAAA-MM-DDTHH:mm`). */
  const soon = (hours: number) => new Date(Date.now() + (hours - 5) * 3_600_000).toISOString().slice(0, 16);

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
    await nest.listen(0, '127.0.0.1');
    app = nest;
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length > 0) await redis.client.del(...keys);
    staff = (
      await seedPlatformSession(seed, { email: 'terrestre@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', {
      code: 'encomiendas-tierra',
      name: 'Encomiendas',
    });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PARCELS'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    const slug = 'tierra-a';
    const created = await asStaff('post', '/api/v1/platform/tenants', {
      slug,
      legalName: `${slug} SAC`,
      tradeName: 'Transportes del Centro',
      taxIdType: 'RUC',
      taxId: `20${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
      planVersionId: v.body.id,
      services: [{ modality: 'LAND', service: 'PARCEL' }],
      firstAdminEmail: `admin@${slug}.pe`,
    });
    expect(created.status).toBe(201);
    const link = created.body.firstAdminInvitation.link as string;
    const reg = await http()
      .post('/api/v1/hub/invitations/register')
      .set('Host', HUB_HOST)
      .set('Cookie', `__Host-yebo_csrf=${CSRF}`)
      .set('X-CSRF-Token', CSRF)
      .send({ token: link.split('#')[1], fullName: 'Gerencia General', password: PASSWORD });
    expect(reg.status).toBe(200);
    const adminUserId = (
      await seed.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [`admin@${slug}.pe`])
    ).rows[0]?.id as string;
    a = { id: created.body.id, host: created.body.primaryHost, adminUserId };
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([owner.end(), seed.end()]);
  });

  const loc = {} as Record<Place, string>;
  const branch = {} as Record<Key, string>;
  const counter = {} as Record<Key, string>;
  const wh = {} as Record<Key, string>;
  const people = { oli: '', ate: '', sede: '', hyo: '' };
  let tableId = '';
  const route = { pickup: '', trunk: '' };
  const truck = { pickup: '', big: '' };

  /** Una persona de la empresa con un rol propio, limitada a su sucursal. */
  const member = async (email: string, codes: string[], branches: string[]) => {
    const id = async (sql: string, args: unknown[]) =>
      (await seed.query<{ id: string }>(sql, args)).rows[0]?.id as string;
    const userId = await id(
      `INSERT INTO users (id, email, password_hash, full_name, status, updated_at) VALUES (gen_random_uuid(), $1, 'x', $2, 'ACTIVE', now()) RETURNING id`,
      [email, email.split('@')[0]],
    );
    const membershipId = await id(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at) VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`,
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
    for (const x of branches)
      await seed.query(
        `INSERT INTO membership_branch_scopes (tenant_id, membership_id, branch_id) VALUES ($1, $2, $3)`,
        [a.id, membershipId, x],
      );
    return userId;
  };

  const receiver = { docType: 'DNI', docNumber: '41237788', givenNames: 'Marta', lastNames: 'Quispe' };
  /** Recibida y rotulada en una agencia, para Huancayo: 2 bultos (3 kg y 2 kg) a S/ 2.50 el kg. */
  const receive = async (at: Key): Promise<Parcel> =>
    okBody(
      await http()
        .post('/api/v1/shipments')
        .set('Host', a.host)
        .set('Cookie', await cookie())
        .set('X-CSRF-Token', CSRF)
        .set('Idempotency-Key', randomUUID())
        .send({
          channelId: counter[at],
          originBranchId: branch[at],
          destinationBranchId: branch.hyo,
          rateTableId: tableId,
          packages: ['3', '2'].map((weightKg) => ({
            weightKg,
            dimensions: { lengthCm: 40, widthCm: 30, heightCm: 25 },
            goodsCategoryId: null,
            description: null,
          })),
          sender: {
            docType: 'DNI',
            docNumber: '45678912',
            givenNames: 'Rosa',
            lastNames: 'Pinedo',
            phone: '987654321',
          },
          recipient: { ...receiver, phone: '965000111' },
          description: 'Repuestos',
          observations: null,
          declaredValue: null,
          declarationVersion: SENDER_DECLARATION.version,
          expectedTotal: '12.50',
          paymentMode: 'ORIGIN',
          payments: [{ method: 'CASH', walletBrand: null, amount: '12.50', reference: null, provider: null }],
          pin: PIN,
        }),
    );
  const status = async (p: Parcel) => (await get(`shipments/${p.id}`)).status as string;
  const publicOf = async (p: Parcel) =>
    okBody(await http().post('/api/v1/public/tracking').set('Host', a.host).send({ code: p.label }));
  const steps = async (p: Parcel) =>
    ((await publicOf(p)).events as { status: string; city: string }[]).map((e) => [e.status, e.city]);
  /** Un traslado con sus encomiendas, listo para salir; en un viaje o en otro vehículo. */
  const load = async (
    from: Key,
    to: Key,
    parcels: Parcel[],
    by: string,
    trip: { tripId: string; fromSeq: number; toSeq: number } | null,
    carrier: string | null = null,
  ) => {
    const t = okBody(
      await post(
        'transfers',
        {
          originWarehouseId: wh[from],
          destinationWarehouseId: wh[to],
          trip: trip && { ...trip, zoneCode: 'CAJA' },
          carrier,
          observations: null,
        },
        by,
      ),
    );
    for (const p of parcels) okBody(await post(`transfers/${t.id}/packages`, { code: p.label }, by));
    okBody(await post(`transfers/${t.id}/ready`, {}, by));
    return t as { id: string; label: string };
  };
  const receiveAll = async (t: { id: string }, parcels: Parcel[], by: string) => {
    for (const x of parcels.flatMap((p) => p.packages))
      okBody(await post(`transfers/${t.id}/receive`, { code: x.label, condition: 'OK', notes: null }, by));
    expect(okBody(await post(`transfers/${t.id}/close`, {}, by)).status).toBe('RECEIVED');
  };
  const transferStatus = async (t: { id: string }) => (await get(`transfers/${t.id}`)).status as string;
  const used = async (tripId: string) =>
    (
      (await get(`trips/${tripId}/availability`)).pools as {
        dimension: string;
        zoneCode: string;
        used: number[];
      }[]
    ).find((x) => x.zoneCode === 'CAJA' && x.dimension === 'WEIGHT_KG')?.used;
  let trips = 0;
  const openTrip = async (routeId: string, vehicleId: string) => {
    trips += 1;
    const trip = okBody(
      await post('trips', {
        routeId,
        departureLocal: soon(trips),
        vehicleId,
        layout: null,
        minPassengers: null,
        confirmationDeadlineLocal: null,
      }),
    );
    okBody(await post(`trips/${trip.id}/open`));
    return trip as { id: string; code: string };
  };

  it('se configura: agencias, sede central y destino; un camión de recojo y uno grande, cada uno con su caja', async () => {
    for (const [key, place] of Object.entries(PLACES) as [Place, (typeof PLACES)[Place]][])
      loc[key] = okBody(await post('locations', { ...place, ubigeo: null, region: null })).id;
    for (const [key, place, name] of BRANCHES)
      branch[key] = okBody(
        await post('branches', {
          code: key,
          name,
          locationId: loc[place],
          address: 'Av. Principal 100',
          phones: [],
          isPickupPoint: key === 'hyo',
          isReceptionPoint: key !== 'hyo',
        }),
      ).id;
    const channels = (await get('sales-channels')).channels as { id: string; branchId: string }[];
    const warehouses = (await get('warehouses')).warehouses as { id: string; branchId: string }[];
    for (const [key] of BRANCHES) {
      counter[key] = channels.find((c) => c.branchId === branch[key])?.id as string;
      wh[key] = warehouses.find((w) => w.branchId === branch[key])?.id as string;
      expect(wh[key]).toEqual(expect.any(String));
    }

    tableId = okBody(await post('rate-tables', { name: 'General' })).id;
    okBody(
      await put(`rate-tables/${tableId}/draft`, {
        revision: null,
        draft: {
          chargeBasis: 'WEIGHT',
          volumetricFactor: null,
          weightStep: '0.001',
          volumeStep: '0.000001',
          amountStep: '0.01',
          minCharge: null,
          rules: [
            {
              originLocationId: null,
              destinationLocationId: null,
              goodsCategoryId: null,
              rangeFrom: '0',
              rangeTo: null,
              pricePerKg: '2.50',
              pricePerM3: null,
              pricePerPackage: null,
              fixedPrice: null,
              minCharge: null,
            },
          ],
        },
      }),
    );
    okBody(await post(`rate-tables/${tableId}/draft/publish`, { revision: 1, validFrom: day(0) }));
    okBody(
      await put('shipment-settings', {
        requireDeliveryPin: true,
        deliveryPinMaxAttempts: 3,
        allowPayAtDestination: false,
      }),
    );

    const stop = (place: Place, offsetMinutes: number, over: object = {}) => ({
      locationId: loc[place],
      offsetMinutes,
      dwellMinutes: 0,
      allowsBoarding: true,
      allowsAlighting: true,
      pathToNext: null,
      ...over,
    });
    // El recorrido del camión de recojo: Los Olivos → Ate → sede central.
    route.pickup = okBody(
      await post('routes', {
        code: 'RECOJO-LIMA',
        name: 'Recojo de agencias',
        modality: 'LAND',
        stops: [
          stop('olivos', 0, { allowsAlighting: false }),
          stop('ate', 60),
          stop('sede', 120, { allowsBoarding: false }),
        ],
      }),
    ).id;
    // El traslado final: sede central → Huancayo.
    route.trunk = okBody(
      await post('routes', {
        code: 'LIM-HYO',
        name: 'Lima – Huancayo',
        modality: 'LAND',
        stops: [
          stop('sede', 0, { allowsAlighting: false }),
          stop('huancayo', 480, { allowsBoarding: false }),
        ],
      }),
    ).id;
    const type = okBody(await post('vehicle-types', { name: 'Camión', modality: 'LAND', catalogCode: null }));
    for (const [key, code, kg] of [
      ['pickup', 'CAMION-RECOJO', 500],
      ['big', 'CAMION-GRANDE', 8000],
    ] as const) {
      const layout = okBody(
        await post('layouts', {
          name: `Caja ${code}`,
          modality: 'LAND',
          vehicleTypeId: null,
          document: {
            ...emptyLayout('LAND'),
            zones: [
              pooledZone('CAJA', 'Caja', 'HOLD', 'PARCEL', { x: 0, y: 0, w: 4, h: 4 }, [
                { dimension: 'WEIGHT_KG', value: kg },
              ]),
            ],
            totalPersons: 2,
          },
        }),
      );
      okBody(await post(`layouts/${layout.layoutId}/publish`));
      const vehicleId = okBody(
        await post('vehicles', {
          code,
          name: code,
          vehicleTypeId: type.id,
          registration: code,
          status: 'ACTIVE',
          ownership: 'OWN',
          nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
          features: [],
        }),
      ).id as string;
      okBody(
        await post(`vehicles/${vehicleId}/layout-assignments`, {
          layoutId: layout.layoutId,
          version: 1,
          validFrom: day(0),
          validTo: null,
        }),
      );
      truck[key] = vehicleId;
    }
    // Cada uno en lo suyo: la agencia carga y registra la salida de su parada; la sede recibe y despacha; el destino entrega.
    const dock = ['transfers.manage', 'boarding.manage', 'shipments.read'];
    people.oli = await member('olivos@tierra-a.pe', dock, [branch.oli]);
    people.ate = await member('ate@tierra-a.pe', dock, [branch.ate]);
    people.sede = await member('sede@tierra-a.pe', [...dock, 'transfers.receive'], [branch.sed]);
    people.hyo = await member(
      'huancayo@tierra-a.pe',
      ['transfers.receive', 'boarding.manage', 'shipments.deliver', 'shipments.read'],
      [branch.hyo],
    );
  });

  it('en un viaje de recojo: cada agencia despacha con la salida de su parada; la sede recibe y el camión grande lleva todo', async () => {
    const [p1, p2, p3] = [await receive('oli'), await receive('oli'), await receive('ate')];
    const pickup = await openTrip(route.pickup, truck.pickup);
    // Los Olivos carga lo suyo hasta la sede.
    const t1 = await load('oli', 'sed', [p1, p2], people.oli, { tripId: pickup.id, fromSeq: 0, toSeq: 2 });
    expect(await used(pickup.id)).toEqual([10, 10]);
    okBody(await post(`trips/${pickup.id}/stops/0/depart`, {}, people.oli));
    expect([await transferStatus(t1), await status(p1), await status(p3)]).toEqual([
      'IN_TRANSIT',
      'IN_TRANSIT',
      'RECEIVED',
    ]);
    // En Ate: llega el camión, carga lo de Ate (Los Olivos ya salió) y sale.
    okBody(await post(`trips/${pickup.id}/stops/1/arrive`, {}, people.ate));
    const t2 = await load('ate', 'sed', [p3], people.ate, { tripId: pickup.id, fromSeq: 1, toSeq: 2 });
    expect(await used(pickup.id)).toEqual([10, 15]);
    expect(await transferStatus(t2)).toBe('READY');
    okBody(await post(`trips/${pickup.id}/stops/1/depart`, {}, people.ate));
    expect([await transferStatus(t2), await status(p3)]).toEqual(['IN_TRANSIT', 'IN_TRANSIT']);
    okBody(await post(`trips/${pickup.id}/stops/2/arrive`, {}, people.sede));

    // La sede central recibe las dos cargas: quedan en su almacén, no listas para recoger.
    await receiveAll(t1, [p1, p2], people.sede);
    await receiveAll(t2, [p3], people.sede);
    expect(await Promise.all([p1, p2, p3].map(status))).toEqual([
      'IN_WAREHOUSE',
      'IN_WAREHOUSE',
      'IN_WAREHOUSE',
    ]);
    expect((await publicOf(p3)).pickup).toBeNull();
    // En la sede no se entrega: no es su destino.
    expectError(
      await post(`shipments/${p1.id}/deliver`, { pin: PIN, receiver, notes: null }),
      409,
      'CONFLICT',
      'La encomienda no está completa en Agencia Huancayo',
    );
    // Los 6 bultos están en el almacén de la sede, cada uno con su destino.
    const stored = (await get(`warehouses/${wh.sed}/packages`, people.sede)).packages as {
      label: string;
      destination: { name: string };
    }[];
    expect(stored.map((x) => x.label).sort()).toEqual(
      [p1, p2, p3].flatMap((p) => p.packages.map((x) => x.label)).sort(),
    );
    expect(new Set(stored.map((x) => x.destination.name))).toEqual(new Set(['Agencia Huancayo']));

    // El camión grande lleva todo a Huancayo.
    const trunk = await openTrip(route.trunk, truck.big);
    const t3 = await load('sed', 'hyo', [p1, p2, p3], people.sede, {
      tripId: trunk.id,
      fromSeq: 0,
      toSeq: 1,
    });
    expect(await used(trunk.id)).toEqual([15]);
    okBody(await post(`trips/${trunk.id}/stops/0/depart`, {}, people.sede));
    expect(await Promise.all([p1, p2, p3].map(status))).toEqual(['IN_TRANSIT', 'IN_TRANSIT', 'IN_TRANSIT']);
    okBody(await post(`trips/${trunk.id}/stops/1/arrive`, {}, people.hyo));
    await receiveAll(t3, [p1, p2, p3], people.hyo);
    expect(await Promise.all([p1, p2, p3].map(status))).toEqual([
      'READY_FOR_PICKUP',
      'READY_FOR_PICKUP',
      'READY_FOR_PICKUP',
    ]);
    const done = okBody(
      await post(`shipments/${p3.id}/deliver`, { pin: PIN, receiver, notes: null }, people.hyo),
    );
    expect(done.status).toBe('DELIVERED');
    // El seguimiento cuenta las dos etapas, con la sede como almacén en el camino.
    expect(await steps(p3)).toEqual([
      ['RECEIVED', 'Ate'],
      ['IN_TRANSIT', 'Ate'],
      ['IN_WAREHOUSE', 'Cercado de Lima'],
      ['IN_TRANSIT', 'Cercado de Lima'],
      ['READY_FOR_PICKUP', 'Huancayo'],
      ['DELIVERED', 'Huancayo'],
    ]);
    expect(JSON.stringify(await publicOf(p3))).not.toMatch(
      /Rosa|Pinedo|Marta|Quispe|Repuestos|Agencia Ate|Sede/,
    );
  });

  it('el recojo sin viaje: cada agencia despacha «en otro vehículo» y la sede junta todo en el camión grande', async () => {
    const [p1, p2] = [await receive('oli'), await receive('ate')];
    const runs = [
      await load('oli', 'sed', [p1], people.oli, null, 'Camión de recojo ABC-123'),
      await load('ate', 'sed', [p2], people.ate, null, 'Camión de recojo ABC-123'),
    ];
    for (const [t, by] of [
      [runs[0], people.oli],
      [runs[1], people.ate],
    ] as const) {
      // Una agencia no despacha lo de otra.
      expect(
        (await post(`transfers/${t?.id}/dispatch`, {}, by === people.oli ? people.ate : people.oli)).status,
      ).toBe(403);
      okBody(await post(`transfers/${t?.id}/dispatch`, {}, by));
    }
    expect(await Promise.all([p1, p2].map(status))).toEqual(['IN_TRANSIT', 'IN_TRANSIT']);
    await receiveAll(runs[0] as { id: string }, [p1], people.sede);
    await receiveAll(runs[1] as { id: string }, [p2], people.sede);
    expect(await Promise.all([p1, p2].map(status))).toEqual(['IN_WAREHOUSE', 'IN_WAREHOUSE']);
    const final = await load('sed', 'hyo', [p1, p2], people.sede, null, 'Camión grande XYZ-987');
    okBody(await post(`transfers/${final.id}/dispatch`, {}, people.sede));
    await receiveAll(final, [p1, p2], people.hyo);
    expect(await Promise.all([p1, p2].map(status))).toEqual(['READY_FOR_PICKUP', 'READY_FOR_PICKUP']);
    expect((await steps(p1)).map(([s]) => s)).toEqual([
      'RECEIVED',
      'IN_TRANSIT',
      'IN_WAREHOUSE',
      'IN_TRANSIT',
      'READY_FOR_PICKUP',
    ]);
  });
});
