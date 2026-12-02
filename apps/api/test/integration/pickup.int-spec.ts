/**
 * Fase 9.4c · Cambiar la sucursal de recojo (P77 y P87). PostgreSQL, Redis y el almacenamiento reales, con una empresa SOLO
 * de encomiendas: a otra sucursal del mismo distrito (ubigeo) o de la misma ubicación, antes de entregar; el estado se
 * vuelve a calcular; rechazos, permisos, ámbito, aislamiento y reglas de la base.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { SENDER_DECLARATION } from '@yebo/contracts';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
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

const PLACES = {
  pucallpa: { name: 'Pucallpa', kind: 'PORT', lat: -8.3791, lng: -74.5539, ubigeo: '250101' },
  iquitos: { name: 'Iquitos', kind: 'CITY', lat: -3.7491, lng: -73.2472, ubigeo: '160101' },
  /** Otra ubicación del mismo distrito. */
  masusa: { name: 'Puerto Masusa', kind: 'PORT', lat: -3.7351, lng: -73.2414, ubigeo: '160101' },
  /** Otro distrito de la misma ciudad. */
  punchana: { name: 'Punchana', kind: 'CITY', lat: -3.7273, lng: -73.2448, ubigeo: '160108' },
  /** Sin ubigeo: vale solo la misma ubicación. */
  requena: { name: 'Requena', kind: 'LANDING', lat: null, lng: null, ubigeo: null },
} as const;
type Place = keyof typeof PLACES;

