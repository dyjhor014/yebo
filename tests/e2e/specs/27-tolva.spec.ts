import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { apiPost } from '../support/api';
import { CAPTURAS, capture } from '../support/capture';
import { CARGO, contractOrder, type Call } from '../support/cargo';
import { limaDay } from '../support/db';
import { E2E, hostUrl } from '../support/env';
import { followHttpRedirects } from '../support/tenant-login';

/**
 * Fase 10.5b · La tolva compartida en el panel (maqueta aprobada; API de la 10.4), con una empresa terrestre de pasajeros
 * y de carga: su zona en el editor de planos con sus límites, el peso por persona en Ajustes de venta, la venta con y sin
 * ese peso, y un pedido de carga que toma parte de los mismos kilos. axe, modo oscuro y 390 px.
 */
test.describe.configure({ mode: 'serial' });

const SLUG = 'camionetas-aguaytia';
const HOST = `${SLUG}.${E2E.baseDomain}`;
const PASSWORD = 'camionetas-aguaytia-2026';
const STATE = '.auth/tolva.json';

const callOf =
  (page: Page): Call =>
  async <T>(method: 'POST' | 'PUT' | 'GET', path: string, body?: unknown, key?: string) => {
    const csrf = (await page.context().cookies(hostUrl(HOST))).find(
      (c) => c.name === '__Host-yebo_csrf',
    )?.value;
    const res = await page.request.fetch(hostUrl(HOST, `/api/v1/${path}`), {
      method,
      data: body,
      headers: { 'X-CSRF-Token': csrf ?? '', ...(key && { 'Idempotency-Key': key }) },
    });
    if (!res.ok()) throw new Error(`${path} → ${res.status()}: ${await res.text()}`);
    return (await res.json()) as T;
  };
type Id = { id: string };
let seed: { trip: string; channel: string; origin: string; destination: string };

