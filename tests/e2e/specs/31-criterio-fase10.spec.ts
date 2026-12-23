import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { CARGO, contractOrder, type Call } from '../support/cargo';
import { limaDay } from '../support/db';
import { E2E, hostUrl } from '../support/env';
import { renewSession } from '../support/session';
import { followHttpRedirects } from '../support/tenant-login';

/**
 * Fase 10.6 · Criterio de aceptación con las pantallas: una empresa SOLO de carga y vehículos (la de 26 a 30) cotiza,
 * contrata, asigna, carga, lleva y entrega un camión de 18 t y una excavadora, que aprueba otra persona; y el panel dice lo
 * que no cabe. Por la API solo se prepara el viaje y la carga de otros clientes que ya ocupa la cubierta.
 */
test.describe.configure({ mode: 'serial' });
test.use({ storageState: '.auth/carga.json', viewport: { width: 1440, height: 900 } });

const HOST = `solo-carga.${E2E.baseDomain}`;
const url = (path: string) => hostUrl(HOST, path);
renewSession(url(''), '.auth/carga.json');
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
const PHONE = { width: 390, height: 844 };
const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones del panel' });
const row = (page: Page, name: RegExp) => page.getByRole('listitem').filter({ hasText: name });
const trip = { id: '', code: '' };
/** El primer camión de otro cliente: 30 t en V1, que se libera después. */
const rival = { order: '', assignment: '' };
let label = '';

test('preparación: un viaje de hoy, con 48 de sus 60 t ya ocupadas por otros clientes', async ({ page }) => {
  const call = callOf(page);
  const desk = await call<{ origins: Id[]; destinations: Id[] }>('GET', 'cargo-desk');
  const { channels } = await call<{ channels: (Id & { branchId: string | null })[] }>(
    'GET',
    'sales-channels',
  );
  const { layouts } = await call<{ layouts: (Id & { name: string })[] }>('GET', 'layouts');
  const { vehicles } = await call<{ vehicles: { vehicleTypeId: string }[] }>('GET', 'vehicles');
  const { routes } = await call<{ routes: Id[] }>('GET', 'routes');
  const boat = await call<Id>('POST', 'vehicles', {
    code: 'MN-10',
    name: 'Motonave Huallaga',
    vehicleTypeId: vehicles[0]?.vehicleTypeId,
    registration: 'MN-10',
    status: 'ACTIVE',
    ownership: 'OWN',
    nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
    features: [],
  });
  await call('POST', `vehicles/${boat.id}/layout-assignments`, {
    layoutId: layouts.find((l) => l.name === 'Motonave de carga')?.id,
    version: 1,
    validFrom: limaDay(),
    validTo: null,
  });
  Object.assign(
    trip,
    await call<{ id: string; code: string }>('POST', 'trips', {
      routeId: routes[0]?.id,
      // Dentro de dos horas, en hora de Lima.
      departureLocal: new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 16),
      vehicleId: boat.id,
      layout: null,
      minPassengers: null,
      confirmationDeadlineLocal: null,
    }),
  );
  await call('POST', `trips/${trip.id}/open`);
  const at = {
    channel: channels.find((c) => c.branchId === desk.origins[0]?.id)?.id ?? '',
    origin: desk.origins[0]?.id ?? '',
    destination: desk.destinations[0]?.id ?? '',
  };
  for (const [plate, kg, slot] of [
    ['OTR-101', '30000', 'V1'],
    ['OTR-102', '18000', 'V2'],
  ] as const) {
    const item = { ...CARGO.truck(plate), unitWeightKg: kg };
    const order = await contractOrder(call, at, [item]);
    const { assignments } = await call<{ assignments: Id[] }>(
      'POST',
      `cargo-orders/${order.id}/assignments`,
      { tripId: trip.id, items: [{ itemSeq: 1, zoneCode: 'VEHICULOS', slotCodes: [slot] }] },
    );
    if (slot === 'V1') Object.assign(rival, { order: order.id, assignment: assignments[0]?.id });
  }
});

