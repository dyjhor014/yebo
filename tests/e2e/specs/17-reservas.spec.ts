import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { CAPTURAS, capture } from '../support/capture';
import { E2E, hostUrl } from '../support/env';

/**
 * Fase 8.6b · Reservas y boletos en el panel, boleto digital, PDF y térmicas, y página pública del pasajero. Usa la
 * empresa, el viaje y las ventas de 16-venta:
 *  - buscar por viaje, código y documento; detalle;
 *  - boletos: digital, A4 y rollos (tamaño real de la hoja al imprimir) y enlace del pasajero (copiar y revocar);
 *  - el pasajero, sin sesión: horizontal en PC, modo celular, enlace roto, revocado, anulado y cambiado;
 *  - cambiar a otro viaje, el que otro tomó, anular un boleto y liberar una retención;
 *  - axe (WCAG 2.1 AA) en cada pantalla; modo oscuro y 390 px sin desplazamiento horizontal.
 */
test.describe.configure({ mode: 'serial' });

const HOST = `rio-de-ventas.${E2E.baseDomain}`;
const TICKET = /YB-[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}/;

const lima = (offset = 0) => {
  const d = new Date(
    `${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date())}T00:00:00Z`,
  );
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
async function api<T>(page: Page, method: 'get' | 'post', path: string, data?: unknown, headers = {}) {
  const csrf = (await page.context().cookies(hostUrl(HOST))).find(
    (c) => c.name === '__Host-yebo_csrf',
  )?.value;
  const res = await page.request[method](hostUrl(HOST, path), {
    ...(data !== undefined && { data }),
    headers: { 'X-CSRF-Token': csrf ?? '', ...headers },
  });
  if (!res.ok()) throw new Error(`${path} → ${res.status()}: ${await res.text()}`);
  return (await res.json()) as T;
}
const main = (page: Page) => page.getByRole('main');
/** Páginas y tamaño (mm) del PDF que saldría por la impresora. */
async function printed(page: Page, name: string) {
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  if (CAPTURAS) writeFileSync(`capturas/boleto-${name}.pdf`, pdf);
  const text = pdf.toString('latin1');
  const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/.exec(text);
  return {
    pages: (text.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length,
    mm: [box?.[1], box?.[2]].map((pt) => Math.round((Number(pt) * 25.4) / 72)),
  };
}

test.use({ storageState: '.auth/ventas.json', viewport: { width: 1440, height: 900 } });

type Booking = {
  id: string;
  code: string;
  items: { id: string; resourceCode: string | null; ticket: { id: string; code: string } | null }[];
};
let tripId = '';
let otherTripId = '';
let family: Booking;

test('preparación: otro viaje a la venta, dos días después', async ({ page }) => {
  await page.goto(hostUrl(HOST, '/panel/vender'));
  await expect(page.getByRole('heading', { level: 1, name: 'Vender pasaje' })).toBeVisible();
  const trips = await api<{ trips: { id: string; departureLocal?: string }[] }>(
    page,
    'get',
    `/api/v1/trips?from=${lima(0)}&to=${lima(10)}`,
  );
  tripId = trips.trips[0]?.id ?? '';
  const trip = await api<{ routeId?: string; route?: { id: string }; vehicle: { id: string } }>(
    page,
    'get',
    `/api/v1/trips/${tripId}`,
  );
  const created = await api<{ id: string }>(page, 'post', '/api/v1/trips', {
    routeId: trip.routeId ?? trip.route?.id,
    departureLocal: `${lima(8)}T07:00`,
    vehicleId: trip.vehicle.id,
    layout: null,
    minPassengers: null,
    confirmationDeadlineLocal: null,
  });
  otherTripId = created.id;
  await api(page, 'post', `/api/v1/trips/${otherTripId}/open`, {});
  const list = await api<{ bookings: Booking[] }>(page, 'get', `/api/v1/bookings?tripId=${tripId}`);
  family = list.bookings.find((b) => b.items.some((i) => i.resourceCode === '2C')) as Booking;
  expect(family.items).toHaveLength(2);
});

async function openFamily(page: Page) {
  await page.goto(hostUrl(HOST, `/panel/reservas?reserva=${family.id}`));
  await expect(page.getByRole('heading', { name: `Reserva ${family.code}` })).toBeFocused();
}
const detail = (page: Page, code = family.code) => page.getByRole('region', { name: `Reserva ${code}` });

test('buscar por viaje, por código y por documento', async ({ page }) => {
  await page.goto(hostUrl(HOST, '/panel/reservas'));
  await expect(page.getByRole('link', { name: 'Reservas y boletos' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByText(/^No hay viajes a la venta o en curso ese día/)).toBeVisible();
  await main(page).getByLabel('Fecha').fill(lima(2));
  const table = page.getByRole('table');
  await expect(table.getByRole('row').filter({ hasText: family.code })).toContainText(
    'Rosa María Pérez Ríos y 1 más',
  );
  await expect(table.getByRole('row').filter({ hasText: family.code })).toContainText('S/ 160.00');
  await expectAccessible(page, 'reservas: por viaje');
  if (CAPTURAS) await capture(page, 'lista');
  await page.getByLabel('Estado').selectOption('CANCELLED');
  await expect(table).not.toContainText(family.code);
  await page.getByLabel('Estado').selectOption('');

  await page.getByRole('button', { name: family.code }).click();
  await expect(page.getByRole('heading', { name: `Reserva ${family.code}` })).toBeFocused();
  await expect(detail(page)).toContainText('Efectivo S/ 100.00 y Yape S/ 60.00 (00778899)');
  await expect(detail(page)).toContainText('con Mateo, en brazos');
  await expect(detail(page).getByText(TICKET)).toHaveCount(2);
  await expectAccessible(page, 'reservas: detalle');
  if (CAPTURAS) await capture(page, 'detalle');

  await page.getByLabel('Por código').check();
  await expect(page.getByRole('table')).toHaveCount(0);
  const code = page.getByLabel('Código del boleto o de la reserva');
  await code.fill('123');
  await code.press('Enter');
  await expect(page.getByText(/^Escribe el código del boleto/)).toBeVisible();
  const ticket = family.items[1]?.ticket?.code ?? '';
  await code.fill(`yb-${ticket.slice(0, 5)}-${ticket.slice(5)}`.toLowerCase());
  await code.press('Enter');
  await expect(page.getByRole('button', { name: family.code })).toBeVisible();
  await code.fill('ZZZZZZZZ');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByText('No se encontró ninguna reserva.')).toBeVisible();

  await page.getByLabel('Por documento').check();
  await page.getByLabel('Documento', { exact: true }).selectOption('BIRTH_CERT');
  await page.getByLabel('Número').fill('PN88213');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByRole('button', { name: family.code })).toBeVisible();
  await expect(page.getByText('1 reserva', { exact: true })).toBeVisible();
  await expectAccessible(page, 'reservas: por documento');
});

test('ventana baja: el carril se desplaza y «Cerrar sesión» sigue a la vista', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 640 });
  await page.goto(hostUrl(HOST, '/panel/reservas'));
  const nav = page.getByRole('navigation', { name: 'Secciones del panel' });
  await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('link', { name: /^Ver el portal/ })).toBeInViewport({ ratio: 1 });
  // La última sección no cabe, pero se llega a ella con el teclado.
  const last = nav.getByRole('link').last();
  await expect(last).not.toBeInViewport();
  await last.focus();
  await expect(last).toBeInViewport({ ratio: 1 });
  await expectAccessible(page, 'carril en ventana baja');
});

