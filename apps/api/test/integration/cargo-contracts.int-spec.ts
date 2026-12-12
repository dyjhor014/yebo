/**
 * Fase 10.2a · Contratación de la carga (main-flows F6; data-dictionary §7 y §10; F10-Q7). PostgreSQL y Redis reales,
 * con una empresa SOLO de carga y de vehículos (módulos CARGO y VEHICLE_TRANSPORT; sin PASSENGERS ni PARCELS): la
 * cotización aceptada pasa a venta con su pago completo (o en destino, si la empresa lo permite), idempotente y una sola
 * vez bajo concurrencia; la venta con el total aceptado (también el ajustado); reglas de la base (CHECK, guardianes y
 * comprobación diferida), aislamiento (RLS), permisos y empresa suspendida.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { CargoOrderSchema } from '@yebo/contracts';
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
  pucallpa: { name: 'Pucallpa', kind: 'PORT', lat: -8.3791, lng: -74.5539 },
  iquitos: { name: 'Iquitos', kind: 'CITY', lat: -3.7491, lng: -73.2472 },
} as const;
type Place = keyof typeof PLACES;

describe('Fase 10.2a · contratación de la carga', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;
  const loc: Record<Place, string> = { pucallpa: '', iquitos: '' };
  const branch = { pcl: '', iqt: '' };
  let counter = '';
  let counterIqt = '';
  let routeId = '';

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
    const server = http();
    let req = server[method](path)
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

  /** Transacción de yebo_app en el tenant, revertida (o confirmada para ver los triggers diferidos). */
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
  const dbError = async (c: Company, sql: string, args: unknown[] = [], commit = false) => {
    try {
      await inTenant(c, (cl) => cl.query(sql, args), commit);
    } catch (e) {
      return (e as Error).message;
    }
    return null;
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
    app = nest;
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length > 0) await redis.client.del(...keys);
    staff = (
      await seedPlatformSession(seed, { email: 'contratos@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', { code: 'carga', name: 'Carga' });
    const v = await asStaff('post', `/api/v1/platform/plans/${plan.body.id}/versions`, {
      basePrice: '199.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['CARGO', 'VEHICLE_TRANSPORT'],
    });
    await asStaff('post', `/api/v1/platform/plan-versions/${v.body.id}/publish`);
    a = await company('contratos-a', v.body.id);
    b = await company('contratos-b', v.body.id);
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

  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
  const expectError = (res: request.Response, status: number, code: string, message?: string | RegExp) => {
    expect([res.status, res.body.error?.code]).toEqual([status, code]);
    if (typeof message === 'string') expect(res.body.error.message).toBe(message);
    if (message instanceof RegExp) expect(res.body.error.message).toMatch(message);
  };
  const party = {
    docType: 'DNI',
    docNumber: '45678912',
    givenNames: 'Rosa',
    lastNames: 'Pinedo',
    phone: '987654321',
  };
  const truck = (plate = 'ABC-123') => ({
    kind: 'TRUCK',
    description: 'Camión Volvo FH con carrocería',
    quantity: 1,
    unitWeightKg: '18000',
    dimensions: { lengthCm: 950, widthCm: 250, heightCm: 380 },
    goodsCategoryId: null,
    priceClassCode: 'CAMION',
    vehicle: { plate, brand: 'Volvo', model: 'FH 460', color: 'Blanco', vin: null, ownershipCard: null },
  });

  /** Un pedido de un camión (S/ 1500 con la tarifa de la ruta), cotizado y aceptado; `finalTotal` lo ajusta. */
  const approved = async (finalTotal: string | null = null) => {
    const created = await http()
      .post('/api/v1/cargo-orders')
      .set('Host', a.host)
      .set('Cookie', await cookie(a))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', randomUUID())
      .send({
        channelId: counter,
        originBranchId: branch.pcl,
        destinationBranchId: branch.iqt,
        sender: party,
        recipient: { ...party, docNumber: '41234567', givenNames: 'Luis', lastNames: 'Ríos' },
        description: 'Mudanza de la empresa a Iquitos',
        specialConditions: null,
        declaredValue: null,
        items: [truck()],
      });
    expect([created.status, created.body.error]).toEqual([201, undefined]);
    const id = created.body.id as string;
    const issued = await as(a, 'post', `/api/v1/cargo-orders/${id}/quotes`, {
      rateTableId: null,
      routeId,
      expectedComputedTotal: '1500',
      finalTotal,
      overrideReason: finalTotal === null ? null : 'Cliente frecuente',
    });
    expect([issued.status, issued.body.error]).toEqual([200, undefined]);
    const accepted = await as(a, 'post', `/api/v1/cargo-orders/${id}/quotes/1/accept`, {
      via: 'IN_PERSON',
      acceptedBy: { docType: 'DNI', docNumber: '45678912', givenNames: 'Rosa', lastNames: 'Pinedo' },
      expectedTotal: finalTotal ?? '1500',
    });
    expect([accepted.status, accepted.body.status]).toEqual([200, 'APPROVED']);
    return { id, code: created.body.code as string, label: created.body.label as string };
  };
  const cash = (amount: string) => ({
    method: 'CASH',
    walletBrand: null,
    amount,
    reference: null,
    provider: null,
  });
  const yape = (amount: string) => ({
    method: 'WALLET',
    walletBrand: 'YAPE',
    amount,
    reference: 'OP-778899',
    provider: null,
  });
  const contract = async (
    id: string,
    over: object = {},
    key: string = randomUUID(),
    c = a,
    userId?: string,
  ) =>
    http()
      .post(`/api/v1/cargo-orders/${id}/contract`)
      .set('Host', c.host)
      .set('Cookie', await cookie(c, userId ?? c.adminUserId))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', key)
      .send({
        channelId: counter,
        expectedTotal: '1500',
        paymentMode: 'ORIGIN',
        payments: [cash('1500')],
        ...over,
      });
  const member = async (email: string, codes: string[]) => {
    const id = async (sql: string, args: unknown[]) =>
      (await seed.query<{ id: string }>(sql, args)).rows[0]?.id as string;
    const userId = await id(
      `INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
       VALUES (gen_random_uuid(), $1, 'x', 'Persona', 'ACTIVE', now()) RETURNING id`,
      [email],
    );
    const membershipId = await id(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`,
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
  const saleLines = (orderId: string) =>
    seed.query<{ concept: string; status: string; line_total: string; discount: string; sale_id: string }>(
      `SELECT concept::text, status::text, line_total::text, discount::text, sale_id::text
         FROM sale_lines WHERE cargo_order_id = $1 ORDER BY created_at`,
      [orderId],
    );

  it('preparación: sucursales, mostradores, ruta con la tarifa del camión y vigencia de las cotizaciones', async () => {
    const make = async (code: string, place: Place, isReceptionPoint: boolean, isPickupPoint: boolean) => {
      const res = await as(a, 'post', '/api/v1/branches', {
        code,
        name: `Puerto ${code}`,
        locationId: loc[place],
        address: 'Malecón 123',
        phones: [],
        isPickupPoint,
        isReceptionPoint,
      });
      expect([res.status, res.body.error]).toEqual([201, undefined]);
      return res.body.id as string;
    };
    branch.pcl = await make('PCL', 'pucallpa', true, false);
    branch.iqt = await make('IQT', 'iquitos', false, true);
    const channels = (await as(a, 'get', '/api/v1/sales-channels')).body.channels as {
      id: string;
      branchId: string | null;
    }[];
    counter = channels.find((c) => c.branchId === branch.pcl)?.id as string;
    counterIqt = channels.find((c) => c.branchId === branch.iqt)?.id as string;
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
        stop('iquitos', 5040, { allowsBoarding: false }),
      ],
    });
    expect([route.status, route.body.error]).toEqual([201, undefined]);
    routeId = route.body.id;
    const fares = await as(a, 'post', `/api/v1/routes/${routeId}/fares`, {
      service: 'VEHICLE_TRANSPORT',
      validFrom: today(),
      validTo: null,
      items: [
        {
          originLocationId: loc.pucallpa,
          destinationLocationId: loc.iquitos,
          priceClassCode: 'CAMION',
          amount: '1500',
        },
      ],
    });
    expect([fares.status, fares.body.error]).toEqual([201, undefined]);
    const s = await as(a, 'put', '/api/v1/cargo-settings', {
      quoteValidDays: 7,
      quoteTerms: null,
      allowPayAtDestination: false,
    });
    expect(s.body).toEqual({
      quoteValidDays: 7,
      quoteTerms: null,
      allowPayAtDestination: false,
      vehiclePhotosOnLoad: false,
    });
  });

  it('contrata con el pago completo en origen: venta con dos pagos, el pedido pasa a CONTRACTED; idempotente', async () => {
    const o = await approved();
    const key = randomUUID();
    const res = await contract(o.id, { payments: [cash('1000'), yape('500')] }, key);
    expect([res.status, res.body.error]).toEqual([200, undefined]);
    expect(res.headers['idempotent-replayed']).toBeUndefined();
    const body = CargoOrderSchema.parse(res.body);
    expect(body.status).toBe('CONTRACTED');
    expect(body.contract).toMatchObject({ paymentMode: 'ORIGIN' });
    expect(body.sale).toMatchObject({
      status: 'CONFIRMED',
      total: '1500.00',
      paidTotal: '1500.00',
      discountTotal: '0.00',
      payments: [
        { method: 'CASH', amount: '1000.00' },
        { method: 'WALLET', walletBrand: 'YAPE', amount: '500.00', reference: 'OP-778899' },
      ],
    });
    const lines = await saleLines(o.id);
    expect(lines.rows).toEqual([
      {
        concept: 'CARGO_FREIGHT',
        status: 'ACTIVE',
        line_total: '1500.00',
        discount: '0.00',
        sale_id: body.sale?.id,
      },
    ]);
    const description = await seed.query(`SELECT description FROM sale_lines WHERE cargo_order_id = $1`, [
      o.id,
    ]);
    expect(description.rows[0].description).toBe(`Carga ${o.label} · Pucallpa → Iquitos`);
    // La misma petición con la misma clave: el mismo pedido, sin otra venta.
    const again = await contract(o.id, { payments: [cash('1000'), yape('500')] }, key);
    expect([again.status, again.headers['idempotent-replayed'], again.body.sale.id]).toEqual([
      200,
      'true',
      body.sale?.id,
    ]);
    // La misma clave con otros datos, o con otro pedido: 422.
    expectError(await contract(o.id, {}, key), 422, 'IDEMPOTENCY_KEY_REUSED');
    const other = await approved();
    expectError(
      await contract(other.id, { payments: [cash('1000'), yape('500')] }, key),
      422,
      'IDEMPOTENCY_KEY_REUSED',
    );
    // Otra clave: ya está contratado.
    expectError(await contract(o.id), 409, 'CONFLICT', 'El pedido ya está contratado');
    expect((await saleLines(o.id)).rows).toHaveLength(1);
    // Un pedido contratado no se anula sin su devolución (10.3) ni se vuelve a cotizar.
    expectError(
      await as(a, 'post', `/api/v1/cargo-orders/${o.id}/cancel`, { reason: 'Desistió' }),
      409,
      'CONFLICT',
      'El pedido ya está contratado: se anula con su devolución',
    );
    expectError(
      await as(a, 'post', `/api/v1/cargo-orders/${o.id}/quotes`, {
        rateTableId: null,
        routeId,
        expectedComputedTotal: '1500',
        finalTotal: null,
        overrideReason: null,
      }),
      409,
      'CONFLICT',
    );
    // Se lee igual después.
    const view = await as(a, 'get', `/api/v1/cargo-orders/${o.id}`);
    expect([view.body.status, view.body.sale.id, view.body.contract.paymentMode]).toEqual([
      'CONTRACTED',
      body.sale?.id,
      'ORIGIN',
    ]);
    expect(
      (await as(a, 'get', '/api/v1/cargo-orders?status=CONTRACTED')).body.orders.map(
        (x: { id: string }) => x.id,
      ),
    ).toContain(o.id);
  });

  it('cobra el total aceptado: también el ajustado con su motivo', async () => {
    const o = await approved('1350');
    expectError(await contract(o.id), 409, 'CONFLICT', /S\/ 1350\.00/);
    const res = await contract(o.id, { expectedTotal: '1350', payments: [cash('1350')] });
    expect([res.status, res.body.sale?.total]).toEqual([200, '1350.00']);
    expect((await saleLines(o.id)).rows[0]?.line_total).toBe('1350.00');
  });

  it('valida: sin cotización aceptada, pagos incompletos, pasarela, mostrador de otra sucursal y pago en destino', async () => {
    const o = await approved();
    expectError(
      await contract(o.id, { payments: [cash('1400')] }),
      400,
      'VALIDATION_FAILED',
      /suman S\/ 1400\.00/,
    );
    expectError(
      await contract(o.id, {
        payments: [
          { method: 'GATEWAY', walletBrand: null, amount: '1500', reference: 'x', provider: 'niubiz' },
        ],
      }),
      400,
      'VALIDATION_FAILED',
      'La pasarela de pago es solo de la venta en línea',
    );
    expectError(
      await contract(o.id, { channelId: counterIqt }),
      400,
      'VALIDATION_FAILED',
      'El mostrador contrata los pedidos que salen de su propia sucursal',
    );
    expectError(await contract(o.id, { channelId: randomUUID() }), 400, 'VALIDATION_FAILED');
    expectError(await contract(o.id, { payments: [] }), 400, 'VALIDATION_FAILED');
    expectError(
      await contract(o.id, { paymentMode: 'DESTINATION', payments: [] }),
      409,
      'CONFLICT',
      'La empresa no permite contratar la carga con el pago en destino',
    );
    expectError(await contract(o.id, {}, 'corta'), 400, 'VALIDATION_FAILED');
    expectError(await contract(randomUUID()), 404, 'NOT_FOUND');
    expectError(await contract('no-es-uuid'), 404, 'NOT_FOUND');
    // Nada quedó a medias.
    expect((await as(a, 'get', `/api/v1/cargo-orders/${o.id}`)).body.status).toBe('APPROVED');
    expect((await saleLines(o.id)).rows).toEqual([]);

    // Solo cotizado, o anulado: no se contrata.
    const quoted = await approved();
    const fresh = await http()
      .post('/api/v1/cargo-orders')
      .set('Host', a.host)
      .set('Cookie', await cookie(a))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', randomUUID())
      .send({
        channelId: counter,
        originBranchId: branch.pcl,
        destinationBranchId: branch.iqt,
        sender: party,
        recipient: party,
        description: 'Otro camión',
        specialConditions: null,
        declaredValue: null,
        items: [truck('XYZ-987')],
      });
    expectError(
      await contract(fresh.body.id),
      409,
      'CONFLICT',
      'El pedido aún no tiene una cotización aceptada: anota la aceptación antes de contratar',
    );
    await as(a, 'post', `/api/v1/cargo-orders/${quoted.id}/cancel`, { reason: 'Desistió del viaje' });
    expectError(await contract(quoted.id), 409, 'CONFLICT', 'El pedido está anulado');
  });

  it('pago en destino: solo si la empresa lo permite; contratado sin venta', async () => {
    const o = await approved();
    const s = await as(a, 'put', '/api/v1/cargo-settings', {
      quoteValidDays: 7,
      quoteTerms: null,
      allowPayAtDestination: true,
    });
    expect(s.body.allowPayAtDestination).toBe(true);
    try {
      const res = await contract(o.id, { paymentMode: 'DESTINATION', payments: [] });
      expect([res.status, res.body.error]).toEqual([200, undefined]);
      expect([res.body.status, res.body.contract.paymentMode, res.body.sale]).toEqual([
        'CONTRACTED',
        'DESTINATION',
        null,
      ]);
      expect((await saleLines(o.id)).rows).toEqual([]);
      // La base: con pago en destino, la línea se registra al cobrar (10.3b), y siempre por el total aceptado.
      const by = (
        await seed.query<{ id: string }>(
          `SELECT id::text FROM tenant_memberships WHERE tenant_id = $1 LIMIT 1`,
          [a.id],
        )
      ).rows[0]?.id;
      expect(
        await inTenant(a, async (cl) => {
          const sale = await cl.query<{ id: string }>(
            `INSERT INTO sales (id, tenant_id, code, channel_id, status, subtotal, total, paid_total, created_by_kind,
                                created_by_id)
             VALUES (gen_random_uuid(), $1, 'ZZZZ3456', $2, 'CONFIRMED', 1500, 1500, 1500, 'MEMBERSHIP', $3) RETURNING id`,
            [a.id, counter, by],
          );
          await cl.query(
            `INSERT INTO sale_lines (id, tenant_id, sale_id, concept, description, unit_price, line_total, cargo_order_id)
             VALUES (gen_random_uuid(), $1, $2, 'CARGO_FREIGHT', 'Carga', 1499, 1499, $3)`,
            [a.id, sale.rows[0]?.id, o.id],
          );
        }).then(
          () => null,
          (e: Error) => e.message,
        ),
      ).toMatch(/por el total aceptado/);
    } finally {
      await as(a, 'put', '/api/v1/cargo-settings', {
        quoteValidDays: 7,
        quoteTerms: null,
        allowPayAtDestination: false,
      });
    }
  });

  it('concurrencia: 10 contrataciones a la vez con claves distintas dejan una sola venta; 6 con la misma clave, una', async () => {
    const o = await approved();
    const results = await Promise.all(Array.from({ length: 10 }, () => contract(o.id)));
    expect(results.map((r) => r.status).sort()).toEqual([200, ...Array(9).fill(409)]);
    expect((await saleLines(o.id)).rows).toHaveLength(1);
    const o2 = await approved();
    const key = randomUUID();
    const same = await Promise.all(Array.from({ length: 6 }, () => contract(o2.id, {}, key)));
    expect(same.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(new Set(same.map((r) => r.body.sale.id)).size).toBe(1);
    expect(same.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(5);
    expect((await saleLines(o2.id)).rows).toHaveLength(1);
  });

  it('reglas de la base: la contratación una vez, la línea por el total aceptado y la venta al cerrar', async () => {
    const o = await approved();
    const actor = await seed.query<{ id: string }>(
      `SELECT id::text FROM tenant_memberships WHERE tenant_id = $1 LIMIT 1`,
      [a.id],
    );
    const by = actor.rows[0]?.id;
    // Contratado sin los datos de la contratación (CHECK).
    expect(await dbError(a, `UPDATE cargo_orders SET status = 'CONTRACTED' WHERE id = $1`, [o.id])).toMatch(
      /cargo_orders_contract/,
    );
    // Los datos de la contratación sin pasar a CONTRACTED (guardián) o a medias (CHECK).
    expect(
      await dbError(
        a,
        `UPDATE cargo_orders SET payment_mode = 'ORIGIN', contracted_at = now(), contracted_by_kind = 'MEMBERSHIP',
                contracted_by_id = $2 WHERE id = $1`,
        [o.id, by],
      ),
    ).toMatch(/cargo_orders_contract|se registra una vez/);
    expect(
      await dbError(
        a,
        `UPDATE cargo_orders SET status = 'CONTRACTED', payment_mode = 'ORIGIN' WHERE id = $1`,
        [o.id],
      ),
    ).toMatch(/cargo_orders_contract/);
    // Contratado con pago en origen y sin venta: la comprobación al cerrar lo rechaza.
    expect(
      await dbError(
        a,
        `UPDATE cargo_orders SET status = 'CONTRACTED', payment_mode = 'ORIGIN', contracted_at = now(),
                contracted_by_kind = 'MEMBERSHIP', contracted_by_id = $2 WHERE id = $1`,
        [o.id, by],
        true,
      ),
    ).toMatch(/no coincide con su contratación/);
    // La línea de una carga: solo de un pedido contratado con pago en origen y por el total aceptado.
    const sale = async (cl: PoolClient) =>
      (
        await cl.query<{ id: string }>(
          `INSERT INTO sales (id, tenant_id, code, channel_id, status, subtotal, total, paid_total, created_by_kind,
                              created_by_id)
           VALUES (gen_random_uuid(), $1, 'ZZZZ2345', $2, 'CONFIRMED', 1500, 1500, 1500, 'MEMBERSHIP', $3) RETURNING id`,
          [a.id, counter, by],
        )
      ).rows[0]?.id;
    const line = (saleId: string | undefined, total: string, concept = 'CARGO_FREIGHT', discount = '0') => ({
      sql: `INSERT INTO sale_lines (id, tenant_id, sale_id, concept, description, unit_price, discount, line_total,
                                    cargo_order_id)
            VALUES (gen_random_uuid(), $1, $2, $3, 'Carga', $4::numeric + $5::numeric, $5, $4, $6)`,
      args: [a.id, saleId, concept, total, discount, o.id],
    });
    const tryLine = (total: string, concept?: string, discount?: string, contracted = true) =>
      inTenant(a, async (cl) => {
        if (contracted) {
          await cl.query(
            `UPDATE cargo_orders SET status = 'CONTRACTED', payment_mode = 'ORIGIN', contracted_at = now(),
                    contracted_by_kind = 'MEMBERSHIP', contracted_by_id = $2 WHERE id = $1`,
            [o.id, by],
          );
        }
        const l = line(await sale(cl), total, concept, discount);
        await cl.query(l.sql, l.args);
      }).then(
        () => null,
        (e: Error) => e.message,
      );
    expect(await tryLine('1500', undefined, undefined, false)).toMatch(
      /sale_lines_cargo_total|total aceptado/,
    );
    expect(await tryLine('1400')).toMatch(/total aceptado/);
    expect(await tryLine('1400', undefined, '100')).toMatch(/total aceptado/);
    expect(await tryLine('1500', 'PARCEL_FREIGHT')).toMatch(/sale_lines_origin/);
    expect(await tryLine('1500')).toBeNull();

    // Contratado de verdad: la contratación no cambia, no vuelve atrás y su línea no se anula sola.
    const done = await contract(o.id);
    expect(done.status).toBe(200);
    expect(
      await dbError(a, `UPDATE cargo_orders SET payment_mode = 'DESTINATION' WHERE id = $1`, [o.id]),
    ).toMatch(/se registra una vez/);
    expect(await dbError(a, `UPDATE cargo_orders SET contracted_at = now() WHERE id = $1`, [o.id])).toMatch(
      /se registra una vez/,
    );
    expect(await dbError(a, `UPDATE cargo_orders SET status = 'APPROVED' WHERE id = $1`, [o.id])).toMatch(
      /cargo_orders_contract|no pasa de CONTRACTED a APPROVED/,
    );
    expect(
      await dbError(a, `UPDATE sale_lines SET status = 'CANCELLED' WHERE cargo_order_id = $1`, [o.id], true),
    ).toMatch(/no coincide con su contratación/);
    // yebo_app no puede cambiar el pedido de la línea; ni siquiera el dueño de las tablas (guardián).
    expect(
      await dbError(a, `UPDATE sale_lines SET cargo_order_id = NULL WHERE cargo_order_id = $1`, [o.id]),
    ).toMatch(/permission denied/);
    const asOwner = async (sql: string, args: unknown[]) => {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
        await client.query(sql, args);
        return null;
      } catch (e) {
        return (e as Error).message;
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    };
    expect(
      await asOwner(
        `UPDATE sale_lines SET cargo_order_id = NULL, shipment_id = NULL WHERE cargo_order_id = $1`,
        [o.id],
      ),
    ).toMatch(/solo se anula/);
    expect(
      await asOwner(`UPDATE cargo_orders SET contracted_by_id = gen_random_uuid() WHERE id = $1`, [o.id]),
    ).toMatch(/se registra una vez/);
    // Defensas al cerrar que los guardianes previos ya cubren: se alcanzan desactivándolos dentro de la transacción.
    // Siempre revertida: los triggers desactivados vuelven a estar activos.
    const ownerCheck = async (statements: [string, unknown[]][]) => {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
        for (const [sql, args] of statements) await client.query(sql, args);
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        return null;
      } catch (e) {
        return (e as Error).message;
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    };
    // Contratado sin su cotización aceptada.
    expect(
      await ownerCheck([
        ['ALTER TABLE cargo_quotes DISABLE TRIGGER cargo_quotes_guard', []],
        [
          `UPDATE cargo_quotes SET status = 'SUPERSEDED', accepted_via = NULL, acceptor_doc_type = NULL,
                  acceptor_doc_ciphertext = NULL, acceptor_doc_bidx = NULL, acceptor_given_names = NULL,
                  acceptor_last_names = NULL, acceptor_key_version = NULL, accepted_by_kind = NULL,
                  accepted_by_id = NULL, accepted_at = NULL, closed_at = now(), closed_by_kind = 'MEMBERSHIP',
                  closed_by_id = $2
            WHERE order_id = $1 AND status = 'ACCEPTED'`,
          [o.id, by],
        ],
      ]),
    ).toMatch(/no coincide con sus cotizaciones/);
    // Una venta para un pedido aún sin contratar.
    const notYet = await approved();
    expect(
      await ownerCheck([
        ['ALTER TABLE sale_lines DISABLE TRIGGER sale_lines_insert_guard', []],
        [
          `WITH s AS (INSERT INTO sales (id, tenant_id, code, channel_id, status, subtotal, total, paid_total,
                                         created_by_kind, created_by_id)
                      VALUES (gen_random_uuid(), $1, 'ZZZZ4567', $2, 'CONFIRMED', 1500, 1500, 1500, 'MEMBERSHIP', $3)
                      RETURNING id)
           INSERT INTO sale_lines (id, tenant_id, sale_id, concept, description, unit_price, line_total, cargo_order_id)
           SELECT gen_random_uuid(), $1, s.id, 'CARGO_FREIGHT', 'Carga', 1500, 1500, $4 FROM s`,
          [a.id, counter, by, notYet.id],
        ],
      ]),
    ).toMatch(/no coincide con su contratación/);
    // Una segunda línea activa del mismo pedido: índice único.
    expect(
      await inTenant(a, async (cl) => {
        const l = line(await sale(cl), '1500');
        await cl.query(l.sql, l.args);
      }).then(
        () => null,
        (e: Error) => e.message,
      ),
    ).toMatch(/sale_lines_one_active_per_cargo_order/);
  });

  it('aislamiento: otra empresa no contrata los pedidos de esta', async () => {
    const o = await approved();
    expectError(await contract(o.id, {}, randomUUID(), b), 404, 'NOT_FOUND');
    const seen = await inTenant(b, (cl) =>
      cl.query(`SELECT count(*)::int AS n FROM sale_lines WHERE cargo_order_id IS NOT NULL`),
    );
    expect(seen.rows[0].n).toBe(0);
  });

  it('permisos y estados: contratar exige cargo.contract; la empresa suspendida no contrata', async () => {
    const o = await approved();
    const quoter = await member('cotiza@contratos-a.pe', ['cargo.quote', 'cargo.read']);
    const cashier = await member('caja@contratos-a.pe', ['cargo.contract', 'cargo.read']);
    expectError(await contract(o.id, {}, randomUUID(), a, quoter), 403, 'FORBIDDEN');
    expectError(
      await as(
        a,
        'put',
        '/api/v1/cargo-settings',
        { quoteValidDays: 7, quoteTerms: null, allowPayAtDestination: true },
        cashier,
      ),
      403,
      'FORBIDDEN',
    );
    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 10.2a' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expectError(await contract(o.id, {}, randomUUID(), a, cashier), 403, 'TENANT_RESTRICTED');
      expect((await as(a, 'get', `/api/v1/cargo-orders/${o.id}`)).body.status).toBe('APPROVED');
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
    const res = await contract(o.id, {}, randomUUID(), a, cashier);
    expect([res.status, res.body.status]).toEqual([200, 'CONTRACTED']);

    // Sin VEHICLE_TRANSPORT, el camión ya cotizado no se contrata (la carga general seguiría con CARGO).
    const pending = await approved();
    const revoked = await asStaff('post', `/api/v1/platform/tenants/${a.id}/module-overrides`, {
      moduleCode: 'VEHICLE_TRANSPORT',
      effect: 'REVOKE',
      reason: 'Prueba 10.2a',
    });
    expect(revoked.status).toBe(201);
    expectError(await contract(pending.id), 403, 'MODULE_NOT_ENABLED', /«Camión»/);
    expect((await saleLines(pending.id)).rows).toEqual([]);
  });
});