test('preparación: empresa de camionetas con pasajeros y carga', async ({ browser }) => {
  const staff = await browser.newContext({
    storageState: '.auth/staff.json',
    baseURL: hostUrl(E2E.adminHost),
  });
  const desk = await staff.newPage();
  await desk.goto('/empresas');
  const plan = (await apiPost(desk, '/api/v1/platform/plans', {
    code: 'camionetas',
    name: 'Camionetas',
  })) as Id;
  const version = (await apiPost(desk, `/api/v1/platform/plans/${plan.id}/versions`, {
    basePrice: '99.00',
    billingInterval: 'MONTHLY',
    includedUsers: 5,
    extraUserPrice: '15.00',
    trialDays: 0,
    modules: ['PASSENGERS', 'CARGO'],
  })) as Id;
  await apiPost(desk, `/api/v1/platform/plan-versions/${version.id}/publish`);
  const created = (await apiPost(desk, '/api/v1/platform/tenants', {
    slug: SLUG,
    legalName: 'Camionetas Aguaytía S.A.C.',
    tradeName: 'Camionetas Aguaytía',
    taxIdType: 'RUC',
    taxId: '20605991122',
    planVersionId: version.id,
    services: [
      { modality: 'LAND', service: 'PASSENGER' },
      { modality: 'LAND', service: 'CARGO' },
    ],
    firstAdminEmail: `gerencia@${SLUG}.pe`,
  })) as { firstAdminInvitation: { link: string } };
  await staff.close();
  const ctx = await browser.newContext();
  const admin = await ctx.newPage();
  await admin.goto(hostUrl(E2E.hubHost, `/invitacion#${created.firstAdminInvitation.link.split('#')[1]}`));
  await admin.getByLabel('Tu nombre completo').fill('Gerencia E2E');
  await admin.getByLabel('Crea una contraseña').fill(PASSWORD);
  await admin.getByLabel('Repite la contraseña').fill(PASSWORD);
  await admin.getByRole('button', { name: 'Crear mi cuenta y aceptar' }).click();
  await expect(admin.getByRole('heading', { name: 'Ya formas parte de Camionetas Aguaytía' })).toBeVisible();
  await followHttpRedirects(admin);
  await admin.goto(hostUrl(HOST, '/panel'));
  await admin.getByRole('link', { name: 'Iniciar sesión' }).click();
  await expect(admin).toHaveURL(/\/panel\//);
  await ctx.storageState({ path: STATE });
  await ctx.close();
});

test.describe('con la sesión de la empresa', () => {
  test.use({ storageState: STATE, viewport: { width: 1440, height: 900 } });

  const toPlaces = async (page: Page) => {
    await page.goto(hostUrl(HOST, '/panel/vender'));
    await page.getByLabel('Fecha').fill(limaDay(4));
    await page.getByRole('radio', { name: /06:00/ }).check();
    await page.getByRole('button', { name: 'Elegir lugares' }).click();
    await expect(page.getByRole('heading', { name: 'Lugares', exact: true })).toBeFocused();
  };
  const bed = (page: Page) => page.getByRole('region', { name: 'Tolva', exact: true });

  test('el editor de planos crea la tolva con sus personas, sus kilos y sus límites', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/planos'));
    await page.getByRole('button', { name: 'Nuevo plano' }).click();
    const d = page.locator('dialog[open]');
    await d.getByRole('radio', { name: /En blanco/ }).check();
    await d.getByLabel('Nombre', { exact: true }).fill('Camioneta doble cabina');
    await d.getByLabel('Largo del piso 1 (m)').fill('6');
    await d.getByLabel('Ancho (m)').fill('3');
    await d.getByRole('button', { name: 'Crear plano' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /Camioneta doble cabina/ })).toBeVisible();
    const create = page.getByRole('group', { name: 'Crear zona' });
    const zone = async (type: string, length: string) => {
      await create.getByRole('combobox', { name: 'Tipo', exact: true }).selectOption({ label: type });
      await create.getByLabel('Largo (m)').fill(length);
      await create.getByRole('button', { name: /^Crear la zona en / }).click();
    };
    await zone('Pasajeros: asientos y camarotes', '2');
    await page.getByRole('button', { name: 'Añadir un asiento individual' }).click();
    await zone('Tolva (personas y carga)', '2');
    await expect(page.getByRole('heading', { name: 'Zona · Tolva' })).toBeVisible();
    await expect(page.getByText(/Las personas y la carga comparten los mismos kilos/)).toBeVisible();
    const number = async (label: string, value: string) => {
      const input = page.getByRole('textbox', { name: label, exact: true });
      await input.fill(value);
      await input.press('Enter');
    };
    // Sin los kilos, pasajes y carga no compartirían cupo: no se publica.
    await number('Peso (kg)', '');
    await expect(page.getByText('La zona «Tolva» necesita también su capacidad en kg')).toBeVisible();
    await number('Peso (kg)', '500');
    await number('Largo máximo (m)', '1.5');
    const approval = page.getByRole('checkbox', {
      name: 'Pedir la aprobación de otra persona para la carga',
    });
    await approval.check();
    await approval.uncheck();
    await expect(page.getByRole('textbox', { name: 'Largo máximo (m)' })).toHaveValue('1.5');
    await number('Aforo total', '7');
    await expect(page.getByRole('heading', { name: 'Listo para publicar' })).toBeVisible();
    await expectAccessible(page, 'editor con la tolva');
    if (CAPTURAS) await capture(page, 'editor');
    await expect(page.getByText(/^Guardado en el borrador/)).toBeVisible();
    await page.getByRole('button', { name: 'Publicar versión 1…' }).click();
    await page.getByRole('button', { name: 'Publicar la versión 1' }).click();
    await expect(page.getByText('Versión 1 publicada')).toBeAttached();
    await prepareTrip(page);
  });

  test('sin el peso por persona no se venden pasajes en la tolva; se fija en Ajustes de venta', async ({
    page,
  }) => {
    await toPlaces(page);
    await expect(bed(page).getByText(/^No se venden pasajes en Tolva: falta fijar el peso/)).toBeVisible();
    await expect(bed(page).getByRole('group')).toHaveCount(0);
    await expectAccessible(page, 'venta sin peso por persona');
    if (CAPTURAS) await capture(page, 'sin-peso');
    await bed(page).getByRole('link', { name: 'Ir a Ajustes de venta' }).click();
    const weight = page.getByLabel(/^Peso por persona/);
    await expect(weight).toHaveValue('');
    await weight.fill('301');
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /300/ })).toBeVisible();
    await weight.fill('80,5');
    await expect(page.getByText(/con 80\.5 kg, en una tolva de 500 kg caben hasta 6 personas/)).toBeVisible();
    await expectAccessible(page, 'peso por persona');
    if (CAPTURAS) await capture(page, 'peso');
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Ajustes guardados.')).toBeVisible();
    await page.reload();
    await expect(weight).toHaveValue('80.5');
  });

  test('la carga asignada a la tolva deja menos plazas, y la venta dice por qué', async ({ page }) => {
    const order = await contractOrder(callOf(page), seed, [CARGO.sack('250')]);
    await page.goto(hostUrl(HOST, `/panel/pedidos/asignar?pedido=${order.id}`));
    await expect(page.getByRole('list', { name: 'Viajes' })).toContainText(/Tolva: 500\skg libres/);
    await page.getByRole('button', { name: /^Elegir el viaje/ }).click();
    const line = page.getByRole('group', { name: '1 · Fardo de arroz' });
    await expect(line.getByLabel('Zona')).toHaveValue('TOLVA1');
    await expect(line.getByRole('row', { name: /^Largo/ })).toContainText('1.50');
    await expectAccessible(page, 'asignar a la tolva');
    if (CAPTURAS) await capture(page, 'asignar');
    await page.getByRole('button', { name: 'Asignar el renglón' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Viaje asignado' })).toBeFocused();

    await toPlaces(page);
    await expect(bed(page)).toContainText('Quedan 3 cupos en todo el tramo');
    await expect(bed(page)).toContainText(/Ya ocupan: 250\skg de carga/);
    await expect(bed(page)).toContainText(
      /Quedan 6 plazas de persona, pero solo 250\skg: con 80\.5\skg por persona, caben 3/,
    );
    const add = page.getByRole('button', { name: 'Agregar un cupo de Tolva' });
    for (let i = 0; i < 3; i++) await add.click();
    await expect(add).toBeDisabled();
    await expect(bed(page).getByRole('list', { name: 'Ocupación de Tolva' })).toContainText(
      /quedan 8\.5 de 500\skg/,
    );
    await expectAccessible(page, 'venta en la tolva');
    if (CAPTURAS) await capture(page, 'vender');
  });

  test('embarque: la confirmación de salida dice qué carga pierde su lugar (10.5d)', async ({ page }) => {
    await page.goto(hostUrl(HOST, `/panel/embarque/${seed.trip}`));
    await page.getByRole('button', { name: 'Registrar salida de Pucallpa' }).click();
    const ask = page.getByRole('alertdialog', { name: '¿Registrar ahora la salida de Pucallpa?' });
    await expect(ask).toContainText('No sale ningún pedido de carga desde aquí.');
    await expect(ask).toContainText(/Sin cargar: Fardo de arroz \(YC-[A-Z0-9-]{11}\)\./);
    await expect(ask).toContainText('Pierde su lugar y su pedido vuelve a esperar viaje.');
    await expect(ask.getByRole('link', { name: 'Ver la carga en Salidas' })).toBeVisible();
    await expectAccessible(page, 'embarque con carga');
    if (CAPTURAS) await capture(page, 'embarque');
    await ask.getByRole('button', { name: 'Volver' }).click();
    await expect(ask).toHaveCount(0);
  });

  for (const [name, use] of [
    ['oscuro', { colorScheme: 'dark' as const, viewport: { width: 1440, height: 900 } }],
    ['390 px', { colorScheme: 'light' as const, viewport: { width: 390, height: 844 } }],
  ] as const) {
    test.describe(name, () => {
      test.use(use);
      test(`la tolva en ${name}`, async ({ page }) => {
        const check = async (label: string) => {
          await expectAccessible(page, `${label}, ${name}`);
          await expectNoHorizontalScroll(page, `${label}, ${name}`);
          if (CAPTURAS) await capture(page, `${label}-${name.slice(0, 3)}`);
        };
        await toPlaces(page);
        await expect(bed(page)).toContainText(/Ya ocupan/);
        await check('vender');
        await page.goto(hostUrl(HOST, '/panel/ajustes-venta'));
        await expect(page.getByLabel(/^Peso por persona/)).toHaveValue('80.5');
        await check('peso');
      });
    });
  }
});

