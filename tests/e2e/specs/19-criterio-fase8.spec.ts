import { expect, test, type Browser, type Page } from '@playwright/test';
import { bus, lancha } from '../../../apps/api/test/support/criterion-layouts';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { apiPost } from '../support/api';
import { CAPTURAS, capture } from '../support/capture';
import { withDb } from '../support/db';
import { E2E, hostUrl } from '../support/env';
import { followHttpRedirects } from '../support/tenant-login';

/**
 * Fase 8.7 · Criterio de aceptación con las pantallas: «venta multicanal sin doble venta bajo concurrencia».
 * El bus de dos pisos y la lancha de la 6.6. Dos ventanas del panel, una en el mostrador y otra en la agencia, y el canal
 * en línea por la API (su pantalla es de la Fase 13) piden a la vez el mismo asiento y el último cupo de la zona libre:
 * gana uno, los demás leen por qué y venden otro lugar. Dos tramos contiguos del mismo asiento se venden los dos. Al
 * final, la lista de embarque y la de reservas tienen a cada quien una vez, con el canal que lo vendió.
 */
test.describe.configure({ mode: 'serial' });

const SLUG = 'rios-multicanal';
const HOST = `${SLUG}.${E2E.baseDomain}`;
const PASSWORD = 'rios-multicanal-2026';
const AGENCY = 'Viajes Amazonía';

