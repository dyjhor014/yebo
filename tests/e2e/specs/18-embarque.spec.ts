import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { CAPTURAS, capture } from '../support/capture';
import { withDb } from '../support/db';
import { E2E, hostUrl } from '../support/env';

/**
 * Fase 8.6c · Embarque (escritorio y celular con cámara) y manifiesto. Usa la empresa de 16-venta y un viaje que sale hoy:
 *  - viajes del día; pasajeros con equipaje, denegar y deshacer; lista de atención;
 *  - celular: la cámara (simulada) lee el QR DIBUJADO por el boleto; rechazos, sin permiso, sin conexión, documento y lista;
 *  - salida con los nombres de los no presentados, llegada en orden y revertir;
 *  - manifiesto por versiones e impreso en A4 horizontal, también con muchas páginas;
 *  - axe (WCAG 2.1 AA) en cada pantalla; modo oscuro y 390 px sin desplazamiento horizontal.
 */
test.describe.configure({ mode: 'serial' });
test.use({ storageState: '.auth/ventas.json', viewport: { width: 1440, height: 900 } });

const HOST = `rio-de-ventas.${E2E.baseDomain}`;
const HOUR = 3_600_000;

const lima = (offset = 0) => {
  const d = new Date(
    `${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date())}T00:00:00Z`,
  );
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
/** Hora local de Lima (`AAAA-MM-DDTHH:mm`), dentro de unas horas. */
const limaLocal = (hours: number) =>
  new Date(Date.now() - 5 * HOUR + hours * HOUR).toISOString().slice(0, 16);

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

type Booking = { id: string; total: string; items: { ticket: { id: string; code: string } | null }[] };
let tripId = '';
let departure = '';
let sold: Booking;
let elsewhere: Booking;

const person = (docNumber: string, givenNames: string, lastNames: string, over: object = {}) => ({
  docType: 'DNI',
  docNumber,
  givenNames,
  lastNames,
  nationality: 'PE',
  sex: 'MALE',
  birthDate: '1985-03-02',
  phone: '987654321',
  emergencyPhone: null,
  email: null,
  ...over,
});
const passenger = (who: object, resourceCode: string, over: object = {}) => ({
  person: who,
  age: null,
  place: { resourceCode },
  minor: null,
  infant: null,
  pregnancy: null,
  ...over,
});

test('preparación: un viaje que sale hoy, con cinco pasajeros en dos paradas', async ({ page }) => {
  await page.goto(hostUrl(HOST, '/panel/embarque'));
  await expect(page.getByRole('heading', { level: 1, name: 'Embarque' })).toBeVisible();
  const { vehicles } = await api<{
    vehicles: { id: string; code: string; vehicleTypeId?: string; type?: { id: string } }[];
  }>(page, 'get', '/api/v1/vehicles');
  const typeId = await withDb(
    async (db) =>
      (
        await db.query<{ id: string }>(`SELECT vehicle_type_id::text AS id FROM vehicles WHERE id = $1`, [
          vehicles[0]?.id,
        ])
      ).rows[0]?.id,
  );
  const boat = await api<{ id: string }>(page, 'post', '/api/v1/vehicles', {
    code: 'LANCHA-02',
    name: 'Lancha Marañón',
    vehicleTypeId: typeId,
    registration: 'PA-54321-MF',
    status: 'ACTIVE',
    ownership: 'OWN',
    nominalCapacity: { passengers: null, weightKg: null, volumeM3: null },
    features: [],
  });
  const { layouts } = await api<{ layouts: { id: string }[] }>(page, 'get', '/api/v1/layouts');
  await api(page, 'post', `/api/v1/vehicles/${boat.id}/layout-assignments`, {
    layoutId: layouts[0]?.id,
    version: 1,
    validFrom: lima(0),
    validTo: null,
  });
  const { routes } = await api<{ routes: { id: string }[] }>(page, 'get', '/api/v1/routes');
  departure = limaLocal(3);
  const trip = await api<{ id: string }>(page, 'post', '/api/v1/trips', {
    routeId: routes[0]?.id,
    departureLocal: departure,
    vehicleId: boat.id,
    layout: null,
    minPassengers: null,
    confirmationDeadlineLocal: null,
  });
  tripId = trip.id;
  await api(page, 'post', `/api/v1/trips/${tripId}/open`, {});
  const { channels } = await api<{ channels: { id: string }[] }>(
    page,
    'get',
    '/api/v1/booking-desk/channels',
  );
  const { consentTextVersion } = await api<{ consentTextVersion: number }>(
    page,
    'get',
    '/api/v1/booking-desk/care-consent',
  );
  let n = 0;
  const sell = async (trip2: string, fromSeq: number, passengers: object[]) => {
    const key = () => ({ 'Idempotency-Key': `e2e-embarque-${Date.now()}-${(n += 1)}` });
    const held = await api<Booking>(
      page,
      'post',
      '/api/v1/bookings',
      { channelId: channels[0]?.id, tripId: trip2, fromSeq, toSeq: 2, passengers },
      key(),
    );
    return api<Booking>(
      page,
      'post',
      `/api/v1/bookings/${held.id}/confirm`,
      {
        payments: [
          { method: 'CASH', amount: held.total, walletBrand: null, reference: null, provider: null },
        ],
        discounts: [],
      },
      key(),
    );
  };
  sold = await sell(tripId, 0, [
    passenger(
      person('45678912', 'Rosa María', 'Pérez Ríos', { sex: 'FEMALE', birthDate: '1990-04-12' }),
      '1A',
      {
        infant: {
          person: person('PN88213', 'Mateo', 'Pérez Silva', {
            docType: 'BIRTH_CERT',
            birthDate: null,
            phone: null,
          }),
          age: 1,
          relationship: 'MOTHER',
        },
        pregnancy: { medicalCertificate: true, consentTextVersion, writtenAcceptance: true },
      },
    ),
    passenger(person('73456123', 'Ana Lucía', 'Pérez Ríos', { sex: 'FEMALE', birthDate: null }), '1B', {
      age: 12,
      minor: {
        companionRelationship: 'RELATIVE',
        companionName: 'Carmen Ríos Díaz',
        authorization: { kind: 'NOTARIAL', number: 'N-2231', issuer: 'Notaría Ríos', date: lima(-3) },
      },
    }),
    passenger(person('40114410', 'Jorge', 'Prado Inga'), '1C'),
    passenger(person('40114411', 'Luis', 'Tello Vela'), '1D'),
  ]);
  await sell(tripId, 1, [passenger(person('40114412', 'Elsa', 'Ríos Solsol', { sex: 'FEMALE' }), '2A')]);
  const { trips } = await api<{ trips: { id: string; departureLocal: string }[] }>(
    page,
    'get',
    `/api/v1/trips?from=${lima(7)}&to=${lima(9)}`,
  );
  elsewhere = await sell(trips[0]?.id ?? '', 0, [passenger(person('40114410', 'Jorge', 'Prado Inga'), '6A')]);
});

const tripUrl = (path = '') => hostUrl(HOST, `/panel/embarque/${tripId}${path}`);
const row = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });
const stopItem = (page: Page, name: string): Locator =>
  page
    .getByRole('region', { name: 'Paradas y horas reales' })
    .getByRole('listitem')
    .filter({ hasText: name })
    .first();