/** Todo lo demás de la empresa, con el plano recién publicado: sucursales, ruta, precios, camioneta y viaje. */
async function prepareTrip(page: Page) {
  const call = callOf(page);
  const place = async (name: string, code: string, isReceptionPoint: boolean) => {
    const location = await call<Id>('POST', 'locations', {
      name,
      kind: 'CITY',
      lat: null,
      lng: null,
      ubigeo: null,
      region: null,
    });
    const branch = await call<Id>('POST', 'branches', {
      code,
      locationId: location.id,
      name: `Agencia ${name}`,
      address: 'Jr. Comercio 120',
      phones: [],
      isPickupPoint: !isReceptionPoint,
      isReceptionPoint,
    });
    return { location: location.id, branch: branch.id };
  };
  const from = await place('Pucallpa', 'PCL', true);
  const to = await place('Aguaytía', 'AGU', false);
  const { channels } = await call<{ channels: { id: string; branchId: string | null }[] }>(
    'GET',
    'sales-channels',
  );
  const stop = (locationId: string, offsetMinutes: number, first: boolean) => ({
    locationId,
    offsetMinutes,
    dwellMinutes: 0,
    allowsBoarding: first,
    allowsAlighting: !first,
    pathToNext: null,
  });
  const route = await call<Id>('POST', 'routes', {
    code: 'PCL-AGU',
    name: 'Pucallpa – Aguaytía',
    modality: 'LAND',
    stops: [stop(from.location, 0, true), stop(to.location, 180, false)],
  });
  await call('POST', `routes/${route.id}/fares`, {
    service: 'PASSENGER',
    validFrom: limaDay(),
    validTo: null,
    items: [
      ['GENERAL', '40'],
      ['TOLVA', '25'],
    ].map(([priceClassCode, amount]) => ({
      originLocationId: from.location,
      destinationLocationId: to.location,
      priceClassCode,
      amount,
    })),
  });
  const table = await call<Id>('POST', 'rate-tables', { name: 'Carga por peso', service: 'CARGO' });
  await call('PUT', `rate-tables/${table.id}/draft`, {
    revision: null,
    draft: {
      chargeBasis: 'WEIGHT',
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
          pricePerKg: '0.50',
          pricePerM3: null,
          pricePerPackage: null,
          fixedPrice: null,
          pricePerLinearM: null,
          minCharge: null,
        },
      ],
    },
  });
  await call('POST', `rate-tables/${table.id}/draft/publish`, { revision: 1, validFrom: limaDay() });
  const settings = await call<object>('GET', 'cargo-settings');
  await call('PUT', 'cargo-settings', { ...settings, quoteValidDays: 7 });
  const { layouts } = await call<{ layouts: Id[] }>('GET', 'layouts');
  const type = await call<Id>('POST', 'vehicle-types', {
    name: 'Camioneta',
    modality: 'LAND',
    catalogCode: null,
  });
  const vehicle = await call<Id>('POST', 'vehicles', {
    code: 'CAM-01',
    name: 'Camioneta 1',
    vehicleTypeId: type.id,
    registration: 'U1A-101',
    status: 'ACTIVE',
    ownership: 'OWN',
    nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
    features: [],
  });
  await call('POST', `vehicles/${vehicle.id}/layout-assignments`, {
    layoutId: layouts[0]?.id,
    version: 1,
    validFrom: limaDay(),
    validTo: null,
  });
  const trip = await call<Id>('POST', 'trips', {
    routeId: route.id,
    departureLocal: `${limaDay(4)}T06:00`,
    vehicleId: vehicle.id,
    layout: null,
    minPassengers: null,
    confirmationDeadlineLocal: null,
  });
  await call('POST', `trips/${trip.id}/open`);
  seed = {
    trip: trip.id,
    channel: channels.find((c) => c.branchId === from.branch)?.id ?? '',
    origin: from.branch,
    destination: to.branch,
  };
}
