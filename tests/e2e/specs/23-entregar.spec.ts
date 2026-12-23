import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { CAPTURAS, capture } from '../support/capture';
import { E2E, hostUrl } from '../support/env';
import { clearRateLimits } from '../support/rate-limits';
import { renewSession } from '../support/session';
import { followHttpRedirects } from '../support/tenant-login';

/**
 * Fase 9.6d · Entregar, excepciones y cambiar la sucursal de recojo (maqueta 9.6), con la empresa solo de encomiendas de
 * 20-tarifario-almacenes:
 *  - la ficha: cambiar la sucursal de recojo a otra del mismo distrito, con su historial; «Entregar» cuando está lista;
 *  - entregar con clave (incorrecta y correcta), cobrar el pago en destino, la clave bloqueada y cambiarla con el
 *    remitente, y la foto de la entrega;
 *  - sin clave: pedir con la foto del documento, aprobar con OTRA persona en su propia sesión y entregar; el reporte;
 *  - no recogidas (sin ajuste y con encomiendas que esperan; las antiguas se simulan por red);
 *  - axe (WCAG 2.1 AA), modo oscuro y 390 px sin desplazamiento horizontal; sin permisos.
 */
test.describe.configure({ mode: 'serial' });
test.use({ storageState: '.auth/encomiendas.json', viewport: { width: 1440, height: 900 } });

const HOST = `solo-encomiendas.${E2E.baseDomain}`;
const SUPERVISION = '.auth/encomiendas-supervision.json';
/** `browser.newContext` toma las opciones de `test.use`: sin sesión, se dice. */
const NO_SESSION = { cookies: [], origins: [] };
const url = (path: string) => hostUrl(HOST, path);
renewSession(hostUrl(HOST, ''), '.auth/encomiendas.json');
const card = (page: Page) => page.getByRole('region', { name: /^YE-/ });
/** PNG de 8×8: la foto que el equipo reduce y sube. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOoiLLBihiGlgQAb05Dgf42J7gAAAAASUVORK5CYII=',
  'base64',
);
const LUIS = { docType: 'DNI', docNumber: '41111112', givenNames: 'Luis', lastNames: 'Pinedo' };

async function api<T>(
  page: Page,
  method: 'POST' | 'GET' | 'PUT',
  path: string,
  body?: unknown,
  key?: string,
) {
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
const tryApi = async (page: Page, path: string, body: unknown) => {
  const csrf = (await page.context().cookies(hostUrl(HOST))).find(
    (c) => c.name === '__Host-yebo_csrf',
  )?.value;
  return page.request.post(url(path), { data: body, headers: { 'X-CSRF-Token': csrf ?? '' } });
};

type Parcel = { id: string; label: string; total: string; packages: { id: string; label: string }[] };
/** Una encomienda de Malecón a Centro, por la API (el mostrador ya se probó en la 9.6b). */
async function parcel(
  page: Page,
  { bultos = 1, pay = 'ORIGIN' }: { bultos?: number; pay?: 'ORIGIN' | 'DESTINATION' } = {},
): Promise<Parcel> {
  type Desk = {
    channels: { id: string; name: string }[];
    origins: { id: string; name: string }[];
    destinations: { id: string; name: string }[];
    rateTables: { id: string }[];
    declaration: { version: string };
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
      declarationVersion: desk.declaration.version,
      expectedTotal: quote.total,
      paymentMode: pay,
      payments:
        pay === 'ORIGIN'
          ? [{ method: 'CASH', walletBrand: null, amount: quote.total, reference: null, provider: null }]
          : [],
      pin: '4821',
    },
    randomUUID(),
  );
}
/** La lleva a Agencia Centro en un traslado sin viaje: queda lista para recoger. */
async function arrive(page: Page, p: Parcel) {
  const { warehouses } = await api<{ warehouses: { id: string; code: string }[] }>(
    page,
    'GET',
    '/api/v1/warehouses',
  );
  const wh = (code: string) => warehouses.find((w) => w.code === code)?.id;
  const t = await api<{ id: string }>(page, 'POST', '/api/v1/transfers', {
    originWarehouseId: wh('ALM-PCL'),
    destinationWarehouseId: wh('ALM-IQT'),
    trip: null,
    carrier: 'Camión propio',
    observations: null,
  });
  for (const b of p.packages)
    await api(page, 'POST', `/api/v1/transfers/${t.id}/packages`, { code: b.label });
  await api(page, 'POST', `/api/v1/transfers/${t.id}/ready`);
  await api(page, 'POST', `/api/v1/transfers/${t.id}/dispatch`);
  for (const b of p.packages)
    await api(page, 'POST', `/api/v1/transfers/${t.id}/receive`, {
      code: b.label,
      condition: 'OK',
      notes: null,
    });
  await api(page, 'POST', `/api/v1/transfers/${t.id}/close`).catch(() => undefined);
  return p;
}
type Settings = Record<string, unknown>;
const settings = async (page: Page, patch: Settings) => {
  const now = await api<Settings>(page, 'GET', '/api/v1/delivery-settings');
  await api(page, 'PUT', '/api/v1/delivery-settings', { ...now, ...patch });
};
/** Los intentos de la clave que fijó la empresa. */
const max = async (page: Page) =>
  (await api<{ rules: { deliveryPinMaxAttempts: number } }>(page, 'GET', '/api/v1/delivery-desk')).rules
    .deliveryPinMaxAttempts;
