import { expect, test, type Browser, type Page } from '@playwright/test';
import { boatTemplate } from '@yebo/contracts';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { apiPost } from '../support/api';
import { CAPTURAS, capture } from '../support/capture';
import { withDb } from '../support/db';
import { E2E, hostUrl } from '../support/env';
import { followHttpRedirects } from '../support/tenant-login';

/**
 * Fase 8.6a · Vender pasaje y Ajustes de venta en el panel (API del mostrador y de la 8.2 y 8.3, maqueta 8.6):
 *  - ajustes: margen del mostrador, dato exigido y su efecto en la venta;
 *  - venta completa con teclado y ratón: viaje y tramo, lugares, adulto con infante, menor con autorización, pago con dos
 *    medios y boletos emitidos; lo vendido aparece ocupado;
 *  - cliente ya registrado, pago que no cuadra, descuento con motivo, liberar y volver; camarote completo o sus camas;
 *  - axe (WCAG 2.1 AA) en cada paso; modo oscuro y 390 px sin desplazamiento horizontal.
 */
test.describe.configure({ mode: 'serial' });

const SLUG = 'rio-de-ventas';
const HOST = `${SLUG}.${E2E.baseDomain}`;
const PASSWORD = 'rio-de-ventas-2026';

const lima = (offset = 0) => {
  const d = new Date(
    `${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date())}T00:00:00Z`,
  );
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
/** Llamada a la API de la empresa con el CSRF de SU cookie (el navegador también tiene la del hub). */
async function tenantPost<T>(page: Page, path: string, body: unknown): Promise<T> {
  const csrf = (await page.context().cookies(hostUrl(HOST))).find(
    (c) => c.name === '__Host-yebo_csrf',
  )?.value;
  const res = await page.request.post(hostUrl(HOST, path), {
    data: body,
    headers: { 'X-CSRF-Token': csrf ?? '' },
  });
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

test('preparación: naviera con ruta, lancha con su plano, tarifas, mostrador y un viaje a la venta', async ({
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
    return (await apiPost(page, '/api/v1/platform/tenants', {
      slug: SLUG,
      legalName: 'Río de Ventas S.A.C.',
      tradeName: 'Río de Ventas',
      taxIdType: 'RUC',
      taxId: '20605778899',
      planVersionId,
      services: (['PASSENGER', 'CARGO', 'PARCEL'] as const).map((service) => ({
        modality: 'RIVER',
        service,
      })),
      firstAdminEmail: `gerencia@${SLUG}.pe`,
    })) as { firstAdminInvitation: { link: string } };
  });
  const ctx = await browser.newContext();
  const admin = await ctx.newPage();
  await admin.goto(hostUrl(E2E.hubHost, `/invitacion#${created.firstAdminInvitation.link.split('#')[1]}`));
  await admin.getByLabel('Tu nombre completo').fill('Gerencia E2E');
  await admin.getByLabel('Crea una contraseña').fill(PASSWORD);
  await admin.getByLabel('Repite la contraseña').fill(PASSWORD);
  await admin.getByRole('button', { name: 'Crear mi cuenta y aceptar' }).click();
  await expect(admin.getByRole('heading', { name: 'Ya formas parte de Río de Ventas' })).toBeVisible();
  await followHttpRedirects(admin);
  await admin.goto(hostUrl(HOST, '/panel'));
  await admin.getByRole('link', { name: 'Iniciar sesión' }).click();
  await expect(admin).toHaveURL(/\/panel\//);

  const ids: string[] = [];
  for (const place of [
    { name: 'Pucallpa', kind: 'PORT', lat: -8.3791, lng: -74.5539 },
    { name: 'Contamana', kind: 'PORT', lat: -7.3352, lng: -75.0094 },
    { name: 'Iquitos', kind: 'PORT', lat: -3.7491, lng: -73.2472 },
  ]) {
    ids.push(
      (await tenantPost<{ id: string }>(admin, '/api/v1/locations', { ...place, ubigeo: null, region: null }))
        .id,
    );
  }
  const stop = (i: number, offsetMinutes: number, over: object = {}) => ({
    locationId: ids[i],
    offsetMinutes,
    dwellMinutes: 0,
    allowsBoarding: true,
    allowsAlighting: true,
    pathToNext: null,
    ...over,
  });
  const route = await tenantPost<{ id: string }>(admin, '/api/v1/routes', {
    code: 'PCL-IQT',
    name: 'Pucallpa – Iquitos',
    modality: 'RIVER',
    stops: [
      stop(0, 0, { allowsAlighting: false }),
      stop(1, 720, { dwellMinutes: 60 }),
      stop(2, 3600, { allowsBoarding: false }),
    ],
  });
  const layout = await tenantPost<{ layoutId: string }>(admin, '/api/v1/layouts', {
    name: 'Lancha de tres pisos',
    modality: 'RIVER',
    vehicleTypeId: null,
    document: boatTemplate(),
  });
  await tenantPost(admin, `/api/v1/layouts/${layout.layoutId}/publish`, {});
  const type = await tenantPost<{ id: string }>(admin, '/api/v1/vehicle-types', {
    name: 'Lancha',
    modality: 'RIVER',
    catalogCode: null,
  });
  const boat = await tenantPost<{ id: string }>(admin, '/api/v1/vehicles', {
    code: 'LANCHA-01',
    name: 'Lancha Ucayali',
    vehicleTypeId: type.id,
    registration: 'PA-12345-MF',
    status: 'ACTIVE',
    ownership: 'OWN',
    nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
    features: [],
  });
  await tenantPost(admin, `/api/v1/vehicles/${boat.id}/layout-assignments`, {
    layoutId: layout.layoutId,
    version: 1,
    validFrom: lima(0),
    validTo: null,
  });
  const pairs = [
    [0, 1],
    [0, 2],
    [1, 2],
  ] as const;
  await tenantPost(admin, `/api/v1/routes/${route.id}/fares`, {
    service: 'PASSENGER',
    validFrom: lima(0),
    validTo: null,
    // Sin tarifa CAMAROTE: el camarote completo no se puede vender.
    items: pairs.flatMap(([o, d]) =>
      (['GENERAL', 'CAMA'] as const).map((c) => ({
        originLocationId: ids[o],
        destinationLocationId: ids[d],
        priceClassCode: c,
        amount: c === 'GENERAL' ? '80' : '150',
      })),
    ),
  });
  await tenantPost(admin, '/api/v1/branches', {
    code: 'pcl-01',
    locationId: ids[0],
    name: 'Agencia Malecón',
    address: 'Jr. Ucayali 120',
    phones: [],
    isPickupPoint: false,
    isReceptionPoint: false,
  });
  const trip = await tenantPost<{ id: string }>(admin, '/api/v1/trips', {
    routeId: route.id,
    departureLocal: `${lima(2)}T07:00`,
    vehicleId: boat.id,
    layout: null,
    minPassengers: null,
    confirmationDeadlineLocal: null,
  });
  await tenantPost(admin, `/api/v1/trips/${trip.id}/open`, {});
  await ctx.storageState({ path: '.auth/ventas.json' });
  await ctx.close();
});

test.describe('con la sesión de la empresa', () => {
  test.use({ storageState: '.auth/ventas.json', viewport: { width: 1440, height: 900 } });

  /** Hasta el paso de lugares, en el viaje de Pucallpa a Iquitos. */
  async function toPlaces(page: Page) {
    await page.goto(hostUrl(HOST, '/panel/vender'));
    await page.getByLabel('Fecha').fill(lima(2));
    await page.getByLabel('Sube en').selectOption('Pucallpa');
    await page.getByLabel('Baja en').selectOption('Iquitos');
    await page.getByRole('radio', { name: /07:00 · Lancha Ucayali/ }).check();
    await page.getByRole('button', { name: 'Elegir lugares' }).click();
    await expect(page.getByRole('heading', { name: 'Lugares', exact: true })).toBeFocused();
  }
  const seat = (page: Page, code: string) =>
    page.getByRole('button', { name: new RegExp(`^Asiento ${code} ·`) });
  const passenger = (page: Page, n: number) =>
    page.getByRole('group', { name: new RegExp(`^Pasajero ${n} ·`) });

  test('Ajustes de venta: se guardan, se validan y se descartan', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/ajustes-venta'));
    await expect(page.getByRole('heading', { level: 1, name: 'Ajustes de venta' })).toBeVisible();
    await expectAccessible(page, 'ajustes de venta');
    if (CAPTURAS) await capture(page, 'ajustes');
    await page.getByLabel(/^Margen del mostrador/).fill('30');
    await page.getByLabel('Teléfono', { exact: true }).check();
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Ajustes guardados.')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(/^Margen del mostrador/)).toHaveValue('30');
    await expect(page.getByLabel('Teléfono', { exact: true })).toBeChecked();
    await page.getByLabel(/^Minutos para pagar/).fill('20');
    await page.getByRole('button', { name: 'Descartar cambios' }).click();
    await expect(page.getByLabel(/^Minutos para pagar/)).toHaveValue('15');
    await page.getByLabel(/^Cobro por registrar/).fill('diez');
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Monto en soles con hasta 2 decimales')).toBeVisible();
  });

  test('venta completa: adulto con infante y menor con autorización, dos medios de pago y boletos', async ({
    page,
  }) => {
    await page.goto(hostUrl(HOST, '/panel/vender'));
    await expect(page.getByText(/^No hay viajes con la venta abierta ese día/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Elegir lugares' })).toBeDisabled();
    await page.getByLabel('Fecha').fill(lima(2));
    await page.getByLabel('Baja en').selectOption('Iquitos');
    await expect(page.getByText(/PCL-IQT-.* · llega/)).toBeVisible();
    await expectAccessible(page, 'venta: viaje');
    await toPlaces(page);
    await expect(seat(page, '1A')).toBeEnabled();
    // Sin tarifa, el camarote completo no se elige; sus camas sí.
    await expect(page.getByRole('button', { name: /^C1 completo · sin tarifa/ })).toBeDisabled();
    await expect(page.getByRole('button', { name: /^Cama C1-B1 · S\/ 150\.00, libre/ })).toBeEnabled();
    // Con teclado.
    await seat(page, '2C').focus();
    await page.keyboard.press('Space');
    await expect(seat(page, '2C')).toHaveAttribute('aria-pressed', 'true');
    await seat(page, '2D').click();
    await page.getByRole('button', { name: 'Agregar un cupo de Zona libre' }).click();
    await page.getByRole('button', { name: 'Quitar un cupo de Zona libre' }).click();
    const summary = page.getByRole('complementary', { name: 'Resumen' });
    await expect(summary).toContainText('asiento 2C, asiento 2D');
    await expect(summary).toContainText('S/ 160.00');
    await expectAccessible(page, 'venta: lugares');
    if (CAPTURAS) await capture(page, 'lugares');
    await page.getByRole('button', { name: 'Datos de los pasajeros' }).click();

    const one = passenger(page, 1);
    await one.getByLabel('Número', { exact: true }).first().fill('45678912');
    await one.getByLabel('Nombres').first().fill('Rosa María');
    await one.getByLabel('Apellidos').first().fill('Pérez Ríos');
    await one.getByLabel('Sexo').first().selectOption('FEMALE');
    await one.getByLabel('Fecha de nacimiento (opcional)').first().fill('1990-04-12');
    await one.getByLabel('Teléfono', { exact: true }).fill('987654321');
    await one.getByLabel(/^Lleva un infante/).check();
    const baby = one.getByRole('group', { name: 'Infante del pasajero 1' });
    await baby.getByLabel('Documento').selectOption('BIRTH_CERT');
    await baby.getByLabel('Número', { exact: true }).fill('PN88213');
    await baby.getByLabel('Nombres').fill('Mateo');
    await baby.getByLabel('Apellidos').fill('Pérez Silva');
    await baby.getByLabel('Sexo').selectOption('MALE');
    await baby.getByLabel('Edad al viajar').fill('1');
    await one.getByLabel(/^Declara que está gestante/).check();
    await expect(one.getByRole('group', { name: 'Consentimiento del pasajero 1' })).toBeVisible();

    const two = passenger(page, 2);
    await two.getByLabel('Número', { exact: true }).fill('73456123');
    await two.getByLabel('Nombres').fill('Ana Lucía');
    await two.getByLabel('Apellidos').fill('Pérez Ríos');
    await two.getByLabel('Sexo').selectOption('FEMALE');
    await two.getByLabel('Edad al viajar').fill('12');
    await two.getByLabel('Teléfono', { exact: true }).fill('987654322');
    const minor = two.getByRole('group', { name: 'Menor de edad, pasajero 2' });
    await minor.getByLabel('Viaja con').selectOption('RELATIVE');
    await minor.getByLabel('Nombre de quien lo acompaña').fill('Carmen Ríos Díaz');
    await minor.getByLabel('Número de la autorización').fill('N-2231');
    await minor.getByLabel('Notaría o juzgado').fill('Notaría Ríos');
    await minor.getByLabel('Fecha de la autorización').fill(lima(-3));
    await expectAccessible(page, 'venta: pasajeros');
    if (CAPTURAS) await capture(page, 'pasajeros');

    // Gestante sin aceptar el consentimiento por escrito: no avanza.
    await page.getByRole('button', { name: 'Retener y cobrar' }).click();
    await expect(page.getByText(/^Pasajero 1: Es un dato sensible/)).toBeVisible();
    await one.getByLabel('Aceptó este texto por escrito').check();
    await page.getByRole('button', { name: 'Retener y cobrar' }).click();

    await expect(page.getByRole('heading', { name: 'Pago', exact: true })).toBeFocused();
    await expect(page.getByRole('timer')).toHaveText(/^Quedan 14:\d\d$/);
    const pay1 = page.getByRole('group', { name: 'Pago 1' });
    await expect(pay1.getByLabel('Monto (S/)')).toHaveValue('160.00');
    await pay1.getByLabel('Monto (S/)').fill('100');
    await page.getByRole('button', { name: 'Confirmar venta' }).click();
    await expect(page.getByText('Los pagos suman S/ 100.00 y el total es S/ 160.00.')).toBeVisible();
    await page.getByRole('button', { name: 'Agregar otro pago' }).click();
    const pay2 = page.getByRole('group', { name: 'Pago 2' });
    await expect(pay2.getByLabel('Monto (S/)')).toHaveValue('60.00');
    await pay2.getByLabel('N.º de operación').fill('00778899');
    await expect(page.getByText('Pagos S/ 160.00 de S/ 160.00: completo')).toBeVisible();
    await expectAccessible(page, 'venta: pago');
    if (CAPTURAS) await capture(page, 'pago');
    await page.getByRole('button', { name: 'Confirmar venta' }).click();

    await expect(page.getByRole('heading', { name: 'Venta confirmada' })).toBeFocused();
    await expect(page.getByText(/confirmada\. 2 boletos emitidos\./)).toBeVisible();
    const tickets = page.getByRole('list', { name: 'Boletos emitidos' });
    await expect(tickets.getByText(/^YB-[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/)).toHaveCount(2);
    await expect(tickets).toContainText('con Mateo, en brazos');
    await expectAccessible(page, 'venta: boletos');
    if (CAPTURAS) await capture(page, 'boletos');

    await page.getByRole('button', { name: 'Nueva venta' }).click();
    await toPlaces(page);
    await expect(seat(page, '2C')).toBeDisabled();
    await expect(seat(page, '2C')).toHaveAccessibleName(/ocupado/);
  });

  test('cliente registrado, descuento con motivo, liberar y volver; lo vendido a otro avisa', async ({
    page,
  }) => {
    await toPlaces(page);
    await seat(page, '3A').click();
    await page.getByRole('button', { name: 'Datos de los pasajeros' }).click();
    const one = passenger(page, 1);
    await one.getByLabel('Número', { exact: true }).fill('45678912');
    await one.getByLabel('Número', { exact: true }).blur();
    await expect(one.getByText(/^Ya es cliente/)).toBeVisible();
    await expect(one.getByLabel('Nombres')).toHaveValue('Rosa María');
    await expect(one.getByLabel('Edad al viajar')).toHaveValue(/^3\d$/);
    await one.getByLabel('Teléfono', { exact: true }).fill('987654321');
    await page.getByRole('button', { name: 'Retener y cobrar' }).click();
    await expect(page.getByRole('heading', { name: 'Pago', exact: true })).toBeVisible();
    // Otra persona ve el asiento ocupado mientras está retenido.
    const other = await page.context().newPage();
    await toPlaces(other);
    await expect(seat(other, '3A')).toBeDisabled();
    await seat(other, '3B').click();
    await other.getByRole('button', { name: 'Datos de los pasajeros' }).click();

    await page.getByRole('button', { name: 'Liberar y volver a lugares' }).click();
    await expect(page.getByRole('heading', { name: 'Lugares', exact: true })).toBeVisible();
    await seat(page, '3A').click({ trial: true });
    await expect(seat(page, '3A')).toBeEnabled();
    // Esta venta toma el 3B: la otra, que lo había elegido, se entera al retener.
    if ((await seat(page, '3A').getAttribute('aria-pressed')) === 'true') await seat(page, '3A').click();
    await seat(page, '3B').click();
    // Avanzar con los datos ya escritos no retiene por sí solo.
    await page.getByRole('button', { name: 'Datos de los pasajeros' }).click();
    await expect(page.getByRole('heading', { name: 'Pasajeros', exact: true })).toBeFocused();
    await expect(passenger(page, 1).getByLabel('Nombres')).toHaveValue('Rosa María');
    await page.getByRole('button', { name: 'Retener y cobrar' }).click();
    await expect(page.getByRole('heading', { name: 'Pago', exact: true })).toBeVisible();
    const late = passenger(other, 1);
    await late.getByLabel('Número', { exact: true }).fill('41112223');
    await late.getByLabel('Nombres').fill('Luis');
    await late.getByLabel('Apellidos').fill('Tello');
    await late.getByLabel('Sexo').selectOption('MALE');
    await late.getByLabel('Edad al viajar').fill('40');
    await late.getByLabel('Teléfono', { exact: true }).fill('987654323');
    await other.getByRole('button', { name: 'Retener y cobrar' }).click();
    await expect(other.getByText('Ocupado entre Pucallpa y Iquitos: 3B')).toBeVisible();
    await other.getByRole('button', { name: 'Volver a elegir lugares' }).click();
    await expect(seat(other, '3B')).toBeDisabled();
    await expect(other.getByRole('complementary', { name: 'Resumen' })).toContainText('Ninguno');
    await other.close();

    await page.getByRole('button', { name: 'Descuento a Rosa María Pérez Ríos' }).click();
    const discount = page.getByRole('group', { name: /^Descuento de Rosa María/ });
    await discount.getByLabel('Descuento (S/)').fill('20');
    await discount.getByLabel('Motivo').fill('Cliente frecuente');
    await expect(page.getByRole('group', { name: 'Pago 1' }).getByLabel('Monto (S/)')).toHaveValue('60.00');
    const resumen = page.getByRole('complementary', { name: 'Resumen' });
    await expect(resumen).toContainText('S/ 60.00');
    await page.getByRole('button', { name: 'Confirmar venta' }).click();
    await expect(page.getByText(/confirmada\. 1 boleto emitido\./)).toBeVisible();
    await expect(resumen).toContainText('S/ 60.00');
  });

  for (const scheme of ['dark', 'light'] as const) {
    test(`${scheme === 'dark' ? 'modo oscuro' : 'móvil (390 px)'}: venta y ajustes`, async ({ page }) => {
      if (scheme === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
      else await page.setViewportSize({ width: 390, height: 844 });
      const label = scheme === 'dark' ? 'oscuro' : 'móvil';
      const ok = async (what: string) => {
        if (scheme === 'light') await expectNoHorizontalScroll(page, `${what} en ${label}`);
        await expectAccessible(page, `${what} en ${label}`);
        if (CAPTURAS) await capture(page, `${what}-${label}`);
      };
      await page.goto(hostUrl(HOST, '/panel/ajustes-venta'));
      await expect(page.getByLabel(/^Minutos para pagar/)).toBeVisible();
      await ok('ajustes');
      await toPlaces(page);
      await ok('lugares');
      await seat(page, scheme === 'dark' ? '5A' : '5B').click();
      await page.getByRole('button', { name: 'Datos de los pasajeros' }).click();
      const one = passenger(page, 1);
      await one.getByLabel('Número', { exact: true }).fill('45678912');
      await one.getByLabel('Número', { exact: true }).blur();
      await expect(one.getByText(/^Ya es cliente/)).toBeVisible();
      await one.getByLabel('Teléfono', { exact: true }).fill('987654321');
      await ok('pasajeros');
      await page.getByRole('button', { name: 'Retener y cobrar' }).click();
      await expect(page.getByRole('timer')).toBeVisible();
      await ok('pago');
      await page.getByRole('button', { name: 'Confirmar venta' }).click();
      await expect(page.getByRole('heading', { name: 'Venta confirmada' })).toBeVisible();
      await ok('boletos');
    });
  }
});
