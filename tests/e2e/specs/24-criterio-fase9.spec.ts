import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectAccessible } from '../support/a11y';
import { E2E, hostUrl } from '../support/env';
import { renewSession } from '../support/session';

/**
 * Fase 9.7 · Criterio de aceptación con las pantallas: «Tenant solo de encomiendas operativo; PIN de 4 dígitos según la
 * regla de negocio». La empresa de 20-tarifario-almacenes tiene un plan solo con `PARCELS`. Todo por el panel, sin la API:
 * recibir en el mostrador de Pucallpa con una clave que empieza en cero, trasladar a Iquitos (cargar y despachar en el
 * escritorio, recibir en el celular), entregar con la clave (la incorrecta cuenta y lo dice) y seguirla en la página pública
 * de la empresa. La clave no queda en la página ni en el almacenamiento del navegador.
 */
test.describe.configure({ mode: 'serial' });
test.use({ storageState: '.auth/encomiendas.json', viewport: { width: 1440, height: 900 } });

const HOST = `solo-encomiendas.${E2E.baseDomain}`;
const url = (path: string) => hostUrl(HOST, path);
renewSession(hostUrl(HOST, ''), '.auth/encomiendas.json');
/** Empieza en cero: se escribe, se guarda y se verifica como 4 dígitos, no como número. */
const PIN = '0730';
const group = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const summary = (page: Page) => page.getByRole('complementary', { name: 'Resumen' });
const next = (page: Page, name: string) => summary(page).getByRole('button', { name }).click();
const rail = (page: Page) => page.getByRole('navigation', { name: 'Secciones del panel' });
/** Lo que el navegador guarda o muestra, sin los identificadores (que pueden contener cualquier cifra). */
const leftovers = (page: Page) =>
  page
    .evaluate(() =>
      JSON.stringify([
        { ...localStorage },
        { ...sessionStorage },
        location.href,
        document.documentElement.outerHTML,
        [...document.querySelectorAll('input')].map((i) => i.value),
      ]),
    )
    .then((s) => s.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ''));
const person = async (scope: Locator, p: { doc: string; names: string; last: string; phone: string }) => {
  await scope.getByLabel('Número').fill(p.doc);
  await scope.getByLabel('Nombres').fill(p.names);
  await scope.getByLabel('Apellidos').fill(p.last);
  await scope.getByLabel('Teléfono').fill(p.phone);
};

let label = '';
let packages: string[] = [];
let transfer = '';

test('el panel es de encomiendas: no ofrece vender, reservas ni embarque', async ({ page }) => {
  await page.goto(url('/panel/recibir'));
  const nav = rail(page);
  for (const name of [
    'Recibir',
    'Encomiendas',
    'Entregar',
    'Excepciones',
    'Traslados',
    'Tarifario',
    'Almacenes',
    'Salidas',
  ])
    await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
  for (const name of ['Vender', 'Reservas y boletos', 'Embarque', 'Ajustes de venta', 'Tarifas'])
    await expect(nav.getByRole('link', { name, exact: true })).toHaveCount(0);
  // Por la dirección, lo de pasajes explica que no está.
  await page.goto(url('/panel/vender'));
  await expect(page.getByRole('main')).toContainText('Tu empresa aún no tiene el módulo de pasajeros.');
});

test('recibir en Pucallpa con una clave que empieza en cero', async ({ page }) => {
  await page.goto(url('/panel/recibir'));
  await expect(page.getByLabel('Sale de')).toBeVisible();
  await page.getByLabel('Canal').selectOption({ label: 'Mostrador Agencia Malecón' });
  await page.getByLabel('Llega a').selectOption({ label: 'Agencia Centro · Iquitos' });
  for (const [n, kg] of [
    [1, '3'],
    [2, '2'],
  ] as const) {
    if (n === 2) await page.getByRole('button', { name: 'Agregar bulto' }).click();
    const b = group(page, `Bulto ${n}`);
    await b.getByLabel('Peso (kg)').fill(kg);
    await b.getByLabel('Largo (cm)').fill('30');
    await b.getByLabel('Ancho (cm)').fill('20');
    await b.getByLabel('Alto (cm)').fill('20');
  }
  await expect(summary(page)).toContainText('5 kg');
  // El precio lo calcula el servidor: sin él no se sigue.
  await expect(summary(page)).toContainText(/Total\s*S\/ \d+\.\d{2}/);
  await next(page, 'Seguir con las personas');
  await person(group(page, 'Remitente'), {
    doc: '40000731',
    names: 'Rosa',
    last: 'Pinedo',
    phone: '987654321',
  });
  await person(group(page, 'Destinatario'), {
    doc: '41110731',
    names: 'Luis',
    last: 'Vela',
    phone: '912345678',
  });
  await next(page, 'Seguir con el contenido');
  await page.getByLabel('Contenido', { exact: true }).fill('Víveres');
  await page.getByLabel('El remitente leyó y acepta la declaración').check();
  await next(page, 'Seguir con la clave y el cobro');
  // La regla de la empresa pide la clave: 4 dígitos, con el cero adelante.
  await page.getByLabel('Clave (4 dígitos)').fill(PIN);
  await expect(page.getByLabel('Clave (4 dígitos)')).toHaveValue(PIN);
  await page.getByLabel('Repite la clave').fill(PIN);
  await expectAccessible(page, 'criterio: clave y cobro');
  await next(page, 'Recibir encomienda');
  await expect(page.getByRole('heading', { name: 'Encomienda recibida' })).toBeFocused();
  await expect(page.getByText(/Entrega protegida con clave\./)).toBeVisible();
  label = (
    await page
      .getByRole('main')
      .getByText(/^YE-\w{5}-\w{5}$/)
      .first()
      .innerText()
  ).trim();
  expect(await leftovers(page)).not.toMatch(new RegExp(`\\b${PIN}\\b`));
  // Cada bulto lleva el código de la encomienda y su número.
  packages = [`${label}-01`, `${label}-02`];
});

