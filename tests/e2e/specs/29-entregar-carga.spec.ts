import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { CAPTURAS, capture } from '../support/capture';
import { CARGO, contractOrder, type Call } from '../support/cargo';
import { limaDay } from '../support/db';
import { E2E, hostUrl } from '../support/env';
import { renewSession } from '../support/session';

/**
 * Fase 10.5d · Entregar carga y el seguimiento público (maqueta aprobada), con la empresa solo de carga de 26-carga:
 *  - el seguimiento en cada paso, de contratada a entregada, en computadora y en celular, sin datos personales;
 *  - lo descargado de la sucursal, el cobro en destino, el documento y la placa que no son, autorizar y entregar;
 *  - las fotos de la entrega y las de la carga, en la ficha del pedido;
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
let trip: Id;
/** `due` se cobra en destino; `paid` lleva un camión y un fardo. */
let due: Order;
let paid: Order;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOoiLLBihiGlgQAb05Dgf42J7gAAAAASUVORK5CYII=',
  'base64',
);
const PHONE = { width: 390, height: 844 };
const card = (page: Page, o: Order) => page.getByRole('region', { name: o.label });

test('preparación: un viaje de hoy con un pedido pagado y otro por cobrar en destino', async ({ page }) => {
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
    code: 'MN-03',
    name: 'Motonave Marañón',
    vehicleTypeId: vehicles[0]?.vehicleTypeId,
    registration: 'MN-03',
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
    // Sale en media hora (Lima es UTC−5), antes que el de 28-muelle: la ruta no admite dos viajes en el mismo minuto.
    departureLocal: new Date(Date.now() - 4.5 * 3_600_000).toISOString().slice(0, 16),
    vehicleId: boat.id,
    layout: null,
    minPassengers: null,
    confirmationDeadlineLocal: null,
  });
  await call('POST', `trips/${trip.id}/open`);
  const settings = await call<object>('GET', 'cargo-settings');
  await call('PUT', 'cargo-settings', {
    ...settings,
    vehiclePhotosOnLoad: false,
    allowPayAtDestination: true,
  });
  const at = {
    channel: channels.find((c) => c.branchId === desk.origins[0]?.id)?.id ?? '',
    origin: desk.origins[0]?.id ?? '',
    destination: desk.destinations[0]?.id ?? '',
  };
  paid = await contractOrder(call, at, [CARGO.truck('ENT-001'), CARGO.truck('ENT-002')]);
  due = await contractOrder(call, at, [CARGO.truck('ENT-003')], null, 'DESTINATION');
});

