/**
 * Fase 9.7 · Criterio de aceptación (roadmap): «Tenant solo de encomiendas operativo; PIN de 4 dígitos según la regla de
 * negocio». PostgreSQL y Redis reales. Una empresa con un plan que solo trae `PARCELS` se configura desde cero por la API
 * (ubicaciones, sucursales, tarifario, ruta, lancha con bodega, viaje y su gente con sus permisos), recibe con clave, carga
 * en el viaje, despacha con la salida, recibe en destino y entrega con la clave; la clave se cuida como dice la regla
 * (4 dígitos con ceros, intentos que cuentan aunque lleguen juntos, bloqueo, reemplazo con cuatro ojos) y nunca sale de la
 * API: ni en respuestas ni en registros ni en claro en la base. Los pasajes no existen para ella; otra empresa no ve nada.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { SENDER_DECLARATION, emptyLayout, pooledZone } from '@yebo/contracts';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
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
/** Clave con ceros adelante; y la nueva, que se busca en todo lo que sale. */
const PIN = '0042';
const NEW_PIN = '8317';
/**
 * La clave como valor suelto: no dentro de un id, una hora, un hash o un número más largo, donde cuatro cifras cualesquiera
 * aparecen por azar (así fallaba 1 de cada 5 corridas).
 */
const LOOSE = `(^|[^0-9A-Za-z+/._-])${NEW_PIN}([^0-9A-Za-z+/._-]|$)`;
const loosePin = new RegExp(LOOSE);

type Company = { id: string; host: string; adminUserId: string };
type Method = 'get' | 'put' | 'post';
type Parcel = { id: string; label: string; packages: { id: string; label: string }[] };

const PLACES = {
  pucallpa: { name: 'Pucallpa', kind: 'PORT', lat: -8.3791, lng: -74.5539 },
  contamana: { name: 'Contamana', kind: 'PORT', lat: -7.3352, lng: -75.0094 },
  iquitos: { name: 'Iquitos', kind: 'CITY', lat: -3.7491, lng: -73.2472 },
} as const;
type Place = keyof typeof PLACES;