test('trasladar a Iquitos: cargar y despachar en el escritorio, recibir en el celular', async ({ page }) => {
  await page.goto(url('/panel/traslados'));
  await page.getByRole('button', { name: 'Nuevo traslado' }).click();
  await page.getByLabel('Sale de').selectOption({ label: 'Almacén Agencia Malecón · Pucallpa' });
  await page.getByLabel('Llega a').selectOption({ label: 'Almacén Agencia Centro · Iquitos' });
  await page.getByRole('radio', { name: /En otro vehículo/ }).check();
  await page.getByLabel('Vehículo', { exact: true }).fill('Lancha de tercero «Río Ucayali»');
  await page.getByRole('button', { name: 'Crear y empezar a cargar' }).click();
  const sheet = page.getByRole('region', { name: /^TR-/ });
  await expect(sheet.getByRole('heading', { name: /^TR-/ })).toBeFocused();
  transfer = ((await sheet.getByRole('heading', { name: /^TR-/ }).textContent()) ?? '').trim();
  const scan = sheet.getByLabel('Escanea o escribe la etiqueta');
  await scan.fill(label);
  await scan.press('Enter');
  await expect(sheet.locator('caption')).toContainText('2 bultos · 5 kg');
  await sheet.getByRole('button', { name: 'Cerrar la carga' }).click();
  await expect(sheet).toContainText('Carga cerrada.');
  await sheet.getByRole('button', { name: 'Despachar' }).click();
  await expect(sheet).toContainText('Traslado despachado: va en camino.');

  // En Iquitos, con el celular (sin cámara: se escribe la etiqueta).
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url('/panel/traslados/escanear'));
  await page.getByRole('link', { name: new RegExp(`^${transfer}`) }).click();
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('0 de 2 bultos');
  for (const [i, code] of packages.entries()) {
    if ((await page.getByLabel('O escribe la etiqueta').count()) === 0)
      await page.getByRole('button', { name: 'Escribir la etiqueta' }).click();
    await page.getByLabel('O escribe la etiqueta').fill(code);
    await page.getByRole('button', { name: 'Recibir', exact: true }).click();
    await expect(page.getByRole('heading', { name: code })).toBeFocused();
    await expect(page.getByRole('banner').getByRole('status')).toHaveText(`${i + 1} de 2 bultos`);
  }
  await page.getByRole('navigation', { name: 'Traslado' }).getByRole('button', { name: 'Cerrar' }).click();
  await page.getByRole('button', { name: 'Cerrar la recepción' }).click();
  await expect(page.getByRole('heading', { name: 'Recepción cerrada' })).toBeFocused();
});

test('entregar en Iquitos con la clave: la incorrecta cuenta y lo dice; la correcta entrega', async ({
  page,
}) => {
  await page.goto(url('/panel/entregar'));
  await expect(page.getByText('Mostrador · Agencia Centro')).toBeVisible();
  await page
    .getByRole('region', { name: 'Listas para recoger en Agencia Centro' })
    .getByRole('button', { name: label })
    .click();
  const card = page.getByRole('region', { name: label });
  await expect(card.getByRole('heading', { name: label })).toBeFocused();
  await card.getByLabel('Número').fill('41110731');
  await card.getByLabel('Nombres').fill('Luis');
  await card.getByLabel('Apellidos').fill('Vela');
  const key = card.getByLabel('La escribe quien recoge');
  // Sin el cero no es la clave: no se envía ni gasta un intento.
  await key.fill('730');
  await card.getByRole('button', { name: 'Entregar 2 bultos' }).click();
  await expect(card.getByRole('alert')).toContainText('La clave son 4 dígitos');
  await key.fill('0731');
  await card.getByRole('button', { name: 'Entregar 2 bultos' }).click();
  await expect(card.getByRole('alert')).toContainText(/La clave no es correcta\. Quedan \d+ de \d+ intentos/);
  await expect(key).toHaveValue('');
  await key.fill(PIN);
  await card.getByRole('button', { name: 'Entregar 2 bultos' }).click();
  await expect(card.getByRole('status').first()).toContainText('Entregada a Luis Vela');
  await expect(card).toContainText('Clave y documento');
  await expectAccessible(page, 'criterio: entregada');
  expect(await leftovers(page)).not.toMatch(new RegExp(`\\b${PIN}\\b`));
});

test('la página pública de la empresa la muestra entregada, sin nombres', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const pub = await ctx.newPage();
  await pub.goto(url('/seguimiento'));
  await pub.getByLabel('Código de la encomienda').fill(label);
  await pub.getByRole('button', { name: 'Buscar' }).click();
  const result = pub.getByRole('region', { name: 'Resultado' });
  await expect(result.getByRole('heading', { name: 'Entregada' })).toBeFocused();
  await expect(result).toContainText(`Pucallpa → Iquitos · ${label}`);
  const history = result.getByRole('list', { name: 'Historial' });
  for (const step of ['Entregada', 'Lista para recoger', 'En camino', 'Recibida'])
    await expect(history).toContainText(step);
  await expect(pub.locator('body')).not.toContainText(/Pinedo|Rosa|Luis|Vela|Víveres|0730/);
  await ctx.close();
});