const track = async (page: Page, code: string) => {
  await page.goto(url('/seguimiento'));
  await page.getByLabel('Código de la encomienda o de la carga').fill(code);
  await page.keyboard.press('Enter');
};
const stages = (page: Page) => page.getByRole('list', { name: 'Etapas del envío' }).getByRole('listitem');
/** Sin sesión, en computadora y en celular: el título recibe el foco y no sale nada personal. */
async function see(page: Page, label: string, title: string, now: string | null, shot: string) {
  for (const [size, viewport] of [
    ['pc', { width: 1280, height: 900 }],
    ['cel', PHONE],
  ] as const) {
    const ctx = await page
      .context()
      .browser()!
      .newContext({ viewport, storageState: { cookies: [], origins: [] } });
    const pub = await ctx.newPage();
    await track(pub, label.toLowerCase());
    await expect(pub.getByRole('heading', { level: 1, name: title })).toBeFocused();
    await expect(pub.getByRole('region', { name: 'Resultado' })).toContainText(
      `Pucallpa → Iquitos · ${label}`,
    );
    if (now) {
      await expect(stages(pub)).toHaveCount(5);
      await expect(stages(pub).and(pub.locator('[aria-current=step]'))).toContainText(now);
    } else await expect(stages(pub)).toHaveCount(0);
    await expect(pub.getByRole('link', { name: 'Llamar al 065 234 567' })).toHaveCount(
      shot === 'llego' ? 1 : 0,
    );
    await expect(pub.locator('body')).not.toContainText(/Luis|Ríos|41234567|ENT-00|Volvo|S\//);
    expect(pub.url()).not.toContain('YC-');
    await expectAccessible(pub, `seguimiento ${shot} ${size}`);
    await expectNoHorizontalScroll(pub, `seguimiento ${shot} ${size}`);
    if (CAPTURAS) await capture(pub, `seguimiento-${shot}-${size}`);
    await ctx.close();
  }
}

test('seguimiento de la carga: contratada, con viaje, en viaje y lista para recoger', async ({ page }) => {
  test.setTimeout(180_000);
  const call = callOf(page);
  await see(page, paid.label, 'Contratada', 'Contratada', 'contratada');
  const slot = (itemSeq: number, code: string) => ({ itemSeq, zoneCode: 'VEHICULOS', slotCodes: [code] });
  type Full = { assignments: Id[] };
  const a = await call<Full>('POST', `cargo-orders/${paid.id}/assignments`, {
    tripId: trip.id,
    items: [slot(1, 'V1'), slot(2, 'V2')],
  });
  const b = await call<Full>('POST', `cargo-orders/${due.id}/assignments`, {
    tripId: trip.id,
    items: [slot(1, 'V3')],
  });
  await see(page, paid.label, 'Ya tiene viaje', 'Con viaje', 'con-viaje');
  const all = [
    ...a.assignments.map((x) => `cargo-orders/${paid.id}/assignments/${x.id}`),
    ...b.assignments.map((x) => `cargo-orders/${due.id}/assignments/${x.id}`),
  ];
  // Una foto al cargar, para verla después en la ficha.
  const csrf = (await page.context().cookies(url('/'))).find((c) => c.name === '__Host-yebo_csrf')?.value;
  const photo = await page.request.post(url(`/api/v1/${all[0] ?? ''}/photos`), {
    data: PNG,
    headers: { 'X-CSRF-Token': csrf ?? '', 'Content-Type': 'image/png' },
  });
  expect(photo.ok(), await photo.text()).toBe(true);
  for (const path of all) await call('POST', `${path}/load`, { notes: null });
  await see(page, paid.label, 'Ya está cargada', 'Con viaje', 'cargada');
  await call('POST', `trips/${trip.id}/stops/0/depart`);
  await see(page, paid.label, 'En viaje a Iquitos', 'En viaje', 'en-viaje');
  await call('POST', `trips/${trip.id}/stops/1/arrive`);
  for (const path of all) await call('POST', `${path}/unload`, { notes: null });
  await see(page, paid.label, 'Ya puedes recogerla', 'Llegó', 'llego');
});

test('cobrar en destino, la placa y el documento que no son, autorizar y entregar con foto', async ({
  page,
}) => {
  await page.goto(url('/panel/entregar-carga'));
  const nav = page.getByRole('navigation', { name: 'Secciones del panel' });
  await expect(nav.getByRole('link', { name: 'Entregar carga' })).toHaveAttribute('aria-current', 'page');
  const table = page.getByRole('table', { name: 'Descargados en Puerto Iquitos' });
  await expect(table.getByRole('row', { name: new RegExp(due.label) })).toContainText(
    /Cobrar S\/\s1\s500\.00.*1 vehículo.*Hoy/,
  );
  await expect(table.getByRole('row', { name: new RegExp(paid.label) })).toContainText(
    /Pagado.*2 vehículos.*Hoy/,
  );
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Escribe el código o el documento' })).toBeVisible();
  await page.getByLabel('Código').fill(due.label);
  await page.keyboard.press('Enter');
  const box = card(page, due);
  await expect(box.getByRole('heading', { name: due.label })).toBeFocused();
  // La placa del pedido no se muestra: se escribe la que se ve.
  await expect(box).toContainText(/De Luis Ríos, Pucallpa · Volvo FH rojo · 18\s000\skg/);
  await expect(box).not.toContainText('ENT-003');
  await expect(box).toContainText(/cobra S\/\s1\s500\.00 antes de entregar/);
  await expectAccessible(page, 'entregar carga: cobrar');
  if (CAPTURAS) await capture(page, 'entregar-cobrar');
  await box.getByRole('button', { name: /^Cobrar S\// }).click();
  await expect(box.getByText(/^Cobrado: S\/\s1\s500\.00\./)).toBeVisible();
  await expect(box.getByRole('heading', { name: due.label })).toBeFocused();

  await expect(page.getByRole('table', { name: 'Encontrados' })).toContainText('Pagado');

  const fill = async (doc: string, names: string, last: string, plate: string) => {
    await box.getByLabel('Número').fill(doc);
    await box.getByLabel('Nombres').fill(names);
    await box.getByLabel('Apellidos').fill(last);
    await box.getByLabel('Placa del camión').fill(plate);
  };
  const deliver = box.getByRole('button', { name: 'Entregar el camión' });
  await fill('41234567', 'Luis', 'Ríos', 'ENT-030');
  await deliver.click();
  await expect(box.getByRole('alert')).toContainText('La placa ENT-030 no es la del pedido. No se entregó.');
  await expectAccessible(page, 'entregar carga: placa distinta');
  if (CAPTURAS) await capture(page, 'entregar-placa');
  await fill('44556677', 'Pedro', 'Inga', 'ent-003');
  await deliver.click();
  await expect(box.getByRole('alert')).toContainText('Ese documento no es el del consignatario');
  if (CAPTURAS) await capture(page, 'entregar-documento');
  await box.getByRole('button', { name: 'Autorizar con el remitente' }).click();
  await box.getByRole('group', { name: 'Remitente' }).getByLabel('Número').fill('41234567');
  const who = box.getByRole('group', { name: 'Quién podrá recoger' });
  await who.getByLabel('Número').fill('44556677');
  await who.getByLabel('Nombres').fill('Pedro');
  await who.getByLabel('Apellidos').fill('Inga');
  await box.getByRole('button', { name: 'Autorizar', exact: true }).click();
  await expect(box.getByText('Pedro Inga ya puede recoger.')).toBeVisible();
  await fill('44556677', 'Pedro', 'Inga', 'ent-003');
  await box.getByLabel('Notas (opcional)').fill('Sin novedad');
  await deliver.click();
  await expect(box.getByText(/^Entregado a Pedro Inga, /)).toBeVisible();
  await expect(page.getByRole('table', { name: 'Encontrados' })).toContainText('Entregado');
  await expect(box).toContainText(/Con\s*Documento y placa/);
  await expect(box).toContainText(/Entregó\s*Gerencia E2E · Puerto Iquitos/);
  const chooser = page.waitForEvent('filechooser');
  await box.getByRole('button', { name: 'Tomar foto (0 de 8)' }).click();
  await (await chooser).setFiles({ name: 'foto.png', mimeType: 'image/png', buffer: PNG });
  await expect(box.getByRole('button', { name: 'Tomar foto (1 de 8)' })).toBeVisible();
  const shown = box.getByRole('img', { name: /^Foto 1 de 1/ });
  await expect.poll(() => shown.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await expectAccessible(page, 'entregar carga: entregado');
  if (CAPTURAS) await capture(page, 'entregar-entregado');
  await box.getByRole('button', { name: 'Entregar otro pedido' }).click();
  await expect(page.getByLabel('Código')).toBeFocused();
  await expect(table.getByRole('row', { name: new RegExp(due.label) })).toHaveCount(0);
});

test('la ficha enseña las fotos y lleva a entregar; con dos vehículos, las dos placas', async ({ page }) => {
  await page.goto(url(`/panel/pedidos?pedido=${paid.id}`));
  const sheet = page.getByRole('region', { name: `Pedido ${paid.label}` });
  const photo = sheet.getByRole('list', { name: /^Fotos\. Al cargar: camión ENT-00/ }).getByRole('img');
  await expect(photo).toHaveCount(1);
  await photo.scrollIntoViewIfNeeded();
  await expect.poll(() => photo.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await expectAccessible(page, 'ficha con fotos');
  if (CAPTURAS) await capture(page, 'ficha-fotos');
  await sheet.getByRole('link', { name: 'Entregar', exact: true }).click();
  const box = card(page, paid);
  await expect(box.getByRole('heading', { name: paid.label })).toBeFocused();
  await box.getByLabel('Número').fill('41234567');
  await box.getByLabel('Nombres').fill('Luis');
  await box.getByLabel('Apellidos').fill('Ríos');
  await box.getByLabel(/^Placa del camión .*renglón 1/).fill('ENT-001');
  await box.getByRole('button', { name: 'Entregar los 2 renglones' }).click();
  const second = box.getByLabel(/^Placa del camión .*renglón 2/);
  await expect(second).toBeFocused();
  await second.fill('ENT-002');
  await page.keyboard.press('Enter');
  await expect(box.getByText(/^Entregado a Luis Ríos, /)).toBeVisible();
  await page.goto(url(`/panel/pedidos?pedido=${paid.id}`));
  await expect(sheet).toContainText('Lo entregó Gerencia E2E.');
  await see(page, paid.label, 'Entregada', 'Entregada', 'entregada');
});

for (const [name, use] of [
  ['oscuro', { colorScheme: 'dark' as const }],
  ['390 px', { viewport: PHONE }],
] as const) {
  test.describe(name, () => {
    test.use(use);
    test(`entregar carga en ${name}`, async ({ page }) => {
      await page.goto(url(`/panel/entregar-carga?pedido=${due.id}`));
      await expect(card(page, due).getByText(/^Entregado a Pedro Inga/)).toBeVisible();
      await expectAccessible(page, `entregar carga, ${name}`);
      await expectNoHorizontalScroll(page, `entregar carga, ${name}`);
      if (CAPTURAS) await capture(page, `entregar-${name.slice(0, 3)}`);
    });
  });
}

test('seguimiento: anulada y un código que no existe', async ({ page }) => {
  const call = callOf(page);
  const { orders } = await call<{ orders: Order[] }>('GET', 'cargo-orders?status=CANCELLED');
  await see(page, orders[0]?.label ?? '', 'Anulada', null, 'anulada');
  await track(page, 'YC-AAAAA-AAAAA');
  await expect(page.getByRole('heading', { level: 1, name: 'No encontramos ese código' })).toBeFocused();
  await expect(page.getByRole('alert').filter({ hasText: 'Empieza con YE o YC' })).toBeVisible();
  await expectAccessible(page, 'seguimiento sin resultado');
  if (CAPTURAS) await capture(page, 'seguimiento-nada');
});
