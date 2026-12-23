import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { emptyLayout, type LayoutDocument } from '@yebo/contracts';
import { randomUUID } from 'node:crypto';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { apiPost } from '../support/api';
import { CAPTURAS, capture } from '../support/capture';
import { CARGO, contractOrder, type Call } from '../support/cargo';
import { limaDay } from '../support/db';
import { E2E, hostUrl } from '../support/env';
import { followHttpRedirects } from '../support/tenant-login';

/**
 * Fase 10.5a · Pedidos de carga en el panel (maqueta aprobada), con una empresa SOLO de carga y de vehículos:
 *  - carril y ajustes de carga;
 *  - un pedido con un camión y una excavadora: registrar, cotizar (tarifa + metro lineal), cambiar el total con motivo,
 *    reemplazar la versión, aceptar, contratar, imprimir y anular con devolución;
 *  - venta rápida de un camión con su espacio, y el espacio que otra persona ocupa mientras se atiende;
 *  - 10.5b: asignar a un viaje, el espacio que otra persona ocupa, aprobar y rechazar con otra persona, y liberar;
 *  - axe (WCAG 2.1 AA), teclado, modo oscuro y 390 px sin desplazamiento horizontal.
 */
test.describe.configure({ mode: 'serial' });

const SLUG = 'solo-carga';
const HOST = `${SLUG}.${E2E.baseDomain}`;
const PASSWORD = 'solo-carga-2026-selva';
const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones del panel' });
const sheet = (page: Page) => page.getByRole('region', { name: /^Pedido YC-/ });

async function tenantCall<T>(
  page: Page,
  method: 'POST' | 'PUT' | 'GET',
  path: string,
  body?: unknown,
  key?: string,
): Promise<T> {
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
}

/** Cubierta de vehículos con V1–V3 de 3 × 10 m y V4 de 3 × 6 m, y una de maquinaria que exige aprobación. */
const MOTONAVE = (() => {
  const slot = (code: string, x: number, y: number, h: number) => ({
    code,
    kind: 'VEHICLE_SLOT',
    zoneCode: 'VEHICULOS',
    parentCode: null,
    deck: 0,
    x,
    y,
    w: 6,
    h,
    rotation: 0,
    capacity: 1,
    priceClassCode: null,
    sellableAsUnit: false,
    label: null,
  });
  return {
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
        constraints: {
          maxLengthM: 12,
          maxWidthM: 3.5,
          maxHeightM: 4,
          maxUnitKg: 40000,
          manualApproval: true,
        },
      },
    ],
    elements: [slot('V1', 0, 0, 20), slot('V2', 6, 0, 20), slot('V3', 0, 20, 20), slot('V4', 6, 20, 12)],
  } as LayoutDocument;
})();

type Seed = {
  trip: string;
  later: { id: string; code: string };
  route: string;
  channel: string;
  origin: string;
  destination: string;
};
let seed: Seed;
/** El pedido de las pruebas de asignar y aprobar (10.5b). */
let assigned: { id: string; label: string };
const callOf =
  (page: Page): Call =>
  (method, path, body, key) =>
    tenantCall(page, method, path, body, key);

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

