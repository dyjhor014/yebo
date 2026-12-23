/**
 * Fase 10.6 · Criterio de aceptación (roadmap): «Vehículo y maquinaria pesada con cotización y validación de capacidad».
 * PostgreSQL y Redis reales. Una empresa con un plan que solo trae `CARGO` y `VEHICLE_TRANSPORT` se configura desde cero por
 * la API (ubicaciones, sucursales, tarifas, tarifario, plano de la motonave, viaje y su gente con sus permisos), y lleva un
 * camión de 18 t y una excavadora de la cotización a la entrega: la excavadora, con la aprobación de otra persona. El sistema
 * rechaza lo que no cabe (medidas, peso por unidad, espacio ocupado, peso y metros lineales del tramo), todo o nada y también
 * con pedidos a la vez. Los pasajes y las encomiendas no existen para ella; otra empresa no ve nada.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  CargoManifestSchema,
  CargoOrderSchema,
  PublicCargoTrackingSchema,
  emptyLayout,
  type CargoOrder,
  type LayoutDocument,
} from '@yebo/contracts';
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
const HUB = 'cuentas.yebo.pe';
const CSRF = 'csrf-de-prueba-0123456789abcdef';
const PASSWORD = 'rios-claros-del-amazonas-2026';

type Company = { id: string; host: string; adminUserId: string };
type Method = 'get' | 'put' | 'post';
type Trip = { id: string; code: string };
type Item = { kind: string; vehicle: { plate: string } | null };
type Slot = { itemSeq: number; zoneCode: string; slotCodes: string[] };

/** Motonave a escala de 50 cm: V1–V4 de 3 × 10 m con 60 t y 40 m lineales; maquinaria con aprobación, 50 t y 30 m. */
const MOTONAVE = {
  ...emptyLayout('RIVER', 50),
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
      constraints: { maxLengthM: 12, maxWidthM: 3.5, maxHeightM: 4, maxUnitKg: 40000, manualApproval: true },
    },
  ],
  elements: (
    [
      ['V1', 0, 0],
      ['V2', 6, 0],
      ['V3', 12, 0],
      ['V4', 0, 20],
    ] as const
  ).map(([code, x, y]) => ({
    code,
    kind: 'VEHICLE_SLOT',
    zoneCode: 'VEHICULOS',
    parentCode: null,
    deck: 0,
    x,
    y,
    w: 6,
    h: 20,
    rotation: 0,
    capacity: 1,
    priceClassCode: null,
    sellableAsUnit: false,
    label: null,
  })),
} as LayoutDocument;

const RECIPIENT = { docType: 'DNI', docNumber: '41234567', givenNames: 'Luis', lastNames: 'Ríos' };
const SENDER = { docType: 'DNI', docNumber: '45678912', givenNames: 'Rosa', lastNames: 'Pinedo' };
const cm = (lengthCm: number, widthCm: number, heightCm: number) => ({ lengthCm, widthCm, heightCm });
const truck = (plate: string, over: object = {}) => ({
  kind: 'TRUCK',
  description: 'Camión volquete',
  quantity: 1,
  unitWeightKg: '18000',
  dimensions: cm(950, 250, 380),
  goodsCategoryId: null,
  priceClassCode: 'CAMION',
  vehicle: { plate, brand: 'Volvo', model: 'FMX', color: 'Blanco', vin: null, ownershipCard: null },
  ...over,
});
const excavator = (over: object = {}) => ({
  kind: 'HEAVY_MACHINERY',
  description: 'Excavadora sobre orugas',
  quantity: 1,
  unitWeightKg: '22000',
  dimensions: cm(980, 300, 320),
  goodsCategoryId: null,
  priceClassCode: null,
  vehicle: null,
  ...over,
});
const at = (itemSeq: number, zoneCode: string, ...slotCodes: string[]): Slot => ({
  itemSeq,
  zoneCode,
  slotCodes,
});

