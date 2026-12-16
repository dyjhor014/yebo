import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { CAPTURAS, capture } from '../support/capture';
import { CARGO, contractOrder, type Call } from '../support/cargo';
import { limaDay } from '../support/db';
import { E2E, hostUrl } from '../support/env';
import { renewSession } from '../support/session';

/**
 * Fase 10.5c · La carga del viaje (maqueta aprobada), con la empresa solo de carga de 26-carga y una motonave que sale hoy:
 *  - «Salidas» con los pedidos que suben, su peso, su lugar y su estado;
 *  - en el celular: fotos obligatorias del vehículo, cargar con nota, deshacer con motivo, lo que espera aprobación y bajar;
 *  - la salida dice qué sale y qué pierde su lugar; la llegada y la descarga;
 *  - el manifiesto por parada y por viaje, con sus versiones, y su impresión en una hoja A4 horizontal;
 *  - axe, teclado, modo oscuro y 390 px.
 */
test.describe.configure({ mode: 'serial' });
test.use({ storageState: '.auth/carga.json', viewport: { width: 1440, height: 900 } });

const HOST = `solo-carga.${E2E.baseDomain}`;
const url = (path: string) => hostUrl(HOST, path);
renewSession(hostUrl(HOST, ''), '.auth/carga.json');
const callOf =
  (page: Page): Call =>
  async <T>(method: 'POST' | 'PUT' | 'GET', path: string, body?: unknown, key?: string) => {
    const csrf = (await page.context().cookies(url('/'))).find((c) => c.name === '__Host-yebo_csrf')?.value;
    const res = await page.request.fetch(url(`/api/v1/${path}`), {
      method,
      data: body,
      headers: { 'X-CSRF-Token': csrf ?? '', ...(key && { 'Idempotency-Key': key }) },
    });
    if (!res.ok()) throw new Error(`${path} → ${res.status()}: ${await res.text()}`);
    return (await res.json()) as T;
  };