test('preparación: empresa solo de carga, con ruta, tarifas, motonave y viaje', async ({ browser }) => {
  const created = await asStaff(browser, async (page) => {
    const plan = (await apiPost(page, '/api/v1/platform/plans', {
      code: 'solo-carga',
      name: 'Solo carga',
    })) as { id: string };
    const version = (await apiPost(page, `/api/v1/platform/plans/${plan.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['CARGO', 'VEHICLE_TRANSPORT'],
    })) as { id: string };
    await apiPost(page, `/api/v1/platform/plan-versions/${version.id}/publish`);
    return (await apiPost(page, '/api/v1/platform/tenants', {
      slug: SLUG,
      legalName: 'Solo Carga S.A.C.',
      tradeName: 'Solo Carga',
      taxIdType: 'RUC',
      taxId: '20605997766',
      planVersionId: version.id,
      services: [
        { modality: 'RIVER', service: 'CARGO' },
        { modality: 'RIVER', service: 'VEHICLE_TRANSPORT' },
      ],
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
  await expect(admin.getByRole('heading', { name: 'Ya formas parte de Solo Carga' })).toBeVisible();
  await followHttpRedirects(admin);
  await admin.goto(hostUrl(HOST, '/panel'));
  await admin.getByRole('link', { name: 'Iniciar sesión' }).click();
  await expect(admin).toHaveURL(/\/panel\//);

  const post = <T = { id: string }>(path: string, body?: unknown) => tenantCall<T>(admin, 'POST', path, body);
  const place = async (name: string, code: string, isReceptionPoint: boolean) => {
    const location = await post('locations', {
      name,
      kind: 'PORT',
      lat: null,
      lng: null,
      ubigeo: null,
      region: null,
    });
    const branch = await post('branches', {
      code,
      locationId: location.id,
      name: `Puerto ${name}`,
      address: 'Malecón 123',
      phones: isReceptionPoint ? [] : ['065 234 567'],
      isPickupPoint: !isReceptionPoint,
      isReceptionPoint,
    });
    return { location: location.id, branch: branch.id };
  };
  const from = await place('Pucallpa', 'PCL', true);
  const to = await place('Iquitos', 'IQT', false);
  const { channels } = await tenantCall<{ channels: { id: string; branchId: string | null }[] }>(
    admin,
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
  const route = await post('routes', {
    code: 'PCL-IQT',
    name: 'Pucallpa – Iquitos',
    modality: 'RIVER',
    stops: [stop(from.location, 0, true), stop(to.location, 2160, false)],
  });
  await post(`routes/${route.id}/fares`, {
    service: 'VEHICLE_TRANSPORT',
    validFrom: limaDay(),
    validTo: null,
    items: [
      ['CAMION', '1500'],
      ['AUTO', '400'],
    ].map(([priceClassCode, amount]) => ({
      originLocationId: from.location,
      destinationLocationId: to.location,
      priceClassCode,
      amount,
    })),
  });
  const table = await post('rate-tables', { name: 'Carga fluvial', service: 'CARGO' });
  await tenantCall(admin, 'PUT', `rate-tables/${table.id}/draft`, {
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
  });
  await post(`rate-tables/${table.id}/draft/publish`, { revision: 1, validFrom: limaDay() });
  const layout = await post<{ layoutId: string }>('layouts', {
    name: 'Motonave de carga',
    modality: 'RIVER',
    vehicleTypeId: null,
    document: MOTONAVE,
  });
  await post(`layouts/${layout.layoutId}/publish`);
  const type = await post('vehicle-types', { name: 'Motonave', modality: 'RIVER', catalogCode: null });
  const vehicle = await post('vehicles', {
    code: 'MN-01',
    name: 'Motonave Amazonas',
    vehicleTypeId: type.id,
    registration: 'MN-01',
    status: 'ACTIVE',
    ownership: 'OWN',
    nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
    features: [],
  });
  await post(`vehicles/${vehicle.id}/layout-assignments`, {
    layoutId: layout.layoutId,
    version: 1,
    validFrom: limaDay(),
    validTo: null,
  });
  const open = async (offset: number) => {
    const trip = await post<{ id: string; code: string }>('trips', {
      routeId: route.id,
      departureLocal: `${limaDay(offset)}T08:00`,
      vehicleId: vehicle.id,
      layout: null,
      minPassengers: null,
      confirmationDeadlineLocal: null,
    });
    await post(`trips/${trip.id}/open`);
    return trip;
  };
  const trip = await open(5);
  const later = await open(12);
  seed = {
    trip: trip.id,
    later: { id: later.id, code: later.code },
    route: route.id,
    channel: channels.find((c) => c.branchId === from.branch)?.id ?? '',
    origin: from.branch,
    destination: to.branch,
  };
  await ctx.storageState({ path: '.auth/carga.json' });
  await ctx.close();
});

const person = async (box: Locator, doc: string, names: string, last: string) => {
  await box.getByLabel('Número').fill(doc);
  await box.getByLabel('Nombres').fill(names);
  await box.getByLabel('Apellidos').fill(last);
  const phone = box.getByLabel('Teléfono');
  if (await phone.count()) await phone.fill('987654321');
};
const truck = async (box: Locator, plate: string) => {
  await box.getByLabel('Tipo').selectOption('Camión');
  await expect(box.getByLabel('Clase de tarifa')).toHaveValue('CAMION');
  await box.getByLabel('Placa').fill(plate);
  await box.getByLabel('Marca').fill('Volvo');
  await box.getByLabel('Modelo').fill('FMX');
  await box.getByLabel('Color').fill('Blanco');
  await measures(box, '18000', '9.50', '2.50', '3.40');
};
const measures = async (box: Locator, kg: string, l: string, w: string, h: string) => {
  await box.getByLabel('Peso por unidad (kg)').fill(kg);
  await box.getByLabel('Largo (m)').fill(l);
  await box.getByLabel('Ancho (m)').fill(w);
  await box.getByLabel('Alto (m)').fill(h);
};

test.describe('con la sesión de la empresa', () => {
  test.use({ storageState: '.auth/carga.json', viewport: { width: 1440, height: 900 } });

  test('carril y ajustes de carga', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/ajustes-carga'));
    for (const name of ['Nuevo pedido', 'Pedidos', 'Entregar carga', 'Ajustes de carga'])
      await expect(nav(page).getByRole('link', { name, exact: true })).toBeVisible();
    for (const name of ['Vender', 'Recibir', 'Ajustes de encomiendas'])
      await expect(nav(page).getByRole('link', { name, exact: true })).toHaveCount(0);
    const days = page.getByLabel(/^Días que vale una cotización/);
    await expect(days).toHaveValue('');
    await expectAccessible(page, 'ajustes de carga');
    await days.fill('5');
    await page.getByRole('button', { name: 'Descartar cambios' }).click();
    await expect(days).toHaveValue('');
    await days.fill('7');
    await page
      .getByLabel('Términos que se imprimen')
      .fill('El peso se verifica al cargar.\nSalida según el río.');
    await page.getByLabel('Permitir el pago en destino').check();
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Ajustes guardados.')).toBeVisible();
    await page.reload();
    await expect(days).toHaveValue('7');
    if (CAPTURAS) await capture(page, 'ajustes');
  });

  test('nuevo pedido: un camión y una excavadora, con sus errores en cada paso', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/nuevo-pedido'));
    await expect(page.getByRole('heading', { level: 1, name: 'Nuevo pedido' })).toBeVisible();
    await expectAccessible(page, 'nuevo pedido, paso 1');
    await person(page.getByRole('group', { name: 'Remitente' }), '45678912', 'Rosa', 'Pinedo');
    await person(page.getByRole('group', { name: /^Consignatario/ }), '41234567', 'Luis', 'Ríos');
    if (CAPTURAS) await capture(page, 'pedido-1');
    await page.getByRole('button', { name: 'Seguir con la carga' }).click();

    await expect(page.getByRole('heading', { level: 2, name: 'Qué se transporta' })).toBeFocused();
    const first = page.getByRole('group', { name: /^Renglón 1/ });
    await first.getByLabel('Tipo').selectOption('Maquinaria pesada');
    await first.getByLabel('Descripción').fill('Excavadora sobre orugas');
    await measures(first, '22000', '9.80', '3.00', '3.205');
    await page.getByRole('button', { name: 'Agregar vehículo' }).click();
    await truck(page.getByRole('group', { name: /^Renglón 2/ }), 'abc-123');
    await page.getByRole('button', { name: 'Revisar el pedido' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /^Renglón 1: .*2 decimales/ })).toBeVisible();
    await first.getByLabel('Alto (m)').fill('3.20');
    await expectAccessible(page, 'nuevo pedido, paso 2');
    if (CAPTURAS) await capture(page, 'pedido-2');
    await page.getByRole('button', { name: 'Revisar el pedido' }).click();

    await page.getByLabel('Descripción del pedido').fill('Traslado de equipos');
    await page.getByLabel(/^Valor declarado/).fill('480000');
    await expect(page.getByText('1 renglón de maquinaria pesada y 1 camión')).toBeVisible();
    await expectAccessible(page, 'nuevo pedido, paso 3');
    if (CAPTURAS) await capture(page, 'pedido-3');
    // Se vuelve a un paso anterior sin perder lo escrito.
    await page.getByRole('button', { name: '1. Trayecto y personas' }).click();
    await expect(page.getByRole('group', { name: 'Remitente' }).getByLabel('Nombres')).toHaveValue('Rosa');
    await page.getByRole('button', { name: 'Seguir con la carga' }).click();
    await page.getByRole('button', { name: 'Revisar el pedido' }).click();
    await page.getByRole('button', { name: 'Registrar pedido' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Pedido registrado' })).toBeFocused();
    await expect(page.getByText('Por cotizar')).toBeVisible();
    await expectAccessible(page, 'pedido registrado');
    if (CAPTURAS) await capture(page, 'pedido-4');
  });

  test('cotizar, reemplazar con otro total, aceptar, contratar, imprimir y anular', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/pedidos'));
    await page.getByRole('button', { name: /^YC-/ }).first().click();
    const box = sheet(page);
    await box.getByLabel('Tarifario de la carga').selectOption('Carga fluvial');
    // 1500 del camión + 9.80 m × 120 de la excavadora.
    await expect(box.getByRole('row', { name: /Camión ABC-123.*Tarifa Camión/ })).toContainText(
      'S/ 1 500.00',
    );
    await expect(box.getByRole('row', { name: /Excavadora/ })).toContainText('9.8 m lineales × S/ 120.00');
    await expect(box.getByRole('row', { name: /^Total calculado/ })).toContainText('S/ 2 676.00');
    await expectAccessible(page, 'cotizar');
    if (CAPTURAS) await capture(page, 'ficha-cotizar');
    await box.getByRole('button', { name: 'Emitir cotización por S/ 2 676.00' }).click();
    await expect(box.getByText('Cotización 1 emitida.')).toBeVisible();
    await expect(box.getByText('Cotizado').first()).toBeVisible();

    await box.getByRole('button', { name: 'Emitir otra versión' }).click();
    await box.getByRole('button', { name: 'Cambiar el total' }).click();
    await box.getByLabel('Total para el cliente (S/)').fill('2500.00');
    await box.getByRole('button', { name: 'Emitir cotización por S/ 2 500.00' }).click();
    await expect(box.getByLabel('Motivo')).toBeFocused();
    await box.getByLabel('Motivo').fill('Cliente frecuente');
    if (CAPTURAS) await capture(page, 'ficha-otro-total');
    await box.getByRole('button', { name: 'Emitir cotización por S/ 2 500.00' }).click();
    await expect(box.getByText('Cotización 2 emitida.')).toBeVisible();
    await expect(box.getByText('Reemplazada por la versión 2')).toBeVisible();

    const accept = box.getByRole('button', { name: 'Aceptó S/ 2 500.00' });
    await box.getByLabel('Número').fill('45678912');
    await expectAccessible(page, 'anotar la aceptación');
    if (CAPTURAS) await capture(page, 'ficha-aceptar');
    await accept.click();
    await expect(box.getByText('Aceptación anotada. Ya se puede contratar.')).toBeVisible();

    await box.getByRole('radio', { name: /El consignatario, al recoger/ }).check();
    await expect(box.getByRole('button', { name: 'Contratar con el pago en destino' })).toBeVisible();
    await box.getByRole('radio', { name: /El remitente, ahora/ }).check();
    await expectAccessible(page, 'contratar');
    if (CAPTURAS) await capture(page, 'ficha-contratar');
    await box.getByRole('button', { name: 'Contratar y cobrar S/ 2 500.00' }).click();
    await expect(box.getByText('Contratado. Todavía no tiene viaje.')).toBeVisible();
    await expectAccessible(page, 'pedido contratado');
    if (CAPTURAS) await capture(page, 'ficha-contratado');

    // La cotización vigente y la reemplazada, en A4.
    const href = async (v: number) =>
      (await box.getByRole('link', { name: new RegExp(`versión ${v}`) }).getAttribute('href')) ?? '';
    const [first, second] = [await href(1), await href(2)];
    await page.goto(hostUrl(HOST, second));
    const paper = page.getByRole('article', { name: /^Cotización YC-.*versión 2$/ }).first();
    await expect(paper).toContainText('S/ 2 500.00');
    await expect(paper).not.toContainText('2 676.00');
    await expect(paper).not.toContainText('45678912');
    await expect(paper).toContainText('El peso se verifica al cargar.');
    await expectAccessible(page, 'cotización impresa');
    if (CAPTURAS) await capture(page, 'cotizacion');
    const pdf = await page.pdf({ preferCSSPageSize: true });
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length).toBe(1);
    await page.goto(hostUrl(HOST, first));
    await expect(page.getByText(/Sin valor\. Reemplazada por la versión 2/).first()).toBeVisible();

    // Anular con devolución: nunca más de lo cobrado.
    await page.getByRole('link', { name: 'Ver el pedido' }).click();
    await box.getByRole('button', { name: 'Anular con devolución' }).click();
    await expect(box.getByText('Se cobraron S/ 2 500.00.')).toBeVisible();
    await box.getByLabel(/^Cuánto se devuelve/).fill('2500.01');
    await box.getByLabel('Motivo').fill('El cliente ya no viaja');
    await box.getByRole('button', { name: /^Anular y devolver/ }).click();
    await expect(box.getByRole('alert')).toContainText('de 0 a S/ 2 500.00');
    await box.getByLabel(/^Cuánto se devuelve/).fill('2000');
    await expectAccessible(page, 'anular con devolución');
    if (CAPTURAS) await capture(page, 'ficha-anular');
    await box.getByRole('button', { name: 'Anular y devolver S/ 2 000.00' }).click();
    await expect(box.getByText('Pedido anulado. Devolución registrada: S/ 2 000.00.')).toBeVisible();
    await expect(box.getByText(/Devolución registrada: S\/ 2\s000\.00 de S\/ 2\s500\.00/)).toBeVisible();
    await expect(box.getByRole('button', { name: /Anular/ })).toHaveCount(0);
  });

  test('venta rápida: vende con su espacio; si se lo ganan, avisa y no repite el pedido', async ({
    page,
  }) => {
    await page.goto(hostUrl(HOST, '/panel/nuevo-pedido'));
    await page.getByRole('link', { name: 'Venta rápida de vehículo' }).click();
    const vehicle = page.getByRole('region', { name: '1. Vehículo' });
    await truck(vehicle, 'XYZ-789');
    await page.getByLabel('Viaje', { exact: true }).selectOption({ index: 1 });
    const slot = (code: string) => page.getByRole('button', { name: new RegExp(`^Espacio ${code}`) });
    await expect(slot('V1')).toHaveAccessibleName('Espacio V1 Libre');
    await expect(slot('V4')).toHaveAccessibleName('Espacio V4 No cabe');
    await expect(slot('V4')).toBeDisabled();
    await expect(page.getByText(/exige la aprobación de otra persona/)).toBeVisible();
    await slot('V1').focus();
    await page.keyboard.press('Enter');
    await expect(slot('V1')).toHaveAttribute('aria-pressed', 'true');
    await person(page.getByRole('group', { name: /^Remitente/ }), '45678912', 'Rosa', 'Pinedo');
    await expect(page.getByLabel('Monto (S/)')).toHaveValue('1500.00');
    await expectAccessible(page, 'venta rápida');
    if (CAPTURAS) await capture(page, 'venta-rapida');

    // Otra persona vende V1 mientras tanto.
    await sellByApi(page, 'V1');
    await page.getByRole('button', { name: 'Vender y reservar V1' }).click();
    const notice = page.getByRole('alert').filter({ hasText: 'El espacio V1 se acaba de ocupar.' });
    await expect(notice).toContainText(/No se cobró ni se reservó nada; el pedido YC-\S+ quedó registrado/);
    const label = (await notice.textContent())?.match(/YC-[A-Z0-9]+-[A-Z0-9]+/)?.[0] ?? '';
    await expect(slot('V1')).toHaveAccessibleName('Espacio V1 Ocupado');
    await expectAccessible(page, 'venta rápida, espacio ocupado');
    if (CAPTURAS) await capture(page, 'venta-rapida-ocupado');

    await slot('V2').click();
    await page.getByRole('button', { name: 'Vender y reservar V2' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Venta registrada' })).toBeFocused();
    // El mismo pedido del intento anterior: no quedó otro suelto.
    await expect(page.getByText(label, { exact: true })).toBeVisible();
    await expect(page.getByText(/espacio V2\. Pagada: S\/ 1\s500\.00/)).toBeVisible();
    await expectAccessible(page, 'venta rápida registrada');
    if (CAPTURAS) await capture(page, 'venta-rapida-lista');
    await page.getByRole('link', { name: 'Ver el pedido' }).click();
    await expect(sheet(page).getByText(/Cubierta de vehículos, V2/)).toBeVisible();
    await expect(sheet(page).getByText('Confirmado')).toBeVisible();
    await expect(page.getByRole('button', { name: /^YC-/ })).toHaveCount(3);
  });

  test('buscar: por código, por estado y sin resultados', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/pedidos'));
    const rows = page.getByRole('button', { name: /^YC-/ });
    await expect(rows).toHaveCount(3);
    await page.getByLabel('Estado', { exact: true }).selectOption('Anulado');
    await page.getByRole('button', { name: 'Buscar' }).click();
    await expect(rows).toHaveCount(1);
    const code = (await rows.first().textContent()) ?? '';
    await page.getByRole('button', { name: 'Limpiar' }).click();
    await expect(rows).toHaveCount(3);
    await page.getByLabel('Código').fill(code.toLowerCase());
    await page.getByRole('button', { name: 'Buscar' }).click();
    await expect(page.getByRole('heading', { name: `Pedido ${code}` })).toBeFocused();
    await page.getByLabel('Código').fill('YC-MAL');
    await page.getByRole('button', { name: 'Buscar' }).click();
    await expect(page.getByText(/código no es válido/)).toBeVisible();
    await page.getByRole('button', { name: 'Limpiar' }).click();
    await page.getByLabel('Estado', { exact: true }).selectOption('Entregado');
    await page.getByRole('button', { name: 'Buscar' }).click();
    await expect(page.getByText('No se encontró ningún pedido con esa búsqueda.')).toBeVisible();
  });

  test('asignar: viaje, zona y espacio; si se lo ganan, avisa; la maquinaria espera aprobación', async ({
    page,
  }) => {
    const call = callOf(page);
    const order = await contractOrder(
      call,
      seed,
      [CARGO.truck('ASG-001'), CARGO.excavator()],
      'Con operador',
    );
    const rival = await contractOrder(call, seed, [CARGO.truck('RIV-001')]);
    await page.goto(hostUrl(HOST, `/panel/pedidos?pedido=${order.id}`));
    await sheet(page).getByRole('link', { name: 'Asignar a un viaje' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Asignar a un viaje' })).toBeVisible();
    await expect(page.getByText(/Pucallpa → Iquitos · 40\s000\skg$/)).toBeVisible();
    const trips = page.getByRole('list', { name: 'Viajes' }).getByRole('listitem');
    await expect(trips).toHaveCount(2);
    const trip = trips.filter({ hasText: seed.later.code });
    await expect(trip).toContainText(/Cubierta de vehículos: 4 espacios y 60\s000\skg libres/);
    await expect(trip).toContainText(/Maquinaria: 50\s000\skg libres/);
    await trip.getByRole('button', { name: /^Elegir/ }).click();
    await expect(trip.getByText('Elegido')).toBeVisible();

    const truck = page.getByRole('group', { name: '1 · Camión ASG-001' });
    const digger = page.getByRole('group', { name: '2 · Excavadora sobre orugas' });
    const slot = (code: string) => truck.getByRole('button', { name: new RegExp(`^Espacio ${code}`) });
    await expect(truck.getByLabel('Zona')).toHaveValue('VEHICULOS');
    await expect(digger.getByLabel('Zona')).toHaveValue('MAQUINARIA');
    await expect(digger.getByText(/pide la aprobación de otra persona/)).toBeVisible();
    await expect(digger.getByRole('row', { name: /^Largo/ })).toContainText('12.00');
    await expect(digger.getByRole('list', { name: 'Ocupación de Maquinaria' })).toContainText(
      /Peso · Pucallpa → Iquitos\s*quedan 28\s000 de 50\s000\skg/,
    );
    // Falta el espacio.
    await page.getByRole('button', { name: 'Asignar los 2 renglones' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'elige un espacio' })).toBeVisible();
    await expect(slot('V4')).toBeDisabled();
    await slot('V3').focus();
    await page.keyboard.press('Enter');
    await expect(slot('V3')).toHaveAttribute('aria-pressed', 'true');
    await expect(truck.getByRole('row', { name: /^Largo/ })).toContainText('10.00');
    await expectAccessible(page, 'asignar');
    if (CAPTURAS) await capture(page, 'asignar');

    // No cabe en la otra zona: lo dice y propone la que sí.
    await digger.getByLabel('Zona').selectOption('Cubierta de vehículos');
    await expect(digger.getByRole('status')).toContainText('mide 2.90 m de ancho y el máximo es 2.80 m');
    await expect(digger.getByRole('row', { name: /^Ancho/ })).toContainText('No cabe');
    // El espacio del otro renglón no se ofrece dos veces.
    await expect(digger.getByRole('button', { name: 'Espacio V3 Otro renglón' })).toBeDisabled();
    await expectAccessible(page, 'asignar, no cabe');
    if (CAPTURAS) await capture(page, 'asignar-no-cabe');
    await digger.getByRole('button', { name: 'Elegir Maquinaria' }).click();

    // Otra persona ocupa V3 mientras tanto.
    const won = await call<{ assignments: { id: string }[] }>(
      'POST',
      `cargo-orders/${rival.id}/assignments`,
      {
        tripId: seed.later.id,
        items: [{ itemSeq: 1, zoneCode: 'VEHICULOS', slotCodes: ['V3'] }],
      },
    );
    await page.getByRole('button', { name: 'Asignar los 2 renglones' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Alguien ocupó el espacio V3' })).toContainText(
      'No se asignó ningún renglón.',
    );
    await expect(slot('V3')).toHaveAccessibleName('Espacio V3 Ocupado');
    if (CAPTURAS) await capture(page, 'asignar-ocupado');
    await slot('V2').click();
    await page.getByRole('button', { name: 'Asignar los 2 renglones' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Viaje asignado' })).toBeFocused();
    const list = page.getByRole('list', { name: 'Viaje de cada renglón' }).getByRole('listitem');
    await expect(list.nth(0)).toContainText(/Cubierta de vehículos, V2.*Confirmado/);
    await expect(list.nth(1)).toContainText(/lo aprueba otra persona.*Espera aprobación/);
    await expect(page.getByText(/antes de que el viaje salga de Pucallpa, pierde su lugar/)).toBeVisible();
    await expectAccessible(page, 'asignado');
    if (CAPTURAS) await capture(page, 'asignado');
    await call('POST', `cargo-orders/${rival.id}/assignments/${won.assignments[0]?.id}/release`, {
      reason: 'Fin de la prueba',
    });
    await page.goto(hostUrl(HOST, `/panel/pedidos/asignar?pedido=${order.id}`));
    await expect(page.getByText('Todos los renglones de este pedido ya tienen viaje.')).toBeVisible();

    // Quien lo pidió lo ve, pero no lo decide.
    await nav(page).getByRole('link', { name: 'Por aprobar', exact: true }).click();
    const mine = page.getByRole('list', { name: 'Por aprobar' }).getByRole('listitem').first();
    await expect(mine).toContainText('Lo pediste tú: lo tiene que aprobar otra persona.');
    await expect(mine.getByRole('button')).toHaveCount(0);
    assigned = order;
  });

  test('por aprobar: otra persona rechaza con motivo y luego aprueba; liberar el camión', async ({
    page,
    browser,
  }) => {
    const call = callOf(page);
    const { roles } = await call<{ roles: { id: string; permissions: string[] }[] }>('GET', 'roles');
    const { link } = await call<{ link: string }>('POST', 'invitations', {
      email: `supervision@${SLUG}.pe`,
      roleIds: [roles.find((r) => r.permissions.includes('cargo.assignment.approve'))?.id],
    });
    const ctx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport: { width: 1440, height: 900 },
    });
    const boss = await ctx.newPage();
    await boss.goto(hostUrl(E2E.hubHost, `/invitacion#${link.split('#')[1]}`));
    await boss.getByLabel('Tu nombre completo').fill('Supervisión E2E');
    await boss.getByLabel('Crea una contraseña').fill('rio-ucayali-tarde-2026');
    await boss.getByLabel('Repite la contraseña').fill('rio-ucayali-tarde-2026');
    await boss.getByRole('button', { name: 'Crear mi cuenta y aceptar' }).click();
    await expect(boss.getByRole('heading', { name: 'Ya formas parte de Solo Carga' })).toBeVisible();
    await followHttpRedirects(boss);
    await boss.goto(hostUrl(HOST, '/panel'));
    await boss.getByRole('link', { name: 'Iniciar sesión' }).click();
    await expect(boss).toHaveURL(/\/panel\//);

    await boss.goto(hostUrl(HOST, '/panel/por-aprobar'));
    const row = boss.getByRole('listitem', { name: /^Excavadora sobre orugas/ });
    await expect(row).toContainText(`${assigned.label} · Luis Ríos · pidió Gerencia E2E`);
    await expect(row).toContainText('Con operador');
    await expect(row).toContainText(/quedan 28\s000 de 50\s000\skg/);
    await expectAccessible(boss, 'por aprobar');
    if (CAPTURAS) await capture(boss, 'por-aprobar');
    await row.getByRole('button', { name: 'Rechazar Excavadora sobre orugas' }).click();
    await expect(row.getByLabel('Motivo')).toBeFocused();
    await boss.keyboard.press('Escape');
    await expect(row.getByRole('button', { name: 'Rechazar Excavadora sobre orugas' })).toBeFocused();
    await boss.keyboard.press('Enter');
    await row.getByLabel('Motivo').fill('La rampa está en reparación');
    await expectAccessible(boss, 'por aprobar, rechazar');
    if (CAPTURAS) await capture(boss, 'por-aprobar-rechazar');
    await row.getByRole('button', { name: 'Rechazar', exact: true }).click();
    await expect(boss.getByText('Excavadora sobre orugas: rechazado. Su lugar quedó libre.')).toBeVisible();
    await expect(boss.getByText(/^No hay nada por aprobar\./)).toBeVisible();
    await expectAccessible(boss, 'por aprobar, vacío');

    // El pedido dice por qué, y se le puede dar viaje otra vez.
    await page.goto(hostUrl(HOST, `/panel/pedidos?pedido=${assigned.id}`));
    await expect(sheet(page).getByText(/rechazado \(La rampa está en reparación\)/)).toBeVisible();
    await expect(sheet(page).getByRole('link', { name: 'Asignar a un viaje' })).toBeVisible();
    const again = { tripId: seed.later.id, items: [{ itemSeq: 2, zoneCode: 'MAQUINARIA', slotCodes: [] }] };
    await call('POST', `cargo-orders/${assigned.id}/assignments`, again);
    await boss.reload();
    await row.getByRole('button', { name: 'Aprobar Excavadora sobre orugas' }).click();
    await expect(boss.getByText(/^Excavadora sobre orugas: aprobado\. Va en el viaje del /)).toBeVisible();
    await ctx.close();

    await page.reload();
    const box = sheet(page);
    await expect(box.getByText('Programado', { exact: true }).first()).toBeVisible();
    await box.getByRole('button', { name: 'Liberar Camión ASG-001' }).click();
    await expect(box.getByText(/Deja Cubierta de vehículos, V2, para otro pedido/)).toBeVisible();
    await box.getByLabel('Motivo').fill('El remitente pidió viajar el sábado');
    await expectAccessible(page, 'liberar');
    if (CAPTURAS) await capture(page, 'liberar');
    await box.getByRole('button', { name: 'Liberar V2' }).click();
    await expect(box.getByText(/^Camión ASG-001 quedó sin viaje\./)).toBeVisible();
    await expect(box.getByRole('link', { name: 'Asignar a un viaje' })).toBeVisible();
    await expectAccessible(page, 'pedido con un renglón sin viaje');
    if (CAPTURAS) await capture(page, 'ficha-viaje');
    // Queda otra por aprobar para las pantallas en oscuro y en el celular.
    const next = await contractOrder(call, seed, [CARGO.excavator()]);
    await call('POST', `cargo-orders/${next.id}/assignments`, {
      ...again,
      items: [{ itemSeq: 1, zoneCode: 'MAQUINARIA', slotCodes: [] }],
    });
  });

  for (const [name, use] of [
    ['oscuro', { colorScheme: 'dark' as const, viewport: { width: 1440, height: 900 } }],
    ['390 px', { colorScheme: 'light' as const, viewport: { width: 390, height: 844 } }],
  ] as const) {
    test.describe(name, () => {
      test.use(use);
      test(`las pantallas de carga en ${name}`, async ({ page }) => {
        const check = async (label: string) => {
          await expectAccessible(page, `${label}, ${name}`);
          await expectNoHorizontalScroll(page, `${label}, ${name}`);
          if (CAPTURAS) await capture(page, `${label}-${name.slice(0, 3)}`.replace(/\s/g, '-'));
        };
        await page.goto(hostUrl(HOST, '/panel/nuevo-pedido'));
        await expect(page.getByRole('heading', { level: 2, name: 'Trayecto y personas' })).toBeVisible();
        await check('nuevo pedido');
        await page.goto(hostUrl(HOST, '/panel/nuevo-pedido/venta-rapida'));
        await truck(page.getByRole('region', { name: '1. Vehículo' }), 'QWE-456');
        await page.getByLabel('Viaje', { exact: true }).selectOption({ index: 1 });
        await expect(page.getByRole('button', { name: 'Espacio V2 Ocupado' })).toBeVisible();
        await page.getByRole('button', { name: 'Espacio V3 Libre' }).click();
        await check('venta rapida');
        await page.goto(hostUrl(HOST, '/panel/pedidos'));
        await page.getByRole('button', { name: /^YC-/ }).first().click();
        await expect(sheet(page).getByRole('list', { name: 'Seguimiento' })).toBeVisible();
        await check('pedidos');
        const href = await sheet(page)
          .getByRole('link', { name: /versión 1/ })
          .getAttribute('href');
        await page.goto(hostUrl(HOST, href ?? ''));
        await expect(page.getByRole('article').first()).toBeVisible();
        await check('cotizacion');
        await page.goto(hostUrl(HOST, `/panel/pedidos/asignar?pedido=${assigned.id}`));
        await page.getByRole('button', { name: new RegExp(`^Elegir el viaje .*${seed.later.code}`) }).click();
        await page.getByRole('button', { name: 'Espacio V1 Libre' }).click();
        await check('asignar');
        await page.goto(hostUrl(HOST, '/panel/por-aprobar'));
        await expect(page.getByText(/^Lo pediste tú/)).toBeVisible();
        await check('por aprobar');
        await page.goto(hostUrl(HOST, '/panel/ajustes-carga'));
        await expect(page.getByLabel(/^Días que vale/)).toHaveValue('7');
        await check('ajustes');
      });
    });
  }
});

/** Otro mostrador vende un camión en ese espacio. */
async function sellByApi(page: Page, slotCode: string) {
  const who = { docType: 'DNI', docNumber: '41234567', givenNames: 'Luis', lastNames: 'Ríos' };
  const order = await tenantCall<{ id: string }>(
    page,
    'POST',
    'cargo-orders',
    {
      channelId: seed.channel,
      originBranchId: seed.origin,
      destinationBranchId: seed.destination,
      sender: { ...who, phone: '987654321' },
      recipient: { ...who, phone: '987654321' },
      description: 'Camión de otro cliente',
      specialConditions: null,
      declaredValue: null,
      items: [
        {
          kind: 'TRUCK',
          description: 'Camión',
          quantity: 1,
          unitWeightKg: '18000',
          dimensions: { lengthCm: 950, widthCm: 250, heightCm: 340 },
          goodsCategoryId: null,
          priceClassCode: 'CAMION',
          vehicle: {
            plate: 'OTR-001',
            brand: 'Volvo',
            model: 'FH',
            color: 'Rojo',
            vin: null,
            ownershipCard: null,
          },
        },
      ],
    },
    randomUUID(),
  );
  await tenantCall(
    page,
    'POST',
    `cargo-orders/${order.id}/quick-sale`,
    {
      channelId: seed.channel,
      routeId: seed.route,
      expectedTotal: '1500.00',
      acceptedBy: who,
      payments: [{ method: 'CASH', walletBrand: null, amount: '1500.00', reference: null, provider: null }],
      tripId: seed.trip,
      items: [{ itemSeq: 1, zoneCode: 'VEHICULOS', slotCodes: [slotCode] }],
    },
    randomUUID(),
  );
}