describe('Fase 9.4c · cambiar la sucursal de recojo', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;
  const loc: Record<Place, string> = {
    pucallpa: '',
    iquitos: '',
    masusa: '',
    punchana: '',
    requena: '',
  };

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
      services: [
        { modality: 'LAND', service: 'PARCEL' },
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

  /** Transacción de yebo_app en el tenant, siempre revertida (o confirmada para ver el trigger diferido). */
  const inTenant = async <T>(
    c: Company,
    fn: (client: PoolClient) => Promise<T>,
    commit = false,
  ): Promise<T> => {
    const pool = testPool('app', DB, 1);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [c.id]);
      const result = await fn(client);
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
      await pool.end();
    }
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
    // Un solo servidor escuchando: con carga, uno por petición agota los puertos.
    await nest.listen(0, '127.0.0.1');
    app = nest;
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length > 0) await redis.client.del(...keys);
    staff = (
      await seedPlatformSession(seed, { email: 'recojo@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', {
      code: 'recojo',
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
    a = await company('rec-a', v.body.id);
    b = await company('rec-b', v.body.id);
    for (const [key, place] of Object.entries(PLACES) as [Place, (typeof PLACES)[Place]][]) {
      const created = await as(a, 'post', '/api/v1/locations', { ...place, region: null });
      expect(created.status).toBe(201);
      loc[key] = created.body.id;
    }
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([owner.end(), seed.end()]);
  });

  /** Pucallpa (origen); en Iquitos: IQT y IQ2 (misma ubicación), MSA (mismo distrito), PUN (otro distrito), NOR (no
   * recoge) y CER (archivada); en Requena, sin ubigeo: REQ y RQ2. */
  const KEYS = ['pcl', 'iqt', 'iq2', 'msa', 'pun', 'nor', 'cer', 'req', 'rq2'] as const;
  type Key = (typeof KEYS)[number];
  const blank = () => Object.fromEntries(KEYS.map((k) => [k, ''])) as Record<Key, string>;
  const wh = blank();
  const branch = blank();
  const counter = blank();
  let tableId = '';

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
  const get = async (path: string) => okBody(await as(a, 'get', `/api/v1/${path}`));
  const keyed = async (path: string, body: object, key: string = randomUUID(), userId = a.adminUserId) =>
    http()
      .post(`/api/v1/${path}`)
      .set('Host', a.host)
      .set('Cookie', await cookie(a, userId))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', key)
      .send(body);
  const cash = (amount: string) => [
    { method: 'CASH', walletBrand: null, amount, reference: null, provider: null },
  ];
  const SENDER = { docType: 'DNI', docNumber: '45678912' };
  const RECIPIENT = { docType: 'DNI', docNumber: '11112222' };
  const person = (over: object = {}) => ({ ...RECIPIENT, givenNames: 'Luis', lastNames: 'Vela', ...over });
  type Parcel = { id: string; label: string; packages: { id: string; label: string }[] };
  const rule = (over: object = {}) =>
    as(a, 'put', '/api/v1/shipment-settings', {
      requireDeliveryPin: false,
      deliveryPinMaxAttempts: 5,
      allowPayAtDestination: true,
      ...over,
    });
  const settings = (over: object = {}) =>
    as(a, 'put', '/api/v1/delivery-settings', {
      requireRecipientIdOnDelivery: true,
      deliveryPinOperatorLimit: 50,
      pinResetFourEyes: false,
      exceptionalDeliveryEnabled: false,
      exceptionalDeliverySecondApprovalThreshold: null,
      exceptionalDeliveryRequiredEvidence: [],
      uncollectedDays: null,
      ...over,
    });
  /** Recibida en Pucallpa, de `n` bultos de 1 kg. */
  const parcel = async (over: object = {}, n = 1): Promise<Parcel> => {
    const total = n.toFixed(2);
    return okBody(
      await keyed('shipments', {
        channelId: counter.pcl,
        originBranchId: branch.pcl,
        destinationBranchId: branch.iqt,
        rateTableId: tableId,
        packages: Array.from({ length: n }, () => ({
          weightKg: '1',
          dimensions: null,
          goodsCategoryId: null,
          description: null,
        })),
        sender: { ...SENDER, givenNames: 'Rosa', lastNames: 'Pinedo', phone: '987654321' },
        recipient: { ...RECIPIENT, givenNames: 'Luis', lastNames: 'Vela', phone: '965000111' },
        description: 'Ropa',
        observations: null,
        declaredValue: null,
        declarationVersion: SENDER_DECLARATION.version,
        expectedTotal: total,
        paymentMode: 'ORIGIN',
        payments: cash(total),
        pin: null,
        ...over,
      }),
    );
  };
  /** Un traslado en camión entre dos almacenes; `receive` falso lo deja en camino. */
  const move = async (p: Parcel, from: Key = 'pcl', to: Key = 'iqt', receive = true) => {
    const t = okBody(
      await post('transfers', {
        originWarehouseId: wh[from],
        destinationWarehouseId: wh[to],
        trip: null,
        carrier: 'Camión',
        observations: null,
      }),
    );
    for (const [step, body] of [
      ['packages', { code: p.label }],
      ['ready', {}],
      ['dispatch', {}],
    ] as const)
      okBody(await post(`transfers/${t.id}/${step}`, body));
    if (!receive) return t as { id: string };
    for (const x of p.packages)
      okBody(await post(`transfers/${t.id}/receive`, { code: x.label, condition: 'OK', notes: null }));
    return okBody(await post(`transfers/${t.id}/close`)) as { id: string };
  };
  const arrived = async (over: object = {}, n = 1) => {
    const p = await parcel(over, n);
    await move(p);
    return p;
  };
  const deliver = (p: Parcel, over: object = {}, userId?: string) =>
    post(`shipments/${p.id}/deliver`, { pin: null, receiver: person(), notes: null, ...over }, userId);
  const view = (p: Parcel) => get(`shipments/${p.id}`);
  const REASON = 'La destinataria vive cerca de la otra agencia';
  const change = (p: Parcel, to: Key, userId?: string, reason = REASON) =>
    post(`shipments/${p.id}/pickup-branch`, { branchId: branch[to], reason }, userId);
  const options = async (p: Parcel) =>
    (await get(`shipments/${p.id}/pickup-branches`)) as {
      closedReason: string | null;
      branches: { id: string; code: string; name: string; locationName: string }[];
    };
  const statuses = async (p: Parcel) =>
    (
      await seed.query<{ s: string }>(
        `SELECT shipment_status::text AS s FROM tracking_events WHERE shipment_id = $1 AND package_id IS NULL ORDER BY seq`,
        [p.id],
      )
    ).rows.map((r) => r.s);
  const member = async (email: string, codes: string[], branches: string[] = []) => {
    const id = async (sql: string, args: unknown[]) =>
      (await seed.query<{ id: string }>(sql, args)).rows[0]?.id as string;
    const userId = await id(
      `INSERT INTO users (id, email, password_hash, full_name, status, updated_at) VALUES (gen_random_uuid(), $1, 'x', 'Persona', 'ACTIVE', now()) RETURNING id`,
      [email],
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
    for (const b of branches)
      await seed.query(
        `INSERT INTO membership_branch_scopes (tenant_id, membership_id, branch_id) VALUES ($1, $2, $3)`,
        [a.id, membershipId, b],
      );
    return userId;
  };

  it('preparación: sucursales en Pucallpa, Iquitos (tres lugares y dos distritos) y Requena', async () => {
    const places: Record<Key, Place> = {
      pcl: 'pucallpa',
      iqt: 'iquitos',
      iq2: 'iquitos',
      msa: 'masusa',
      pun: 'punchana',
      nor: 'iquitos',
      cer: 'iquitos',
      req: 'requena',
      rq2: 'requena',
    };
    for (const key of KEYS) {
      branch[key] = okBody(
        await post('branches', {
          code: key,
          name: `Agencia ${key.toUpperCase()}`,
          locationId: loc[places[key]],
          address: 'Jr. Uno 123',
          phones: [],
          isPickupPoint: key !== 'nor',
          isReceptionPoint: true,
        }),
      ).id;
    }
    okBody(await post(`branches/${branch.cer}/archive`));
    const channels = (await get('sales-channels')).channels as { id: string; branchId: string }[];
    const warehouses = (await get('warehouses')).warehouses as { id: string; branchId: string }[];
    for (const key of KEYS) {
      counter[key] = channels.find((c) => c.branchId === branch[key])?.id as string;
      wh[key] = warehouses.find((w) => w.branchId === branch[key])?.id as string;
    }
    tableId = okBody(await post('rate-tables', { name: 'General' })).id;
    okBody(
      await as(a, 'put', `/api/v1/rate-tables/${tableId}/draft`, {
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
              pricePerKg: '1',
              pricePerM3: null,
              pricePerPackage: null,
              fixedPrice: null,
              minCharge: null,
            },
          ],
        },
      }),
    );
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    okBody(await post(`rate-tables/${tableId}/draft/publish`, { revision: 1, validFrom: today }));
    okBody(await settings());
    okBody(await rule());
  });

  it('a qué sucursales: del mismo distrito o de la misma ubicación, activas, de recojo y con agencia', async () => {
    const p = await parcel();
    expect(await options(p)).toEqual({
      closedReason: null,
      branches: [
        { id: branch.iq2, code: 'IQ2', name: 'Agencia IQ2', locationName: 'Iquitos' },
        { id: branch.msa, code: 'MSA', name: 'Agencia MSA', locationName: 'Puerto Masusa' },
      ],
    });
    // Sin ubigeo, solo la misma ubicación.
    const r = await parcel({ destinationBranchId: branch.req });
    expect((await options(r)).branches.map((x) => x.code)).toEqual(['RQ2']);
    // Recibida en una sucursal del mismo distrito: el origen no se ofrece.
    const near = await parcel({ channelId: counter.msa, originBranchId: branch.msa });
    expect((await options(near)).branches.map((x) => x.code)).toEqual(['IQ2']);
    expectError(
      await change(near, 'msa'),
      409,
      'CONFLICT',
      'Solo a otra sucursal de Iquitos (mismo distrito) que reciba encomiendas',
    );
    // Desde otra ubicación del distrito: las dos de Iquitos.
    okBody(await change(p, 'msa'));
    expect((await options(p)).branches.map((x) => x.code)).toEqual(['IQ2', 'IQT']);
  });

  it('antes de salir, en camino y ya llegada: el estado se vuelve a calcular y el precio no cambia', async () => {
    // Recibida en el origen: dos cambios, en orden.
    const home = await parcel();
    const before = await view(home);
    const once = okBody(await change(home, 'msa'));
    expect([once.destination.id, once.status, once.total]).toEqual([branch.msa, 'RECEIVED', before.total]);
    const twice = okBody(await change(home, 'iqt', undefined, 'Se equivocó de agencia'));
    expect(twice.pickupChanges).toEqual([
      { from: 'Agencia IQT', to: 'Agencia MSA', reason: REASON, changedAt: expect.any(String) },
      {
        from: 'Agencia MSA',
        to: 'Agencia IQT',
        reason: 'Se equivocó de agencia',
        changedAt: expect.any(String),
      },
    ]);
    expect([twice.destination.id, twice.total, twice.sale.code]).toEqual([
      branch.iqt,
      before.total,
      before.sale.code,
    ]);

    // En camino: el traslado sigue a Iquitos; al llegar queda en almacén, no lista.
    const going = await parcel();
    const t = await move(going, 'pcl', 'iqt', false);
    expect(okBody(await change(going, 'iq2')).status).toBe('IN_TRANSIT');
    for (const x of going.packages)
      okBody(await post(`transfers/${t.id}/receive`, { code: x.label, condition: 'OK', notes: null }));
    okBody(await post(`transfers/${t.id}/close`));
    expect((await view(going)).status).toBe('IN_WAREHOUSE');

    // Ya lista en IQT: al cambiar a IQ2 deja de estar lista; no se entrega en IQ2 hasta trasladarla.
    const ready = await arrived({}, 2);
    expect((await view(ready)).status).toBe('READY_FOR_PICKUP');
    expect(okBody(await change(ready, 'iq2')).status).toBe('IN_WAREHOUSE');
    expectError(await deliver(ready), 409, 'CONFLICT', 'La encomienda no está completa en Agencia IQ2');
    await move(ready, 'iqt', 'iq2');
    expect((await view(ready)).status).toBe('READY_FOR_PICKUP');
    expect(okBody(await deliver(ready)).status).toBe('DELIVERED');
    expect(await statuses(ready)).toEqual([
      'RECEIVED',
      'IN_TRANSIT',
      'READY_FOR_PICKUP',
      'IN_WAREHOUSE',
      'IN_TRANSIT',
      'READY_FOR_PICKUP',
      'DELIVERED',
    ]);
    // Ya entregada: no cambia, y lo dice.
    expect(await options(ready)).toEqual({
      closedReason: 'La encomienda ya se entregó',
      branches: [],
    });
    expectError(await change(ready, 'iqt'), 409, 'CONFLICT', 'La encomienda ya se entregó');

    // Lista en la nueva sin trasladar: si ya estaba allí (el traslado llegó a IQ2 por error).
    const wrong = await parcel();
    await move(wrong, 'pcl', 'iq2');
    expect((await view(wrong)).status).toBe('IN_WAREHOUSE');
    expect(okBody(await change(wrong, 'iq2')).status).toBe('READY_FOR_PICKUP');
  });

  it('rechazos: la misma, otro distrito, sin recojo, archivada, el origen, otra empresa y cerradas', async () => {
    const p = await parcel();
    expectError(await change(p, 'iqt'), 409, 'CONFLICT', 'Ya se recoge en Agencia IQT');
    const far = 'Solo a otra sucursal de Iquitos (mismo distrito) que reciba encomiendas';
    for (const key of ['pun', 'nor', 'cer', 'pcl', 'req'] as const)
      expectError(await change(p, key), 409, 'CONFLICT', far);
    const other = okBody(await post('locations', { ...PLACES.iquitos, region: null }, undefined, b))
      .id as string;
    const foreign = okBody(
      await post(
        'branches',
        {
          code: 'ext',
          name: 'Agencia de otra',
          locationId: other,
          address: 'Jr. Dos 456',
          phones: [],
          isPickupPoint: true,
          isReceptionPoint: true,
        },
        undefined,
        b,
      ),
    ).id as string;
    expectError(
      await post(`shipments/${p.id}/pickup-branch`, { branchId: foreign, reason: REASON }),
      422,
      'VALIDATION_FAILED',
      'La sucursal no es de la empresa',
    );
    expectError(
      await post(`shipments/${p.id}/pickup-branch`, { branchId: randomUUID(), reason: REASON }),
      422,
      'VALIDATION_FAILED',
    );
    for (const body of [
      { branchId: branch.iq2, reason: 'ok' },
      { branchId: branch.iq2 },
      { branchId: 'x', reason: REASON },
      { branchId: branch.iq2, reason: REASON, extra: true },
    ])
      expectError(await post(`shipments/${p.id}/pickup-branch`, body), 400, 'VALIDATION_FAILED');
    expectError(await change({ ...p, id: randomUUID() }, 'iq2'), 404, 'NOT_FOUND');
    expectError(await change({ ...p, id: 'x' }, 'iq2'), 404, 'NOT_FOUND');
    expectError(await as(a, 'get', `/api/v1/shipments/${randomUUID()}/pickup-branches`), 404, 'NOT_FOUND');
    // Otra empresa no la ve.
    expectError(
      await post(`shipments/${p.id}/pickup-branch`, { branchId: foreign, reason: REASON }, undefined, b),
      404,
      'NOT_FOUND',
    );
    // Devuelta al remitente (en su sucursal de origen).
    const back = await parcel();
    okBody(
      await post(`shipments/${back.id}/return`, {
        sender: SENDER,
        receiver: { ...SENDER, givenNames: 'Rosa', lastNames: 'Pinedo' },
        reason: 'La pidió el remitente',
      }),
    );
    expect((await options(back)).closedReason).toBe('La encomienda ya se devolvió');
    expectError(await change(back, 'iq2'), 409, 'CONFLICT', 'La encomienda ya se devolvió');
    // Anulada.
    okBody(await post(`shipments/${p.id}/cancel`, { reason: 'Se registró dos veces' }));
    expect((await options(p)).closedReason).toBe('La recepción de la encomienda está anulada');
    expectError(await change(p, 'iq2'), 409, 'CONFLICT', 'La recepción de la encomienda está anulada');
    expect((await view(p)).pickupChanges).toEqual([]);
  });

  it('permisos y ámbito: con su permiso, y si trabaja solo en algunas sucursales, en la de ahora o en la nueva', async () => {
    const reader = await member('lee@rec-a.pe', ['shipments.read']);
    const outside = await member(
      'fuera@rec-a.pe',
      ['shipments.read', 'shipments.pickup.change'],
      [branch.pcl],
    );
    const here = await member('aqui@rec-a.pe', ['shipments.read', 'shipments.pickup.change'], [branch.iqt]);
    const there = await member('alla@rec-a.pe', ['shipments.read', 'shipments.pickup.change'], [branch.iq2]);
    const p = await parcel();
    expectError(await change(p, 'iq2', reader), 403, 'FORBIDDEN');
    expectError(
      await as(a, 'get', `/api/v1/shipments/${p.id}/pickup-branches`, undefined, reader),
      403,
      'FORBIDDEN',
    );
    expectError(
      await change(p, 'iq2', outside),
      403,
      'FORBIDDEN',
      'No trabajas en Agencia IQT ni en la sucursal nueva',
    );
    expect(okBody(await change(p, 'iq2', there)).destination.id).toBe(branch.iq2);
    expect(okBody(await change(p, 'msa', there)).destination.id).toBe(branch.msa);
    expectError(await change(p, 'iqt', outside), 403, 'FORBIDDEN');
    expect(okBody(await change(p, 'iqt', here)).destination.id).toBe(branch.iqt);
    const [who] = (
      await seed.query<{ kind: string; by: string }>(
        `SELECT changed_by_kind::text AS kind, changed_by_id::text AS by FROM shipment_pickup_changes
          WHERE shipment_id = $1 ORDER BY seq DESC LIMIT 1`,
        [p.id],
      )
    ).rows;
    const membership = (
      await seed.query<{ id: string }>(`SELECT id FROM tenant_memberships WHERE user_id = $1`, [here])
    ).rows[0]?.id;
    expect(who).toEqual({ kind: 'MEMBERSHIP', by: membership });
  });

  it('la base: el destino cambia solo con su registro, que se revisa y solo se agrega', async () => {
    const fails = (sql: string, args: unknown[], pattern: RegExp, c: Company = a) =>
      expect(inTenant(c, (x) => x.query(sql, args), true)).rejects.toThrow(pattern);
    const p = await parcel();
    const insert = (to: Key, from = branch.iqt, reason = REASON) =>
      `INSERT INTO shipment_pickup_changes (id, tenant_id, shipment_id, seq, from_branch_id, to_branch_id, reason, changed_by_kind, changed_by_id, changed_at)
       SELECT gen_random_uuid(), tenant_id, id, 99, '${from}', '${branch[to]}', '${reason}', 'MEMBERSHIP', gen_random_uuid(), now() FROM shipments WHERE id = $1`;
    await fails(
      `UPDATE shipments SET destination_branch_id = $2 WHERE id = $1`,
      [p.id, branch.iq2],
      /solo cambia con su registro/,
    );
    await fails(insert('iq2', branch.msa), [p.id], /ya no se recoge en esa sucursal/);
    await fails(insert('pun'), [p.id], /mismo distrito/);
    await fails(insert('req'), [p.id], /mismo distrito/);
    for (const key of ['nor', 'cer', 'pcl'] as const)
      await fails(insert(key), [p.id], /no se recogen encomiendas/);
    await fails(insert('iqt'), [p.id], /shipment_pickup_changes_other/);
    await fails(insert('iq2', branch.iqt, 'no'), [p.id], /shipment_pickup_changes_reason/);
    const near = await parcel({ channelId: counter.msa, originBranchId: branch.msa });
    await fails(insert('msa'), [near.id], /no se recogen encomiendas/);
    // Sin agencia activa (solo se archiva con su sucursal: aquí, a mano y revertido).
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
      await client.query(`UPDATE warehouses SET archived_at = now() WHERE id = $1`, [wh.iq2]);
      await expect(client.query(insert('iq2'), [p.id])).rejects.toThrow(/no se recogen encomiendas/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    // Por SQL, bien hecho: el destino cambia en la misma transacción y el orden lo pone la base.
    const applied = await inTenant(a, async (x) => {
      await x.query(insert('iq2'), [p.id]);
      return (
        await x.query<{ dest: string; seq: number }>(
          `SELECT s.destination_branch_id::text AS dest, c.seq FROM shipments s
             JOIN shipment_pickup_changes c ON c.tenant_id = s.tenant_id AND c.shipment_id = s.id WHERE s.id = $1`,
          [p.id],
        )
      ).rows;
    });
    expect(applied).toEqual([{ dest: branch.iq2, seq: 1 }]);
    // Un cambio ya aplicado no vale para volver ni para repetirse.
    okBody(await change(p, 'msa'));
    await fails(
      `UPDATE shipments SET destination_branch_id = $2 WHERE id = $1`,
      [p.id, branch.iqt],
      /solo cambia con su registro/,
    );
    okBody(await change(p, 'iqt'));
    await fails(
      `UPDATE shipments SET destination_branch_id = $2 WHERE id = $1`,
      [p.id, branch.msa],
      /solo cambia con su registro/,
    );
    // yebo_app no tiene UPDATE ni DELETE; y aun como dueño, el trigger lo impide.
    for (const sql of [
      `UPDATE shipment_pickup_changes SET reason = 'Otro motivo' WHERE shipment_id = $1`,
      `DELETE FROM shipment_pickup_changes WHERE shipment_id = $1`,
    ]) {
      await fails(sql, [p.id], /permission denied/);
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
        await expect(client.query(sql, [p.id])).rejects.toThrow(/solo se agrega/);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
    await fails(`UPDATE shipments SET total = total + 1 WHERE id = $1`, [p.id], /permission denied/);
    // Como dueño, con el destino de su registro: lo demás sigue sin cambiar.
    {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
        await expect(
          client.query(`UPDATE shipments SET total = total + 1, destination_branch_id = $2 WHERE id = $1`, [
            p.id,
            branch.iqt,
          ]),
        ).rejects.toThrow(/no cambia ni se borra/);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
    // Entregada: ya no.
    const done = await arrived();
    okBody(await deliver(done));
    await fails(insert('iq2'), [done.id], /entregada, devuelta o anulada/);
    // Aislamiento: otra empresa no ve los cambios.
    const seen = await inTenant(b, async (x) =>
      Number((await x.query(`SELECT count(*) FROM shipment_pickup_changes`)).rows[0].count),
    );
    expect(seen).toBe(0);
  });
});