describe('Fase 10 · criterio: empresa solo de carga y vehículos, de la configuración a la entrega', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;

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
    key?: string,
  ) => {
    const agent = http();
    let req = agent[method](`/api/v1/${path}`)
      .set('Host', c.host)
      .set('Cookie', await cookie(c, userId));
    if (method !== 'get') req = req.set('X-CSRF-Token', CSRF);
    if (key) req = req.set('Idempotency-Key', key);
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
        { modality: 'RIVER', service: 'CARGO' },
        { modality: 'RIVER', service: 'VEHICLE_TRANSPORT' },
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
      await seedPlatformSession(seed, { email: 'criterio10@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'solo-carga', name: 'Carga' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '199.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['CARGO', 'VEHICLE_TRANSPORT'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('crit10-a', v.body.id);
    b = await company('crit10-b', v.body.id);
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([owner.end(), seed.end()]);
  });

  const expectError = (res: request.Response, status: number, code: string, message?: string) => {
    expect([res.status, res.body.error?.code]).toEqual([status, code]);
    if (message !== undefined) expect(res.body.error.message).toBe(message);
  };
  const okBody = (res: request.Response) => {
    expect([res.status < 300, res.body.error?.message]).toEqual([true, undefined]);
    return res.body;
  };
  const post = (path: string, body: object = {}, userId?: string, key?: string) =>
    as(a, 'post', path, body, userId, key);
  const put = (path: string, body: object) => as(a, 'put', path, body);
  const get = async (path: string, userId?: string) => okBody(await as(a, 'get', path, undefined, userId));
  const day = (offset: number) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };

  const branch = { pcl: '', iqt: '' };
  const counter = { pcl: '', iqt: '' };
  /** Su gente, cada uno con lo suyo. */
  const people = { counter: '', dispatcher: '', supervisor: '', dock: '', delivery: '' };
  let routeId = '';
  let tableId = '';
  let boat = { typeId: '', layoutId: '' };

  const member = async (email: string, codes: string[]) => {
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
    return userId;
  };

  /** Un viaje Pucallpa → Contamana → Iquitos en su propia motonave, que sale en unas horas. */
  let trips = 0;
  const openTrip = async (): Promise<Trip> => {
    trips += 1;
    const code = `MN-0${trips}`;
    const vehicle = okBody(
      await post('vehicles', {
        code,
        name: `Motonave ${trips}`,
        vehicleTypeId: boat.typeId,
        registration: code,
        status: 'ACTIVE',
        ownership: 'OWN',
        nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
        features: [],
      }),
    );
    okBody(
      await post(`vehicles/${vehicle.id}/layout-assignments`, {
        layoutId: boat.layoutId,
        version: 1,
        validFrom: day(0),
        validTo: null,
      }),
    );
    const trip = okBody(
      await post('trips', {
        routeId,
        departureLocal: new Date(Date.now() + (trips - 4) * 3_600_000).toISOString().slice(0, 16),
        vehicleId: vehicle.id,
        layout: null,
        minPassengers: null,
        confirmationDeadlineLocal: null,
      }),
    );
    okBody(await post(`trips/${trip.id}/open`));
    return trip;
  };

  const pricing = (items: Item[]) => ({
    rateTableId: items.some((i) => i.vehicle === null) ? tableId : null,
    routeId: items.some((i) => i.vehicle !== null) ? routeId : null,
  });
  const register = async (items: Item[]): Promise<CargoOrder> =>
    okBody(
      await post(
        'cargo-orders',
        {
          channelId: counter.pcl,
          originBranchId: branch.pcl,
          destinationBranchId: branch.iqt,
          sender: { ...SENDER, phone: '987654321' },
          recipient: { ...RECIPIENT, phone: '965000111' },
          description: 'Traslado de equipos a la obra',
          specialConditions: null,
          declaredValue: null,
          items,
        },
        people.counter,
        randomUUID(),
      ),
    );
  const quote = async (id: string, items: Item[], expectedComputedTotal: string) =>
    post(
      `cargo-orders/${id}/quotes`,
      { ...pricing(items), expectedComputedTotal, finalTotal: null, overrideReason: null },
      people.counter,
    );
  const accept = (id: string, version: number, expectedTotal: string) =>
    post(
      `cargo-orders/${id}/quotes/${version}/accept`,
      { via: 'IN_PERSON', acceptedBy: SENDER, expectedTotal },
      people.counter,
    );
  const contract = (id: string, total: string) =>
    post(
      `cargo-orders/${id}/contract`,
      {
        channelId: counter.pcl,
        expectedTotal: total,
        paymentMode: 'ORIGIN',
        payments: [{ method: 'CASH', walletBrand: null, amount: total, reference: null, provider: null }],
      },
      people.counter,
      randomUUID(),
    );
  /** Registrado, cotizado, aceptado y contratado, todo por el mostrador. */
  const contracted = async (...items: Item[]): Promise<string> => {
    const o = await register(items);
    const total = okBody(
      await post(`cargo-orders/${o.id}/quotes/preview`, pricing(items), people.counter),
    ).computedTotal;
    okBody(await quote(o.id, items, total));
    okBody(await accept(o.id, 1, total));
    expect(okBody(await contract(o.id, total)).status).toBe('CONTRACTED');
    return o.id;
  };
  const assign = (id: string, trip: Trip, items: Slot[]) =>
    post(`cargo-orders/${id}/assignments`, { tripId: trip.id, items }, people.dispatcher);
  const act = (id: string, assignmentId: string, action: string, userId: string, body: object = {}) =>
    post(`cargo-orders/${id}/assignments/${assignmentId}/${action}`, body, userId);
  const deliver = (id: string, receiver: object, plates: string[]) =>
    post(`cargo-orders/${id}/deliver`, { receiver, plates, notes: null }, people.delivery);
  const order = async (id: string) => CargoOrderSchema.parse(await get(`cargo-orders/${id}`));
  const track = (code: string, c = a) =>
    http().post('/api/v1/public/cargo-tracking').set('Host', c.host).send({ code });
  /** Lo ocupado en cada tramo: peso y metros lineales de la zona, y si el espacio está libre. */
  const occupied = async (trip: Trip, zone: string) => {
    const { pools } = (await get(`trips/${trip.id}/availability`)) as {
      pools: { dimension: string; zoneCode: string; used: number[] }[];
    };
    return ['WEIGHT_KG', 'LINEAR_M'].map(
      (d) => pools.find((p) => p.zoneCode === zone && p.dimension === d)?.used,
    );
  };

  it('se configura desde cero, solo con CARGO y VEHICLE_TRANSPORT: pasajes y encomiendas no existen para ella', async () => {
    expect([...(await get('auth/session')).modules].sort()).toEqual(['CARGO', 'VEHICLE_TRANSPORT']);
    for (const [method, path] of [
      ['get', 'bookings'],
      ['post', 'bookings'],
      ['post', 'tickets/verify'],
      ['get', 'shipments'],
      ['post', 'shipments'],
      ['get', 'transfers'],
    ] as const)
      expectError(await as(a, method, path, method === 'post' ? {} : undefined), 403, 'MODULE_NOT_ENABLED');

    const loc: Record<string, string> = {};
    for (const [key, name] of [
      ['pcl', 'Pucallpa'],
      ['con', 'Contamana'],
      ['iqt', 'Iquitos'],
    ] as const)
      loc[key] = okBody(
        await post('locations', { name, kind: 'PORT', lat: null, lng: null, ubigeo: null, region: null }),
      ).id;
    for (const key of ['pcl', 'iqt'] as const)
      branch[key] = okBody(
        await post('branches', {
          code: key,
          name: `Puerto ${key.toUpperCase()}`,
          locationId: loc[key],
          address: 'Malecón 123',
          phones: [],
          isPickupPoint: key === 'iqt',
          isReceptionPoint: key === 'pcl',
        }),
      ).id;
    const channels = (await get('sales-channels')).channels as { id: string; branchId: string }[];
    for (const key of ['pcl', 'iqt'] as const)
      counter[key] = channels.find((c) => c.branchId === branch[key])?.id as string;

    const stop = (key: string, offsetMinutes: number, over: object = {}) => ({
      locationId: loc[key],
      offsetMinutes,
      dwellMinutes: 0,
      allowsBoarding: true,
      allowsAlighting: true,
      pathToNext: null,
      ...over,
    });
    routeId = okBody(
      await post('routes', {
        code: 'PCL-IQT',
        name: 'Pucallpa – Iquitos',
        modality: 'RIVER',
        stops: [
          stop('pcl', 0, { allowsAlighting: false }),
          stop('con', 720),
          stop('iqt', 2160, { allowsBoarding: false }),
        ],
      }),
    ).id;
    // Los vehículos, por unidad y clase; la maquinaria, por metro lineal.
    okBody(
      await post(`routes/${routeId}/fares`, {
        service: 'VEHICLE_TRANSPORT',
        validFrom: day(0),
        validTo: null,
        items: [
          {
            originLocationId: loc.pcl,
            destinationLocationId: loc.iqt,
            priceClassCode: 'CAMION',
            amount: '1500',
          },
        ],
      }),
    );
    tableId = okBody(await post('rate-tables', { name: 'Maquinaria', service: 'CARGO' })).id;
    okBody(
      await put(`rate-tables/${tableId}/draft`, {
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
    okBody(await post(`rate-tables/${tableId}/draft/publish`, { revision: 1, validFrom: day(0) }));
    okBody(
      await put('cargo-settings', { quoteValidDays: 7, quoteTerms: null, allowPayAtDestination: false }),
    );
    const layout = okBody(
      await post('layouts', {
        name: 'Motonave de carga',
        modality: 'RIVER',
        vehicleTypeId: null,
        document: MOTONAVE,
      }),
    );
    okBody(await post(`layouts/${layout.layoutId}/publish`));
    const type = okBody(
      await post('vehicle-types', { name: 'Motonave', modality: 'RIVER', catalogCode: null }),
    );
    boat = { typeId: type.id, layoutId: layout.layoutId };

    people.counter = await member('mostrador@crit10-a.pe', ['cargo.read', 'cargo.quote', 'cargo.contract']);
    people.dispatcher = await member('despacho@crit10-a.pe', [
      'cargo.read',
      'cargo.assign',
      'cargo.assignment.approve',
    ]);
    people.supervisor = await member('supervision@crit10-a.pe', ['cargo.read', 'cargo.assignment.approve']);
    people.dock = await member('muelle@crit10-a.pe', [
      'cargo.read',
      'cargo.load',
      'boarding.manage',
      'cargo.manifest',
    ]);
    people.delivery = await member('entrega@crit10-a.pe', ['cargo.read', 'cargo.deliver']);
  });

  it('un camión de 18 t y una excavadora: cotizar, contratar, asignar con aprobación, cargar, llevar y entregar', async () => {
    const items = [truck('CRI-101'), excavator()];
    const o = await register(items);
    expect(o.status).toBe('REQUESTED');
    // 1500 del camión + 9,80 m × 120 de la excavadora = 2676.
    const preview = okBody(await post(`cargo-orders/${o.id}/quotes/preview`, pricing(items), people.counter));
    expect(preview.computedTotal).toBe('2676.00');
    expectError(await quote(o.id, items, '2675.99'), 409, 'CONFLICT');
    okBody(await quote(o.id, items, '2676.00'));
    expectError(await contract(o.id, '2676.00'), 409, 'CONFLICT');
    okBody(await accept(o.id, 1, '2676.00'));
    const trip = await openTrip();
    // Sin contratar no se asigna.
    expectError(
      await assign(o.id, trip, [at(1, 'VEHICULOS', 'V3'), at(2, 'MAQUINARIA')]),
      409,
      'CONFLICT',
      'El pedido aún no está contratado: contrátalo antes de asignarlo a un viaje',
    );
    expect(okBody(await contract(o.id, '2676.00')).status).toBe('CONTRACTED');

    const planned = CargoOrderSchema.parse(
      okBody(await assign(o.id, trip, [at(1, 'VEHICULOS', 'V3'), at(2, 'MAQUINARIA')])),
    );
    const of = (seq: number) => planned.assignments.find((x) => x.itemSeq === seq)?.id as string;
    const [first, digger] = [of(1), of(2)];
    expect(
      planned.assignments.map((x) => [x.itemSeq, x.status, x.slotCodes]).sort((x, y) => +x[0]! - +y[0]!),
    ).toEqual([
      [1, 'CONFIRMED', ['V3']],
      [2, 'PLANNED', []],
    ]);
    // Los dos ocupan ya, en los dos tramos.
    expect([await occupied(trip, 'VEHICULOS'), await occupied(trip, 'MAQUINARIA')]).toEqual([
      [
        [18000, 18000],
        [9.5, 9.5],
      ],
      [
        [22000, 22000],
        [9.8, 9.8],
      ],
    ]);

    // Sin aprobar no se carga; quien la pidió no la aprueba, aunque tenga el permiso.
    expectError(
      await act(o.id, digger, 'load', people.dock),
      409,
      'CONFLICT',
      'La asignación espera aprobación: aún no se carga',
    );
    expectError(await act(o.id, digger, 'approve', people.dispatcher), 403, 'FORBIDDEN');
    okBody(await act(o.id, digger, 'approve', people.supervisor));

    for (const id of [first, digger]) okBody(await act(o.id, id, 'load', people.dock));
    const manifest = CargoManifestSchema.parse(
      okBody(await post(`trips/${trip.id}/cargo-manifests`, { stopSeq: null }, people.dock)),
    );
    expect(manifest.content.totals).toEqual({ lines: 2, units: 2, vehicles: 1, weightKg: '40000.000' });
    const time = async (seq: number, what: 'arrive' | 'depart') =>
      okBody(await post(`trips/${trip.id}/stops/${seq}/${what}`, {}, people.dock));
    await time(0, 'depart');
    expect((await order(o.id)).status).toBe('IN_TRANSIT');
    await time(1, 'arrive');
    await time(1, 'depart');
    await time(2, 'arrive');
    // Falta bajar la excavadora: no se entrega a medias.
    okBody(await act(o.id, first, 'unload', people.dock));
    expectError(
      await deliver(o.id, RECIPIENT, ['CRI-101']),
      409,
      'CONFLICT',
      'El pedido aún no llega: se entrega cuando todo está descargado',
    );
    okBody(await act(o.id, digger, 'unload', people.dock));
    expect((await order(o.id)).status).toBe('UNLOADED');

    expectError(
      await deliver(o.id, RECIPIENT, []),
      409,
      'CONFLICT',
      'Verifica la placa CRI-101 antes de entregar',
    );
    expectError(await deliver(o.id, { ...RECIPIENT, docNumber: '40000000' }, ['CRI-101']), 409, 'CONFLICT');
    // 6 entregas correctas a la vez entregan una.
    const all = await Promise.all(Array.from({ length: 6 }, () => deliver(o.id, RECIPIENT, ['CRI-101'])));
    expect(all.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    expect((await order(o.id)).status).toBe('DELIVERED');

    const res = await track(o.label);
    const seen = PublicCargoTrackingSchema.parse(okBody(res));
    expect([seen.status, seen.events.map((e) => e.status)]).toEqual([
      'DELIVERED',
      ['REGISTERED', 'CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'ARRIVED', 'DELIVERED'],
    ]);
    expect(res.text).not.toMatch(/CRI-101|Volvo|Luis|Rosa|41234567|45678912|987654321|965000111|2676/);
  });

  it('rechaza lo que no cabe: medidas, peso por unidad, espacio ocupado, peso y metros del tramo; todo o nada', async () => {
    const trip = await openTrip();
    // Una unidad que no cabe por sus medidas o su peso.
    const long = await contracted(truck('CRI-201', { dimensions: cm(1050, 250, 380) }));
    expectError(
      await assign(long, trip, [at(1, 'VEHICULOS', 'V1')]),
      409,
      'CONFLICT',
      'El renglón 1 no cabe en «Cubierta de vehículos»: mide 10.50 m de largo y el máximo es 10.00 m',
    );
    const heavy = await contracted(truck('CRI-202', { unitWeightKg: '30001' }));
    expectError(
      await assign(heavy, trip, [at(1, 'VEHICULOS', 'V1')]),
      409,
      'CONFLICT',
      'El renglón 1 no cabe en «Cubierta de vehículos»: pesa 30001 kg por unidad y el máximo es 30000 kg',
    );
    const wide = await contracted(excavator({ dimensions: cm(980, 360, 320) }));
    expectError(
      await assign(wide, trip, [at(1, 'MAQUINARIA')]),
      409,
      'CONFLICT',
      'El renglón 1 no cabe en «Maquinaria»: mide 3.60 m de ancho y el máximo es 3.50 m',
    );
    expect([await occupied(trip, 'VEHICULOS'), await occupied(trip, 'MAQUINARIA')]).toEqual([
      [
        [0, 0],
        [0, 0],
      ],
      [
        [0, 0],
        [0, 0],
      ],
    ]);

    // El espacio ocupado, y las 60 t: el cuarto camión de 18 t no entra aunque V4 esté libre.
    for (const [i, slot] of ['V1', 'V2', 'V3'].entries())
      okBody(await assign(await contracted(truck(`CRI-21${i}`)), trip, [at(1, 'VEHICULOS', slot)]));
    const fourth = await contracted(truck('CRI-220'), excavator());
    expectError(
      await assign(fourth, trip, [at(1, 'VEHICULOS', 'V3'), at(2, 'MAQUINARIA')]),
      409,
      'RESOURCE_UNAVAILABLE',
      'Ocupado entre Pucallpa y Iquitos: V3',
    );
    expectError(
      await assign(fourth, trip, [at(1, 'VEHICULOS', 'V4'), at(2, 'MAQUINARIA')]),
      409,
      'CAPACITY_EXCEEDED',
      'La zona VEHICULOS (kg) sin capacidad entre Pucallpa y Contamana',
    );
    // Todo o nada: la excavadora, que sí cabía, tampoco quedó asignada ni ocupa.
    const still = await order(fourth);
    expect([still.status, still.assignments]).toEqual(['CONTRACTED', []]);
    expect([await occupied(trip, 'VEHICULOS'), await occupied(trip, 'MAQUINARIA')]).toEqual([
      [
        [54000, 54000],
        [28.5, 28.5],
      ],
      [
        [0, 0],
        [0, 0],
      ],
    ]);

    // Los metros lineales: tres piezas de 10,50 m pesan poco, pero la tercera pasa de los 30 m.
    const piece = excavator({ unitWeightKg: '9000', dimensions: cm(1050, 300, 320) });
    for (let i = 0; i < 2; i += 1) okBody(await assign(await contracted(piece), trip, [at(1, 'MAQUINARIA')]));
    const third = await assign(await contracted(piece), trip, [at(1, 'MAQUINARIA')]);
    expectError(third, 409, 'CAPACITY_EXCEEDED');
    expect(third.body.error.message).toMatch(/^La zona MAQUINARIA \(m lineales\) sin capacidad/);
  });

  it('a la vez: 8 camiones por el último espacio y 8 excavadoras por el último cupo; gana una de cada', async () => {
    const trip = await openTrip();
    const race = async (items: Item[], slot: Slot) => {
      const all = await Promise.all(items.map(async (i) => assign(await contracted(i), trip, [slot])));
      return [all.filter((r) => r.status === 200).length, all.filter((r) => r.status === 409).length];
    };
    expect(
      await race(
        Array.from({ length: 8 }, (_, i) => truck(`CRI-30${i}`)),
        at(1, 'VEHICULOS', 'V2'),
      ),
    ).toEqual([1, 7]);
    // Con 22 t ocupadas de 50, otra de 22 t cabe y la siguiente no.
    okBody(await assign(await contracted(excavator()), trip, [at(1, 'MAQUINARIA')]));
    expect(
      await race(
        Array.from({ length: 8 }, () => excavator()),
        at(1, 'MAQUINARIA'),
      ),
    ).toEqual([1, 7]);
    expect([await occupied(trip, 'VEHICULOS'), await occupied(trip, 'MAQUINARIA')]).toEqual([
      [
        [18000, 18000],
        [9.5, 9.5],
      ],
      [
        [44000, 44000],
        [19.6, 19.6],
      ],
    ]);
  });

  it('la excavadora sin aprobar pierde su lugar cuando el viaje sale, y su pedido vuelve a esperar viaje', async () => {
    const trip = await openTrip();
    const id = await contracted(excavator());
    okBody(await assign(id, trip, [at(1, 'MAQUINARIA')]));
    expect((await order(id)).status).toBe('SCHEDULED');
    okBody(await post(`trips/${trip.id}/stops/0/depart`, {}, people.dock));
    const after = await order(id);
    expect([after.status, after.assignments[0]?.status]).toEqual(['CONTRACTED', 'RELEASED']);
    expect((await occupied(trip, 'MAQUINARIA'))[0]).toEqual([0, 0]);
  });

  it('otra empresa con el mismo plan no ve, no asigna, no entrega y no encuentra en su seguimiento', async () => {
    const { orders } = (await get('cargo-orders')) as { orders: { id: string; label: string }[] };
    expect(orders.length).toBeGreaterThan(0);
    const o = orders[0] as { id: string; label: string };
    expect((await as(b, 'get', 'cargo-orders')).body.orders).toEqual([]);
    expectError(await as(b, 'get', `cargo-orders/${o.id}`), 404, 'NOT_FOUND');
    expectError(
      await as(b, 'post', `cargo-orders/${o.id}/deliver`, {
        receiver: RECIPIENT,
        plates: [],
        notes: null,
      }),
      404,
      'NOT_FOUND',
    );
    expectError(await track(o.label, b), 404, 'NOT_FOUND');
    const trip = await openTrip();
    const res = await as(b, 'post', `cargo-orders/${o.id}/assignments`, {
      tripId: trip.id,
      items: [at(1, 'MAQUINARIA')],
    });
    expectError(res, 400, 'VALIDATION_FAILED', 'Ese viaje no es de la empresa');
  });
});