type Id = { id: string };
type Order = { id: string; label: string };
let trip: { id: string; code: string };
let one: Order;
let two: Order;
/** PNG de 8×8: la foto que el equipo reduce y sube. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOoiLLBihiGlgQAb05Dgf42J7gAAAAASUVORK5CYII=',
  'base64',
);
const PHONE = { width: 390, height: 844 };
const card = (page: Page) => page.getByRole('region', { name: /PCL-IQT · MN-02/ });
const dock = (side = '') => url(`/panel/salidas/cargar?viaje=${trip.id}${side}`);
const row = (page: Page, name: RegExp) => page.getByRole('listitem').filter({ hasText: name });

test('preparación: otra motonave, un viaje que sale hoy y dos pedidos asignados', async ({ page }) => {
  await page.goto(url('/panel/salidas'));
  const call = callOf(page);
  const desk = await call<{ origins: Id[]; destinations: Id[] }>('GET', 'cargo-desk');
  const { channels } = await call<{ channels: (Id & { branchId: string | null })[] }>(
    'GET',
    'sales-channels',
  );
  const { layouts } = await call<{ layouts: Id[] }>('GET', 'layouts');
  const { vehicles } = await call<{ vehicles: { vehicleTypeId: string }[] }>('GET', 'vehicles');
  const { routes } = await call<{ routes: Id[] }>('GET', 'routes');
  const boat = await call<Id>('POST', 'vehicles', {
    code: 'MN-02',
    name: 'Motonave Ucayali',
    vehicleTypeId: vehicles[0]?.vehicleTypeId,
    registration: 'MN-02',
    status: 'ACTIVE',
    ownership: 'OWN',
    nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
    features: [],
  });
  await call('POST', `vehicles/${boat.id}/layout-assignments`, {
    layoutId: layouts[0]?.id,
    version: 1,
    validFrom: limaDay(),
    validTo: null,
  });
  trip = await call('POST', 'trips', {
    routeId: routes[0]?.id,
    // Dentro de una hora, en hora de Lima.
    departureLocal: new Date(Date.now() - 4 * 3_600_000).toISOString().slice(0, 16),
    vehicleId: boat.id,
    layout: null,
    minPassengers: null,
    confirmationDeadlineLocal: null,
  });
  await call('POST', `trips/${trip.id}/open`);
  const settings = await call<object>('GET', 'cargo-settings');
  await call('PUT', 'cargo-settings', { ...settings, vehiclePhotosOnLoad: true });
  const at = {
    channel: channels.find((c) => c.branchId === desk.origins[0]?.id)?.id ?? '',
    origin: desk.origins[0]?.id ?? '',
    destination: desk.destinations[0]?.id ?? '',
  };
  one = await contractOrder(call, at, [CARGO.truck('MUE-001'), CARGO.excavator()]);
  two = await contractOrder(call, at, [CARGO.truck('MUE-002')]);
  const slot = (itemSeq: number, code: string) => ({ itemSeq, zoneCode: 'VEHICULOS', slotCodes: [code] });
  await call('POST', `cargo-orders/${one.id}/assignments`, {
    tripId: trip.id,
    items: [slot(1, 'V1'), { itemSeq: 2, zoneCode: 'MAQUINARIA', slotCodes: [] }],
  });
  await call('POST', `cargo-orders/${two.id}/assignments`, { tripId: trip.id, items: [slot(1, 'V2')] });
});

test('Salidas: en el carril de una empresa de carga, con los pedidos que suben', async ({ page }) => {
  await page.goto(url('/panel/salidas'));
  const nav = page.getByRole('navigation', { name: 'Secciones del panel' });
  await expect(nav.getByRole('link', { name: 'Salidas', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByText('La carga de cada viaje, sus horas y su manifiesto')).toBeVisible();
  await page.goto(url(`/panel/salidas?viaje=${trip.id}`));
  const table = card(page).getByRole('table', { name: 'Suben en Pucallpa' });
  await expect(table.getByRole('row')).toHaveCount(4);
  const truck = table.getByRole('row', { name: /Camión MUE-001/ });
  await expect(truck).toContainText(/Iquitos\s*18\s000\skg\s*V1\s*Por cargar/);
  await expect(truck.getByRole('link', { name: one.label })).toHaveAttribute('href', new RegExp(one.id));
  await expect(table.getByRole('row', { name: /Excavadora/ })).toContainText(
    /Maquinaria\s*Espera aprobación/,
  );
  await expect(card(page).getByRole('list', { name: 'Ocupación de las zonas de carga' })).toContainText(
    /Cubierta de vehículos · peso · Pucallpa → Iquitos\s*quedan 24\s000 de 60\s000\skg/,
  );
  await expect(card(page)).not.toContainText('encomiendas');
  await expectAccessible(page, 'salidas con carga');
  if (CAPTURAS) await capture(page, 'salidas');
});

test.describe('en el celular', () => {
  test.use({ viewport: PHONE });

  test('cargar con sus fotos, deshacer y lo que espera aprobación', async ({ page }) => {
    const check = async (label: string) => {
      await expectAccessible(page, `muelle: ${label}`);
      await expectNoHorizontalScroll(page, `muelle: ${label}`);
      if (CAPTURAS) await capture(page, `muelle-${label}`);
    };
    await page.goto(url(`/panel/salidas?viaje=${trip.id}`));
    await expectNoHorizontalScroll(page, 'salidas con carga');
    await page.getByRole('link', { name: 'Cargar con el celular' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('MN-02 ·');
    await expect(page.getByText('0 de 3 renglones cargados')).toBeVisible();
    await expect(page.getByText('Sube en Pucallpa').first()).toBeVisible();
    await check('lista');

    await row(page, /Excavadora/)
      .getByRole('button')
      .click();
    await expect(page.getByRole('heading', { name: 'Excavadora sobre orugas' })).toBeFocused();
    await expect(page.getByText(/espera que otra persona apruebe su lugar/)).toBeVisible();
    await check('espera');
    await page.getByRole('button', { name: 'Volver a la lista' }).click();
    await expect(row(page, /Excavadora/).getByRole('button')).toBeFocused();

    await row(page, /MUE-001/)
      .getByRole('button')
      .click();
    await expect(page.getByRole('heading', { name: 'Camión MUE-001 · V1' })).toBeFocused();
    await expect(page.getByText(/^Volvo FH rojo\. Compara la placa y toma las 4 fotos/)).toBeVisible();
    const photos = page.getByRole('list', { name: 'Fotos del vehículo' });
    for (const [n, side] of ['Adelante', 'Atrás', 'Lado izquierdo', 'Lado derecho'].entries()) {
      await expect(
        page.getByText(n === 3 ? 'Falta 1 foto para cargarlo.' : `Faltan ${4 - n} fotos para cargarlo.`),
      ).toBeVisible();
      if (n === 2) await check('fotos');
      const chooser = page.waitForEvent('filechooser');
      await photos.getByRole('button', { name: `${side} Tomar foto` }).click();
      await (await chooser).setFiles({ name: 'foto.png', mimeType: 'image/png', buffer: PNG });
      await expect(photos.getByText('Lista')).toHaveCount(n + 1);
    }
    await page.getByLabel('Cómo llega (opcional)').fill('Rayón en la puerta derecha');
    await check('listo');
    await page.getByRole('button', { name: 'Cargado en V1' }).click();
    await expect(page.getByRole('heading', { name: 'Camión MUE-001 en V1' })).toBeFocused();
    await expect(
      page.getByText('Con 4 fotos y una nota. Falta 1 renglón por cargar y 1 espera aprobación.'),
    ).toBeVisible();
    await expect(page.getByText('1 de 3 renglones cargados')).toBeVisible();
    await check('cargado');

    await page.getByRole('button', { name: 'Deshacer esta carga' }).click();
    await page.getByRole('button', { name: 'Deshacer la carga' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Escribe el motivo' })).toBeVisible();
    await page.getByLabel('Motivo (obligatorio)').fill('Se marcó el camión equivocado');
    await check('deshacer');
    await page.getByRole('button', { name: 'Deshacer la carga' }).click();
    await expect(page.getByText('0 de 3 renglones cargados')).toBeVisible();
    // Las fotos se conservan: se carga de nuevo sin repetirlas.
    await row(page, /MUE-001/)
      .getByRole('button')
      .click();
    await page.getByRole('button', { name: 'Cargado en V1' }).click();
    await page.getByRole('button', { name: 'Seguir con la lista' }).click();
    await expect(row(page, /MUE-001/)).toContainText('Cargado');

    await page.getByRole('button', { name: 'Descargar', exact: true }).click();
    await expect(page.getByText(/^Todavía no hay nada que bajar/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Descargar', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await check('nada que bajar');
  });
});

test('manifiesto: por parada y por viaje, con versiones, y en una hoja A4', async ({ page }) => {
  await page.goto(url(`/panel/salidas?viaje=${trip.id}`));
  const box = page.getByRole('region', { name: 'Manifiesto de carga y vehículos' });
  await expect(box.getByText('Aún no se emitió ninguno.')).toBeVisible();
  const form = box.getByRole('form', { name: 'Emitir el manifiesto de carga' });
  for (const version of [1, 2]) {
    await box.getByRole('button', { name: 'Emitir manifiesto' }).click();
    await expect(form.getByRole('heading')).toBeFocused();
    await expect(form.getByLabel('De qué parada')).toHaveValue('0');
    // La excavadora espera aprobación: no se lista.
    await expect(form).toContainText('Lista 2 renglones confirmados.');
    if (version === 1) {
      await expectAccessible(page, 'emitir el manifiesto');
      if (CAPTURAS) await capture(page, 'manifiesto-emitir');
      await page.keyboard.press('Escape');
      await expect(box.getByRole('button', { name: 'Emitir manifiesto' })).toBeFocused();
      await page.keyboard.press('Enter');
    }
    await form.getByRole('button', { name: `Emitir versión ${version}` }).click();
    await expect(box.getByText(`Pucallpa, versión ${version}: emitido.`)).toBeVisible();
  }
  await box.getByRole('button', { name: 'Emitir manifiesto' }).click();
  await form.getByLabel('De qué parada').selectOption('Todo el viaje');
  await form.getByRole('button', { name: 'Emitir versión 1' }).click();
  const list = box.getByRole('list', { name: 'Manifiestos de carga emitidos' }).getByRole('listitem');
  await expect(list).toHaveCount(3);
  await expect(list.filter({ hasText: 'Pucallpa, versión 1' })).toContainText('Reemplazada');
  await expect(list.filter({ hasText: 'Pucallpa, versión 2' })).toContainText(
    /Gerencia E2E · 2 renglones\s*Vigente/,
  );
  await expectAccessible(page, 'manifiestos emitidos');
  if (CAPTURAS) await capture(page, 'manifiesto-lista');

  await list.getByRole('link', { name: 'Ver e imprimir: Pucallpa, versión 2' }).click();
  const paper = page.getByRole('article', { name: 'Manifiesto de carga, versión 2' }).first();
  await expect(paper).toContainText('Solo Carga S.A.C.');
  await expect(paper).toContainText('RUC 20605997766');
  await expect(paper.getByRole('row', { name: /Camión MUE-001/ })).toContainText(
    /Volvo FH rojo.*18\s000.*9\.50 × 2\.50 × 3\.40.*DNI 41234567.*Iquitos.*V1/,
  );
  await expect(paper).toContainText(/2 renglones\s*2 unidades\s*2 vehículos\s*36\s000\skg/);
  await expectAccessible(page, 'manifiesto de carga');
  if (CAPTURAS) await capture(page, 'manifiesto');
  const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
  expect((pdf.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length).toBe(1);
  const size = pdf.match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)/);
  expect([size?.[1], size?.[2]].map((pt) => Math.round((Number(pt) * 25.4) / 72))).toEqual([297, 210]);
  await page.getByRole('link', { name: 'Volver a la carga' }).click();
  await expect(card(page)).toBeVisible();
});

test('la salida dice qué sale y qué pierde su lugar; la llegada y la descarga', async ({ page, browser }) => {
  await page.goto(url(`/panel/salidas?viaje=${trip.id}`));
  await card(page).getByRole('button', { name: 'Registrar la salida de Pucallpa' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Registrar la salida de Pucallpa' });
  await expect(ask.getByRole('heading')).toBeFocused();
  await expect(ask).toContainText(/Sale 1 renglón cargado: 18\s000\skg\./);
  await expect(ask).toContainText(`Sin cargar: Camión MUE-002 (${two.label}).`);
  await expect(ask).toContainText(`Sin aprobar: Excavadora sobre orugas (${one.label}).`);
  await expect(ask).toContainText('Pierden su lugar y sus pedidos vuelven a esperar viaje.');
  await expectAccessible(page, 'salida con carga sin subir');
  if (CAPTURAS) await capture(page, 'salir');
  await ask.getByRole('button', { name: 'Salir sin 2 renglones' }).click();
  await expect(card(page)).toContainText('Salida de Pucallpa registrada.');
  const table = card(page).getByRole('table', { name: 'Bajan en Iquitos' });
  await expect(table.getByRole('row', { name: /MUE-001/ })).toContainText('En viaje');
  await expect(card(page).getByRole('table')).toHaveCount(1);
  await expect(card(page).getByRole('link', { name: /con el celular/ })).toHaveCount(0);
  await expectAccessible(page, 'viaje en camino');
  if (CAPTURAS) await capture(page, 'en-viaje');
  await page.goto(url(`/panel/pedidos?pedido=${two.id}`));
  await expect(page.getByText(/sin cargarlo\)/)).toBeVisible();

  await page.goto(url(`/panel/salidas?viaje=${trip.id}`));
  await card(page).getByRole('button', { name: 'Registrar la llegada a Iquitos' }).click();
  await expect(table.getByRole('row', { name: /MUE-001/ })).toContainText('Por bajar');
  await expect(card(page).getByRole('link', { name: 'Descargar con el celular' })).toBeVisible();

  const ctx = await browser.newContext({ storageState: '.auth/carga.json', viewport: PHONE });
  const phone = await ctx.newPage();
  await phone.goto(dock('&hacer=descargar'));
  await expect(phone.getByText('0 de 1 renglón descargado')).toBeVisible();
  await row(phone, /MUE-001/)
    .getByRole('button')
    .click();
  await expect(phone.getByRole('heading', { name: 'Bajar: Camión MUE-001' })).toBeFocused();
  await expectAccessible(phone, 'muelle: bajar');
  if (CAPTURAS) await capture(phone, 'muelle-bajar');
  await phone.getByLabel('Cómo llegó (opcional)').fill('Sin novedad');
  await phone.getByRole('button', { name: 'Descargado' }).click();
  await expect(phone.getByText('Con una nota. No queda nada por bajar aquí.')).toBeVisible();
  await phone.getByRole('button', { name: 'Seguir con la lista' }).click();
  await expect(row(phone, /MUE-001/).getByRole('button')).toHaveCount(0);
  await phone.getByRole('button', { name: 'Cargar', exact: true }).click();
  await expect(phone.getByText('En este viaje ya no se carga.')).toBeVisible();
  await ctx.close();
});

test('en oscuro: Salidas, el muelle y el manifiesto', async ({ browser }) => {
  const ctx = await browser.newContext({
    storageState: '.auth/carga.json',
    viewport: PHONE,
    colorScheme: 'dark',
  });
  const page = await ctx.newPage();
  for (const [label, path] of [
    ['salidas', `/panel/salidas?viaje=${trip.id}`],
    ['muelle', `/panel/salidas/cargar?viaje=${trip.id}&hacer=descargar`],
  ] as const) {
    await page.goto(url(path));
    await expect(page.getByText('Descargado', { exact: true }).first()).toBeVisible();
    await expectAccessible(page, `${label}, oscuro`);
    await expectNoHorizontalScroll(page, `${label}, oscuro`);
    if (CAPTURAS) await capture(page, `${label}-osc`);
  }
  await page.goto(url(`/panel/salidas?viaje=${trip.id}`));
  await page.getByRole('link', { name: /^Ver e imprimir: Pucallpa, versión 1/ }).click();
  await expect(page.getByText('Esta versión quedó reemplazada por otra más nueva.')).toBeVisible();
  await expectAccessible(page, 'manifiesto, oscuro');
  await expectNoHorizontalScroll(page, 'manifiesto, oscuro');
  await ctx.close();
});