test('el panel es solo de carga; pedir, cotizar y contratar un camión de 18 t y una excavadora', async ({
  page,
}) => {
  await page.goto(url('/panel/nuevo-pedido'));
  for (const name of ['Nuevo pedido', 'Pedidos', 'Por aprobar', 'Entregar carga', 'Salidas', 'Tarifario'])
    await expect(nav(page).getByRole('link', { name, exact: true })).toBeVisible();
  for (const name of ['Vender', 'Reservas', 'Embarque', 'Recibir', 'Encomiendas', 'Traslados'])
    await expect(nav(page).getByRole('link', { name, exact: true })).toHaveCount(0);

  const person = async (box: Locator, doc: string, names: string, last: string) => {
    await box.getByLabel('Número').fill(doc);
    await box.getByLabel('Nombres').fill(names);
    await box.getByLabel('Apellidos').fill(last);
    await box.getByLabel('Teléfono').fill('987654321');
  };
  await person(page.getByRole('group', { name: 'Remitente' }), '45678912', 'Rosa', 'Pinedo');
  await person(page.getByRole('group', { name: /^Consignatario/ }), '46464646', 'Elsa', 'Tello');
  await page.getByRole('button', { name: 'Seguir con la carga' }).click();
  const measures = async (box: Locator, values: string[]) => {
    for (const [i, name] of ['Peso por unidad (kg)', 'Largo (m)', 'Ancho (m)', 'Alto (m)'].entries())
      await box.getByLabel(name).fill(values[i] ?? '');
  };
  const digger = page.getByRole('group', { name: /^Renglón 1/ });
  await digger.getByLabel('Tipo').selectOption('Maquinaria pesada');
  await digger.getByLabel('Descripción').fill('Excavadora sobre orugas');
  await measures(digger, ['22000', '9.80', '3.00', '3.20']);
  await page.getByRole('button', { name: 'Agregar vehículo' }).click();
  const truck = page.getByRole('group', { name: /^Renglón 2/ });
  await truck.getByLabel('Tipo').selectOption('Camión');
  for (const [name, value] of [
    ['Placa', 'cri-010'],
    ['Marca', 'Volvo'],
    ['Modelo', 'FMX'],
    ['Color', 'Blanco'],
  ] as const)
    await truck.getByLabel(name).fill(value);
  await measures(truck, ['18000', '9.50', '2.50', '3.40']);
  await page.getByRole('button', { name: 'Revisar el pedido' }).click();
  await page.getByLabel('Descripción del pedido').fill('Equipos para la obra');
  await page.getByRole('button', { name: 'Registrar pedido' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Pedido registrado' })).toBeFocused();
  label = (await page.locator('main').textContent())?.match(/YC-[A-Z0-9]{5}-[A-Z0-9]{5}/)?.[0] ?? '';
  expect(label).not.toBe('');

  await page.goto(url('/panel/pedidos'));
  await page.getByRole('button', { name: label }).click();
  const box = page.getByRole('region', { name: `Pedido ${label}` });
  await box.getByLabel('Tarifario de la carga').selectOption('Carga fluvial');
  // 1500 del camión + 9.80 m × 120 de la excavadora.
  await box.getByRole('button', { name: 'Emitir cotización por S/ 2 676.00' }).click();
  await expect(box.getByText('Cotización 1 emitida.')).toBeVisible();
  await box.getByLabel('Número').fill('45678912');
  await box.getByRole('button', { name: 'Aceptó S/ 2 676.00' }).click();
  await expect(box.getByText('Aceptación anotada. Ya se puede contratar.')).toBeVisible();
  await box.getByRole('button', { name: 'Contratar y cobrar S/ 2 676.00' }).click();
  await expect(box.getByText('Contratado. Todavía no tiene viaje.')).toBeVisible();
});

test('lo que no cabe se dice y no se asigna: el peso del tramo, el espacio ocupado, el corto y el ancho', async ({
  page,
}) => {
  await page.goto(url('/panel/pedidos'));
  await page.getByRole('button', { name: label }).click();
  await page.getByRole('link', { name: 'Asignar a un viaje' }).click();
  const choice = page
    .getByRole('list', { name: 'Viajes' })
    .getByRole('listitem')
    .filter({ hasText: trip.code });
  await expect(choice).toContainText(/12\s000\skg libres/);
  await choice.getByRole('button', { name: /^Elegir/ }).click();
  const digger = page.getByRole('group', { name: '1 · Excavadora sobre orugas' });
  const truck = page.getByRole('group', { name: '2 · Camión CRI-010' });
  const slot = (code: string) => truck.getByRole('button', { name: new RegExp(`^Espacio ${code}`) });
  await truck.getByLabel('Zona').selectOption('Cubierta de vehículos');
  await expect(truck.getByRole('status')).toContainText(/En esta zona solo quedan 12\s?000\skg/);
  await expect(slot('V1')).toHaveAccessibleName('Espacio V1 Ocupado');
  await expect(slot('V4')).toHaveAccessibleName('Espacio V4 No cabe');
  await digger.getByLabel('Zona').selectOption('Cubierta de vehículos');
  await expect(digger.getByRole('status')).toContainText('mide 3.00 m de ancho y el máximo es 2.80 m');
  await digger.getByLabel('Zona').selectOption('Maquinaria');
  await expectAccessible(page, 'criterio: no cabe');
  await page.getByRole('button', { name: /^Asignar los 2 renglones/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: /^Renglón 2: .*solo quedan/ })).toBeVisible();

  // Otro cliente deja su lugar: ahora hay 42 t libres.
  await callOf(page)('POST', `cargo-orders/${rival.order}/assignments/${rival.assignment}/release`, {
    reason: 'El cliente viaja la otra semana',
  });
  await page.reload();
  await choice.getByRole('button', { name: /^Elegir/ }).click();
  await expect(digger.getByLabel('Zona')).toHaveValue('MAQUINARIA');
  await slot('V3').click();
  await page.getByRole('button', { name: 'Asignar los 2 renglones' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Viaje asignado' })).toBeFocused();
  const list = page.getByRole('list', { name: 'Viaje de cada renglón' }).getByRole('listitem');
  await expect(list.filter({ hasText: 'CRI-010' })).toContainText(/V3.*Confirmado/);
  await expect(list.filter({ hasText: 'Excavadora' })).toContainText('Espera aprobación');
});

/** La supervisora que se unió en 26-carga, en su propia sesión. */
async function supervisor(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1440, height: 900 },
  });
  const page = await ctx.newPage();
  await followHttpRedirects(page);
  await page.goto(url('/panel'));
  await page.getByRole('link', { name: 'Iniciar sesión' }).click();
  await page.getByLabel('Correo electrónico').fill('supervision@solo-carga.pe');
  await page.getByLabel('Contraseña', { exact: true }).fill('rio-ucayali-tarde-2026');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/panel\//);
  return page;
}

