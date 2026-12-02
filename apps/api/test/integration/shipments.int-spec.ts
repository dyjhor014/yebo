/**
 * Fase 9.2 · Recepción de encomiendas (shipments.md §1; F9-Q4 a F9-Q9, F9-Q13 y F9-Q15). PostgreSQL y Redis reales, con
 * una empresa SOLO de encomiendas (sin PASSENGERS): recepción con cotización congelada y cobro, pago en destino, PIN (regla,
 * hash con pepper, nada en claro), idempotencia, búsqueda, revelación registrada, reglas de la base, aislamiento, agencia,
 * permisos, módulo y estados.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { SENDER_DECLARATION, ShipmentDeskSchema, ShipmentSchema } from '@yebo/contracts';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/common/http/configure-app';
import { parseEnv } from '../../src/config/env';
import { stableJson } from '../../src/common/stable-json';
import { RedisService } from '../../src/infrastructure/redis/redis.service';
import { PERMISSION_CODES } from '../../src/modules/access/permission-catalog';
import { SessionService } from '../../src/modules/identity/session.service';
import { DeliveryPinHasher } from '../../src/modules/shipments/delivery-pin-hasher';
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
  contamana: { name: 'Contamana', kind: 'PORT', lat: -7.3352, lng: -75.0094 },
  yurimaguas: { name: 'Yurimaguas', kind: 'LANDING', lat: -5.8984, lng: -76.0911 },
  iquitos: { name: 'Iquitos', kind: 'CITY', lat: -3.7491, lng: -73.2472 },
  requena: { name: 'Requena', kind: 'LANDING', lat: null, lng: null },
} as const;
type Place = keyof typeof PLACES;

describe('Fase 9.2 · recepción de encomiendas', () => {
  let app: INestApplication;
  let owner: Pool;
  let seed: Pool;
  let staff = '';
  let a: Company;
  let b: Company;
  const loc: Record<Place, string> = {
    pucallpa: '',
    contamana: '',
    yurimaguas: '',
    iquitos: '',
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
    app = nest;
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length > 0) await redis.client.del(...keys);
    staff = (
      await seedPlatformSession(seed, { email: 'recepcion@yebo.pe', role: 'SUPERADMIN', now: new Date() })
    ).cookie;
    const plan = await asStaff('post', '/api/v1/platform/plans', {
      code: 'recepcion',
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
    a = await company('recep-a', v.body.id);
    b = await company('recep-b', v.body.id);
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

  const branch: Record<'pcl' | 'iqt' | 'iqt2' | 'req', string> = { pcl: '', iqt: '', iqt2: '', req: '' };
  let counter = '';
  let online = '';
  let tableId = '';
  let fragil = '';
  let prohibida = '';

  const expectError = (res: request.Response, status: number, code: string, message?: string) => {
    expect([res.status, res.body.error?.code]).toEqual([status, code]);
    if (message !== undefined) expect(res.body.error.message).toBe(message);
  };
  const party = (over: object = {}) => ({
    docType: 'DNI',
    docNumber: '45678912',
    givenNames: 'Rosa',
    lastNames: 'Pinedo',
    phone: '987654321',
    ...over,
  });
  const box = (weightKg: string, over: object = {}) => ({
    weightKg,
    dimensions: null,
    goodsCategoryId: null,
    description: null,
    ...over,
  });
  const cash = (amount: string) => ({
    method: 'CASH',
    walletBrand: null,
    amount,
    reference: null,
    provider: null,
  });
  /** 2,50 por kg: 10 kg = S/ 25.00. */
  const input = (over: object = {}) => ({
    channelId: counter,
    originBranchId: branch.pcl,
    destinationBranchId: branch.iqt,
    rateTableId: tableId,
    packages: [box('4'), box('6', { goodsCategoryId: fragil, description: 'Caja de vasos' })],
    sender: party(),
    recipient: party({
      docType: 'RUC',
      docNumber: '20100070970',
      givenNames: 'Bodega Iquitos SAC',
      lastNames: null,
      phone: '965000111',
    }),
    description: 'Vasos y ropa',
    observations: 'Frágil',
    declaredValue: '150',
    declarationVersion: SENDER_DECLARATION.version,
    expectedTotal: '25',
    paymentMode: 'ORIGIN',
    payments: [cash('25')],
    pin: null,
    ...over,
  });
  const receive = async (
    over: object = {},
    key = randomUUID() as string,
    c: Company = a,
    userId = c.adminUserId,
  ) =>
    http()
      .post('/api/v1/shipments')
      .set('Host', c.host)
      .set('Cookie', await cookie(c, userId))
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', key)
      .send(input(over));
  const ok = async (over: object = {}) => {
    const res = await receive(over);
    expect([res.status, res.body.error]).toEqual([201, undefined]);
    return res.body;
  };
  const settings = (over: object = {}) =>
    as(a, 'put', '/api/v1/shipment-settings', {
      requireDeliveryPin: false,
      deliveryPinMaxAttempts: 5,
      allowPayAtDestination: false,
      ...over,
    });
  const count = async (table: string) =>
    Number((await seed.query(`SELECT count(*) FROM ${table} WHERE tenant_id = $1`, [a.id])).rows[0].count);
  const member = async (email: string, codes: string[], branches: string[] = []) => {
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
    if (codes.length > 0) {
      const roleId = await id(
        `INSERT INTO roles (id, tenant_id, name, updated_at) VALUES (gen_random_uuid(), $1, $2, now()) RETURNING id`,
        [a.id, email],
      );
      await seed.query(
        `INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE code = ANY($3)`,
        [a.id, roleId, codes],
      );
      await seed.query(
        `INSERT INTO membership_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)`,
        [a.id, membershipId, roleId],
      );
    }
    for (const b of branches) {
      await seed.query(
        `INSERT INTO membership_branch_scopes (tenant_id, membership_id, branch_id) VALUES ($1, $2, $3)`,
        [a.id, membershipId, b],
      );
    }
    return userId;
  };

  it('preparación: sucursales, mostrador, categorías y tarifario; el mostrador los ofrece', async () => {
    const make = async (code: string, place: Place, isReceptionPoint: boolean, isPickupPoint: boolean) => {
      const res = await as(a, 'post', '/api/v1/branches', {
        code,
        name: `Agencia ${code}`,
        locationId: loc[place],
        address: 'Jr. Uno 123',
        phones: [],
        isPickupPoint,
        isReceptionPoint,
      });
      expect([res.status, res.body.error]).toEqual([201, undefined]);
      return res.body.id as string;
    };
    branch.pcl = await make('PCL', 'pucallpa', true, true);
    branch.iqt = await make('IQT', 'iquitos', false, true);
    branch.iqt2 = await make('IQ2', 'iquitos', true, true);
    branch.req = await make('REQ', 'requena', true, false);
    const channels = (await as(a, 'get', '/api/v1/sales-channels')).body.channels as {
      id: string;
      kind: string;
      branchId: string | null;
    }[];
    counter = channels.find((c) => c.branchId === branch.pcl)?.id as string;
    online = channels.find((c) => c.kind === 'ONLINE')?.id as string;
    const category = async (code: string, name: string, accepted: boolean) =>
      (await as(a, 'post', '/api/v1/goods-categories', { code, name, accepted })).body.id as string;
    fragil = await category('FRAGIL', 'Frágil', true);
    prohibida = await category('ARMAS', 'Armas', false);
    tableId = (await as(a, 'post', '/api/v1/rate-tables', { name: 'General' })).body.id;
    await as(a, 'post', '/api/v1/rate-tables', { name: 'Sin versión' });
    const rule = {
      originLocationId: null,
      destinationLocationId: null,
      goodsCategoryId: null,
      rangeFrom: '0',
      rangeTo: null,
      pricePerKg: '2.5',
      pricePerM3: null,
      pricePerPackage: null,
      fixedPrice: null,
      minCharge: null,
    };
    const draft = {
      chargeBasis: 'WEIGHT',
      volumetricFactor: null,
      weightStep: '0.001',
      volumeStep: '0.000001',
      amountStep: '0.01',
      minCharge: null,
      rules: [rule],
    };
    await as(a, 'put', `/api/v1/rate-tables/${tableId}/draft`, { revision: null, draft });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const pub = await as(a, 'post', `/api/v1/rate-tables/${tableId}/draft/publish`, {
      revision: 1,
      validFrom: today,
    });
    expect(pub.status).toBe(200);

    const desk = (await as(a, 'get', '/api/v1/shipment-desk')).body;
    expect(desk.settings).toEqual({
      requireDeliveryPin: false,
      deliveryPinMaxAttempts: 5,
      allowPayAtDestination: false,
    });
    expect(desk.declaration).toEqual(SENDER_DECLARATION);
    expect(desk.channels.map((c: { kind: string }) => c.kind)).toEqual([
      'COUNTER',
      'COUNTER',
      'COUNTER',
      'COUNTER',
    ]);
    expect(desk.origins.map((o: { code: string }) => o.code)).toEqual(['IQ2', 'PCL', 'REQ']);
    expect(desk.destinations.map((o: { code: string }) => o.code)).toEqual(['IQ2', 'IQT', 'PCL']);
    expect(desk.rateTables).toEqual([
      { id: tableId, name: 'General', chargeBasis: 'WEIGHT', needsDimensions: false },
    ]);
    expect(ShipmentDeskSchema.parse(desk)).toEqual(desk);
    expect(desk.categories.map((c: { code: string }) => c.code)).toEqual(['ARMAS', 'FRAGIL']);
  });

  it('recibe con pago en origen: cotización congelada, venta y datos enmascarados; el tarifario nuevo no lo cambia', async () => {
    const s = await ok();
    expect(s).toMatchObject({
      status: 'RECEIVED',
      total: '25.00',
      paymentMode: 'ORIGIN',
      paid: true,
      requiresPin: false,
      senderName: 'Rosa Pinedo',
      recipientName: 'Bodega Iquitos SAC',
      description: 'Vasos y ropa',
      declaredValue: '150.00',
      origin: { code: 'PCL', locationName: 'Pucallpa' },
      destination: { code: 'IQT', locationName: 'Iquitos' },
      sender: { docType: 'DNI', docNumberMasked: '****8912', phoneMasked: '********4321' },
      recipient: { docType: 'RUC', docNumberMasked: '*******0970', lastNames: null },
    });
    expect(s.label).toBe(`YE-${s.code.slice(0, 5)}-${s.code.slice(5)}`);
    expect(
      s.packages.map((p: { label: string; weightKg: string; goodsCategory: object }) => [
        p.label,
        p.weightKg,
        p.goodsCategory,
      ]),
    ).toEqual([
      [`${s.label}-01`, '4.000', null],
      [`${s.label}-02`, '6.000', { id: fragil, name: 'Frágil' }],
    ]);
    expect(s.quote).toMatchObject({
      rateTableId: tableId,
      version: 1,
      chargeBasis: 'WEIGHT',
      total: '25.00',
      subtotal: '25.00',
    });
    expect(s.quote.lines.map((l: { amount: string }) => l.amount)).toEqual(['10.00', '15.00']);
    expect(s.sale).toMatchObject({ status: 'CONFIRMED', total: '25.00', paidTotal: '25.00' });
    expect((await as(a, 'get', `/api/v1/shipments/${s.id}`)).body).toEqual(s);
    // Cumple su contrato sin campos de más ni de menos (el panel lo valida).
    expect(ShipmentSchema.parse(s)).toEqual(s);
    const line = (
      await seed.query(
        `SELECT concept::text, line_total::text, booking_item_id, description FROM sale_lines WHERE shipment_id = $1`,
        [s.id],
      )
    ).rows;
    expect(line).toEqual([
      {
        concept: 'PARCEL_FREIGHT',
        line_total: '25.00',
        booking_item_id: null,
        description: `Encomienda ${s.label} · Pucallpa → Iquitos`,
      },
    ]);
    // Nada personal en claro en la base.
    const raw = JSON.stringify(
      (
        await seed.query(
          `SELECT p.*, encode(doc_number_ciphertext, 'escape') d, encode(phone_ciphertext, 'escape') t FROM shipment_parties p WHERE shipment_id = $1`,
          [s.id],
        )
      ).rows,
    );
    for (const secret of ['45678912', '20100070970', '987654321', '965000111'])
      expect(raw).not.toContain(secret);
    // Otra versión, al doble: el envío conserva la suya, y el precio mostrado antes ya no vale.
    const v = (await as(a, 'get', `/api/v1/rate-tables/${tableId}/versions/1`)).body;
    const { chargeBasis, volumetricFactor, weightStep, volumeStep, amountStep, minCharge } = v;
    const rules = v.rules.map(({ id: _id, ...r }: { id: string }) => ({ ...r, pricePerKg: '5.00' }));
    const release = async (list: object[]) => {
      await as(a, 'put', `/api/v1/rate-tables/${tableId}/draft`, {
        revision: null,
        draft: { chargeBasis, volumetricFactor, weightStep, volumeStep, amountStep, minCharge, rules: list },
      });
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
      expect(
        (
          await as(a, 'post', `/api/v1/rate-tables/${tableId}/draft/publish`, {
            revision: 1,
            validFrom: today,
          })
        ).status,
      ).toBe(200);
    };
    await release(rules);
    expectError(
      await receive(),
      409,
      'CONFLICT',
      'El precio cambió: ahora es S/ 50.00. Vuelve a mostrarlo al remitente',
    );
    expect((await as(a, 'get', `/api/v1/shipments/${s.id}`)).body).toEqual(s);
    await release(rules.map((r: object) => ({ ...r, pricePerKg: '2.50' })));
  });

  it('cotiza como recibirá, y rechaza lo que no se puede recibir, sin dejar nada', async () => {
    const q = (over: object = {}) => {
      const { channelId, originBranchId, destinationBranchId, rateTableId } = input();
      return as(a, 'post', '/api/v1/shipment-desk/quote', {
        channelId,
        originBranchId,
        destinationBranchId,
        rateTableId,
        packages: [{ weightKg: '10', dimensions: null, goodsCategoryId: null }],
        ...over,
      });
    };
    const quoted = await q();
    expect([quoted.status, quoted.body.total]).toEqual([200, '25.00']);
    const before = [await count('shipments'), await count('sales'), await count('idempotency_keys')];
    const other = async (code: string) =>
      ((await as(a, 'get', '/api/v1/sales-channels')).body.channels as { id: string; code: string }[]).find(
        (c) => c.code === code,
      )?.id;
    const cases: [object, number, string, string][] = [
      [
        { channelId: online },
        400,
        'VALIDATION_FAILED',
        'Una encomienda se recibe en un mostrador o en una agencia',
      ],
      [{ channelId: randomUUID() }, 400, 'VALIDATION_FAILED', 'Ese canal de venta no es de la empresa'],
      [
        { originBranchId: branch.iqt2, destinationBranchId: branch.pcl },
        400,
        'VALIDATION_FAILED',
        'El mostrador recibe en su propia sucursal',
      ],
      [
        {
          channelId: await other('MOSTRADOR-IQT'),
          originBranchId: branch.iqt,
          destinationBranchId: branch.pcl,
        },
        409,
        'CONFLICT',
        'Agencia IQT no recibe encomiendas',
      ],
      [{ destinationBranchId: branch.req }, 409, 'CONFLICT', 'En Agencia REQ no se recogen encomiendas'],
      [{ destinationBranchId: branch.pcl }, 400, 'VALIDATION_FAILED', 'El origen y el destino son distintos'],
      [
        { destinationBranchId: randomUUID() },
        400,
        'VALIDATION_FAILED',
        'Una de las sucursales no es de la empresa o está archivada',
      ],
      [
        { channelId: await other('MOSTRADOR-IQ2'), originBranchId: branch.iqt2 },
        409,
        'CONFLICT',
        'Agencia IQ2 y Agencia IQT están en el mismo lugar: no hay trayecto que cobrar',
      ],
      [{ rateTableId: randomUUID() }, 404, 'NOT_FOUND', 'Recurso no encontrado'],
      [
        { packages: [box('10', { goodsCategoryId: prohibida })] },
        409,
        'CONFLICT',
        'La empresa no recibe «Armas»',
      ],
      [
        { payments: [cash('24.99')] },
        400,
        'VALIDATION_FAILED',
        'Los pagos suman S/ 24.99 y el total es S/ 25.00: se confirma solo con el pago completo',
      ],
      [
        {
          payments: [
            { method: 'GATEWAY', walletBrand: null, amount: '25', reference: 'R1', provider: 'niubiz' },
          ],
        },
        400,
        'VALIDATION_FAILED',
        'La pasarela de pago es solo de la venta en línea',
      ],
      [
        { paymentMode: 'DESTINATION', payments: [] },
        409,
        'CONFLICT',
        'La empresa no permite el pago en destino',
      ],
      [
        { declarationVersion: 'otra' },
        409,
        'CONFLICT',
        'El texto de la declaración cambió: vuelve a mostrarlo al remitente',
      ],
    ];
    for (const [over, status, code, message] of cases)
      expectError(await receive(over), status, code, message);
    expectError(await receive({ sender: party({ docNumber: '1' }) }), 400, 'VALIDATION_FAILED');
    expectError(await receive({}, 'corta'), 400, 'VALIDATION_FAILED');
    expect([await count('shipments'), await count('sales'), await count('idempotency_keys')]).toEqual(before);
  });

  it('pago en destino: solo si la empresa lo permite; queda sin cobrar y sin venta', async () => {
    expect((await settings({ allowPayAtDestination: true })).body.allowPayAtDestination).toBe(true);
    const sales = await count('sales');
    const s = await ok({ paymentMode: 'DESTINATION', payments: [] });
    expect([s.paid, s.sale, s.total, s.paymentMode]).toEqual([false, null, '25.00', 'DESTINATION']);
    expect(await count('sales')).toBe(sales);
    await settings();
    // El ajuste no cambia lo recibido.
    expect((await as(a, 'get', `/api/v1/shipments/${s.id}`)).body.paymentMode).toBe('DESTINATION');
  });

  it('PIN: obligatorio o rechazado según la regla, que se fija al recibir; nunca en claro en ninguna parte', async () => {
    expectError(await receive({ pin: '0042' }), 422, 'DELIVERY_PIN_NOT_ALLOWED');
    const free = await ok();
    await settings({ requireDeliveryPin: true, deliveryPinMaxAttempts: 4 });
    expectError(await receive(), 422, 'DELIVERY_PIN_REQUIRED');
    for (const bad of ['42', '00421', 42, 'abcd']) {
      const res = await receive({ pin: bad });
      expectError(res, 400, 'VALIDATION_FAILED');
      expect(res.text).not.toContain(`"${bad}"`);
    }
    const res = await receive({ pin: '0042' });
    expect(res.status).toBe(201);
    expect(res.body.requiresPin).toBe(true);
    expect(Object.keys(res.body).filter((k) => /pin|secret/i.test(k))).toEqual(['requiresPin']);
    const get = await as(a, 'get', `/api/v1/shipments/${res.body.id}`);
    expect(get.text).not.toMatch(/0042|argon2|pinHash/);
    const row = (
      await seed.query(`SELECT * FROM shipment_delivery_secrets WHERE shipment_id = $1`, [res.body.id])
    ).rows;
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({ status: 'ACTIVE', failed_attempts: 0, pepper_version: 1 });
    const pins = app.get(DeliveryPinHasher);
    const stored = { hash: row[0].pin_hash, pepperVersion: row[0].pepper_version };
    expect(await pins.verify(stored, a.id, res.body.id, '0042')).toBe(true);
    expect(await pins.verify(stored, a.id, res.body.id, '0043')).toBe(false);
    expect(await pins.verify(stored, a.id, free.id, '0042')).toBe(false);
    // La regla es la de la recepción: la anterior sigue sin clave y esta la conserva.
    expect((await as(a, 'get', `/api/v1/shipments/${free.id}`)).body.requiresPin).toBe(false);
    await settings();
    expect((await as(a, 'get', `/api/v1/shipments/${res.body.id}`)).body.requiresPin).toBe(true);
    // Los ajustes, en su rango.
    for (const n of [2, 11])
      expectError(await settings({ deliveryPinMaxAttempts: n }), 400, 'VALIDATION_FAILED');
    expect((await as(a, 'get', '/api/v1/shipment-settings')).body.deliveryPinMaxAttempts).toBe(5);
  });

  it('idempotencia: 10 a la vez con la misma clave crean una; con otros datos u otro PIN, 422; la huella no es un SHA-256', async () => {
    await settings({ requireDeliveryPin: true });
    const key = randomUUID();
    const before = [await count('shipments'), await count('sales'), await count('payments')];
    const all = await Promise.all(Array.from({ length: 10 }, () => receive({ pin: '7788' }, key)));
    expect(new Set(all.map((r) => r.body.id)).size).toBe(1);
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
    expect(all.filter((r) => r.status === 200 && r.headers['idempotent-replayed'] === 'true')).toHaveLength(
      9,
    );
    expect([await count('shipments'), await count('sales'), await count('payments')]).toEqual(
      before.map((n) => n + 1),
    );
    expectError(await receive({ pin: '7789' }, key), 422, 'IDEMPOTENCY_KEY_REUSED');
    expectError(await receive({ pin: '7788', description: 'Otra cosa' }, key), 422, 'IDEMPOTENCY_KEY_REUSED');
    const { request_hash } = (
      await seed.query(`SELECT request_hash FROM idempotency_keys WHERE key = $1`, [key])
    ).rows[0];
    // Con un hash corriente bastaría probar los 10 000 PIN.
    const { CreateShipmentRequestSchema } = await import('@yebo/contracts');
    const body = stableJson(CreateShipmentRequestSchema.parse(input({ pin: '7788' })));
    expect(createHash('sha256').update(body).digest().equals(request_hash)).toBe(false);
    expect(app.get(DeliveryPinHasher).requestFingerprint(a.id, body).equals(request_hash)).toBe(true);
    await settings();
  });

  it('busca por código dictado, por documento y por sucursal; los recientes primero', async () => {
    const s = await ok({ sender: party({ docNumber: '70707070' }) });
    const list = async (q: string, c: Company = a) =>
      (await as(c, 'get', `/api/v1/shipments${q}`)).body.shipments as { id: string }[];
    expect((await list('')).at(0)?.id).toBe(s.id);
    expect(
      (await list(`?code=${encodeURIComponent(s.label.toLowerCase().replace(/-/g, ' '))}`)).map((x) => x.id),
    ).toEqual([s.id]);
    const wrong = s.code.slice(0, 9) + (s.code[9] === '2' ? '3' : '2');
    expect(await list(`?code=${wrong}`)).toEqual([]);
    expect((await list('?docType=DNI&docNumber=70 707-070')).map((x) => x.id)).toEqual([s.id]);
    expect(await list('?docType=CE&docNumber=70707070')).toEqual([]);
    expect((await list('?docType=RUC&docNumber=20100070970')).some((x) => x.id === s.id)).toBe(true);
    expect(await list(`?originBranchId=${branch.req}`)).toEqual([]);
    expectError(await as(a, 'get', '/api/v1/shipments?docType=DNI'), 400, 'VALIDATION_FAILED');
    expectError(await as(a, 'get', '/api/v1/shipments/x'), 404, 'NOT_FOUND');
    // Otra empresa no la ve ni con su id, su código o el documento.
    expectError(await as(b, 'get', `/api/v1/shipments/${s.id}`), 404, 'NOT_FOUND');
    expect(await list(`?code=${s.code}`, b)).toEqual([]);
    expect(await list('?docType=DNI&docNumber=70707070', b)).toEqual([]);
    expectError(
      await as(b, 'post', `/api/v1/shipments/${s.id}/parties/sender/reveal`, {
        fields: ['phone'],
        purpose: 'CUSTOMER_SERVICE',
      }),
      404,
      'NOT_FOUND',
    );
  });

  it('9.6b: filtra por destino y estado; las opciones de consulta no exigen configurar ni recibir', async () => {
    const s = await ok();
    const back = await ok({
      channelId: (
        (await as(a, 'get', '/api/v1/sales-channels')).body.channels as { id: string; code: string }[]
      ).find((c) => c.code === 'MOSTRADOR-IQ2')?.id,
      originBranchId: branch.iqt2,
      destinationBranchId: branch.pcl,
    });
    const ids = async (q: string) =>
      ((await as(a, 'get', `/api/v1/shipments?${q}`)).body.shipments as { id: string }[]).map((x) => x.id);
    expect(await ids(`destinationBranchId=${branch.pcl}`)).toEqual([back.id]);
    expect(await ids(`originBranchId=${branch.pcl}&destinationBranchId=${branch.pcl}`)).toEqual([]);
    expect(await ids('status=RECEIVED')).toContain(s.id);
    expect(await ids('status=DELIVERED')).toEqual([]);
    expect(await ids(`status=DELIVERED&code=${s.code}`)).toEqual([]);
    expectError(await as(a, 'get', '/api/v1/shipments?status=OTRO'), 400, 'VALIDATION_FAILED');
    expectError(await as(a, 'get', '/api/v1/shipments?destinationBranchId=x'), 400, 'VALIDATION_FAILED');

    const reader = await member('consulta@recep-a.pe', ['shipments.read']);
    const options = (await as(a, 'get', '/api/v1/shipment-options', undefined, reader)).body;
    expect(options.branches.map((x: { code: string }) => x.code)).toEqual(['IQ2', 'IQT', 'PCL', 'REQ']);
    expect(options.pinResetFourEyes).toBe(false);
    expect(options.company).toEqual({
      tradeName: 'Empresa recep-a',
      legalName: 'recep-a SAC',
      taxId: expect.stringMatching(/^20\d{9}$/),
    });
    await seed.query('UPDATE tenant_settings SET pin_reset_four_eyes = true WHERE tenant_id = $1', [a.id]);
    expect((await as(a, 'get', '/api/v1/shipment-options')).body.pinResetFourEyes).toBe(true);
    await seed.query('UPDATE tenant_settings SET pin_reset_four_eyes = false WHERE tenant_id = $1', [a.id]);
    expect((await as(b, 'get', '/api/v1/shipment-options')).body.branches).toEqual([]);
    const receiver = await member('solorecibe@recep-a.pe', ['shipments.receive']);
    expectError(await as(a, 'get', '/api/v1/shipment-options', undefined, receiver), 403, 'FORBIDDEN');
    // Lo que explica el cobro sale de la versión con la que se recibió.
    expect(s.quote).toMatchObject({ volumetricFactor: null, amountStep: '0.01' });
    expect(s.quote.lines[0].prices).toEqual({
      pricePerKg: '2.50',
      pricePerM3: null,
      pricePerPackage: null,
      fixedPrice: null,
    });
  });

  it('revelar exige customers.pii.read y deja una fila por campo', async () => {
    const s = await ok();
    const path = `/api/v1/shipments/${s.id}/parties/recipient/reveal`;
    const body = { fields: ['docNumber', 'phone'], purpose: 'CUSTOMER_SERVICE' };
    const reader = await member('lectura@recep-a.pe', ['shipments.read', 'shipments.receive']);
    expectError(await as(a, 'post', path, body, reader), 403, 'FORBIDDEN');
    expect((await as(a, 'post', path, body)).body).toEqual({
      docNumber: '20100070970',
      phone: '+51965000111',
    });
    const logs = (
      await seed.query(
        `SELECT l.field::text, l.purpose::text, l.customer_id FROM personal_data_access_logs l JOIN shipment_parties p ON p.id = l.shipment_party_id WHERE p.shipment_id = $1 ORDER BY 1`,
        [s.id],
      )
    ).rows;
    expect(logs).toEqual([
      { field: 'DOC_NUMBER', purpose: 'CUSTOMER_SERVICE', customer_id: null },
      { field: 'PHONE', purpose: 'CUSTOMER_SERVICE', customer_id: null },
    ]);
    expectError(await as(a, 'post', `/api/v1/shipments/${s.id}/parties/otro/reveal`, body), 404, 'NOT_FOUND');
    expectError(
      await as(a, 'post', path, { fields: ['email'], purpose: 'CUSTOMER_SERVICE' }),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('la base: nada cambia ni se borra, el hash no cambia, y un envío incompleto no se confirma', async () => {
    await settings({ requireDeliveryPin: true });
    const s = await ok({ pin: '1234' });
    await settings();
    const fails = (sql: string, args: unknown[], pattern: RegExp, commit = false) =>
      expect(inTenant(a, (c) => c.query(sql, args), commit)).rejects.toThrow(pattern);
    const tables = [
      'shipments',
      'shipment_parties',
      'shipment_packages',
      'shipment_quotes',
      'shipment_delivery_secrets',
    ];
    for (const t of tables) {
      await fails(`DELETE FROM ${t}`, [], /permission denied/);
      await fails(`UPDATE ${t} SET id = id`, [], /permission denied/);
      const col = t === 'shipments' ? 'id' : 'shipment_id';
      // También para quien salta los privilegios: el trigger.
      await expect(
        seed.query(`UPDATE ${t} SET tenant_id = gen_random_uuid() WHERE ${col} = $1`, [s.id]),
      ).rejects.toThrow(/no cambia ni se borra/);
      await expect(seed.query(`DELETE FROM ${t} WHERE ${col} = $1`, [s.id])).rejects.toThrow(
        /no cambia ni se borra/,
      );
    }
    await fails("UPDATE shipment_delivery_secrets SET pin_hash = 'x'", [], /permission denied/);
    // Después de recibir no se agrega un bulto, ni otra clave, ni una clave a quien no la lleva.
    await fails(
      `INSERT INTO shipment_packages (id, tenant_id, shipment_id, seq, weight_kg, current_warehouse_id) SELECT gen_random_uuid(), tenant_id, shipment_id, 3, 1, current_warehouse_id FROM shipment_packages WHERE tenant_id = $1 AND shipment_id = $2 LIMIT 1`,
      [a.id, s.id],
      /todos sus bultos/,
      true,
    );
    const secretSql = `INSERT INTO shipment_delivery_secrets (id, tenant_id, shipment_id, pin_hash, pepper_version, set_by_kind, set_by_id)
       VALUES (gen_random_uuid(), $1, $2, '$argon2id$v=19$x', 1, 'MEMBERSHIP', gen_random_uuid())`;
    await fails(secretSql, [a.id, s.id], /shipment_secrets_one_current/, true);
    const free = await ok();
    await fails(secretSql, [a.id, free.id], /clave de entrega si, y solo si/, true);
    // Un PIN en claro no entra en la columna del hash.
    await fails(secretSql.replace('$argon2id$v=19$x', '1234'), [a.id, free.id], /shipment_secrets_hash/);
    // Un envío sin partes, bultos ni cotización no se confirma.
    const copy = `INSERT INTO shipments (id, tenant_id, code, channel_id, origin_branch_id, destination_branch_id, payment_mode, total,
        package_count, description, declaration_version, require_pin_snapshot, created_by_kind, created_by_id, received_at)
      SELECT $2, tenant_id, '2222222222', channel_id, origin_branch_id, destination_branch_id, $3::shipment_payment_mode, total,
        package_count, description, declaration_version, false, created_by_kind, created_by_id, received_at FROM shipments WHERE id = $1`;
    const parts = `INSERT INTO shipment_parties (id, tenant_id, shipment_id, role, doc_type, doc_number_ciphertext, doc_number_bidx, given_names, last_names, phone_ciphertext, key_version)
      SELECT gen_random_uuid(), tenant_id, $2, role, doc_type, doc_number_ciphertext, doc_number_bidx, given_names, last_names, phone_ciphertext, key_version FROM shipment_parties WHERE shipment_id = $1`;
    const packs = `INSERT INTO shipment_packages (id, tenant_id, shipment_id, seq, weight_kg, current_warehouse_id) SELECT gen_random_uuid(), tenant_id, $2, seq, weight_kg, current_warehouse_id FROM shipment_packages WHERE shipment_id = $1`;
    const quoteSql = `INSERT INTO shipment_quotes (id, tenant_id, shipment_id, rate_table_version_id, inputs, breakdown, total, computed_at)
      SELECT gen_random_uuid(), tenant_id, $2, rate_table_version_id, inputs, breakdown, total + $3, computed_at FROM shipment_quotes WHERE shipment_id = $1`;
    const build = (steps: string[], mode = 'DESTINATION', quoteExtra = 0) => {
      const id = randomUUID();
      return inTenant(
        a,
        async (c) => {
          await c.query(copy, [free.id, id, mode]);
          for (const sql of steps)
            await c.query(sql, sql === quoteSql ? [free.id, id, quoteExtra] : [free.id, id]);
        },
        true,
      );
    };
    await expect(build([packs, quoteSql])).rejects.toThrow(/remitente y destinatario/);
    await expect(build([parts, quoteSql])).rejects.toThrow(/todos sus bultos/);
    await expect(build([parts, packs])).rejects.toThrow(/su cotización/);
    await expect(build([parts, packs, quoteSql], 'DESTINATION', 1)).rejects.toThrow(/su cotización/);
    await expect(build([parts, packs, quoteSql], 'ORIGIN')).rejects.toThrow(/pago es en origen/);
    await build([parts, packs, quoteSql]);
    const dest = (
      await seed.query(`SELECT id FROM shipments WHERE tenant_id = $1 AND code = '2222222222'`, [a.id])
    ).rows[0].id;
    // La línea de un envío es por su total y no lleva pasajero.
    const lineSql = `INSERT INTO sale_lines (id, tenant_id, sale_id, concept, description, unit_price, line_total, shipment_id)
      SELECT gen_random_uuid(), tenant_id, sale_id, $3::sale_line_concept, 'x', $4, $4, $2 FROM sale_lines WHERE shipment_id = $1`;
    await fails(lineSql, [free.id, dest, 'PARCEL_FREIGHT', '24.00'], /por su total/);
    await fails(lineSql, [free.id, dest, 'PASSENGER_FARE', '25.00'], /sale_lines_origin/);
    await fails(lineSql, [free.id, free.id, 'PARCEL_FREIGHT', '25.00'], /sale_lines_one_active_per_shipment/);
    await fails(
      `UPDATE tenant_settings SET delivery_pin_max_attempts = 2`,
      [],
      /tenant_settings_pin_attempts/,
    );
    await fails(
      `INSERT INTO personal_data_access_logs (id, tenant_id, field, purpose, actor_kind, actor_id) VALUES (gen_random_uuid(), $1, 'PHONE', 'SALE', 'MEMBERSHIP', gen_random_uuid())`,
      [a.id],
      /personal_data_access_logs_subject/,
    );
    // RLS: otra empresa no ve ni escribe.
    for (const t of tables.slice(0, 4)) {
      expect((await inTenant(b, (c) => c.query(`SELECT 1 FROM ${t} LIMIT 1`))).rows).toEqual([]);
    }
    await expect(inTenant(b, (c) => c.query(secretSql, [a.id, free.id]))).rejects.toThrow(
      /row-level security/,
    );
  });

  it('el PIN no existe en ninguna respuesta del contrato (OpenAPI)', () => {
    const config = new DocumentBuilder().build();
    const doc = cleanupOpenApiDoc(SwaggerModule.createDocument(app, config));
    const schemas = doc.components?.schemas ?? {};
    const withPin = Object.entries(schemas)
      .filter(([, s]) => JSON.stringify(s).match(/"pin"|pinHash/))
      .map(([n]) => n);
    expect(withPin.sort()).toEqual(['CreateShipmentRequestDto', 'DeliverRequestDto', 'ResetPinRequestDto']);
    for (const [path, ops] of Object.entries(doc.paths)) {
      for (const op of Object.values(ops as Record<string, { responses?: object }>)) {
        expect([
          path,
          /pin"|pinHash|CreateShipmentRequestDto|DeliverRequestDto|ResetPinRequestDto/.test(
            JSON.stringify(op.responses ?? {}),
          ),
        ]).toEqual([path, false]);
      }
    }
  });

  it('agencia externa: con el módulo, recibe por su canal en una sucursal que recibe', async () => {
    const grant = await asStaff('post', `/api/v1/platform/tenants/${a.id}/module-overrides`, {
      moduleCode: 'AGENCIES',
      effect: 'GRANT',
      reason: 'Prueba 9.2',
    });
    expect(grant.status).toBe(201);
    const agency = await as(a, 'post', '/api/v1/agencies', {
      taxId: '20100070970',
      name: 'Viajes Amazonía',
      contactName: '',
      contactPhone: '',
      contactEmail: '',
    });
    expect([agency.status, agency.body.error]).toEqual([201, undefined]);
    const channels = (await as(a, 'get', '/api/v1/sales-channels')).body.channels as {
      id: string;
      kind: string;
    }[];
    const channelId = channels.find((c) => c.kind === 'EXTERNAL_AGENCY')?.id as string;
    expect((await ok({ channelId })).paid).toBe(true);
    expect(
      (await as(a, 'get', '/api/v1/shipment-desk')).body.channels.map((c: { kind: string }) => c.kind),
    ).toContain('EXTERNAL_AGENCY');
    expectError(
      await receive({ channelId, originBranchId: branch.iqt, destinationBranchId: branch.pcl }),
      409,
      'CONFLICT',
      'Agencia IQT no recibe encomiendas',
    );
    await as(a, 'post', `/api/v1/agencies/${agency.body.id}/archive`);
    expect((await receive({ channelId })).status).toBe(409);
  });

  it('permisos, sucursal, módulo y estados', async () => {
    const none = await member('nadie@recep-a.pe', []);
    const only = await member('iquitos@recep-a.pe', ['shipments.receive'], [branch.iqt2]);
    for (const path of ['/api/v1/shipments', '/api/v1/shipment-desk', '/api/v1/shipment-settings']) {
      expectError(await as(a, 'get', path, undefined, none), 403, 'FORBIDDEN');
      expect((await http().get(path).set('Host', a.host)).status).toBe(401);
    }
    expectError(await receive({}, randomUUID(), a, none), 403, 'FORBIDDEN');
    // Con ámbito de otra sucursal no recibe en Pucallpa, y su mostrador no se le ofrece.
    expectError(
      await receive({}, randomUUID(), a, only),
      403,
      'FORBIDDEN',
      'No vendes en la sucursal de ese mostrador',
    );
    const desk = (await as(a, 'get', '/api/v1/shipment-desk', undefined, only)).body;
    expect(
      desk.channels
        .filter((c: { kind: string }) => c.kind === 'COUNTER')
        .map((c: { branchId: string }) => c.branchId),
    ).toEqual([branch.iqt2]);
    expectError(await as(a, 'get', '/api/v1/shipment-settings', undefined, only), 403, 'FORBIDDEN');
    expectError(await as(a, 'get', '/api/v1/shipments', undefined, only), 403, 'FORBIDDEN');
    const off = await asStaff('post', `/api/v1/platform/tenants/${b.id}/module-overrides`, {
      moduleCode: 'PARCELS',
      effect: 'REVOKE',
      reason: 'Prueba 9.2',
    });
    expect(off.status).toBe(201);
    expectError(await as(b, 'get', '/api/v1/shipments'), 403, 'MODULE_NOT_ENABLED');
    const to = (status: string) =>
      asStaff('post', `/api/v1/platform/tenants/${a.id}/status`, { to: status, reason: 'Prueba 9.2' });
    expect((await to('PAST_DUE')).status).toBe(200);
    expect((await to('SUSPENDED')).status).toBe(200);
    try {
      expectError(await receive(), 403, 'TENANT_RESTRICTED');
      expectError(await settings(), 403, 'TENANT_RESTRICTED');
      expect((await as(a, 'get', '/api/v1/shipments')).status).toBe(200);
    } finally {
      expect((await to('ACTIVE')).status).toBe(200);
    }
  });
});