/** El QR tal como lo dibuja el boleto (SVG), para ponerlo delante de la cámara simulada. */
async function drawnQr(page: Page, booking: Booking, index: number): Promise<string> {
  await page.goto(
    hostUrl(
      HOST,
      `/panel/boletos?reserva=${booking.id}&boleto=${booking.items[index]?.ticket?.id}&formato=digital`,
    ),
  );
  const svg = page.getByRole('img', { name: 'Código QR para el embarque' }).first();
  await expect(svg).toBeVisible();
  const text = await svg.evaluate((e) => {
    const copy = e.cloneNode(true) as SVGElement;
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    copy.setAttribute('width', '600');
    copy.setAttribute('height', '600');
    copy.removeAttribute('class');
    return copy.outerHTML;
  });
  return `data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}`;
}
/** Cámara simulada: un lienzo que muestra lo que se le ponga delante. */
async function fakeCamera(page: Page, mode: 'ok' | 'denied' = 'ok') {
  await page.addInitScript((m) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    let image: HTMLImageElement | null = null;
    setInterval(() => {
      ctx.fillStyle = '#8a8f94';
      ctx.fillRect(0, 0, 1280, 720);
      if (!image) return;
      // Algo girado, como en la mano.
      ctx.save();
      ctx.translate(640, 360);
      ctx.rotate(0.06);
      ctx.fillStyle = '#fff';
      ctx.fillRect(-300, -300, 600, 600);
      ctx.drawImage(image, -300, -300, 600, 600);
      ctx.restore();
    }, 60);
    Object.assign(window, {
      showToCamera: async (src: string | null) => {
        if (src === null) {
          image = null;
          return;
        }
        const img = new Image();
        img.src = src;
        await img.decode();
        image = img;
      },
    });
    navigator.mediaDevices.getUserMedia = () =>
      m === 'denied'
        ? Promise.reject(new DOMException('no', 'NotAllowedError'))
        : Promise.resolve(canvas.captureStream(15));
  }, mode);
}
const show = (page: Page, src: string | null) =>
  page.evaluate(
    (s) => (window as unknown as { showToCamera: (x: string | null) => Promise<void> }).showToCamera(s),
    src,
  );