const lima = (offset = 0) => {
  const d = new Date(
    `${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date())}T00:00:00Z`,
  );
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
async function call(page: Page, method: 'get' | 'post', path: string, data?: unknown, headers = {}) {
  const csrf = (await page.context().cookies(hostUrl(HOST))).find(
    (c) => c.name === '__Host-yebo_csrf',
  )?.value;
  return page.request[method](hostUrl(HOST, path), {
    ...(data !== undefined && { data }),
    headers: { 'X-CSRF-Token': csrf ?? '', ...headers },
  });
}
async function api<T>(page: Page, method: 'get' | 'post', path: string, data?: unknown, headers = {}) {
  const res = await call(page, method, path, data, headers);
  if (!res.ok()) throw new Error(`${path} → ${res.status()}: ${await res.text()}`);
  return (await res.json()) as T;
}
async function asStaff<T>(browser: Browser, run: (page: Page) => Promise<T>): Promise<T> {
  const staff = await browser.newContext({
    storageState: '.auth/staff.json',
    baseURL: hostUrl(E2E.adminHost),
  });
  try {
    const page = await staff.newPage();
    await page.goto('/empresas');
    return await run(page);
  } finally {
    await staff.close();
  }
}

const trip = { bus: '', lancha: '' };
const channel = { counter: { id: '', name: '' }, agency: { id: '', name: '' }, online: { id: '', name: '' } };

test('preparación: el bus y la lancha de la 6.6 a la venta, con mostrador, agencia y canal en línea', async ({
  browser,
}) => {
  const created = await asStaff(browser, async (page) => {
    const planVersionId = await withDb(
      async (db) =>
        (
          await db.query<{ id: string }>(
            `SELECT v.id FROM plan_versions v JOIN plans p ON p.id = v.plan_id
              WHERE p.code = 'basico-e2e' AND v.status = 'PUBLISHED' ORDER BY v.version LIMIT 1`,
          )
        ).rows[0]?.id,
    );
    const tenant = (await apiPost(page, '/api/v1/platform/tenants', {
      slug: SLUG,
      legalName: 'Ríos Multicanal S.A.C.',
      tradeName: 'Ríos Multicanal',
      taxIdType: 'RUC',
      taxId: '20606667788',
      planVersionId,
      services: [
        { modality: 'RIVER', service: 'PASSENGER' },
        { modality: 'RIVER', service: 'PARCEL' },
        { modality: 'RIVER', service: 'CARGO' },
        { modality: 'LAND', service: 'PASSENGER' },
      ],
      firstAdminEmail: `gerencia@${SLUG}.pe`,
    })) as { id: string; firstAdminInvitation: { link: string } };
    await apiPost(page, `/api/v1/platform/tenants/${tenant.id}/module-overrides`, {
      moduleCode: 'AGENCIES',
      effect: 'GRANT',
      reason: 'Venta por agencias (E2E)',
    });
    return tenant;
  });
  const ctx = await browser.newContext();
  const admin = await ctx.newPage();
  await admin.goto(hostUrl(E2E.hubHost, `/invitacion#${created.firstAdminInvitation.link.split('#')[1]}`));
  await admin.getByLabel('Tu nombre completo').fill('Gerencia E2E');
  await admin.getByLabel('Crea una contraseña').fill(PASSWORD);
  await admin.getByLabel('Repite la contraseña').fill(PASSWORD);
  await admin.getByRole('button', { name: 'Crear mi cuenta y aceptar' }).click();
  await expect(admin.getByRole('heading', { name: 'Ya formas parte de Ríos Multicanal' })).toBeVisible();
  await followHttpRedirects(admin);
  await admin.goto(hostUrl(HOST, '/panel'));
  await admin.getByRole('link', { name: 'Iniciar sesión' }).click();
  await expect(admin).toHaveURL(/\/panel\//);

  const loc: Record<string, string> = {};
  for (const [key, place] of Object.entries({
    pucallpa: { name: 'Puerto Pucallpa', kind: 'PORT', lat: -8.3791, lng: -74.5539 },
    contamana: { name: 'Contamana', kind: 'PORT', lat: -7.3352, lng: -75.0094 },
    iquitos: { name: 'Iquitos', kind: 'PORT', lat: -3.7491, lng: -73.2472 },
    terminal: { name: 'Terminal Pucallpa', kind: 'TERMINAL', lat: -8.3929, lng: -74.5826 },
    aguaytia: { name: 'Aguaytía', kind: 'TERMINAL', lat: -9.0367, lng: -75.5089 },
    tingo: { name: 'Tingo María', kind: 'TERMINAL', lat: -9.2953, lng: -75.9975 },
  })) {
    loc[key] = (
      await api<{ id: string }>(admin, 'post', '/api/v1/locations', { ...place, ubigeo: null, region: null })
    ).id;
  }
  const line = async (
    unit: { code: string; name: string; modality: 'RIVER' | 'LAND'; document: unknown },
    route: string,
    stops: [string, number][],
  ) => {
    const layout = await api<{ layoutId: string }>(admin, 'post', '/api/v1/layouts', {
      name: unit.name,
      modality: unit.modality,
      vehicleTypeId: null,
      document: unit.document,
    });
    await api(admin, 'post', `/api/v1/layouts/${layout.layoutId}/publish`, {});
    const type = await api<{ id: string }>(admin, 'post', '/api/v1/vehicle-types', {
      name: `Tipo ${unit.code}`,
      modality: unit.modality,
      catalogCode: null,
    });
    const vehicle = await api<{ id: string }>(admin, 'post', '/api/v1/vehicles', {
      code: unit.code,
      name: unit.name,
      vehicleTypeId: type.id,
      registration: `${unit.code}-PE`,
      status: 'ACTIVE',
      ownership: 'OWN',
      nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
      features: [],
    });
    await api(admin, 'post', `/api/v1/vehicles/${vehicle.id}/layout-assignments`, {
      layoutId: layout.layoutId,
      version: 1,
      validFrom: lima(0),
      validTo: null,
    });
    const { id: routeId } = await api<{ id: string }>(admin, 'post', '/api/v1/routes', {
      code: route,
      name: route,
      modality: unit.modality,
      stops: stops.map(([place, offsetMinutes], i) => ({
        locationId: loc[place],
        offsetMinutes,
        dwellMinutes: 0,
        allowsBoarding: i < stops.length - 1,
        allowsAlighting: i > 0,
        pathToNext: null,
      })),
    });
    await api(admin, 'post', `/api/v1/routes/${routeId}/fares`, {
      service: 'PASSENGER',
      validFrom: lima(0),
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
    const t = await api<{
      id: string;
      inventory: { pools: { id: string; zoneCode: string | null; dimension: string }[] };
    }>(admin, 'post', '/api/v1/trips', {
      routeId,
      departureLocal: `${lima(2)}T07:00`,
      vehicleId: vehicle.id,
      layout: null,
      minPassengers: null,
      confirmationDeadlineLocal: null,
    });
    await api(admin, 'post', `/api/v1/trips/${t.id}/open`, {});
    return t;
  };
  const land = await line(
    { code: 'BUS-2P', name: 'Bus de dos pisos', modality: 'LAND', document: bus },
    'PCL-TGM',
    [
      ['terminal', 0],
      ['aguaytia', 180],
      ['tingo', 360],
    ],
  );
  const river = await line(
    { code: 'LANCHA-01', name: 'Lancha Ucayali', modality: 'RIVER', document: lancha },
    'PCL-IQT',
    [
      ['pucallpa', 0],
      ['contamana', 720],
      ['iquitos', 5040],
    ],
  );
  trip.bus = land.id;
  trip.lancha = river.id;
  // Queda un solo cupo de los 30 de la zona libre.
  await api(admin, 'post', `/api/v1/trips/${river.id}/blocks`, {
    reason: 'OTHER',
    note: 'Delegación',
    fromSeq: 0,
    toSeq: 2,
    resourceCodes: [],
    pools: [
      {
        poolId: river.inventory.pools.find((p) => p.zoneCode === 'LIBRE' && p.dimension === 'PERSONS')?.id,
        quantity: 29,
      },
    ],
    expiresAt: null,
  });
  await api(admin, 'post', '/api/v1/branches', {
    code: 'pcl-01',
    locationId: loc.terminal,
    name: 'Sucursal Malecón',
    address: 'Jr. Ucayali 120',
    phones: [],
    isPickupPoint: false,
    isReceptionPoint: false,
  });
  await api(admin, 'post', '/api/v1/agencies', {
    taxId: '20100047218',
    name: AGENCY,
    contactName: null,
    contactPhone: null,
    contactEmail: null,
  });
  const { channels } = await api<{ channels: { id: string; kind: string; name: string }[] }>(
    admin,
    'get',
    '/api/v1/sales-channels',
  );
  const of = (kind: string) => channels.find((c) => c.kind === kind) as { id: string; name: string };
  channel.counter = of('COUNTER');
  channel.agency = of('EXTERNAL_AGENCY');
  channel.online = of('ONLINE');
  await ctx.storageState({ path: '.auth/multicanal.json' });
  await ctx.close();
});

test.describe('con la sesión de la empresa', () => {
  test.use({ storageState: '.auth/multicanal.json', viewport: { width: 1440, height: 900 } });

  let doc = 41000000;
  /** Nombre por documento: cada pasajero se reconoce en las listas. */
  const names: string[] = [];
  const person = () => {
    doc += 1;
    const first = `Pasajero${['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco', 'Seis', 'Siete', 'Ocho', 'Nueve'][names.length] ?? 'Diez'}`;
    names.push(first);
    return { docNumber: String(doc), first };
  };
  const seat = (page: Page, code: string) =>
    page.getByRole('button', { name: new RegExp(`^Asiento ${code} ·`) });
  const summary = (page: Page) => page.getByRole('complementary', { name: 'Resumen' });

  async function toPlaces(page: Page, by: string, unit: RegExp, from: string, to: string) {
    await page.goto(hostUrl(HOST, '/panel/vender'));
    await page.getByLabel('Canal').selectOption({ label: by });
    await page.getByLabel('Fecha').fill(lima(2));
    await page.getByLabel('Sube en').selectOption(from);
    await page.getByLabel('Baja en').selectOption(to);
    await page.getByRole('radio', { name: unit }).check();
    await page.getByRole('button', { name: 'Elegir lugares' }).click();
    await expect(page.getByRole('heading', { name: 'Lugares', exact: true })).toBeFocused();
  }
  async function fillPassenger(page: Page) {
    const who = person();
    await page.getByRole('button', { name: 'Datos de los pasajeros' }).click();
    const one = page.getByRole('group', { name: /^Pasajero 1 ·/ });
    await one.getByLabel('Número', { exact: true }).fill(who.docNumber);
    await one.getByLabel('Nombres').fill(who.first);
    await one.getByLabel('Apellidos').fill('Pérez Ríos');
    await one.getByLabel('Sexo').selectOption('FEMALE');
    await one.getByLabel('Edad al viajar').fill('36');
    return who.first;
  }
  const holdButton = (page: Page) => page.getByRole('button', { name: 'Retener y cobrar' });
  async function pay(page: Page) {
    await expect(page.getByRole('heading', { name: 'Pago', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Confirmar venta' }).click();
    await expect(page.getByText(/confirmada\. 1 boleto emitido\./)).toBeVisible();
  }
  let n = 0;
  const key = () => ({ 'Idempotency-Key': `e2e-criterio8-${Date.now()}-${(n += 1)}` });
  /** El canal en línea, como lo hará el portal. */
  const onlineBody = (tripId: string, place: object, toSeq = 2) => {
    const who = person();
    return {
      first: who.first,
      body: {
        channelId: channel.online.id,
        tripId,
        fromSeq: 0,
        toSeq,
        passengers: [
          {
            person: {
              docType: 'DNI',
              docNumber: who.docNumber,
              givenNames: who.first,
              lastNames: 'Pérez Ríos',
              nationality: 'PE',
              sex: 'FEMALE',
              birthDate: null,
              phone: null,
              emergencyPhone: null,
              email: null,
            },
            age: 36,
            place,
            minor: null,
            infant: null,
            pregnancy: null,
          },
        ],
      },
    };
  };
  const payOnline = (page: Page, b: { id: string; total: string }) =>
    api(
      page,
      'post',
      `/api/v1/bookings/${b.id}/confirm`,
      {
        payments: [
          {
            method: 'GATEWAY',
            walletBrand: null,
            amount: b.total,
            reference: `ch_${b.id.slice(-8)}`,
            provider: 'niubiz',
          },
        ],
        discounts: [],
      },
      key(),
    );
  /** Lo vendido: quién, en qué lugar y por qué canal. */
  const sold: { first: string; place: string; by: string }[] = [];

  test('el mismo asiento desde el mostrador, la agencia y en línea: gana uno y los demás venden otro', async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    const second = await browser.newContext({
      storageState: '.auth/multicanal.json',
      viewport: { width: 1440, height: 900 },
      locale: 'es-PE',
      timezoneId: 'America/Lima',
    });
    const agency = await second.newPage();
    const from = ['Terminal Pucallpa', 'Tingo María'] as const;
    const windows = [
      { page, by: channel.counter.name, other: '2A', first: '' },
      { page: agency, by: channel.agency.name, other: '2B', first: '' },
    ];
    for (const w of windows) {
      await toPlaces(w.page, w.by, /Bus de dos pisos/, ...from);
      await seat(w.page, '1A').click();
      w.first = await fillPassenger(w.page);
    }
    // Las tres a la vez.
    const web = onlineBody(trip.bus, { resourceCode: '1A' });
    const [online] = await Promise.all([
      call(page, 'post', '/api/v1/bookings', web.body, key()),
      ...windows.map((w) => holdButton(w.page).click()),
    ]);
    let winners = 0;
    if (online.status() === 201) {
      winners += 1;
      await payOnline(page, (await online.json()) as { id: string; total: string });
      sold.push({ first: web.first, place: '1A', by: channel.online.name });
    } else {
      expect(online.status()).toBe(409);
      expect(((await online.json()) as { error: { message: string } }).error.message).toBe(
        'Ocupado entre Terminal Pucallpa y Tingo María: 1A',
      );
      const again = onlineBody(trip.bus, { resourceCode: '2C' });
      await payOnline(page, await api(page, 'post', '/api/v1/bookings', again.body, key()));
      sold.push({ first: again.first, place: '2C', by: channel.online.name });
    }
    for (const w of windows) {
      const paying = w.page.getByRole('heading', { name: 'Pago', exact: true });
      const taken = w.page.getByText('Ocupado entre Terminal Pucallpa y Tingo María: 1A');
      await expect(paying.or(taken)).toBeVisible();
      if (await paying.isVisible()) {
        winners += 1;
        sold.push({ first: w.first, place: '1A', by: w.by });
      } else {
        await expectAccessible(w.page, 'venta: el asiento lo tomó otro canal');
        if (CAPTURAS) await capture(w.page, 'otro-canal');
        await w.page.getByRole('button', { name: 'Volver a elegir lugares' }).click();
        await expect(seat(w.page, '1A')).toBeDisabled();
        await expect(seat(w.page, '1A')).toHaveAccessibleName(/ocupado/);
        await expect(summary(w.page)).toContainText('Ninguno');
        await seat(w.page, w.other).click();
        await w.page.getByRole('button', { name: 'Datos de los pasajeros' }).click();
        // Lo escrito se conserva: no se vuelve a pedir.
        await expect(w.page.getByRole('group', { name: /^Pasajero 1 ·/ }).getByLabel('Nombres')).toHaveValue(
          w.first,
        );
        await holdButton(w.page).click();
        sold.push({ first: w.first, place: w.other, by: w.by });
      }
      await pay(w.page);
    }
    expect(winners).toBe(1);

    // Dos tramos contiguos del mismo asiento, a la vez: se venden los dos.
    await toPlaces(page, channel.counter.name, /Bus de dos pisos/, 'Terminal Pucallpa', 'Aguaytía');
    await toPlaces(agency, channel.agency.name, /Bus de dos pisos/, 'Aguaytía', 'Tingo María');
    for (const w of windows) {
      await seat(w.page, '5A').click();
      w.first = await fillPassenger(w.page);
    }
    await Promise.all(windows.map((w) => holdButton(w.page).click()));
    for (const w of windows) {
      await pay(w.page);
      sold.push({ first: w.first, place: '5A', by: w.by });
    }
    // Y el asiento ya no está en ningún tramo.
    await toPlaces(page, channel.counter.name, /Bus de dos pisos/, 'Terminal Pucallpa', 'Tingo María');
    await expect(seat(page, '5A')).toBeDisabled();
    await second.close();
  });

  test('el último cupo de la zona libre, pedido a la vez por el mostrador y la agencia: se vende uno', async ({
    page,
    browser,
  }) => {
    const second = await browser.newContext({
      storageState: '.auth/multicanal.json',
      viewport: { width: 1440, height: 900 },
      locale: 'es-PE',
      timezoneId: 'America/Lima',
    });
    const agency = await second.newPage();
    const windows = [
      { page, by: channel.counter.name },
      { page: agency, by: channel.agency.name },
    ];
    for (const w of windows) {
      await toPlaces(w.page, w.by, /Lancha Ucayali/, 'Puerto Pucallpa', 'Iquitos');
      await w.page.getByRole('button', { name: 'Agregar un cupo de Zona libre' }).click();
      await fillPassenger(w.page);
    }
    await Promise.all(windows.map((w) => holdButton(w.page).click()));
    let winners = 0;
    for (const w of windows) {
      const paying = w.page.getByRole('heading', { name: 'Pago', exact: true });
      const full = w.page.getByText(
        'La zona LIBRE (personas) sin capacidad entre Puerto Pucallpa y Contamana',
      );
      await expect(paying.or(full)).toBeVisible();
      if (await paying.isVisible()) {
        winners += 1;
        await pay(w.page);
      } else {
        await expectAccessible(w.page, 'venta: el último cupo lo tomó otro canal');
        await w.page.getByRole('button', { name: 'Volver a elegir lugares' }).click();
        await expect(w.page.getByRole('button', { name: 'Agregar un cupo de Zona libre' })).toBeDisabled();
        for (const scheme of ['dark', 'light'] as const) {
          await w.page.emulateMedia({ colorScheme: scheme });
          if (scheme === 'light') await w.page.setViewportSize({ width: 390, height: 844 });
          await expectAccessible(w.page, `venta: zona llena (${scheme})`);
          if (scheme === 'light') await expectNoHorizontalScroll(w.page, 'zona llena a 390 px');
        }
      }
    }
    expect(winners).toBe(1);
    await second.close();
  });

  test('al final, cada quien una vez: en la lista de embarque y en las reservas, con su canal', async ({
    page,
  }) => {
    expect(sold).toHaveLength(5);
    await page.goto(hostUrl(HOST, `/panel/embarque/${trip.bus}`));
    const list = page.getByRole('main');
    // La lista es por parada de subida: cuatro en el terminal y, en Aguaytía, quien tiene el 5A desde ahí.
    const boards = (first: string) =>
      list.getByRole('button', { name: `Embarcar a ${first} Pérez Ríos`, exact: true });
    const contiguous = sold.filter((s) => s.place === '5A' && s.by === channel.agency.name);
    expect(contiguous).toHaveLength(1);
    for (const s of sold.filter((x) => !contiguous.includes(x))) {
      await expect(boards(s.first)).toHaveCount(1);
    }
    await expect(list.getByRole('button', { name: /^Embarcar a / })).toHaveCount(4);
    await expectAccessible(page, 'embarque de lo vendido por los tres canales');
    await page.getByLabel('Parada', { exact: true }).selectOption({ label: 'Aguaytía' });
    await expect(boards(contiguous[0]?.first ?? '')).toHaveCount(1);
    await expect(list.getByRole('button', { name: /^Embarcar a / })).toHaveCount(1);
    // Por la reserva de cada uno: su lugar y el canal que lo vendió.
    const { bookings } = await api<{
      bookings: {
        status: string;
        channel: { name: string };
        items: { passenger: { givenNames: string }; resourceCode: string; ticket: object | null }[];
      }[];
    }>(page, 'get', `/api/v1/bookings?tripId=${trip.bus}`);
    const rows = bookings
      .filter((b) => b.status === 'CONFIRMED')
      .flatMap((b) =>
        b.items.map((i) => ({
          first: i.passenger.givenNames,
          place: i.resourceCode,
          by: b.channel.name,
          ticket: i.ticket !== null,
        })),
      );
    const sort = <T extends { first: string }>(l: T[]) => l.sort((a, b) => a.first.localeCompare(b.first));
    expect(sort(rows)).toEqual(sort(sold.map((s) => ({ ...s, ticket: true }))));
    // Un asiento, un dueño: los únicos dos en el mismo son los de los tramos contiguos.
    expect(rows.map((r) => r.place).sort()).toEqual([...new Set(rows.map((r) => r.place)), '5A'].sort());
  });
});