/** Abre una encomienda en Entregar, en Agencia Centro. */
async function open(page: Page, p: Parcel) {
  await page.goto(url(`/panel/entregar?encomienda=${p.id}`));
  await expect(card(page).getByRole('heading', { name: p.label })).toBeFocused();
}
async function who(page: Page, person = LUIS) {
  const c = card(page);
  await c.getByLabel('Número').fill(person.docNumber);
  await c.getByLabel('Nombres').fill(person.givenNames);
  await c.getByLabel('Apellidos').fill(person.lastNames);
}

test('preparación: otra sucursal en Iquitos y una supervisora registrada desde su invitación', async ({
  page,
  browser,
}: {
  page: Page;
  browser: Browser;
}) => {
  const { locations } = await api<{ locations: { id: string; name: string }[] }>(
    page,
    'GET',
    '/api/v1/locations',
  );
  await api(page, 'POST', '/api/v1/branches', {
    code: 'msa',
    locationId: locations.find((l) => l.name === 'Iquitos')?.id,
    name: 'Agencia Masusa',
    address: 'Av. La Marina 300',
    phones: [],
    isPickupPoint: true,
    isReceptionPoint: true,
  });
  const { roles } = await api<{ roles: { id: string; permissions: string[] }[] }>(
    page,
    'GET',
    '/api/v1/roles',
  );
  const role = roles.find((r) => r.permissions.includes('shipments.deliver.exceptional.approve'));
  const { link } = await api<{ link: string }>(page, 'POST', '/api/v1/invitations', {
    email: 'supervision@solo-encomiendas.pe',
    roleIds: [role?.id],
  });
  clearRateLimits('invite:ip:*');
  const ctx = await browser.newContext({ storageState: NO_SESSION });
  const boss = await ctx.newPage();
  await boss.goto(hostUrl(E2E.hubHost, `/invitacion#${link.split('#')[1]}`));
  await boss.getByLabel('Tu nombre completo').fill('Supervisión E2E');
  await boss.getByLabel('Crea una contraseña').fill('rio-ucayali-tarde-2026');
  await boss.getByLabel('Repite la contraseña').fill('rio-ucayali-tarde-2026');
  await boss.getByRole('button', { name: 'Crear mi cuenta y aceptar' }).click();
  await expect(boss.getByRole('heading', { name: 'Ya formas parte de Solo Encomiendas' })).toBeVisible();
  await followHttpRedirects(boss);
  await boss.goto(url('/panel'));
  await boss.getByRole('link', { name: 'Iniciar sesión' }).click();
  await expect(boss).toHaveURL(/\/panel\//);
  await ctx.storageState({ path: SUPERVISION });
  await ctx.close();
});

test('la ficha: cambiar la sucursal de recojo a otra del mismo distrito, con su historial', async ({
  page,
}) => {
  const p = await parcel(page, { bultos: 2 });
  await page.goto(url(`/panel/encomiendas?encomienda=${p.id}`));
  const detail = page.getByRole('region', { name: `Encomienda ${p.label}` });
  await expect(detail.getByRole('link', { name: 'Entregar' })).toHaveCount(0); // Aún no está lista.
  await detail.getByRole('button', { name: 'Cambiar sucursal de recojo' }).click();
  await expect(page.getByRole('heading', { name: 'Cambiar la sucursal de recojo' })).toBeFocused();
  await expect(detail).toContainText('Hoy se recoge en Agencia Centro, Iquitos');
  await expect(detail.getByLabel('Nueva sucursal')).toHaveValue(/.+/);
  await expect(detail.getByLabel('Nueva sucursal').locator('option')).toHaveText([
    'Agencia Masusa · Iquitos',
  ]);
  await expect(detail).toContainText('Las 2 etiquetas impresas dicen «Agencia Centro»');
  await detail.getByRole('button', { name: 'Cambiar sucursal' }).click();
  // El navegador lo frena: el motivo es obligatorio.
  expect(
    await detail.getByLabel('Motivo').evaluate((el) => (el as HTMLInputElement).validity.valueMissing),
  ).toBe(true);
  await expectAccessible(page, 'cambiar sucursal de recojo');
  if (CAPTURAS) await capture(page, 'ficha-cambiar-sucursal');
  await detail.getByLabel('Motivo').fill('El destinatario vive cerca del puerto');
  await detail.getByRole('button', { name: 'Cambiar sucursal' }).click();
  await expect(detail.getByRole('status').first()).toContainText(
    'Ahora se recoge en Agencia Masusa, Iquitos. Reimprime las 2 etiquetas.',
  );
  const history = detail.getByRole('list', { name: 'Cambios de la sucursal de recojo' });
  await expect(history).toContainText('Agencia Centro → Agencia Masusa');
  await expect(history).toContainText('«El destinatario vive cerca del puerto»');
  await expect(detail).toContainText('Agencia Malecón, Pucallpa → Agencia Masusa, Iquitos');
  await expectAccessible(page, 'sucursal cambiada');
  // Ya no queda otra: se explica.
  await detail.getByRole('button', { name: 'Cambiar sucursal de recojo' }).click();
  await expect(detail.getByLabel('Nueva sucursal').locator('option')).toHaveText([
    'Agencia Centro · Iquitos',
  ]);
  await detail.getByRole('button', { name: 'Volver' }).click();
});

test('entregar con clave: la incorrecta cuenta, la correcta entrega; foto de la entrega', async ({
  page,
}) => {
  const p = await arrive(page, await parcel(page));
  await page.goto(url('/panel/entregar'));
  const rail = page.getByRole('navigation', { name: 'Secciones del panel' });
  await expect(rail.getByRole('link', { name: 'Entregar' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 1, name: 'Entregar' })).toBeVisible();
  await expect(page.getByText('Mostrador · Agencia Centro')).toBeVisible();
  const ready = page.getByRole('region', { name: 'Listas para recoger en Agencia Centro' });
  await ready.getByRole('button', { name: p.label }).click();
  const c = card(page);
  await expect(c.getByRole('heading', { name: p.label })).toBeFocused();
  await expect(c).toContainText('Pagada');
  await expectAccessible(page, 'entregar con clave');
  if (CAPTURAS) await capture(page, 'entregar-con-clave');
  await who(page);
  await c.getByLabel('La escribe quien recoge').fill('0000');
  await c.getByRole('button', { name: 'Entregar 1 bulto' }).click();
  await expect(c.getByRole('alert')).toContainText(
    `La clave no es correcta. Quedan ${(await max(page)) - 1} de ${await max(page)} intentos; después, solo el remitente puede cambiarla.`,
  );
  await expect(c.getByLabel('La escribe quien recoge')).toHaveValue('');
  await expectAccessible(page, 'clave incorrecta');
  if (CAPTURAS) await capture(page, 'entregar-clave-incorrecta');
  await c.getByLabel('La escribe quien recoge').fill('4821');
  await c.getByRole('button', { name: 'Entregar 1 bulto' }).click();
  await expect(c.getByRole('status').first()).toContainText('Entregada a Luis Pinedo');
  await expect(c).toContainText('Clave y documento');
  await expect(c).toContainText('Gerencia E2E · Agencia Centro');
  await c
    .locator('input[type=file]')
    .setInputFiles({ name: 'entrega.png', mimeType: 'image/png', buffer: PNG });
  await expect(c.getByRole('status').first()).toContainText('Foto agregada.');
  await expect(c).toContainText('Fotos1');
  await expectAccessible(page, 'entregada');
  if (CAPTURAS) await capture(page, 'entregar-entregada');
  await c.getByRole('button', { name: 'Entregar otra' }).click();
  await expect(page.getByLabel('Código o etiqueta')).toBeFocused();
  await expect(ready.getByRole('button', { name: p.label })).toHaveCount(0);
  // En la ficha: quién la entregó.
  await page.goto(url(`/panel/encomiendas?encomienda=${p.id}`));
  await expect(page.getByRole('region', { name: `Encomienda ${p.label}` })).toContainText(
    'La entregó Gerencia E2E.',
  );
});

test('pago en destino: se cobra en su mostrador y se entrega; buscar por código', async ({ page }) => {
  const p = await arrive(page, await parcel(page, { pay: 'DESTINATION' }));
  await page.goto(url('/panel/entregar'));
  await page.getByLabel('Código o etiqueta').fill(p.label.toLowerCase());
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  const c = card(page);
  await expect(c).toContainText(`Pago en destino: cobra S/ ${p.total} antes de entregar.`);
  await expect(c.getByRole('button', { name: /Entregar/ })).toHaveCount(0);
  await expectAccessible(page, 'por cobrar');
  if (CAPTURAS) await capture(page, 'entregar-por-cobrar');
  await c.getByRole('button', { name: `Cobrar S/ ${p.total}` }).click();
  await expect(c.getByRole('status').first()).toContainText(`Cobrado: S/ ${p.total}.`);
  await expect(c).toContainText('Pagada');
  await who(page);
  await c.getByLabel('La escribe quien recoge').fill('4821');
  await c.getByRole('button', { name: 'Entregar 1 bulto' }).click();
  await expect(c.getByRole('status').first()).toContainText('Entregada a Luis Pinedo');
});

test('clave bloqueada: ni la correcta entrega; el remitente elige otra y se entrega', async ({ page }) => {
  const p = await arrive(page, await parcel(page));
  const before = await api<{ pinResetFourEyes: boolean }>(page, 'GET', '/api/v1/delivery-settings');
  await settings(page, { pinResetFourEyes: false }); // Los cuatro ojos ya se probaron en la 9.6b.
  const attempts = await max(page);
  for (let i = 0; i < attempts; i += 1)
    await tryApi(page, `/api/v1/shipments/${p.id}/deliver`, { pin: '0000', receiver: LUIS, notes: null });
  await open(page, p);
  const c = card(page);
  await expect(c.getByRole('alert')).toContainText(`Clave bloqueada: se agotaron los ${attempts} intentos.`);
  await expect(c.getByRole('button', { name: /Entregar/ })).toHaveCount(0);
  await expectAccessible(page, 'clave bloqueada');
  if (CAPTURAS) await capture(page, 'entregar-bloqueada');
  await c.getByRole('button', { name: 'Cambiar la clave con el remitente' }).click();
  await expect(page.getByRole('heading', { name: 'Cambiar la clave de entrega' })).toBeFocused();
  await c.getByLabel('Número').fill('40000002');
  await c.getByLabel('Clave nueva (4 dígitos)').fill('1357');
  await c.getByLabel('Repite la clave').fill('1357');
  await c.getByLabel('Motivo').fill('Se bloqueó por intentos');
  await c.getByRole('button', { name: 'Cambiar la clave' }).click();
  await expect(c.getByRole('status').first()).toContainText('Clave cambiada.');
  await who(page);
  await c.getByLabel('La escribe quien recoge').fill('1357');
  await c.getByRole('button', { name: 'Entregar 1 bulto' }).click();
  await expect(c.getByRole('status').first()).toContainText('Entregada a Luis Pinedo');
  await settings(page, { pinResetFourEyes: before.pinResetFourEyes });
});

test('sin clave: se pide con la foto del documento, lo aprueba otra persona y se entrega; el reporte', async ({
  page,
  browser,
}: {
  page: Page;
  browser: Browser;
}) => {
  await settings(page, {
    exceptionalDeliveryEnabled: true,
    exceptionalDeliveryRequiredEvidence: ['DOCUMENT'],
  });
  const p = await arrive(page, await parcel(page));
  await open(page, p);
  const c = card(page);
  await c.getByRole('button', { name: 'No tiene la clave' }).click();
  await expect(c).toContainText('Entrega sin clave: solo al destinatario en persona');
  await expect(c.getByLabel('Nombres')).toHaveValue('Luis');
  await c.getByLabel('Explícalo (20 letras o más)').fill('El remitente está en el río sin señal.');
  await c.getByLabel('Número').fill('41111112');
  await c.getByRole('button', { name: 'Pedir aprobación' }).click();
  await expect(c.getByRole('alert')).toContainText('Falta la foto: documento');
  await expect(c).toContainText('Documento: falta');
  await c.locator('input[type=file]').setInputFiles({ name: 'dni.png', mimeType: 'image/png', buffer: PNG });
  await expect(c).toContainText('Documento: lista');
  await expectAccessible(page, 'sin clave');
  if (CAPTURAS) await capture(page, 'entregar-sin-clave');
  await c.getByRole('button', { name: 'Pedir aprobación' }).click();
  await expect(c.getByRole('status').first()).toContainText('0 de 1 aprobación');
  // Quien lo pidió no lo aprueba.
  await page.goto(url('/panel/excepciones'));
  const mine = page.getByRole('listitem').filter({ hasText: p.label });
  await expect(mine).toContainText('Lo tiene que aprobar otra persona.');
  await expect(mine.getByRole('button', { name: /Aprobar/ })).toHaveCount(0);

  const ctx = await browser.newContext({ storageState: SUPERVISION, viewport: { width: 1440, height: 900 } });
  const boss = await ctx.newPage();
  await boss.goto(url('/panel/excepciones'));
  await expect(boss.getByRole('tab', { name: /Por aprobar \(\d+\)/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const item = boss.getByRole('listitem').filter({ hasText: p.label });
  await expect(item).toContainText('Entrega sin clave');
  await expect(item).toContainText('No se ubica al remitente: «El remitente está en el río sin señal.»');
  await expect(item).toContainText('Recoge Luis Pinedo, DNI ****1112.');
  await expect(item).toContainText('Lo pidió Gerencia E2E');
  await expect(
    item.getByRole('link', { name: `Ver documento de ${p.label} (en otra pestaña)` }),
  ).toBeVisible();
  await expectAccessible(boss, 'excepciones por aprobar');
  if (CAPTURAS) await capture(boss, 'excepciones-por-aprobar');
  await item.getByRole('button', { name: `Aprobar ${p.label}` }).click();
  await expect(boss.getByRole('status').first()).toContainText(
    `Aprobaste la entrega sin clave de ${p.label}.`,
  );
  await expect(boss.getByRole('listitem').filter({ hasText: p.label })).toContainText('Aprobado');
  await ctx.close();

  await open(page, p);
  await c.getByRole('button', { name: 'No tiene la clave' }).click();
  await expect(c.getByRole('status').first()).toContainText('1 de 1 aprobación');
  await expect(c).toContainText('Aprobada. Vale 15 minutos y se usa una vez');
  await c.getByLabel('Número').fill('41111112');
  await c.getByRole('button', { name: 'Entregar 1 bulto' }).click();
  await expect(c.getByRole('status').first()).toContainText('Entregada a Luis Pinedo');
  await expect(c).toContainText('Sin clave, con aprobación');

  await page.goto(url('/panel/excepciones'));
  await page.getByRole('tab', { name: 'Entregas excepcionales' }).click();
  const report = page.getByRole('region', { name: 'Entregas excepcionales' }).last();
  const row = report.getByRole('row').filter({ hasText: p.label });
  await expect(row).toContainText('No se ubica al remitente');
  await expect(row).toContainText('Gerencia E2E');
  await expect(row).toContainText('Supervisión E2E');
  await expectAccessible(page, 'reporte de excepcionales');
  if (CAPTURAS) await capture(page, 'excepciones-reporte');
  await settings(page, { exceptionalDeliveryEnabled: false, exceptionalDeliveryRequiredEvidence: [] });
});

test('no recogidas: sin ajuste se explica; con encomiendas que esperan, se ven y se devuelven', async ({
  page,
}) => {
  await settings(page, { uncollectedDays: null });
  await page.goto(url('/panel/excepciones'));
  await page.getByRole('tab', { name: /No recogidas/ }).click();
  await expect(page.getByRole('tabpanel')).toContainText('La empresa no fijó a los cuántos días avisar');
  const p = await arrive(page, await parcel(page));
  await page.route('**/api/v1/uncollected-shipments', (r) =>
    r.fulfill({
      json: {
        days: 7,
        shipments: [
          {
            shipmentId: p.id,
            label: p.label,
            branchId: 'b',
            branchName: 'Agencia Centro',
            arrivedAt: '2026-11-22T15:00:00.000Z',
            daysWaiting: 9,
          },
        ],
      },
    }),
  );
  await page.goto(url('/panel/excepciones'));
  await expect(page.getByRole('tab', { name: 'No recogidas (1)' })).toBeVisible();
  await page.getByRole('tab', { name: 'No recogidas (1)' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: /Por aprobar/ })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'No recogidas (1)' })).toHaveAttribute('aria-selected', 'true');
  const table = page.getByRole('region', { name: 'No recogidas' }).last();
  await expect(table).toContainText('Con más de 7 días de espera');
  await expect(table.getByRole('row').filter({ hasText: p.label })).toContainText('9');
  await expectAccessible(page, 'no recogidas');
  if (CAPTURAS) await capture(page, 'excepciones-no-recogidas');
  await table.getByRole('link', { name: `Devolver al remitente ${p.label}` }).click();
  await expect(page.getByRole('heading', { name: 'Devolver al remitente' })).toBeFocused();
});

test('seguimiento público: solo con el código, sin nombres; no existe y muchas consultas', async ({
  page,
  browser,
}: {
  page: Page;
  browser: Browser;
}) => {
  const p = await arrive(page, await parcel(page));
  for (const viewport of [
    { width: 1280, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    const ctx = await browser.newContext({ viewport, storageState: NO_SESSION });
    const pub = await ctx.newPage();
    await pub.goto(url('/seguimiento'));
    await expect(pub.getByRole('heading', { level: 1, name: 'Sigue tu envío' })).toBeVisible();
    await expect(pub.getByRole('banner')).toContainText('Solo Encomiendas');
    await pub.getByLabel('Código de la encomienda').fill(p.label.toLowerCase());
    await pub.getByRole('button', { name: 'Buscar' }).click();
    const result = pub.getByRole('region', { name: 'Resultado' });
    await expect(result.getByRole('heading', { name: 'Lista para recoger' })).toBeFocused();
    await expect(result).toContainText(`Pucallpa → Iquitos · ${p.label}`);
    await expect(result).toContainText('Lleva clave de entrega: la tiene quien la envió.');
    await expect(result).toContainText('Agencia Centro');
    await expect(result).toContainText('Jr. Ucayali 120');
    const history = result.getByRole('list', { name: 'Historial' });
    await expect(history.getByRole('listitem').first()).toContainText('Lista para recoger');
    await expect(history.getByRole('listitem').last()).toContainText('Recibida');
    await expect(pub.locator('body')).not.toContainText(/Pinedo|Rosa|Luis|Ropa|4821/);
    await expectAccessible(pub, `seguimiento ${viewport.width}`);
    await expectNoHorizontalScroll(pub, `seguimiento ${viewport.width}`);
    if (CAPTURAS) await capture(pub, `seguimiento-${viewport.width}`);
    await ctx.close();
  }
  const ctx = await browser.newContext({ storageState: NO_SESSION });
  const pub = await ctx.newPage();
  await pub.goto(url('/seguimiento'));
  await pub.getByLabel('Código de la encomienda').fill('YE-AAAAA-AAAAA');
  await pub.getByRole('button', { name: 'Buscar' }).click();
  await expect(pub.getByRole('region', { name: 'Resultado' }).getByRole('alert')).toContainText(
    'No encontramos ese código',
  );
  await expect(pub.getByRole('heading', { name: 'No encontramos ese código' })).toBeFocused();
  // Bien escrito, pero no es de una carga: lo dice el servidor. Sin las letras del inicio, se busca en las dos.
  const search = pub.getByLabel('Código de la encomienda');
  await search.fill(p.label.replace('YE-', 'YC-'));
  const asked = pub.waitForResponse('**/api/v1/public/cargo-tracking');
  await pub.getByRole('button', { name: 'Buscar' }).click();
  expect((await asked).status()).toBe(404);
  await expect(pub.getByRole('heading', { name: 'No encontramos ese código' })).toBeFocused();
  await search.fill(p.label.replace('YE-', ''));
  await pub.getByRole('button', { name: 'Buscar' }).click();
  await expect(pub.getByRole('heading', { name: 'Lista para recoger' })).toBeFocused();
  await pub.route('**/api/v1/public/tracking', (r) =>
    r.fulfill({ status: 429, json: { error: { code: 'RATE_LIMITED', message: 'Demasiadas consultas' } } }),
  );
  await pub.getByRole('button', { name: 'Buscar' }).click();
  await expect(pub.getByRole('region', { name: 'Resultado' }).getByRole('alert')).toContainText(
    'Hiciste muchas consultas seguidas.',
  );
  await expectAccessible(pub, 'seguimiento con muchas consultas');
  // El código no viaja en la dirección.
  expect(pub.url()).not.toContain('YE-');
  await ctx.close();
});

for (const mode of ['oscuro', 'movil'] as const) {
  test.describe(mode === 'oscuro' ? 'modo oscuro' : 'móvil (390 px)', () => {
    test.use(
      mode === 'oscuro'
        ? { colorScheme: 'dark' }
        : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    );
    test('entregar, sucursal de recojo y excepciones', async ({ page }) => {
      const p = await arrive(page, await parcel(page));
      await open(page, p);
      await who(page);
      await expectAccessible(page, `entregar ${mode}`);
      await expectNoHorizontalScroll(page, `entregar ${mode}`);
      await page.goto(url(`/panel/encomiendas?encomienda=${p.id}`));
      await page.getByRole('button', { name: 'Cambiar sucursal de recojo' }).click();
      await expectAccessible(page, `sucursal ${mode}`);
      await expectNoHorizontalScroll(page, `sucursal ${mode}`);
      await page.goto(url('/panel/excepciones'));
      await expect(page.getByRole('heading', { name: 'Pedidos por aprobar' })).toBeVisible();
      await expectAccessible(page, `excepciones ${mode}`);
      await expectNoHorizontalScroll(page, `excepciones ${mode}`);
      await page.getByRole('tab', { name: 'Entregas excepcionales' }).click();
      await expect(page.getByRole('heading', { name: 'Entregas excepcionales' })).toBeVisible();
      await expectNoHorizontalScroll(page, `reporte ${mode}`);
      if (CAPTURAS) await capture(page, `excepciones-${mode}`);
    });
  });
}

test('sin permisos: la sección lo explica y no se ofrece lo que no se puede', async ({ page }) => {
  let permissions = ['shipments.read'];
  await page.route('**/api/v1/auth/session', async (r) => {
    const res = await r.fetch();
    const body = (await res.json()) as { permissions: string[] };
    await r.fulfill({ response: res, json: { ...body, permissions } });
  });
  const p = await arrive(page, await parcel(page));
  await page.goto(url('/panel/entregar'));
  await expect(page.getByText(/^Tu acceso no incluye esta sección/)).toBeVisible();
  await page.goto(url(`/panel/encomiendas?encomienda=${p.id}`));
  const detail = page.getByRole('region', { name: `Encomienda ${p.label}` });
  await expect(detail).toContainText('Lista para recoger');
  for (const name of ['Cambiar sucursal de recojo', 'Cambiar la clave', 'Autorizar a otra persona'])
    await expect(detail.getByRole('button', { name })).toHaveCount(0);
  await expect(detail.getByRole('link', { name: 'Entregar' })).toHaveCount(0);
  await page.goto(url('/panel/excepciones'));
  await expect(page.getByRole('link', { name: 'Entregar' })).toHaveCount(0);
  permissions = ['shipments.read', 'shipments.deliver'];
  await page.goto(url(`/panel/encomiendas?encomienda=${p.id}`));
  await expect(detail.getByRole('link', { name: 'Entregar' })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Cambiar sucursal de recojo' })).toHaveCount(0);
});
