import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { CAPTURAS, capture } from '../support/capture';
import { E2E, hostUrl } from '../support/env';
import { renewSession } from '../support/session';

/**
 * Fase 9.6c · Traslados en el escritorio y recibir en el celular (maqueta 9.6), con la empresa solo de encomiendas de
 * 20-tarifario-almacenes y lo recibido en 21-recibir-encomiendas:
 *  - nuevo sin viaje, cargar (etiqueta, envío y bultos del almacén), quitar, cerrar y abrir la carga, despachar, anular;
 *  - el celular a pantalla completa: recibido, dañado con su foto, de más, ya recibido, cerrar con un faltante;
 *  - lo recibido en el escritorio: fotos del daño y confirmar perdido; filtros de la lista;
 *  - en un viaje (la empresa no tiene viajes: se simulan por red): elegir viaje, tramo y bodega; barras; medir;
 *  - axe (WCAG 2.1 AA), teclado, modo oscuro y 390 px sin desplazamiento horizontal; sin permisos.
 */
test.describe.configure({ mode: 'serial' });
test.use({ storageState: '.auth/encomiendas.json', viewport: { width: 1440, height: 900 } });

const HOST = `solo-encomiendas.${E2E.baseDomain}`;
const url = (path: string) => hostUrl(HOST, path);
renewSession(hostUrl(HOST, ''), '.auth/encomiendas.json');
const dialog = (page: Page) => page.locator('dialog[open]');
const detail = (page: Page) => page.getByRole('region', { name: /^TR-/ });
/** PNG de 8×8: una foto del daño que el celular reduce y sube. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOoiLLBihiGlgQAb05Dgf42J7gAAAAASUVORK5CYII=',
  'base64',
);

async function api<T>(page: Page, method: 'POST' | 'GET', path: string, body?: unknown, key?: string) {
  const csrf = (await page.context().cookies(hostUrl(HOST))).find(
    (c) => c.name === '__Host-yebo_csrf',
  )?.value;
  const res = await page.request.fetch(url(path), {
    method,
    data: body,
    headers: { 'X-CSRF-Token': csrf ?? '', ...(key && { 'Idempotency-Key': key }) },
  });
  if (!res.ok()) throw new Error(`${path} → ${res.status()}: ${await res.text()}`);
  return (await res.json()) as T;
}

type Parcel = { id: string; label: string; packages: { id: string; label: string }[] };
/** Una encomienda de Malecón a Centro, por la API (el mostrador ya se probó en la 9.6b). */
async function parcel(page: Page, bultos: number): Promise<Parcel> {
  type Desk = {
    channels: { id: string; name: string }[];
    origins: { id: string; name: string }[];
    destinations: { id: string; name: string }[];
    rateTables: { id: string }[];
  };
  const desk = await api<Desk>(page, 'GET', '/api/v1/shipment-desk');
  const route = {
    channelId: desk.channels.find((c) => c.name === 'Mostrador Agencia Malecón')?.id,
    originBranchId: desk.origins.find((b) => b.name === 'Agencia Malecón')?.id,
    destinationBranchId: desk.destinations.find((b) => b.name === 'Agencia Centro')?.id,
    rateTableId: desk.rateTables[0]?.id,
  };
  const packages = Array.from({ length: bultos }, () => ({
    weightKg: '2',
    dimensions: { lengthCm: 30, widthCm: 30, heightCm: 30 },
    goodsCategoryId: null,
  }));
  const quote = await api<{ total: string }>(page, 'POST', '/api/v1/shipment-desk/quote', {
    ...route,
    packages,
  });
  const party = (docNumber: string, givenNames: string) => ({
    docType: 'DNI',
    docNumber,
    givenNames,
    lastNames: 'Pinedo',
    phone: '987654321',
  });
  const declaration = await api<{ declaration: { version: string } }>(page, 'GET', '/api/v1/shipment-desk');
  return api<Parcel>(
    page,
    'POST',
    '/api/v1/shipments',
    {
      ...route,
      packages: packages.map((p) => ({ ...p, description: null })),
      sender: party('40000002', 'Rosa'),
      recipient: party('41111112', 'Luis'),
      description: 'Ropa',
      observations: null,
      declaredValue: null,
      declarationVersion: declaration.declaration.version,
      expectedTotal: quote.total,
      paymentMode: 'ORIGIN',
      payments: [{ method: 'CASH', walletBrand: null, amount: quote.total, reference: null, provider: null }],
      pin: '4821',
    },
    randomUUID(),
  );
}
const warehouses = async (page: Page) => {
  const { warehouses: all } = await api<{ warehouses: { id: string; code: string }[] }>(
    page,
    'GET',
    '/api/v1/warehouses',
  );
  return (code: string) => all.find((w) => w.code === code)?.id as string;
};
/** Un borrador sin viaje, por la API. */
const draft = async (page: Page, carrier = 'Camión propio') => {
  const wh = await warehouses(page);
  return api<{ id: string; label: string }>(page, 'POST', '/api/v1/transfers', {
    originWarehouseId: wh('ALM-PCL'),
    destinationWarehouseId: wh('ALM-IQT'),
    trip: null,
    carrier,
    observations: null,
  });
};
const noCamera = (page: Page) =>
  page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  });