test('viajes del día y ficha: embarcar con equipaje, denegar, deshacer y lista de atención', async ({
  page,
}) => {
  await page.goto(hostUrl(HOST, '/panel/embarque'));
  await page.getByLabel('Fecha').fill('2020-01-01');
  await expect(page.getByText(/^No hay viajes con paradas ese día/)).toBeVisible();
  await page.getByLabel('Fecha').fill(departure.slice(0, 10));
  await expectAccessible(page, 'embarque: viajes del día');
  if (CAPTURAS) await capture(page, 'viajes');
  await page.getByRole('link', { name: /Lancha Marañón/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Embarque · Pucallpa → Iquitos' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Embarque', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(stopItem(page, 'Pucallpa')).toContainText('4 por embarcar');
  await expect(stopItem(page, 'Contamana')).toContainText('1 por embarcar');
  await expect(row(page, 'Pérez Ríos, Rosa María')).toContainText('con Mateo, 1 año, en brazos');
  await expect(row(page, 'Pérez Ríos, Ana Lucía')).toContainText('autorización notarial N-2231');
  await expect(main(page)).not.toContainText('45678912');
  await expectAccessible(page, 'embarque: ficha');
  if (CAPTURAS) await capture(page, 'ficha');

  // Con teclado, y con un error en el equipaje.
  await page.getByRole('button', { name: 'Embarcar a Rosa María Pérez Ríos' }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Embarcar a Rosa María' });
  await expect(dialog).toContainText('Asiento 1A');
  await dialog.getByLabel('Peso (kg)').fill('18,5');
  await dialog.getByRole('button', { name: 'Embarcar', exact: true }).click();
  await expect(dialog.getByText('Sin piezas no hay peso')).toBeVisible();
  await expectAccessible(page, 'embarque: embarcar');
  if (CAPTURAS) await capture(page, 'embarcar');
  await dialog.getByLabel('Piezas').fill('2');
  await dialog.getByLabel('Peso (kg)').press('Enter');
  await expect(page.getByText('Rosa María Pérez Ríos embarcó.').first()).toBeVisible();
  await expect(row(page, 'Pérez Ríos, Rosa María')).toContainText('2 piezas, 18.50 kg');
  await expect(stopItem(page, 'Pucallpa')).toContainText('1 embarcado');

  // Deshacer pide motivo; Esc vuelve.
  await page.getByRole('button', { name: 'Deshacer el embarque de Rosa María Pérez Ríos' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Deshacer el embarque de Rosa María Pérez Ríos' }).click();
  await page.getByRole('button', { name: 'Deshacer embarque', exact: true }).click();
  await expect(page.getByText('Escribe el motivo (3 caracteres o más)')).toBeVisible();
  await page.getByLabel('Motivo').fill('Bajó por su maleta');
  await page.getByRole('button', { name: 'Deshacer embarque', exact: true }).click();
  await expect(row(page, 'Pérez Ríos, Rosa María')).toContainText('Por embarcar');

  await page.getByRole('button', { name: 'Denegar a Jorge Prado Inga' }).click();
  await page.getByLabel('Motivo').fill('Sin documento');
  await page.getByRole('button', { name: 'Denegar', exact: true }).click();
  await expect(row(page, 'Prado Inga, Jorge')).toContainText('Sin documento');
  await expect(stopItem(page, 'Pucallpa')).toContainText('1 denegado');

  // Dato sensible: no se pide hasta que la persona lo decide.
  let asked = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('/boarding/care')) asked += 1;
  });
  await page.getByRole('button', { name: 'Lista de atención' }).click();
  const care = page.getByRole('dialog', { name: 'Lista de atención' });
  await expect(care).toContainText('queda en el registro de accesos');
  expect(asked).toBe(0);
  await care.getByRole('button', { name: 'Ver la lista' }).click();
  await expect(care.getByRole('list')).toContainText('Rosa María Pérez Ríos');
  await expect(care.getByRole('list')).toContainText('con certificado médico');
  expect(asked).toBe(1);
  await expectAccessible(page, 'embarque: lista de atención');
  if (CAPTURAS) await capture(page, 'atencion');
  await page.keyboard.press('Escape');

  // Otra parada.
  await page.getByLabel('Parada', { exact: true }).selectOption('Contamana');
  await expect(page.getByRole('heading', { name: 'Suben en Contamana' })).toBeVisible();
  await expect(row(page, 'Ríos Solsol, Elsa')).toBeVisible();
});

test('celular: la cámara lee el boleto, se embarca con equipaje y los rechazos dicen por qué', async ({
  page,
}) => {
  await page.goto(hostUrl(HOST, '/panel/embarque'));
  const rosa = await drawnQr(page, sold, 0);
  const jorge = await drawnQr(page, sold, 2);
  const other = await drawnQr(page, elsewhere, 0);
  await fakeCamera(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(tripUrl('/escanear?parada=0'));
  await expect(page.getByRole('heading', { level: 1, name: 'Embarque en Pucallpa' })).toBeVisible();
  await expect(page.getByText('0 de 4 embarcados')).toBeVisible();
  await expect(page.getByText('Apunta al QR del boleto. Se lee solo.')).toBeVisible();
  // Toda la pantalla: sin el carril del panel.
  await expect(page.getByRole('navigation', { name: 'Secciones del panel' })).toHaveCount(0);
  await expectNoHorizontalScroll(page, 'escanear');
  await expectAccessible(page, 'celular: escanear');
  if (CAPTURAS) await capture(page, 'cel-escanear');

  await show(page, rosa);
  await expect(page.getByRole('heading', { name: 'Rosa María Pérez Ríos' })).toBeFocused();
  await expect(page.getByText('Boleto válido')).toBeVisible();
  await expect(main(page)).toContainText('Asiento 1A');
  await expect(main(page)).toContainText('Mateo, 1 año');
  await expect(main(page)).not.toContainText('45678912');
  await expectNoHorizontalScroll(page, 'boleto válido');
  await expectAccessible(page, 'celular: boleto válido');
  if (CAPTURAS) await capture(page, 'cel-valido');
  // Leer no embarca.
  await expect(page.getByText('0 de 4 embarcados')).toBeVisible();
  await page.getByLabel('Piezas').fill('1');
  await page.getByRole('button', { name: 'Embarcar', exact: true }).click();
  await expect(page.getByText('Rosa María Pérez Ríos embarcó · Asiento 1A · 1 pieza')).toBeVisible();
  await expect(page.getByText('1 de 4 embarcados')).toBeVisible();
  // El mismo QR sigue delante de la cámara: no se lee otra vez solo.
  await page.waitForTimeout(1500);
  await expect(page.getByText('Apunta al QR del boleto. Se lee solo.')).toBeVisible();
  const method = await withDb(
    async (db) =>
      (
        await db.query<{ method: string }>(
          `SELECT method::text FROM boarding_records WHERE ticket_id = $1 ORDER BY seq DESC LIMIT 1`,
          [sold.items[0]?.ticket?.id],
        )
      ).rows[0]?.method,
  );
  expect(method).toBe('QR');

  await show(page, other);
  await expect(page.getByRole('alert').getByRole('heading')).toHaveText(
    /^El boleto es del viaje .+, no del /,
  );
  await expectNoHorizontalScroll(page, 'rechazo');
  await expectAccessible(page, 'celular: rechazo');
  if (CAPTURAS) await capture(page, 'cel-rechazo');
  await show(page, null);
  await page.getByRole('button', { name: 'Escanear otro' }).click();

  // Ya embarcó, aunque el QR sea bueno.
  await page.waitForTimeout(4200);
  await show(page, rosa);
  await expect(page.getByRole('alert').getByRole('heading')).toHaveText('El pasajero ya embarcó');
  await show(page, null);
  await page.getByRole('button', { name: 'Escanear otro' }).click();

  // Cada intento, una petición.
  let scans = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('/boarding/scan')) scans += 1;
  });

  // Sin conexión no es un rechazo: se reintenta.
  await page.route('**/boarding/scan', (r) => r.abort());
  await show(page, jorge);
  await expect(page.getByRole('heading', { name: 'No se pudo comprobar el boleto' })).toBeFocused();
  await expectAccessible(page, 'celular: sin conexión');
  if (CAPTURAS) await capture(page, 'cel-sin-conexion');
  await page.unroute('**/boarding/scan');
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByText('Denegado antes: Sin documento')).toBeVisible();
  expect(scans).toBe(2);
  await page.getByRole('button', { name: 'Embarcar', exact: true }).click();
  await expect(page.getByText('2 de 4 embarcados')).toBeVisible();
});