test('la excavadora la aprueba otra persona; después se carga, en el celular', async ({ page, browser }) => {
  await page.goto(url('/panel/por-aprobar'));
  const mine = row(page, new RegExp(label));
  await expect(mine).toContainText('Lo pediste tú: lo tiene que aprobar otra persona.');
  await expect(mine.getByRole('button')).toHaveCount(0);

  const boss = await supervisor(browser);
  await boss.goto(url('/panel/por-aprobar'));
  await row(boss, new RegExp(label)).getByRole('button', { name: 'Aprobar Excavadora sobre orugas' }).click();
  await expect(boss.getByText(/^Excavadora sobre orugas: aprobado\./)).toBeVisible();
  await boss.context().close();

  await page.setViewportSize(PHONE);
  await page.goto(url(`/panel/salidas/cargar?viaje=${trip.id}`));
  await expect(page.getByText('0 de 3 renglones cargados')).toBeVisible();
  for (const [name, button] of [
    [/CRI-010/, 'Cargado en V3'],
    [/Excavadora/, /^Cargado/],
  ] as const) {
    await row(page, name).getByRole('button').click();
    await page.getByRole('button', { name: button }).click();
    await page.getByRole('button', { name: 'Seguir con la lista' }).click();
    await expect(row(page, name)).toContainText('Cargado');
  }
  await expect(page.getByText('2 de 3 renglones cargados')).toBeVisible();
  await expectNoHorizontalScroll(page, 'criterio: muelle');
});

test('sale, llega, se descarga y se entrega con la placa y el documento; el seguimiento lo dice', async ({
  page,
}) => {
  await page.goto(url(`/panel/salidas?viaje=${trip.id}`));
  const card = page.getByRole('region', { name: /PCL-IQT · MN-10/ });
  await card.getByRole('button', { name: 'Registrar la salida de Pucallpa' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Registrar la salida de Pucallpa' });
  await expect(ask).toContainText(/Salen 2 renglones cargados: 40\s000\skg\./);
  await ask.getByRole('button', { name: 'Salir sin 1 renglón' }).click();
  await expect(card).toContainText('Salida de Pucallpa registrada.');
  await card.getByRole('button', { name: 'Registrar la llegada a Iquitos' }).click();
  await expect(card.getByRole('link', { name: 'Descargar con el celular' })).toBeVisible();

  await page.setViewportSize(PHONE);
  await page.goto(url(`/panel/salidas/cargar?viaje=${trip.id}&hacer=descargar`));
  for (const name of [/CRI-010/, /Excavadora/]) {
    await row(page, name).getByRole('button').click();
    await page.getByRole('button', { name: 'Descargado' }).click();
    await page.getByRole('button', { name: 'Seguir con la lista' }).click();
  }
  await expect(page.getByText('2 de 2 renglones descargados')).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(url('/panel/entregar-carga'));
  await page.getByLabel('Código').fill(label);
  await page.keyboard.press('Enter');
  const box = page.getByRole('region', { name: label });
  const deliver = async (plate: string) => {
    await box.getByLabel('Número').fill('46464646');
    await box.getByLabel('Nombres').fill('Elsa');
    await box.getByLabel('Apellidos').fill('Tello');
    await box.getByLabel(/^Placa del camión/).fill(plate);
    await box.getByRole('button', { name: /^Entregar los 2 renglones/ }).click();
  };
  await deliver('CRI-011');
  await expect(box.getByRole('alert')).toContainText('La placa CRI-011 no es la del pedido. No se entregó.');
  await deliver('CRI-010');
  await expect(box.getByText(/^Entregado a Elsa Tello, /)).toBeVisible();
  await expectAccessible(page, 'criterio: entregado');

  const ctx = await page
    .context()
    .browser()!
    .newContext({ viewport: PHONE, storageState: { cookies: [], origins: [] } });
  const pub = await ctx.newPage();
  await pub.goto(url('/seguimiento'));
  await pub.getByLabel('Código de la encomienda o de la carga').fill(label);
  await pub.keyboard.press('Enter');
  await expect(pub.getByRole('heading', { level: 1, name: 'Entregada' })).toBeFocused();
  await expect(pub.locator('body')).not.toContainText(/Elsa|Tello|Rosa|Pinedo|46464646|CRI-01|Volvo|S\//);
  await expectAccessible(pub, 'criterio: seguimiento');
  await ctx.close();
});