let inTransit = { id: '', label: '' };
let loaded: Parcel[] = [];

test('nuevo sin viaje: cargar, quitar, cerrar y abrir la carga, despachar; anular otro', async ({ page }) => {
  const [two, one] = [await parcel(page, 2), await parcel(page, 1)];
  loaded = [two, one];
  await page.goto(url('/panel/traslados'));
  const rail = page.getByRole('navigation', { name: 'Secciones del panel' });
  await expect(rail.getByRole('link', { name: 'Traslados' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 1, name: 'Traslados' })).toBeVisible();
  await page.getByRole('button', { name: 'Nuevo traslado' }).click();
  await expect(page.getByRole('heading', { name: 'Nuevo traslado' })).toBeFocused();
  await page.getByLabel('Sale de').selectOption({ label: 'Almacén Agencia Malecón · Pucallpa' });
  await page.getByLabel('Llega a').selectOption({ label: 'Almacén Agencia Centro · Iquitos' });
  await page.getByRole('radio', { name: /En otro vehículo/ }).check();
  await page.getByRole('button', { name: 'Crear y empezar a cargar' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Escribe en qué va');
  await expectAccessible(page, 'nuevo traslado con error');
  if (CAPTURAS) await capture(page, 'traslado-nuevo-vehiculo');
  await page.getByLabel('Vehículo', { exact: true }).fill('Camión de tercero, U1A-234');
  await page.getByRole('button', { name: 'Crear y empezar a cargar' }).click();
  const sheet = detail(page);
  await expect(sheet.getByRole('heading', { name: /^TR-/ })).toBeFocused();
  await expect(sheet).toContainText('Cargando');
  await expect(sheet).toContainText('Camión de tercero, U1A-234');
  await expect(page).toHaveURL(/traslado=/);
  const label = (await sheet.getByRole('heading', { name: /^TR-/ }).textContent()) ?? '';
  inTransit = { id: new URL(page.url()).searchParams.get('traslado') ?? '', label };

  // Sin bultos no se cierra la carga: el botón dice por qué (con aria-disabled sigue pudiendo pulsarse).
  await sheet.getByRole('button', { name: 'Cerrar la carga' }).click({ force: true });
  await expect(sheet.getByRole('note')).toContainText('Carga al menos un bulto para cerrar la carga.');
  const scan = sheet.getByLabel('Escanea o escribe la etiqueta');
  await scan.fill('XX-1');
  await scan.press('Enter');
  await expect(sheet.getByRole('alert')).toContainText('Ese código no es de una encomienda');
  // El código del envío carga todos sus bultos; el campo queda listo para el siguiente.
  await scan.fill(two.label);
  await scan.press('Enter');
  await expect(sheet.locator('caption')).toContainText('2 bultos · 4 kg');
  await expect(scan).toHaveValue('');
  await expect(scan).toBeFocused();
  // Los del almacén, sin escribir.
  await sheet.getByRole('button', { name: /^Ver bultos del almacén \(\d+\)$/ }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Bultos del almacén' })).toBeVisible();
  await expectAccessible(page, 'bultos del almacén');
  await dialog(page)
    .getByRole('button', { name: `Cargar ${one.packages[0]?.label}` })
    .click();
  await expect(sheet).toContainText(`${one.packages[0]?.label} cargado.`);
  await expect(dialog(page).getByRole('button', { name: `Cargar ${one.packages[0]?.label}` })).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Listo' }).click();
  await expect(sheet.locator('caption')).toContainText('3 bultos · 6 kg');
  await sheet.getByRole('button', { name: `Quitar ${two.packages[1]?.label}` }).click();
  await expect(sheet).toContainText(`${two.packages[1]?.label} quitado de la carga.`);
  await expect(sheet.locator('caption')).toContainText('2 bultos');
  await scan.fill(two.packages[1]?.label as string);
  await scan.press('Enter');
  await expect(sheet.locator('caption')).toContainText('3 bultos');
  await expectAccessible(page, 'traslado cargando');
  if (CAPTURAS) await capture(page, 'traslado-cargando');

  await sheet.getByRole('button', { name: 'Cerrar la carga' }).click();
  await expect(sheet).toContainText('Carga cerrada.');
  await expect(sheet.getByRole('status').filter({ hasText: 'Despáchalo cuando salga' })).toContainText(
    'Camión de tercero, U1A-234',
  );
  await expect(sheet.getByLabel('Escanea o escribe la etiqueta')).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Abrir la carga' }).click();
  await expect(sheet).toContainText('Carga abierta.');
  await sheet.getByRole('button', { name: 'Cerrar la carga' }).click();
  await sheet.getByRole('button', { name: 'Despachar' }).click();
  await expect(sheet).toContainText('Traslado despachado: va en camino.');
  await expect(sheet.getByRole('link', { name: 'Recibir con el celular' })).toBeVisible();
  await expect(sheet.getByRole('table')).toContainText('Por recibir');
  await expectAccessible(page, 'traslado en camino');

  // La lista: abiertos, por estado y por almacén.
  const list = page.getByRole('region', { name: 'Traslados' });
  const row = list.getByRole('row').filter({ hasText: label });
  await expect(row).toContainText('En camino');
  await expect(row).toContainText('Agencia Malecón → Agencia Centro');
  await list.getByLabel('Estado').selectOption({ label: 'Cerrados' });
  await expect(row).toHaveCount(0);
  await list.getByLabel('Estado').selectOption({ label: 'En camino' });
  await expect(row).toHaveCount(1);
  await list.getByLabel('Almacén').selectOption({ label: 'Almacén Agencia Centro' });
  await expect(row).toHaveCount(1);
  await expectAccessible(page, 'lista de traslados');

  // Anular: con el motivo; Esc vuelve sin anular.
  const other = await draft(page, 'Moto');
  await page.goto(url(`/panel/traslados?traslado=${other.id}`));
  await detail(page).getByRole('button', { name: 'Anular el traslado' }).click();
  await expect(page.getByRole('heading', { name: 'Anular el traslado' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Anular el traslado' })).toHaveCount(0);
  await detail(page).getByRole('button', { name: 'Anular el traslado' }).click();
  await page.getByRole('button', { name: 'Anular traslado' }).click();
  await expect
    .poll(() => page.getByLabel('Motivo').evaluate((e: HTMLInputElement) => e.validity.valueMissing))
    .toBe(true);
  await page.getByLabel('Motivo').fill('Se canceló el envío');
  await page.getByRole('button', { name: 'Anular traslado' }).click();
  await expect(detail(page)).toContainText('Traslado anulado.');
  await expect(detail(page)).toContainText('Se canceló el envío');
  await expect(detail(page).getByRole('button', { name: 'Anular el traslado' })).toHaveCount(0);
});

test('celular: recibido, dañado con foto, de más, ya recibido y cerrar con un faltante', async ({ page }) => {
  const [two, one] = loaded as [Parcel, Parcel];
  const extra = await parcel(page, 1);
  await noCamera(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url('/panel/traslados/escanear'));
  await expect(page.getByRole('navigation', { name: 'Secciones del panel' })).toHaveCount(0);
  await page.getByRole('link', { name: new RegExp(`^${inTransit.label}`) }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Recibir ${inTransit.label}` })).toBeVisible();
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('0 de 3 bultos');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('escribe la etiqueta');
  const check = async (what: string) => {
    await expectNoHorizontalScroll(page, `celular ${what}`);
    await expectAccessible(page, `celular ${what}`);
    if (CAPTURAS) await capture(page, `traslado-celular-${what}`);
  };
  await check('escanear');
  const type = async (code: string) => {
    if ((await page.getByLabel('O escribe la etiqueta').count()) === 0)
      await page.getByRole('button', { name: 'Escribir la etiqueta' }).click();
    await page.getByLabel('O escribe la etiqueta').fill(code);
    await page.getByRole('button', { name: 'Recibir', exact: true }).click();
  };
  const [a, b] = two.packages.map((p) => p.label) as [string, string];
  await type(a.toLowerCase());
  await expect(page.getByRole('heading', { name: a })).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: 'Recibido' }).first()).toBeVisible();
  await expect(page.getByRole('main')).toContainText('2.000 kg · va a Iquitos. Es 1 de 2 de su encomienda');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('1 de 3 bultos');
  await check('recibido');

  // Llegó dañado: se describe, con foto (se reduce en el equipo y se sube después de registrarlo).
  await page.getByRole('button', { name: 'Este bulto llegó dañado' }).click();
  await expect(page.getByRole('heading', { name: `${a} llegó dañado` })).toBeFocused();
  await page.getByRole('button', { name: 'Registrar como dañado' }).click();
  await expect
    .poll(() =>
      page.getByLabel('Describe el daño').evaluate((e: HTMLTextAreaElement) => e.validity.valueMissing),
    )
    .toBe(true);
  await page.getByLabel('Describe el daño').fill('Caja mojada y abierta por un lado');
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'dano.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByRole('list', { name: 'Fotos del daño' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Tomar foto (1 de 5)' })).toBeVisible();
  await check('danado');
  await page.getByRole('button', { name: 'Registrar como dañado' }).click();
  await expect(page.getByRole('heading', { name: a })).toBeFocused();
  await expect(page.getByRole('main')).toContainText('Registrado como dañado.');
  await expect(page.getByRole('button', { name: 'Este bulto llegó dañado' })).toHaveCount(0);

  // Uno que no viene: se pregunta antes de registrarlo de más.
  const stray = extra.packages[0]?.label as string;
  await type(stray);
  await expect(page.getByRole('heading', { name: stray })).toBeFocused();
  await expect(page.getByRole('main')).toContainText('No está en este traslado');
  await expect(page.getByRole('main')).toContainText('Su destino es Iquitos.');
  await check('no-va');
  await page.getByRole('button', { name: 'No registrar' }).click();
  await type(stray);
  await page.getByRole('button', { name: 'Registrar de más' }).click();
  await expect(page.getByRole('main')).toContainText('Registrado de más');
  // Escanear otra vez lo recibido no es un error.
  await type(a);
  await expect(page.getByRole('main')).toContainText('Ya estaba recibido');
  await type(two.label);
  await expect(page.getByRole('main')).toContainText('Recibido');
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('2 de 3 bultos');
  await type('YE-ZZZZZ');
  await expect(page.getByRole('alert').filter({ hasText: 'No se recibió' })).toContainText(
    'Ese código no es de una encomienda',
  );

  // Último vuelve al último recibido; Cerrar deja el que falta como faltante.
  await page.getByRole('navigation', { name: 'Traslado' }).getByRole('button', { name: 'Último' }).click();
  await expect(page.getByRole('heading', { name: b })).toBeFocused();
  await page.getByRole('navigation', { name: 'Traslado' }).getByRole('button', { name: 'Cerrar' }).click();
  await expect(page.getByRole('heading', { name: 'Cerrar la recepción' })).toBeFocused();
  await expect(page.getByRole('main')).toContainText(
    'Falta 1 bulto: quedará como faltante. Puede llegar después.',
  );
  await expect(page.getByRole('list', { name: 'Bultos que faltan' })).toContainText(
    one.packages[0]?.label as string,
  );
  await check('cerrar');
  await page.getByRole('button', { name: 'Cerrar con 1 faltante' }).click();
  await expect(page.getByRole('heading', { name: 'Recepción cerrada' })).toBeFocused();
  await page.getByRole('button', { name: 'Ver el traslado' }).click();

  // En el escritorio (aquí, angosto): lo que llegó, sus fotos y el faltante.
  const sheet = detail(page);
  await expect(sheet).toContainText('Recibido en parte');
  await expect(sheet.locator('caption')).toHaveText(
    '3 en la carga · 1 bien, 1 dañado, 1 faltante y 1 de más',
  );
  await expect(sheet.getByRole('row').filter({ hasText: stray })).toContainText('Su destino es Iquitos');
  await expect(sheet).toContainText('Confirmarlo perdido no se deshace.');
  await check('recibido-en-parte');
  await sheet.getByRole('button', { name: `Ver fotos de ${a} (1)` }).click();
  const photo = dialog(page).getByRole('img', { name: `Foto 1 de 1 del daño de ${a}` });
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await expectAccessible(page, 'fotos del daño');
  await dialog(page).getByRole('button', { name: 'Cerrar', exact: true }).click();
  await sheet.getByRole('button', { name: `Confirmar perdido ${one.packages[0]?.label}` }).click();
  await page.getByRole('button', { name: 'Confirmar perdido', exact: true }).click();
  await expect
    .poll(() => page.getByLabel('Motivo').evaluate((e: HTMLInputElement) => e.validity.valueMissing))
    .toBe(true);
  await page.getByLabel('Motivo').fill('No estaba en la bodega');
  await page.getByRole('button', { name: 'Confirmar perdido', exact: true }).click();
  await expect(sheet).toContainText('confirmado perdido.');
  await expect(sheet).toContainText('Cerrado con pérdida');
});

/** Un viaje que pasa por Pucallpa, Contamana e Iquitos con su bodega de popa (la empresa no tiene viajes). */
const TRIP = {
  id: '0190a000-0000-7000-8000-000000000001',
  code: 'PCL-IQT-261203-0700',
  routeName: 'Pucallpa - Iquitos',
  vehicle: { code: 'LANCHA-01', name: null },
  stops: [
    { seq: 0, name: 'Pucallpa', departedAt: null, plannedDepartureAt: '2026-12-03T12:00:00Z' },
    { seq: 1, name: 'Contamana', departedAt: null, plannedDepartureAt: '2026-12-03T22:00:00Z' },
    { seq: 2, name: 'Iquitos', departedAt: null, plannedDepartureAt: null },
  ],
  holds: [
    {
      zoneCode: 'POPA',
      name: 'Bodega de popa',
      pools: [
        { dimension: 'WEIGHT_KG', capacity: 5000, free: [1800, 2500] },
        { dimension: 'VOLUME_M3', capacity: 14, free: [4.8, 6] },
      ],
    },
    {
      zoneCode: 'CUBIERTA',
      name: 'Cubierta',
      pools: [{ dimension: 'WEIGHT_KG', capacity: 800, free: [600, 600] }],
    },
  ],
};

test('en un viaje (simulado): elegir viaje, tramo y bodega; barras de la bodega y medir', async ({
  page,
}) => {
  await page.route('**/api/v1/transfer-desk/trips*', (r) => r.fulfill({ json: { trips: [TRIP] } }));
  let sent: unknown = null;
  await page.route('**/api/v1/transfers', async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    sent = r.request().postDataJSON();
    await r.fulfill({
      status: 404,
      json: { error: { code: 'NOT_FOUND', message: 'Ese viaje no existe (simulado)' } },
    });
  });
  await page.goto(url('/panel/traslados'));
  await page.getByRole('button', { name: 'Nuevo traslado' }).click();
  await page.getByLabel('Sale de').selectOption({ label: 'Almacén Agencia Malecón · Pucallpa' });
  await page.getByLabel('Llega a').selectOption({ label: 'Almacén Agencia Centro · Iquitos' });
  await expect(page.getByRole('radio', { name: /En un viaje de la empresa/ })).toBeChecked();
  await expect(page.getByLabel('Viaje', { exact: true })).toContainText('07:00 · PCL-IQT · LANCHA-01');
  await expect(page.getByLabel('Carga en', { exact: true }).locator('option:checked')).toHaveText('Pucallpa');
  await expect(page.getByLabel('Descarga en', { exact: true }).locator('option:checked')).toHaveText(
    'Iquitos',
  );
  await expect(page.getByLabel('Bodega', { exact: true }).locator('option:checked')).toHaveText(
    'Bodega de popa · quedan 1800 kg',
  );
  await page.getByLabel('Descarga en', { exact: true }).selectOption({ label: 'Contamana' });
  await expect(page.getByLabel('Bodega', { exact: true }).locator('option:checked')).toHaveText(
    'Bodega de popa · quedan 1800 kg',
  );
  await page.getByLabel('Bodega', { exact: true }).selectOption({ label: 'Cubierta · quedan 600 kg' });
  await expectAccessible(page, 'nuevo traslado en un viaje');
  if (CAPTURAS) await capture(page, 'traslado-nuevo-viaje');
  await page.getByRole('button', { name: 'Crear y empezar a cargar' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  expect(sent).toMatchObject({
    trip: { tripId: TRIP.id, fromSeq: 0, toSeq: 1, zoneCode: 'CUBIERTA' },
    carrier: null,
  });

  // Un borrador real, visto como si fuera en el viaje: barras, medidas que faltan y medir.
  const p = await parcel(page, 2);
  const t = await draft(page);
  await api(page, 'POST', `/api/v1/transfers/${t.id}/packages`, { code: p.label });
  let measured = false;
  const asTrip = async (r: Route) => {
    const res = await r.fetch();
    const body = (await res.json()) as { items: { measured: boolean; label: string }[] };
    await r.fulfill({
      response: res,
      json: {
        ...body,
        weightKg: '48.500',
        volumeM3: measured ? '0.400000' : null,
        items: body.items.map((i, n) => ({ ...i, measured: measured || n > 0 })),
        trip: {
          id: TRIP.id,
          code: TRIP.code,
          fromSeq: 0,
          toSeq: 2,
          fromName: 'Pucallpa',
          toName: 'Iquitos',
          zoneCode: 'POPA',
          vehicleCode: 'LANCHA-01',
          departureAt: '2026-12-03T12:00:00Z',
        },
        carrier: null,
        hold: {
          name: 'Bodega de popa',
          pools: [
            { dimension: 'WEIGHT_KG', capacity: 5000, free: 1800, mine: 0 },
            { dimension: 'VOLUME_M3', capacity: 14, free: 4.8, mine: 0 },
          ],
        },
      },
    });
  };
  await page.route(`**/api/v1/transfers/${t.id}`, asTrip);
  await page.route('**/api/v1/shipment-packages/*/measure', async (r) => {
    expect(r.request().postDataJSON()).toEqual({ lengthCm: 30, widthCm: 30, heightCm: 30 });
    measured = true;
    await r.fulfill({ status: 204 });
  });
  await page.goto(url(`/panel/traslados?traslado=${t.id}`));
  const sheet = detail(page);
  await expect(sheet).toContainText('PCL-IQT-261203-0700 · LANCHA-01');
  await expect(sheet).toContainText('Pucallpa → Iquitos');
  await expect(sheet).toContainText('Bodega de popa');
  await expect(sheet).toContainText('quedan 1751.5 de 5000 kg');
  await expect(sheet.getByRole('status').filter({ hasText: 'La bodega cuenta m³' })).toHaveText(
    'La bodega cuenta m³: a 1 bulto le faltan las medidas. Mídelo para cerrar la carga.',
  );
  await expect(sheet.getByRole('button', { name: 'Cerrar la carga' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await sheet.getByRole('button', { name: 'Cerrar la carga' }).click({ force: true });
  // El aviso ya está a la vista: el botón lleva el foco a él, sin repetirlo.
  await expect(sheet.getByRole('status').filter({ hasText: 'La bodega cuenta m³' })).toBeFocused();
  await expect(sheet.getByText(/Mídelo para cerrar la carga/)).toHaveCount(1);
  await expectAccessible(page, 'traslado en un viaje');
  if (CAPTURAS) await capture(page, 'traslado-viaje-cargando');
  const first = p.packages[0]?.label as string;
  await sheet.getByRole('button', { name: `Medir ${first}` }).click();
  await expect(page.getByRole('heading', { name: `Medir ${first}` })).toBeFocused();
  for (const side of ['Largo (cm)', 'Ancho (cm)', 'Alto (cm)']) await page.getByLabel(side).fill('0');
  await page.getByRole('button', { name: 'Guardar medidas' }).click();
  await expect(page.getByRole('group', { name: `Medir ${first}` }).getByRole('alert')).toContainText(
    'Escribe el largo, el ancho y el alto',
  );
  for (const side of ['Largo (cm)', 'Ancho (cm)', 'Alto (cm)']) await page.getByLabel(side).fill('30');
  await page.getByRole('button', { name: 'Guardar medidas' }).click();
  await expect(sheet).toContainText(`Medidas de ${first} anotadas.`);
  await expect(sheet).toContainText('quedan 4.4 de 14 m³');
  await expect(sheet.getByRole('status').filter({ hasText: 'La bodega cuenta m³' })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Cerrar la carga' })).not.toHaveAttribute('aria-disabled');
  await page.unroute(`**/api/v1/transfers/${t.id}`);
  await api(page, 'POST', `/api/v1/transfers/${t.id}/cancel`, { reason: 'Fin de la prueba' });
});

for (const scheme of ['dark', 'light'] as const) {
  const name = scheme === 'dark' ? 'oscuro' : 'móvil';
  test(`${scheme === 'dark' ? 'modo oscuro' : 'móvil (390 px)'}: lista, traslado, nuevo y celular`, async ({
    page,
  }) => {
    await noCamera(page);
    if (scheme === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
    else await page.setViewportSize({ width: 390, height: 844 });
    const check = async (what: string) => {
      if (scheme === 'light') await expectNoHorizontalScroll(page, `${what} en ${name}`);
      await expectAccessible(page, `${what} en ${name}`);
      if (CAPTURAS) await capture(page, `traslado-${what}-${name}`);
    };
    const p = await parcel(page, 1);
    const t = await draft(page, 'Camión propio, placa U1A-234 con remolque largo');
    await api(page, 'POST', `/api/v1/transfers/${t.id}/packages`, { code: p.label });
    await page.goto(url(`/panel/traslados?traslado=${t.id}`));
    await expect(detail(page)).toContainText('Cargando');
    await check('cargando');
    await page.goto(url(`/panel/traslados?traslado=${inTransit.id}`));
    await expect(detail(page)).toContainText('Cerrado con pérdida');
    await check('recibido');
    await page.getByRole('button', { name: 'Nuevo traslado' }).click();
    await page.getByRole('radio', { name: /En otro vehículo/ }).check();
    await check('nuevo');
    await api(page, 'POST', `/api/v1/transfers/${t.id}/ready`);
    await api(page, 'POST', `/api/v1/transfers/${t.id}/dispatch`);
    await page.goto(url(`/panel/traslados/escanear?traslado=${t.id}`));
    await expect(page.getByRole('heading', { level: 1, name: `Recibir ${t.label}` })).toBeVisible();
    await check('celular');
    await page.getByLabel('O escribe la etiqueta').fill(p.packages[0]?.label as string);
    await page.getByRole('button', { name: 'Recibir', exact: true }).click();
    await expect(page.getByRole('main')).toContainText('Recibido');
    await check('celular-recibido');
    await page.getByRole('navigation', { name: 'Traslado' }).getByRole('button', { name: 'Cerrar' }).click();
    await expect(page.getByRole('main')).toContainText('Llegaron todos los bultos de la carga.');
    await page.getByRole('button', { name: 'Cerrar la recepción' }).click();
    await expect(page.getByRole('main')).toContainText('Llegaron todos los bultos.');
  });
}

test('sin permisos: la sección lo explica y no se ofrece lo que no se puede', async ({ page }) => {
  let permissions = ['shipments.read'];
  await page.route('**/api/v1/auth/session', async (r) => {
    const res = await r.fetch();
    const body = (await res.json()) as { permissions: string[] };
    await r.fulfill({ response: res, json: { ...body, permissions } });
  });
  const t = await draft(page);
  await page.goto(url(`/panel/traslados?traslado=${t.id}`));
  await expect(detail(page)).toContainText('Cargando');
  for (const name of ['Nuevo traslado', 'Cerrar la carga', 'Anular el traslado', 'Cargar'])
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Escanear con el celular' })).toHaveCount(0);
  await page.goto(url('/panel/traslados/escanear'));
  await expect(page.getByText(/^Tu acceso no incluye esta sección/)).toBeVisible();
  // Recibir pide ver los traslados: solo con recibir, tampoco.
  permissions = ['transfers.receive'];
  await page.goto(url('/panel/traslados/escanear'));
  await expect(page.getByText(/^Tu acceso no incluye esta sección/)).toBeVisible();
  await page.goto(url('/panel/traslados'));
  await expect(page.getByText(/^Tu acceso no incluye esta sección/)).toBeVisible();
  permissions = ['shipments.read', 'transfers.receive'];
  await page.goto(url('/panel/traslados/escanear'));
  await expect(page.getByRole('heading', { name: '¿Qué traslado llega?' })).toBeVisible();
  await page.goto(url(`/panel/traslados?traslado=${t.id}`));
  await expect(page.getByRole('link', { name: 'Escanear con el celular' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Anular el traslado' })).toHaveCount(0);
  await api(page, 'POST', `/api/v1/transfers/${t.id}/cancel`, { reason: 'Fin de la prueba' });
});