test('celular sin cámara: por documento (también el del infante) y por la lista', async ({ page }) => {
  await fakeCamera(page, 'denied');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(tripUrl('/escanear?parada=0'));
  await expect(page.getByText(/^El navegador no tiene permiso para usar la cámara/)).toBeVisible();
  await expectAccessible(page, 'celular: sin cámara');
  if (CAPTURAS) await capture(page, 'cel-sin-camara');
  await page.getByRole('button', { name: 'Buscar por documento' }).click();
  await expect(page.getByRole('heading', { name: 'Buscar por documento' })).toBeFocused();
  await page.getByLabel('Número').fill('123');
  await page.getByRole('button', { name: 'Buscar', exact: true }).first().click();
  await expect(page.getByText('DNI: 8 dígitos')).toBeVisible();
  await page.getByLabel('Número').fill('99999999');
  await page.getByLabel('Número').press('Enter');
  await expect(page.getByText('Nadie en este viaje tiene ese documento.')).toBeVisible();
  await page.getByLabel('Tipo de documento').selectOption('BIRTH_CERT');
  await page.getByLabel('Número').fill('PN88213');
  await page.getByLabel('Número').press('Enter');
  await page.getByRole('button', { name: /Pérez Ríos, Rosa María/ }).click();
  await expect(page.getByText('Ya embarcó')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Embarcar', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByLabel('Número').fill('40114412');
  await page.getByLabel('Número').press('Enter');
  await page.getByRole('button', { name: /Ríos Solsol, Elsa/ }).click();
  await expect(page.getByText('Sube en Contamana, no aquí')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Embarcar', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByLabel('Número').fill('73456123');
  await page.getByLabel('Número').press('Enter');
  await expectNoHorizontalScroll(page, 'búsqueda');
  await expectAccessible(page, 'celular: búsqueda');
  if (CAPTURAS) await capture(page, 'cel-buscar');
  await page.getByRole('button', { name: /Pérez Ríos, Ana Lucía/ }).click();
  await expect(page.getByText('Por embarcar: comprueba su documento')).toBeVisible();
  await expect(main(page)).toContainText('viaja con Carmen Ríos Díaz, autorización notarial N-2231');
  await page.getByRole('button', { name: 'Denegar con motivo' }).click();
  await page.getByLabel('Motivo para denegar').fill('Falta la autorización original');
  await expectAccessible(page, 'celular: denegar');
  await page.getByRole('button', { name: 'Denegar', exact: true }).click();
  await expect(page.getByText('Embarque denegado a Ana Lucía Pérez Ríos')).toBeVisible();

  await page.getByRole('button', { name: 'Lista', exact: true }).click();
  const list = page.getByRole('list', { name: 'Pasajeros que suben en Pucallpa' });
  await expect(list.getByRole('listitem')).toHaveCount(4);
  await expect(list).toContainText('Falta la autorización original');
  await expectNoHorizontalScroll(page, 'lista');
  await expectAccessible(page, 'celular: lista');
  if (CAPTURAS) await capture(page, 'cel-lista');
});

test('manifiesto: tripulación, versiones e impresión en A4 horizontal', async ({ page }) => {
  await page.goto(tripUrl());
  const card = page.getByRole('region', { name: 'Manifiesto de pasajeros' });
  await expect(card.getByText('Aún no se emitió ninguno.')).toBeVisible();
  const first = card.getByRole('group', { name: 'Tripulante 1' });
  await expect(first.getByLabel('Cargo')).toHaveValue('CAPTAIN');
  await first.getByLabel('Licencia').fill('PAT-778');
  await card.getByRole('button', { name: 'Emitir versión 1' }).click();
  await expect(card.getByText('Escribe el nombre del tripulante 1')).toBeVisible();
  await first.getByLabel('Nombre').fill('Juan Tuesta Vela');
  await card.getByRole('button', { name: 'Agregar tripulante' }).click();
  await card.getByRole('group', { name: 'Tripulante 2' }).getByLabel('Nombre').fill('Eva Ruiz');
  await card.getByRole('button', { name: 'Emitir versión 1' }).click();
  await expect(card.getByText('Todo el viaje, versión 1: emitido.')).toBeVisible();
  await card.getByRole('button', { name: 'Quitar al tripulante 2' }).click();
  await card.getByRole('button', { name: 'Emitir versión 2' }).click();
  await expect(card.getByText('Todo el viaje, versión 2: emitido.')).toBeVisible();
  const items = card.getByRole('list', { name: 'Manifiestos emitidos' }).getByRole('listitem');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Vigente');
  await expect(items.nth(0)).toContainText('5 pasajeros');
  await expect(items.nth(0)).toContainText('Gerencia E2E');
  await expect(items.nth(1)).toContainText('Reemplazada');
  await card.getByLabel('Alcance').selectOption('Suben en Contamana');
  await expect(card.getByRole('button', { name: 'Emitir versión 1' })).toBeVisible();
  await expectAccessible(page, 'embarque: manifiesto');
  if (CAPTURAS) await capture(page, 'manifiesto');

  let reads = 0;
  page.on('request', (r) => {
    if (/\/api\/v1\/manifests\//.test(r.url())) reads += 1;
  });
  await items.nth(1).getByRole('link').click();
  await expect(page.getByText('Esta versión quedó reemplazada por otra más nueva.')).toBeVisible();
  await page.getByRole('link', { name: 'Ver el embarque' }).click();
  await items.nth(0).getByRole('link').click();
  const sheet = page.getByRole('article', { name: 'Manifiesto, versión 2' });
  await expect(sheet).toContainText('Río de Ventas S.A.C.');
  await expect(sheet).toContainText('RUC 20605778899');
  await expect(sheet).toContainText('Juan Tuesta Vela, capitán o patrón, licencia PAT-778');
  await expect(sheet).toContainText('Lancha Marañón · PA-54321-MF');
  await expect(sheet.getByRole('row').filter({ hasText: 'infante en brazos, con el n.º' })).toContainText(
    'Partida PN88213',
  );
  await expect(sheet.getByRole('row').filter({ hasText: 'Ana Lucía' })).toContainText(
    'Con Carmen Ríos Díaz, familiar. Notarial N-2231, Notaría Ríos',
  );
  // Por apellidos, en español: Pérez antes que Prado.
  await expect(sheet.getByRole('row').nth(1)).toContainText('Pérez Ríos, Ana Lucía');
  await expect(sheet).toContainText('DNI 45678912');
  await expect(sheet).toContainText('Total: 5 pasajeros y 1 infante en brazos: 6 personas.');
  await expect(sheet).not.toContainText(/gestante/i);
  // Verlo queda registrado: se pide una sola vez por apertura.
  expect(reads).toBe(2);
  await expectAccessible(page, 'manifiesto');
  if (CAPTURAS) await capture(page, 'manifiesto-a4');
  expect(await printed(page, 'corto')).toEqual({ pages: 1, mm: [297, 210] });
});

test('manifiesto largo: varias páginas con su cabecera, sin nada cortado', async ({ page }) => {
  await page.route(/\/api\/v1\/manifests\/[0-9a-f-]{36}$/, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as {
      content: { passengers: Record<string, unknown>[]; trip: object; crew: object[] };
    };
    const one = body.content.passengers.find((p) => p.infant);
    body.content.trip = {
      ...body.content.trip,
      route: 'Terminal Plaza Norte – Puerto Silfo Alván del Castillo',
    };
    body.content.crew = Array.from({ length: 20 }, (_, i) => ({
      name: `Maximiliano Sebastián Villavicencio ${i}`,
      role: 'CREW',
      license: `PAT-${i}`,
    }));
    body.content.passengers = Array.from({ length: 120 }, (_, i) => ({
      ...one,
      givenNames: `María Fernanda de los Ángeles ${i}`,
      lastNames: 'Rodríguez de Mendoza Villavicencio',
      place: 'MATRIMONIAL-12',
      destination: 'Puerto Principal Silfo Alván del Castillo',
      minor: {
        companionRelationship: 'RELATIVE',
        companionName: 'Carmen Rodríguez de Mendoza Villavicencio',
        authorization: {
          kind: 'NOTARIAL',
          number: 'N-2231',
          issuer: 'Notaría Rodríguez de Mendoza',
          date: '2026-11-20',
        },
      },
    }));
    await route.fulfill({ response: res, json: body });
  });
  await page.goto(tripUrl());
  await page.getByRole('link', { name: 'Ver e imprimir: Todo el viaje, versión 2' }).click();
  const region = page.getByRole('region', { name: 'Vista previa de la impresión' });
  await expect(region.getByRole('row')).toHaveCount(241);
  const overflow = await region.evaluate((root) => {
    const sheet = root.querySelector('article') as HTMLElement;
    return sheet.scrollWidth - sheet.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
  const pdf = await printed(page, 'largo');
  expect(pdf.mm).toEqual([297, 210]);
  expect(pdf.pages).toBeGreaterThan(5);
});

test('salida con no presentados, llegada en orden y revertir', async ({ page }) => {
  await page.goto(tripUrl());
  await expect(page.getByRole('button', { name: 'Registrar llegada de Contamana' })).toBeDisabled();
  await expect(page.getByText('Antes, la salida de Pucallpa')).toBeVisible();
  const ask = page.getByRole('button', { name: 'Registrar salida de Pucallpa' });
  await ask.click();
  const confirm = page.getByRole('alertdialog', { name: '¿Registrar ahora la salida de Pucallpa?' });
  await expect(confirm.getByRole('heading')).toBeFocused();
  // Solo Luis: Ana quedó denegada, y los demás embarcaron.
  await expect(confirm).toContainText('1 pasajero quedará como no presentado: Luis Tello Vela.');
  await expect(confirm).toContainText('Contamana sigue vendiendo.');
  await expectAccessible(page, 'embarque: confirmar la salida');
  if (CAPTURAS) await capture(page, 'salida');
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(ask).toBeFocused();
  await ask.click();
  await confirm.getByRole('button', { name: 'Sí, salió' }).click();
  await expect(page.getByText('Salida de Pucallpa registrada.').first()).toBeVisible();
  await expect(stopItem(page, 'Pucallpa')).toContainText('1 no presentado');
  await expect(main(page)).toContainText('En viaje');
  await expect(page.getByText(/salida de Pucallpa, .+, Gerencia E2E\./)).toBeVisible();
  // La ficha pasa a la parada siguiente; la que cerró solo se consulta.
  await expect(page.getByRole('heading', { name: 'Suben en Contamana' })).toBeVisible();
  await page.getByLabel('Parada', { exact: true }).selectOption('Pucallpa');
  await expect(page.getByText(/^El embarque cerró con la salida de Pucallpa/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Escanear boletos' })).toHaveCount(0);
  await expectAccessible(page, 'embarque: después de salir');
  if (CAPTURAS) await capture(page, 'en-viaje');
  await fakeCamera(page);
  await page.goto(tripUrl('/escanear?parada=0'));
  await expect(page.getByText(/^El embarque en Pucallpa cerró/)).toBeVisible();
  await expectAccessible(page, 'celular: parada cerrada');

  await page.goto(tripUrl());
  await page.getByRole('button', { name: 'Registrar llegada de Contamana' }).click();
  await expect(page.getByText('Llegada a Contamana registrada.').first()).toBeVisible();
  const revert = async (what: string, reason: string) => {
    await page.getByRole('button', { name: 'Se registró por error' }).click();
    await page.getByRole('button', { name: `Revertir ${what}` }).click();
    await expect(page.getByText('Escribe el motivo (3 caracteres o más)')).toBeVisible();
    await page.getByLabel(`Motivo para revertir ${what}`).fill(reason);
    await page.getByRole('button', { name: `Revertir ${what}` }).click();
  };
  await revert('la llegada', 'Aún no atraca');
  await expect(page.getByText('Se revirtió la llegada a Contamana.').first()).toBeVisible();
  await revert('la salida', 'Volvió al muelle');
  await expect(page.getByText('Se revirtió la salida de Pucallpa.').first()).toBeVisible();
  await expect(stopItem(page, 'Pucallpa')).toContainText('1 por embarcar');
  await expect(page.getByRole('heading', { name: 'Suben en Pucallpa' })).toBeVisible();
});

test('si otro equipo ya registró la hora, lo dice y muestra lo que hay', async ({ page }) => {
  await page.goto(tripUrl());
  await page.getByRole('button', { name: 'Registrar salida de Pucallpa' }).click();
  await api(page, 'post', `/api/v1/trips/${tripId}/stops/0/depart`);
  await page.getByRole('button', { name: 'Sí, salió' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'ya está registrada' })).toBeVisible();
  await expect(stopItem(page, 'Pucallpa')).toContainText('Salió');
  await api(page, 'post', `/api/v1/trips/${tripId}/stops/revert-last`, { reason: 'Prueba' });
});

for (const scheme of ['dark', 'light'] as const) {
  test(`${scheme === 'dark' ? 'modo oscuro' : 'móvil (390 px)'}: embarque y manifiesto`, async ({ page }) => {
    if (scheme === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
    else await page.setViewportSize({ width: 390, height: 844 });
    const label = scheme === 'dark' ? 'oscuro' : 'móvil';
    const ok = async (what: string) => {
      if (scheme === 'light') await expectNoHorizontalScroll(page, `${what} en ${label}`);
      await expectAccessible(page, `${what} en ${label}`);
      if (CAPTURAS) await capture(page, `${what}-${label}`);
    };
    await page.goto(hostUrl(HOST, '/panel/embarque'));
    await page.getByLabel('Fecha').fill(departure.slice(0, 10));
    await expect(page.getByRole('link', { name: /Lancha Marañón/ })).toBeVisible();
    await ok('embarque');
    await page.goto(tripUrl());
    await page.getByRole('button', { name: 'Registrar salida de Pucallpa' }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await ok('embarque-viaje');
    await page.getByRole('link', { name: 'Ver e imprimir: Todo el viaje, versión 2' }).click();
    await expect(page.getByRole('article', { name: 'Manifiesto, versión 2' })).toBeVisible();
    await ok('manifiesto-impreso');
    if (scheme === 'dark') {
      const luis = await drawnQr(page, sold, 3);
      const other = await drawnQr(page, elsewhere, 0);
      await fakeCamera(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(tripUrl('/escanear?parada=0'));
      await expect(page.getByText('Apunta al QR del boleto. Se lee solo.')).toBeVisible();
      await ok('celular');
      await show(page, luis);
      await expect(page.getByText('Boleto válido')).toBeVisible();
      await ok('celular-valido');
      await show(page, other);
      await page.getByRole('button', { name: 'Escanear otro' }).click();
      await expect(page.getByText('No puede embarcar')).toBeVisible();
      await ok('celular-rechazo');
    }
  });
}

/** Páginas y tamaño (mm) del PDF que saldría por la impresora. */
async function printed(page: Page, name: string) {
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  if (CAPTURAS) writeFileSync(`capturas/manifiesto-${name}.pdf`, pdf);
  const text = pdf.toString('latin1');
  const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/.exec(text);
  return {
    pages: (text.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length,
    mm: [box?.[1], box?.[2]].map((pt) => Math.round((Number(pt) * 25.4) / 72)),
  };
}