describe('Fase 9 · criterio: empresa solo de encomiendas, de la configuración a la entrega con clave', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;
  /** Todo lo que la API escribe en sus registros mientras corre el criterio. */
  const logs: string[] = [];
  const restore: (() => void)[] = [];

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
    const agent = http();
    let req = agent[method](path)
      .set('Host', c.host)
      .set('Cookie', await cookie(c, userId));
    if (method !== 'get') req = req.set('X-CSRF-Token', CSRF);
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
      services: [{ modality: 'RIVER', service: 'PARCEL' }],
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
    // Los registros, encendidos y capturados: lo que la API escribiría en producción.
    const capture =
      <A extends unknown[]>(fn: (...args: A) => unknown) =>
      (...args: A) => {
        const chunk = args.find((x) => typeof x === 'string' || Buffer.isBuffer(x));
        if (chunk !== undefined) logs.push(String(chunk));
        return fn(...args);
      };
    const writeSync = fs.writeSync;
    const stdout = process.stdout.write.bind(process.stdout);
    fs.writeSync = capture(writeSync as (...args: unknown[]) => number) as typeof fs.writeSync;
    process.stdout.write = capture(stdout as (...args: unknown[]) => boolean) as typeof process.stdout.write;
    restore.push(() => {
      fs.writeSync = writeSync;
      process.stdout.write = stdout;
    });
    const level = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'info';
    restore.push(() => {
      process.env.LOG_LEVEL = level;
    });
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
      await seedPlatformSession(seed, { email: 'criterio9@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', {
      code: 'solo-encomiendas',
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
    a = await company('crit9-a', v.body.id);
    b = await company('crit9-b', v.body.id);
  });

  afterAll(async () => {
    for (const r of restore.reverse()) r();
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
  const post = (path: string, body: object = {}, userId?: string, c: Company = a) =>
    as(c, 'post', `/api/v1/${path}`, body, userId);
  const put = (path: string, body: object) => as(a, 'put', `/api/v1/${path}`, body);
  const get = async (path: string, userId?: string) =>
    okBody(await as(a, 'get', `/api/v1/${path}`, undefined, userId));
  const day = (offset: number) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  /** Local de Lima a `hours` horas de ahora (`AAAA-MM-DDTHH:mm`). */
  const soon = (hours: number) => new Date(Date.now() + (hours - 5) * 3_600_000).toISOString().slice(0, 16);

  const loc: Record<Place, string> = { pucallpa: '', contamana: '', iquitos: '' };
  const branch = { pcl: '', iqt: '' };
  const counter = { pcl: '', iqt: '' };
  const wh = { pcl: '', iqt: '' };
  const people = { origin: '', dock: '', destination: '', supervisor: '' };
  let tableId = '';
  let routeId = '';
  const boats: string[] = [];

  /** Una persona de la empresa con un rol propio y, si se indica, limitada a esas sucursales. */
  const member = async (email: string, codes: string[], branches: string[] = []) => {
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

  const SENDER = { docType: 'DNI', docNumber: '45678912' };
  const RECIPIENT = { docType: 'DNI', docNumber: '11112222' };
  const receiver = { ...RECIPIENT, givenNames: 'Luis', lastNames: 'Vela' };
  /** Recibida en Pucallpa por el mostrador de origen, con clave: 2 bultos (3 kg y 2 kg) a S/ 2.50 el kg. */
  const receive = async (pin: unknown = PIN, key = randomUUID()) =>
    http()
      .post('/api/v1/shipments')
      .set('Host', a.host)
      .set('Cookie', await cookie(a, people.origin))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', key)
      .send({
        channelId: counter.pcl,
        originBranchId: branch.pcl,
        destinationBranchId: branch.iqt,
        rateTableId: tableId,
        packages: ['3', '2'].map((weightKg) => ({
          weightKg,
          dimensions: { lengthCm: 40, widthCm: 30, heightCm: 25 },
          goodsCategoryId: null,
          description: null,
        })),
        sender: { ...SENDER, givenNames: 'Rosa', lastNames: 'Pinedo', phone: '987654321' },
        recipient: { ...receiver, phone: '965000111' },
        description: 'Ropa y víveres',
        observations: null,
        declaredValue: null,
        declarationVersion: SENDER_DECLARATION.version,
        expectedTotal: '12.50',
        paymentMode: 'ORIGIN',
        payments: [{ method: 'CASH', walletBrand: null, amount: '12.50', reference: null, provider: null }],
        pin,
      });
  const deliver = (p: Parcel, pin: string | null, userId = people.destination) =>
    post(`shipments/${p.id}/deliver`, { pin, receiver, notes: null }, userId);
  const track = (p: Parcel, c: Company = a) =>
    http().post('/api/v1/public/tracking').set('Host', c.host).send({ code: p.label.toLowerCase() });
  const view = (p: Parcel) => get(`shipments/${p.id}`);

  /** Viaje Pucallpa → Contamana → Iquitos que sale en dos o tres horas, cada uno en su lancha; su bodega lleva 100 kg. */
  let trips = 0;
  const openTrip = async () => {
    const vehicleId = boats[trips] as string;
    trips += 1;
    const trip = okBody(
      await post('trips', {
        routeId,
        departureLocal: soon(1 + trips),
        vehicleId,
        layout: null,
        minPassengers: null,
        confirmationDeadlineLocal: null,
      }),
    );
    okBody(await post(`trips/${trip.id}/open`));
    return trip as { id: string; code: string };
  };
  /** Cargada en el viaje por el muelle de origen, y lista para salir. */
  const load = async (trip: { id: string }, parcels: Parcel[]) => {
    const t = okBody(
      await post(
        'transfers',
        {
          originWarehouseId: wh.pcl,
          destinationWarehouseId: wh.iqt,
          trip: { tripId: trip.id, fromSeq: 0, toSeq: 2, zoneCode: 'BODEGA' },
          carrier: null,
          observations: null,
        },
        people.dock,
      ),
    );
    for (const p of parcels) okBody(await post(`transfers/${t.id}/packages`, { code: p.label }, people.dock));
    okBody(await post(`transfers/${t.id}/ready`, {}, people.dock));
    return t as { id: string; label: string };
  };

  it('se configura desde cero, solo con PARCELS: los pasajes no existen para ella', async () => {
    expect((await get('auth/session')).modules).toEqual(['PARCELS']);
    // Lo de pasajes responde que el módulo no está, aunque sea su administrador.
    for (const [method, path] of [
      ['get', 'bookings'],
      ['post', 'bookings'],
      ['post', 'tickets/verify'],
      ['get', `trips/${randomUUID()}/manifests`],
      ['post', `trips/${randomUUID()}/boarding/search`],
    ] as const)
      expectError(
        await as(a, method, `/api/v1/${path}`, method === 'post' ? {} : undefined),
        403,
        'MODULE_NOT_ENABLED',
      );

    for (const [key, place] of Object.entries(PLACES) as [Place, (typeof PLACES)[Place]][])
      loc[key] = okBody(await post('locations', { ...place, ubigeo: null, region: null })).id;
    for (const [key, place] of [
      ['pcl', 'pucallpa'],
      ['iqt', 'iquitos'],
    ] as const)
      branch[key] = okBody(
        await post('branches', {
          code: key,
          name: `Agencia ${key.toUpperCase()}`,
          locationId: loc[place],
          address: 'Jr. Ucayali 120',
          phones: [],
          isPickupPoint: true,
          isReceptionPoint: true,
        }),
      ).id;
    // Cada sucursal trae su mostrador y su almacén.
    const channels = (await get('sales-channels')).channels as { id: string; branchId: string }[];
    const warehouses = (await get('warehouses')).warehouses as { id: string; branchId: string }[];
    for (const key of ['pcl', 'iqt'] as const) {
      counter[key] = channels.find((c) => c.branchId === branch[key])?.id as string;
      wh[key] = warehouses.find((w) => w.branchId === branch[key])?.id as string;
      expect([counter[key], wh[key]]).toEqual([expect.any(String), expect.any(String)]);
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

    const stop = (place: Place, offsetMinutes: number, over: object = {}) => ({
      locationId: loc[place],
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
          stop('pucallpa', 0, { allowsAlighting: false }),
          stop('contamana', 720),
          stop('iquitos', 2160, { allowsBoarding: false }),
        ],
      }),
    ).id;
    const layout = okBody(
      await post('layouts', {
        name: 'Lancha de carga',
        modality: 'RIVER',
        vehicleTypeId: null,
        document: {
          ...emptyLayout('RIVER'),
          zones: [
            pooledZone('BODEGA', 'Bodega', 'HOLD', 'PARCEL', { x: 0, y: 0, w: 10, h: 10 }, [
              { dimension: 'WEIGHT_KG', value: 100 },
              { dimension: 'VOLUME_M3', value: 10 },
            ]),
          ],
          totalPersons: 4,
        },
      }),
    );
    okBody(await post(`layouts/${layout.layoutId}/publish`));
    const type = okBody(
      await post('vehicle-types', { name: 'Lancha', modality: 'RIVER', catalogCode: null }),
    );
    for (const code of ['LANCHA-01', 'LANCHA-02']) {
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
      boats.push(vehicleId);
    }

    // La regla de la empresa: clave obligatoria, 3 intentos, y el reemplazo lo aprueba otra persona.
    okBody(
      await put('shipment-settings', {
        requireDeliveryPin: true,
        deliveryPinMaxAttempts: 3,
        allowPayAtDestination: false,
      }),
    );
    okBody(
      await put('delivery-settings', {
        requireRecipientIdOnDelivery: true,
        deliveryPinOperatorLimit: 50,
        pinResetFourEyes: true,
        exceptionalDeliveryEnabled: false,
        exceptionalDeliverySecondApprovalThreshold: null,
        exceptionalDeliveryRequiredEvidence: [],
        uncollectedDays: null,
      }),
    );
    // Su gente, cada uno con lo suyo y en su sucursal.
    people.origin = await member(
      'mostrador@crit9-a.pe',
      ['shipments.receive', 'shipments.read'],
      [branch.pcl],
    );
    people.dock = await member(
      'muelle@crit9-a.pe',
      ['transfers.manage', 'boarding.manage', 'shipments.read'],
      [branch.pcl],
    );
    people.destination = await member(
      'entrega@crit9-a.pe',
      ['transfers.receive', 'shipments.deliver', 'shipments.read', 'shipments.pin.reset'],
      [branch.iqt],
    );
    people.supervisor = await member('supervision@crit9-a.pe', ['shipments.pin.reset', 'shipments.read']);
  });

  it('PIN: 4 dígitos, con ceros; obligatorio según la regla; nunca sale de la API ni se guarda en claro', async () => {
    expectError(await receive(null), 422, 'DELIVERY_PIN_REQUIRED');
    for (const bad of ['42', '00421', 42, 'abcd', ' 0042'])
      expectError(await receive(bad), 400, 'VALIDATION_FAILED');
    const res = await receive();
    const p = okBody(res) as Parcel & { total: string };
    expect([res.status, res.body.requiresPin, res.body.status, p.packages.length]).toEqual([
      201,
      true,
      'RECEIVED',
      2,
    ]);
    expect(Object.keys(res.body).filter((k) => /pin|secret/i.test(k))).toEqual(['requiresPin']);
    const secret = (
      await seed.query(`SELECT * FROM shipment_delivery_secrets WHERE shipment_id = $1`, [p.id])
    ).rows;
    expect(secret).toHaveLength(1);
    expect([
      secret[0].status,
      secret[0].failed_attempts,
      String(secret[0].pin_hash).startsWith('$argon2id$'),
    ]).toEqual(['ACTIVE', 0, true]);
    // No se entrega lo que no llegó.
    expectError(await deliver(p, PIN), 409, 'CONFLICT', 'La encomienda no está completa en Agencia IQT');
  });

  it('de la recepción a la entrega: en el viaje, la salida despacha, se recibe en Iquitos y se entrega con la clave', async () => {
    const [p, q] = [okBody(await receive()) as Parcel, okBody(await receive()) as Parcel];
    expect((await track(p)).body).toMatchObject({ status: 'RECEIVED', requiresPin: true, pickup: null });
    const trip = await openTrip();
    const t = await load(trip, [p, q]);
    // Lleva 10 kg en la bodega, en los dos tramos.
    const pools = (await get(`trips/${trip.id}/availability`)).pools as {
      dimension: string;
      zoneCode: string;
      used: number[];
    }[];
    expect(pools.find((x) => x.zoneCode === 'BODEGA' && x.dimension === 'WEIGHT_KG')?.used).toEqual([10, 10]);
    // Sale con el viaje (F9-Q12): registrar la salida, con solo PARCELS, despacha su carga.
    okBody(await post(`trips/${trip.id}/stops/0/depart`, {}, people.dock));
    expect([(await get(`transfers/${t.id}`)).status, (await view(p)).status]).toEqual([
      'IN_TRANSIT',
      'IN_TRANSIT',
    ]);
    expect((await track(p)).body.status).toBe('IN_TRANSIT');
    // En Iquitos se recibe bulto por bulto.
    for (const x of [...p.packages, ...q.packages])
      okBody(
        await post(
          `transfers/${t.id}/receive`,
          { code: x.label, condition: 'OK', notes: null },
          people.destination,
        ),
      );
    expect(okBody(await post(`transfers/${t.id}/close`, {}, people.destination)).status).toBe('RECEIVED');
    expect((await view(p)).status).toBe('READY_FOR_PICKUP');
    const ready = okBody(await track(p));
    expect([ready.status, ready.pickup?.branchName, ready.requiresPin]).toEqual([
      'READY_FOR_PICKUP',
      'Agencia IQT',
      true,
    ]);
    expect(JSON.stringify(ready)).not.toMatch(/Rosa|Pinedo|Luis|Vela|45678912|11112222|Ropa/);

    // Sin la clave no se entrega; con una incorrecta, se cuenta.
    expectError(await deliver(p, null), 422, 'DELIVERY_PIN_REQUIRED');
    expectError(
      await deliver(p, '0043'),
      422,
      'DELIVERY_PIN_INVALID',
      'Clave incorrecta. Intentos restantes: 2',
    );
    const done = okBody(await deliver(p, PIN));
    expect([done.status, done.keyStatus, done.deliveries[0].method, done.deliveries[0].relationship]).toEqual(
      ['DELIVERED', { status: 'CONSUMED', failedAttempts: 1 }, 'PIN', 'RECIPIENT'],
    );
    expectError(await deliver(p, PIN), 409, 'CONFLICT', 'La encomienda ya se entregó');
    expect((await track(p)).body.status).toBe('DELIVERED');

    // La otra: 10 entregas con la clave correcta a la vez entregan una.
    const all = await Promise.all(Array.from({ length: 10 }, () => deliver(q, PIN)));
    expect([all.filter((r) => r.status === 200).length, all.filter((r) => r.status === 409).length]).toEqual([
      1, 9,
    ]);
    const confirmations = await seed.query(
      `SELECT count(*)::int AS n FROM delivery_confirmations WHERE shipment_id = $1`,
      [q.id],
    );
    expect(confirmations.rows[0].n).toBe(1);
  });

  it('la regla de la clave: los intentos a la vez cuentan todos, se bloquea y solo el remitente la cambia, con cuatro ojos', async () => {
    const p = okBody(await receive()) as Parcel;
    const trip = await openTrip();
    const t = await load(trip, [p]);
    okBody(await post(`trips/${trip.id}/stops/0/depart`, {}, people.dock));
    for (const x of p.packages)
      okBody(
        await post(
          `transfers/${t.id}/receive`,
          { code: x.label, condition: 'OK', notes: null },
          people.destination,
        ),
      );
    okBody(await post(`transfers/${t.id}/close`, {}, people.destination));

    // 12 intentos incorrectos a la vez: 2 avisan los que quedan, el resto encuentra la clave bloqueada.
    const tries = await Promise.all(Array.from({ length: 12 }, () => deliver(p, '1234')));
    expect([
      tries.filter((r) => r.status === 422).length,
      tries.filter((r) => r.status === 423).length,
    ]).toEqual([2, 10]);
    expect((await view(p)).keyStatus).toEqual({ status: 'LOCKED', failedAttempts: 3 });
    // Bloqueada, ni la correcta entrega.
    expectError(await deliver(p, PIN), 423, 'DELIVERY_PIN_LOCKED');
    expect((await track(p)).body.status).toBe('READY_FOR_PICKUP');

    // El remitente pide cambiarla; lo aprueba otra persona, en su sesión.
    const reset = (authorizationId: string | null, sender = SENDER) =>
      post(
        `shipments/${p.id}/pin-reset`,
        { sender, pin: NEW_PIN, reason: 'La olvidó', authorizationId },
        people.destination,
      );
    expectError(await reset(null), 409, 'CONFLICT', 'El reemplazo lo aprueba otra persona: pídelo antes');
    const ask = okBody(
      await post(`shipments/${p.id}/pin-reset-requests`, { reason: 'No la recuerda' }, people.destination),
    ).id as string;
    expectError(
      await post(`shipment-authorizations/${ask}/approve`, {}, people.destination),
      403,
      'FORBIDDEN',
      'La aprueba otra persona, no quien la pidió',
    );
    okBody(await post(`shipment-authorizations/${ask}/approve`, {}, people.supervisor));
    expectError(await reset(ask, RECIPIENT), 409, 'CONFLICT', 'El documento no es el del remitente');
    const changed = await reset(ask);
    expect([okBody(changed).keyStatus, loosePin.test(changed.text)]).toEqual([
      { status: 'ACTIVE', failedAttempts: 0 },
      false,
    ]);
    expectError(await reset(ask), 409, 'CONFLICT');
    // La anterior ya no vale; la nueva entrega.
    expectError(await deliver(p, PIN), 422, 'DELIVERY_PIN_INVALID');
    expect(okBody(await deliver(p, NEW_PIN)).status).toBe('DELIVERED');
  });

  it('nada de la clave en los registros ni en la base, y otra empresa no ve ni toca nada', async () => {
    // Los registros se capturaron: hay peticiones de entrega, ninguna con la clave ni su hash.
    expect(logs.join('\n')).toMatch(/\/deliver/);
    const leaked = logs.filter((l) => loosePin.test(l) || /argon2|pinHash|"pin":"\d/.test(l));
    expect(leaked).toEqual([]);
    // En la base, la clave solo es un hash de argon2 con pepper; ninguna columna de texto la guarda.
    const leaks = await seed.query(
      `SELECT c.table_name, c.column_name FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.data_type IN ('text', 'character varying', 'jsonb')`,
    );
    const found: string[] = [];
    for (const { table_name: t, column_name: c } of leaks.rows as {
      table_name: string;
      column_name: string;
    }[]) {
      const hit = await seed.query(`SELECT 1 FROM "${t}" WHERE "${c}"::text ~ $1 LIMIT 1`, [LOOSE]);
      if (hit.rowCount) found.push(`${t}.${c}`);
    }
    expect(found).toEqual([]);

    // Otra empresa con el mismo plan: no ve las encomiendas, no las entrega y su seguimiento no las encuentra.
    const mine = (await get('shipments')).shipments as { id: string; label: string }[];
    expect(mine.length).toBeGreaterThan(0);
    const p = mine[0] as Parcel;
    expectError(await as(b, 'get', `/api/v1/shipments/${p.id}`), 404, 'NOT_FOUND');
    expectError(
      await post(`shipments/${p.id}/deliver`, { pin: PIN, receiver, notes: null }, undefined, b),
      404,
      'NOT_FOUND',
    );
    expectError(await track(p, b), 404, 'NOT_FOUND');
    expect(((await as(b, 'get', '/api/v1/shipments')).body.shipments as unknown[]).length).toBe(0);
  });
});