test('boletos: digital, PDF A4 y térmicas con el tamaño real de la hoja', async ({ page }) => {
  await openFamily(page);
  await detail(page).getByRole('link', { name: 'Ver boleto de Rosa María Pérez Ríos' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Boletos' })).toBeVisible();
  const ticket = page.getByRole('article', { name: /^Boleto YB-/ });
  await expect(ticket).toContainText('Lancha Ucayali');
  await expect(ticket).toContainText('Asiento 2C');
  await expect(ticket).toContainText('Mateo, 1 año');
  await expect(ticket).toContainText('≈ 60 h');
  await expect(ticket).toContainText('Río de Ventas S.A.C.');
  await expect(ticket).not.toContainText('45678912');
  await expect(ticket.getByRole('img', { name: 'Código QR para el embarque' })).toBeVisible();
  await expectAccessible(page, 'boleto digital en el panel');
  if (CAPTURAS) await capture(page, 'digital');

  const format = page.getByLabel('Formato');
  for (const [value, name, mm] of [
    ['a4', 'a4', [210, 297]],
    ['80', '80', [80, 176]],
    ['58', '58', [58, 200]],
  ] as const) {
    await format.selectOption(value);
    await expect(page.getByRole('region', { name: 'Vista previa de la impresión' })).toBeVisible();
    await expectAccessible(page, `boleto ${name}`);
    if (CAPTURAS) await capture(page, `impreso-${name}`);
    expect(await printed(page, name)).toEqual({ pages: 1, mm });
  }
  // El A4: itinerario y datos del operador.
  await format.selectOption('a4');
  const sheet = page.getByRole('region', { name: 'Vista previa de la impresión' });
  await expect(sheet).toContainText('Contamana');
  await expect(sheet).toContainText('RUC 20605778899');
  await expect(sheet).toContainText('Lancha Ucayali · PA-12345-MF');
  // Los dos de la reserva: una hoja cada uno. El rollo usado se recuerda.
  await format.selectOption('58');
  await page.goto(hostUrl(HOST, `/panel/reservas?reserva=${family.id}`));
  await detail(page).getByRole('link', { name: 'Imprimir los 2 boletos' }).click();
  await expect(page.getByLabel('Formato')).toHaveValue('58');
  await expect(page.getByRole('article', { name: /^Boleto YB-/ })).toHaveCount(2);
  expect(await printed(page, 'dos-58')).toEqual({ pages: 2, mm: [58, 200] });
});

/** El pasajero: otro navegador, sin sesión. */
async function passenger(page: Page, url: string, viewport = { width: 1280, height: 800 }) {
  const ctx = await page
    .context()
    .browser()!
    .newContext({ storageState: { cookies: [], origins: [] }, viewport });
  const other = await ctx.newPage();
  await other.goto(url);
  return other;
}
async function linkOf(page: Page, who: string): Promise<string> {
  await page.goto(hostUrl(HOST, `/panel/boletos?reserva=${family.id}&formato=digital`));
  const card = page.getByRole('region', { name: `Enlace para ${who}` });
  await card.getByRole('button', { name: 'Obtener el enlace' }).click();
  const value = await card.getByLabel('Enlace').inputValue();
  expect(value).toMatch(/\/boleto#[A-Za-z0-9_-]{43}$/);
  return value;
}
const ROSA = 'Rosa María Pérez Ríos';
const ANA = 'Ana Lucía Pérez Ríos';
let rosaUrl = '';
let anaUrl = '';

test('enlace del pasajero: se copia, abre sin sesión en PC y celular, y se revoca', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: hostUrl(HOST) });
  const first = await linkOf(page, ROSA);
  const card = page.getByRole('region', { name: `Enlace para ${ROSA}` });
  await expect(card).toContainText('Funciona hasta el');
  await expectAccessible(page, 'enlace del pasajero');
  if (CAPTURAS) await capture(page, 'enlace');
  await card.getByRole('button', { name: 'Copiar enlace' }).click();
  await expect(card.getByText('Enlace copiado.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(first);

  const requests: string[] = [];
  const pc = await passenger(page, 'about:blank');
  pc.on('request', (r) => requests.push(r.url()));
  await pc.goto(first);
  await expect(pc.getByRole('heading', { level: 1, name: 'Tu boleto de Pucallpa a Iquitos' })).toBeVisible();
  await expect(pc.getByRole('article', { name: /^Boleto YB-/ })).toContainText(ROSA);
  // El secreto no viaja en ninguna dirección y la página no se guarda en caché ni se indexa.
  const token = first.split('#')[1] as string;
  expect(requests.some((u) => u.includes(token))).toBe(false);
  const res = await pc.request.get(hostUrl(HOST, '/boleto'));
  expect(res.headers()['cache-control']).toContain('no-store');
  expect(res.headers()['referrer-policy']).toBe('no-referrer');
  expect(await res.text()).toMatch(/name="robots" content="noindex/);
  expect(await pc.context().cookies()).toEqual([]);
  await expectAccessible(pc, 'boleto público en PC');
  if (CAPTURAS) await capture(pc, 'publico-pc');
  expect(await printed(pc, 'publico')).toEqual({ pages: 1, mm: [210, 297] });
  await pc.context().close();

  const cel = await passenger(page, first, { width: 390, height: 844 });
  await expect(cel.getByText('Muestra este código y tu documento al embarcar.')).toBeVisible();
  await expect(cel.getByRole('button', { name: 'Imprimir o guardar PDF' })).toBeVisible();
  await expectNoHorizontalScroll(cel, 'boleto público en el celular');
  await expectAccessible(cel, 'boleto público en el celular');
  if (CAPTURAS) await capture(cel, 'publico-cel');

  await card.getByRole('button', { name: 'Revocar enlace' }).click();
  await expectAccessible(page, 'revocar enlace');
  await card.getByRole('button', { name: 'Sí, revocar' }).click();
  await expect(card.getByText('Enlace revocado.')).toBeVisible();
  await cel.reload();
  await expect(cel.getByRole('heading', { name: 'Este enlace no es válido o ya venció' })).toBeVisible();
  await expectAccessible(cel, 'enlace que no vale');
  rosaUrl = await linkOf(page, ROSA);
  expect(rosaUrl).not.toBe(first);
  // Pegar el nuevo en la misma pestaña lo abre (solo cambia el fragmento).
  await cel.goto(rosaUrl);
  await expect(cel.getByText('Muestra este código y tu documento al embarcar.')).toBeVisible();
  await cel.goto(hostUrl(HOST, '/boleto'));
  await expect(cel.getByRole('heading', { name: 'Este enlace no es válido o ya venció' })).toBeVisible();
  await cel.context().close();
  anaUrl = await linkOf(page, ANA);
});

test('datos largos, viaje cancelado y no presentado: nada se corta ni desborda', async ({ page }) => {
  const long = {
    origin: 'Terminal Terrestre Plaza Norte',
    destination: 'Puerto Principal Silfo Alván del Castillo',
    place: 'Camarote MATRIMONIAL-12',
    passenger: {
      givenNames: 'María Fernanda de los Ángeles',
      lastNames: 'Rodríguez de Mendoza Villavicencio',
      docType: 'BIRTH_CERT',
      docNumberMasked: '••••••••••8213',
    },
    infant: { givenNames: 'Maximiliano Sebastián', age: 0 },
    vehicle: { name: 'Motonave Gran Almirante Miguel Grau II', registration: 'PA-12345-MF' },
    company: {
      tradeName: 'Transportes Fluviales del Amazonas',
      legalName: 'Transportes Fluviales y Terrestres del Amazonas S.A.C.',
      taxId: '20605778899',
    },
    channelName: 'Mostrador Agencia Malecón de Yarinacocha',
    stops: Array.from({ length: 22 }, (_, seq) => ({
      seq,
      name: `Comunidad Nativa San Francisco ${seq}`,
      arrivalLocal: `${lima(2)}T10:00`,
      departureLocal: `${lima(2)}T10:30`,
    })),
  };
  let over: object = long;
  await page.route(/\/api\/v1\/tickets\/[0-9a-f-]{36}$/, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { face: object };
    await route.fulfill({ response: res, json: { ...body, face: { ...body.face, ...over } } });
  });
  const url = hostUrl(
    HOST,
    `/panel/boletos?reserva=${family.id}&boleto=${family.items[0]?.ticket?.id}&formato=`,
  );
  for (const [f, mm] of [
    ['a4', [210, 297]],
    ['80', [80, 176]],
    ['58', [58, 200]],
  ] as const) {
    await page.goto(`${url}a4`);
    await page.getByLabel('Formato').selectOption(f);
    await expect(page.getByRole('article', { name: /^Boleto YB-/ })).toBeVisible();
    // En A4, lo que sobra pasa a otra hoja; en las térmicas, todo cabe.
    expect(await printed(page, `largo-${f}`)).toMatchObject({
      pages: f === 'a4' ? 2 : 1,
      ...(f !== '58' && { mm }),
    });
    // Nada queda fuera de su caja (los recortes los oculta `overflow-hidden`).
    const cut = await page.getByRole('region', { name: 'Vista previa de la impresión' }).evaluate((root) =>
      [...root.querySelectorAll<HTMLElement>('div, article, dd, p')]
        .filter((e) => getComputedStyle(e).overflow !== 'visible')
        .filter((e) => e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2)
        .filter((e) => !getComputedStyle(e).webkitLineClamp.match(/\d/))
        .map((e) => `${e.tagName} ${e.className.slice(0, 60)} ${e.scrollHeight}/${e.clientHeight}`),
    );
    expect([f, cut]).toEqual([f, []]);
    if (CAPTURAS) await capture(page, `largo-${f}`);
  }
  over = { ...long, tripCancelled: true, qr: null };
  await page.goto(`${url}digital`);
  const ticket = page.getByRole('article', { name: /^Boleto YB-/ });
  await expect(ticket).toContainText('Viaje cancelado');
  await expect(ticket).toContainText('Ya no sirve para embarcar');
  await expectAccessible(page, 'boleto largo y cancelado');
  if (CAPTURAS) await capture(page, 'largo-digital');
  over = { status: 'NO_SHOW', qr: null };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(ticket).toContainText('No presentado');
  await expectNoHorizontalScroll(page, 'boleto en el panel del celular');
  over = long;
  await page.reload();
  await expect(ticket).toContainText('Rodríguez de Mendoza');
  await expectNoHorizontalScroll(page, 'boleto largo en el panel del celular');
  if (CAPTURAS) await capture(page, 'largo-cel');
});

test('cambiar a otro viaje: el lugar que otro tomó avisa; el boleto anterior deja de valer', async ({
  page,
}) => {
  await openFamily(page);
  await detail(page)
    .getByRole('button', { name: `Cambiar el boleto de ${ROSA}` })
    .click();
  const panel = page.getByRole('group', { name: `Cambiar el boleto de ${ROSA}` });
  await expect(panel.getByRole('heading')).toBeFocused();
  // En su viaje y tramo, su lugar actual no es un cambio; en otro tramo, sí se puede conservar.
  await expect(panel.getByLabel('Lugar').locator('option', { hasText: 'Asiento 1A' })).toHaveCount(1);
  await expect(panel.getByLabel('Lugar').locator('option', { hasText: 'su lugar actual' })).toHaveCount(0);
  await panel.getByLabel('Baja en').selectOption({ label: 'Contamana' });
  await expect(
    panel.getByLabel('Lugar').locator('option', { hasText: 'Asiento 2C (su lugar actual)' }),
  ).toHaveCount(1);
  await panel.getByLabel('Fecha').fill(lima(8));
  await expect(panel.getByLabel('Viaje')).toHaveValue(otherTripId);
  await panel.getByLabel('Baja en').selectOption({ label: 'Iquitos' });
  await expect(panel.getByLabel('Lugar').locator('option', { hasText: 'Asiento 4B' })).toHaveCount(1);
  await panel.getByLabel('Lugar').selectOption({ label: 'Asiento 4B · S/ 80.00' });
  await expect(panel.getByText(/^Su pasaje es de S\/ 80\.00 y el nuevo, de S\/ 80\.00\./)).toBeVisible();
  await panel.getByLabel('Motivo').fill('Cambio de fecha');
  await expectAccessible(page, 'cambiar boleto');
  if (CAPTURAS) await capture(page, 'cambiar');
  // Mientras tanto, otra venta toma el 4B.
  const board = await api<{ channels: { id: string; kind: string }[] }>(
    page,
    'get',
    '/api/v1/booking-desk/channels',
  );
  const held = await api<Booking>(
    page,
    'post',
    '/api/v1/bookings',
    {
      channelId: board.channels.find((c) => c.kind === 'COUNTER')?.id,
      tripId: otherTripId,
      fromSeq: 0,
      toSeq: 2,
      passengers: [
        {
          person: {
            givenNames: 'Jorge',
            lastNames: 'Prado Inga',
            docType: 'DNI',
            docNumber: '41998877',
            nationality: 'PE',
            sex: 'MALE',
            birthDate: '1980-01-01',
            phone: '987654399',
            emergencyPhone: null,
            email: null,
          },
          age: null,
          place: { resourceCode: '4B' },
          minor: null,
          infant: null,
          pregnancy: null,
        },
      ],
    },
    { 'Idempotency-Key': `e2e-${Date.now()}` },
  );
  await panel.getByRole('button', { name: 'Cambiar boleto' }).click();
  await expect(panel.getByRole('alert')).toContainText('4B');
  await panel.getByLabel('Lugar').selectOption({ label: 'Asiento 4C · S/ 80.00' });
  await panel.getByRole('button', { name: 'Cambiar boleto' }).click();
  const moved = page.getByText(/^Boleto cambiado\. La reserva nueva es [2-9A-HJ-NP-Z]{8}\.$/);
  await expect(moved).toBeVisible();
  const code = (/es ([2-9A-HJ-NP-Z]{8})/.exec((await moved.textContent()) ?? '') ?? [])[1] as string;
  await expect(detail(page, code)).toContainText('4C');
  await detail(page, code)
    .getByRole('button', { name: `Viene de la reserva ${family.code}` })
    .click();
  await expect(detail(page)).toContainText('Cambiado');
  await expect(detail(page).getByRole('button', { name: `Cambió a la reserva ${code}` })).toBeVisible();
  await expect(detail(page).getByRole('link', { name: `Ver boleto de ${ROSA}` })).toHaveCount(0);
  // El pasajero con el enlace anterior se entera, sin datos ni QR.
  const cel = await passenger(page, rosaUrl, { width: 390, height: 844 });
  await expect(cel.getByText(/^Este boleto se cambió por otro/)).toBeVisible();
  await expect(cel.getByText(ROSA)).toHaveCount(0);
  await expectAccessible(cel, 'boleto cambiado');
  if (CAPTURAS) await capture(cel, 'publico-cambiado');
  await cel.context().close();

  // Liberar la retención de la otra venta.
  await page.goto(hostUrl(HOST, `/panel/reservas?reserva=${held.id}`));
  await detail(page, held.code).getByRole('button', { name: 'Liberar los lugares' }).click();
  const release = page.getByRole('group', { name: '¿Liberar los lugares retenidos?' });
  await release.getByLabel('Motivo').fill('No pagó');
  await release.getByRole('button', { name: 'Liberar los lugares' }).click();
  await expect(page.getByText('Lugares liberados.')).toBeVisible();
  await expect(detail(page, held.code)).toContainText('Anulada');
});

test('anular un boleto: pide motivo, Esc vuelve, y el enlace lo dice', async ({ page }) => {
  await openFamily(page);
  await detail(page)
    .getByRole('button', { name: `Anular boleto de ${ANA}` })
    .click();
  const panel = page.getByRole('group', { name: /^¿Anular el boleto YB-/ });
  await expect(panel.getByRole('heading')).toBeFocused();
  await expectAccessible(page, 'anular boleto');
  if (CAPTURAS) await capture(page, 'anular');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await detail(page)
    .getByRole('button', { name: `Anular boleto de ${ANA}` })
    .click();
  await panel.getByLabel('Motivo').fill('No viaja');
  await panel.getByRole('button', { name: 'Anular boleto' }).click();
  await expect(page.getByText(`Boleto de ${ANA} anulado.`)).toBeVisible();
  await expect(detail(page)).toContainText('Importe anulado: S/ 80.00');
  await expect(detail(page)).toContainText('No viaja');
  await expect(detail(page).getByText('Anulada', { exact: true })).toBeVisible();
  const cel = await passenger(page, anaUrl, { width: 390, height: 844 });
  await expect(cel.getByText('Este boleto está anulado y ya no sirve para embarcar.')).toBeVisible();
  await cel.context().close();
  await page.goto(hostUrl(HOST, `/panel/boletos?reserva=${family.id}&formato=a4`));
  await expect(page.getByText(/^La reserva no tiene boletos vigentes/)).toBeVisible();
});

for (const scheme of ['dark', 'light'] as const) {
  test(`${scheme === 'dark' ? 'modo oscuro' : 'móvil (390 px)'}: reservas y boletos`, async ({ page }) => {
    if (scheme === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
    else await page.setViewportSize({ width: 390, height: 844 });
    const label = scheme === 'dark' ? 'oscuro' : 'móvil';
    const ok = async (what: string) => {
      if (scheme === 'light') await expectNoHorizontalScroll(page, `${what} en ${label}`);
      await expectAccessible(page, `${what} en ${label}`);
      if (CAPTURAS) await capture(page, `${what}-${label}`);
    };
    const list = await api<{ bookings: Booking[] }>(page, 'get', `/api/v1/bookings?tripId=${tripId}`).catch(
      async () => {
        // La sesión del archivo pudo vencer: la página la renueva.
        await page.goto(hostUrl(HOST, '/panel/reservas'));
        await expect(page.getByRole('heading', { level: 1, name: 'Reservas y boletos' })).toBeVisible();
        return api<{ bookings: Booking[] }>(page, 'get', `/api/v1/bookings?tripId=${tripId}`);
      },
    );
    const live = list.bookings.find((b) => b.items.some((i) => i.resourceCode === '3B')) as Booking;
    await page.goto(hostUrl(HOST, '/panel/reservas'));
    await main(page).getByLabel('Fecha').fill(lima(2));
    await page.getByRole('button', { name: live.code }).click();
    await expect(page.getByRole('heading', { name: `Reserva ${live.code}` })).toBeFocused();
    await ok('reservas');
    await page.getByRole('button', { name: /^Cambiar el boleto/ }).click();
    await expect(page.getByLabel('Lugar').locator('option', { hasText: 'Asiento 1A' })).toHaveCount(1);
    await ok('cambio');
    await page.getByRole('button', { name: 'Volver' }).click();
    await page.getByRole('button', { name: /^Anular boleto/ }).click();
    await ok('anulacion');
    await page.getByRole('link', { name: /^Ver boleto/ }).click();
    await expect(page.getByRole('article', { name: /^Boleto YB-/ })).toBeVisible();
    await ok('boleto');
    await page.getByLabel('Formato').selectOption('80');
    await ok('termica');
  });
}
