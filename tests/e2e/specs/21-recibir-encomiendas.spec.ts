import { writeFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { CAPTURAS, capture } from '../support/capture';
import { E2E, hostUrl } from '../support/env';
import { renewSession } from '../support/session';

/**
 * Fase 9.6b · Recibir encomienda, Encomiendas (búsqueda y ficha) e impresos, con la empresa solo de encomiendas que deja
 * 20-tarifario-almacenes:
 *  - recibir: cada paso con sus errores, precio vivo, pago mixto, pago en destino, RUC, precio que cambia antes de recibir;
 *  - la clave no queda en la página, en el almacenamiento ni en la dirección;
 *  - buscar por código, etiqueta de bulto, documento, sucursal y estado; ver datos, autorizar y quitar, cambiar la clave
 *    (con y sin otra persona que apruebe), devolver y anular;
 *  - etiquetas y constancia en 80 mm y A4 (tamaño y páginas del PDF), sin clave, documentos ni teléfonos;
 *  - axe (WCAG 2.1 AA), teclado, modo oscuro y 390 px sin desplazamiento horizontal; sin permisos.
 */
test.describe.configure({ mode: 'serial' });
test.use({ storageState: '.auth/encomiendas.json', viewport: { width: 1440, height: 900 } });

const HOST = `solo-encomiendas.${E2E.baseDomain}`;
const PIN = '4821';
const url = (path: string) => hostUrl(HOST, path);
renewSession(hostUrl(HOST, ''), '.auth/encomiendas.json');
const main = (page: Page) => page.getByRole('main');
const group = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const summary = (page: Page) => page.getByRole('complementary', { name: 'Resumen' });

async function api<T>(page: Page, method: 'POST' | 'PUT' | 'GET', path: string, body?: unknown): Promise<T> {
  const csrf = (await page.context().cookies(hostUrl(HOST))).find(
    (c) => c.name === '__Host-yebo_csrf',
  )?.value;
  const res = await page.request.fetch(url(path), {
    method,
    data: body,
    headers: { 'X-CSRF-Token': csrf ?? '' },
  });
  if (!res.ok()) throw new Error(`${path} → ${res.status()}: ${await res.text()}`);
  return (await res.json()) as T;
}
/** Páginas y tamaño (mm) del PDF que saldría por la impresora. */
async function printed(page: Page, name: string) {
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  if (CAPTURAS) writeFileSync(`capturas/encomienda-${name}.pdf`, pdf);
  const text = pdf.toString('latin1');
  const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/.exec(text);
  return {
    pages: (text.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length,
    mm: [box?.[1], box?.[2]].map((pt) => Math.round((Number(pt) * 25.4) / 72)),
  };
}
const pack = async (scope: Locator, kg: string, sides?: [string, string, string]) => {
  await scope.getByLabel('Peso (kg)').fill(kg);
  if (!sides) return;
  await scope.getByLabel('Largo (cm)').fill(sides[0]);
  await scope.getByLabel('Ancho (cm)').fill(sides[1]);
  await scope.getByLabel('Alto (cm)').fill(sides[2]);
};
const person = async (
  scope: Locator,
  p: { type?: string; doc: string; names: string; last?: string; phone: string },
) => {
  if (p.type) await scope.getByLabel('Documento').selectOption(p.type);
  await scope.getByLabel('Número').fill(p.doc);
  await scope.getByLabel(p.type === 'RUC' ? 'Razón social' : 'Nombres').fill(p.names);
  if (p.last) await scope.getByLabel('Apellidos').fill(p.last);
  await scope.getByLabel('Teléfono').fill(p.phone);
};
const openCounter = async (page: Page) => {
  await page.goto(url('/panel/recibir'));
  await expect(page.getByLabel('Sale de')).toBeVisible();
  await page.getByLabel('Canal').selectOption({ label: 'Mostrador Agencia Malecón' });
};
const next = (page: Page, name: string) => summary(page).getByRole('button', { name }).click();

let label = '';
let first = '';
let second = '';

test('recibir: cada paso con sus errores, pago mixto y la clave que no queda', async ({ page }) => {
  await openCounter(page);
  const rail = page.getByRole('navigation', { name: 'Secciones del panel' });
  await expect(rail.getByRole('link', { name: 'Recibir' })).toHaveAttribute('aria-current', 'page');
  await expect(rail.getByRole('link', { name: 'Encomiendas', exact: true })).toBeVisible();
  // El mostrador fija el origen; el único destino y tarifario ya vienen puestos.
  await expect(page.getByLabel('Sale de').getByRole('option')).toHaveCount(1);
  await expect(page.getByLabel('Sale de')).toContainText('Agencia Malecón · Pucallpa');
  await expect(page.getByLabel('Llega a')).toContainText('Agencia Centro · Iquitos');
  await expectAccessible(page, 'recibir: trayecto');

  const one = group(page, 'Bulto 1');
  await expect(one.getByRole('option', { name: 'Combustibles (no se recibe)' })).toBeDisabled();
  // Sin medidas no hay precio: el navegador las pide y no se avanza.
  await pack(one, '4');
  await expect(summary(page).getByText(/Faltan las medidas del bulto 1/)).toBeVisible();
  await next(page, 'Seguir con las personas');
  await expect(page.getByRole('heading', { name: 'Trayecto y bultos' })).toBeVisible();
  await pack(one, '4', ['60', '40', '40']);
  await expect(one.getByText('Cuenta 16 kg por su volumen: pesa 4 kg')).toBeVisible();
  await expect(summary(page).getByText('S/ 40.00', { exact: true }).last()).toBeVisible();
  await one.getByLabel('Descripción (opcional)').fill('Caja de ropa');
  await page.getByRole('button', { name: 'Repetir el último' }).click();
  await expect(group(page, 'Bulto 2').getByLabel('Descripción (opcional)')).toHaveValue('Caja de ropa');
  await page.getByRole('button', { name: 'Agregar bulto' }).click();
  await page.getByRole('button', { name: 'Quitar bulto 3' }).click();
  await expect(group(page, 'Bulto 3')).toHaveCount(0);
  const two = group(page, 'Bulto 2');
  await pack(two, '12,5', ['30', '30', '40']);
  await two.getByLabel('Descripción (opcional)').fill('Saco');
  await expect(two.getByText('Cuenta 12.5 kg: pesa lo mismo o más que su volumen (6 kg)')).toBeVisible();
  await expect(summary(page)).toContainText('28.5 kg');
  await expect(summary(page)).toContainText('Precio por kg');
  if (CAPTURAS) await capture(page, 'recibir-trayecto');
  await next(page, 'Seguir con las personas');

  await expect(page.getByRole('heading', { name: 'Personas' })).toBeFocused();
  await person(group(page, 'Remitente'), { doc: '123', names: 'Rosa', last: 'Pinedo', phone: '987654321' });
  await person(group(page, 'Destinatario'), {
    doc: '41111111',
    names: 'Luis',
    last: 'Tello',
    phone: '912345678',
  });
  await next(page, 'Seguir con el contenido');
  await expect(page.getByRole('alert').filter({ hasText: 'Remitente: DNI' })).toBeVisible();
  await expectAccessible(page, 'recibir: personas con error');
  await group(page, 'Remitente').getByLabel('Número').fill('40000001');
  await expect(page.getByRole('alert').filter({ hasText: 'Remitente' })).toHaveCount(0);
  await next(page, 'Seguir con el contenido');

  await expect(page.getByText('No se recibe: Combustibles.')).toBeVisible();
  await page.getByLabel('Contenido', { exact: true }).fill('Ropa y zapatos');
  await page.getByLabel(/^Valor declarado/).fill('650');
  await next(page, 'Seguir con la clave y el cobro');
  await expect(page.getByRole('alert').filter({ hasText: 'aceptar la declaración' })).toBeVisible();
  await page.getByLabel('El remitente leyó y acepta la declaración').check();
  await expectAccessible(page, 'recibir: contenido');
  if (CAPTURAS) await capture(page, 'recibir-contenido');
  await next(page, 'Seguir con la clave y el cobro');

  await page.getByLabel('Clave (4 dígitos)').fill('48a2x1');
  await expect(page.getByLabel('Clave (4 dígitos)')).toHaveValue(PIN);
  await page.getByLabel('Repite la clave').fill('4822');
  await next(page, 'Recibir encomienda');
  await expect(page.getByRole('alert').filter({ hasText: 'no son iguales' })).toBeVisible();
  await page.getByLabel('Repite la clave').fill(PIN);
  // Pago mixto: 50 en efectivo y el resto con Yape.
  const pay1 = group(page, 'Pago 1');
  await expect(pay1.getByLabel('Monto (S/)')).toHaveValue(/^71\./);
  await pay1.getByLabel('Monto (S/)').fill('50');
  await next(page, 'Recibir encomienda');
  await expect(page.getByRole('alert').filter({ hasText: 'Los pagos suman S/ 50.00' })).toBeVisible();
  await page.getByRole('button', { name: 'Agregar otro medio' }).click();
  await group(page, 'Pago 2').getByLabel('N.º de operación').fill('00123');
  await expect(page.getByText('Cubierto: S/ 71.30 de S/ 71.30, completo')).toBeVisible();
  await expectAccessible(page, 'recibir: clave y cobro');
  if (CAPTURAS) await capture(page, 'recibir-cobro');
  // Volver no pierde lo escrito.
  await page.getByRole('button', { name: 'Volver', exact: true }).click();
  await expect(page.getByLabel('Contenido', { exact: true })).toHaveValue('Ropa y zapatos');
  await next(page, 'Seguir con la clave y el cobro');
  await next(page, 'Recibir encomienda');

  await expect(page.getByRole('heading', { name: 'Encomienda recibida' })).toBeFocused();
  label = (
    await main(page)
      .getByText(/^YE-\w{5}-\w{5}$/)
      .first()
      .innerText()
  ).trim();
  await expect(page.getByText(/Entrega protegida con clave\./)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Imprimir etiquetas (2)' })).toHaveAttribute(
    'target',
    '_blank',
  );
  await expectAccessible(page, 'recibir: listo');
  if (CAPTURAS) await capture(page, 'recibir-listo');
  // La clave no queda en ningún sitio de la página.
  const left = await page.evaluate(() =>
    JSON.stringify([
      { ...localStorage },
      { ...sessionStorage },
      location.href,
      document.documentElement.outerHTML,
      [...document.querySelectorAll('input')].map((i) => i.value),
    ]),
  );
  expect(left.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '')).not.toMatch(new RegExp(`\\b${PIN}\\b`));
  const href = await page.getByRole('link', { name: 'Imprimir constancia' }).getAttribute('href');
  first = new URL(href ?? '', 'https://x.test').searchParams.get('encomienda') ?? '';

  await page.getByRole('button', { name: 'Recibir otra' }).click();
  await expect(page.getByRole('heading', { name: 'Trayecto y bultos' })).toBeVisible();
  await expect(group(page, 'Bulto 1').getByLabel('Peso (kg)')).toHaveValue('');
});

test('recibir: RUC, pago en destino y el precio que cambia antes de recibir', async ({ page }) => {
  await openCounter(page);
  await pack(group(page, 'Bulto 1'), '10', ['20', '20', '20']);
  await expect(summary(page)).toContainText('S/ 25.00');
  await next(page, 'Seguir con las personas');
  await person(group(page, 'Remitente'), {
    type: 'RUC',
    doc: '20100047218',
    names: 'Comercial Ucayali S.A.C.',
    phone: '961000000',
  });
  await expect(group(page, 'Remitente').getByLabel('Apellidos')).toHaveCount(0);
  await person(group(page, 'Destinatario'), {
    doc: '41111111',
    names: 'Luis',
    last: 'Tello',
    phone: '912345678',
  });
  await next(page, 'Seguir con el contenido');
  await page.getByLabel('Contenido', { exact: true }).fill('Repuestos');
  await page.getByLabel('El remitente leyó y acepta la declaración').check();
  await next(page, 'Seguir con la clave y el cobro');
  await page.getByLabel('Clave (4 dígitos)').fill('7730');
  await page.getByLabel('Repite la clave').fill('7730');
  await page.getByRole('radio', { name: /El destinatario, al recoger/ }).check();
  await expect(group(page, 'Pago 1')).toHaveCount(0);

  // Mientras tanto, otra persona publica un precio nuevo.
  const tables = await api<{ tables: { id: string }[] }>(page, 'GET', '/api/v1/rate-tables');
  const table = tables.tables[0]?.id as string;
  const v1 = await api<Record<string, unknown> & { rules: Record<string, unknown>[] }>(
    page,
    'GET',
    `/api/v1/rate-tables/${table}/versions/1`,
  );
  const draft = await api<{ version: number; revision: number }>(
    page,
    'PUT',
    `/api/v1/rate-tables/${table}/draft`,
    {
      revision: null,
      draft: {
        chargeBasis: v1.chargeBasis,
        volumetricFactor: v1.volumetricFactor,
        weightStep: v1.weightStep,
        volumeStep: v1.volumeStep,
        amountStep: v1.amountStep,
        minCharge: v1.minCharge,
        rules: v1.rules.map(({ id: _id, ...r }) =>
          r.pricePerKg === '2.50' ? { ...r, pricePerKg: '2.60' } : r,
        ),
      },
    },
  );
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
  await api(page, 'POST', `/api/v1/rate-tables/${table}/draft/publish`, {
    revision: draft.revision,
    validFrom: today,
  });
  await next(page, 'Recibir encomienda');
  await expect(main(page).getByRole('alert').first()).toContainText(/precio|total/i);
  await expect(summary(page)).toContainText('S/ 26.00');
  await expect(page.getByLabel('Clave (4 dígitos)')).toHaveValue('7730');
  await next(page, 'Recibir encomienda');
  await expect(page.getByText(/Por cobrar al recoger: S\/ 26\.00\./)).toBeVisible();
  const href = await page.getByRole('link', { name: 'Imprimir constancia' }).getAttribute('href');
  second = new URL(href ?? '', 'https://x.test').searchParams.get('encomienda') ?? '';
});

test('buscar: código, etiqueta de bulto, documento, sucursal, estado y limpiar', async ({ page }) => {
  await page.goto(url('/panel/encomiendas'));
  const table = page.getByRole('region', { name: 'Encomiendas encontradas' });
  await expect(table.getByRole('row')).toHaveCount(3);
  await expectAccessible(page, 'encomiendas');
  // Lector tipo teclado: escribe la etiqueta del bulto y pulsa Enter.
  await page.getByLabel('Código').fill(`${label}-02`.toLowerCase());
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: `Encomienda ${label}` })).toBeFocused();
  await expect(table.getByRole('row')).toHaveCount(2);
  await page.getByLabel('Código').fill('YE-AAAAA-AAAAA');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Ese código no es válido' })).toBeVisible();
  await page.getByRole('button', { name: 'Limpiar' }).click();
  await expect(table.getByRole('row')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: `Encomienda ${label}` })).toHaveCount(0);

  await page.getByLabel('Documento').selectOption('RUC');
  await page.getByLabel('Número').fill('20100047218');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table).toContainText('Comercial Ucayali S.A.C.');
  await expect(table).toContainText('S/ 26.00 por cobrar');
  await page.getByRole('button', { name: 'Limpiar' }).click();
  await page.getByLabel('Sucursal').selectOption('Llega a Agencia Centro');
  await page.getByLabel('Estado').selectOption('Recibida');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(table.getByRole('row')).toHaveCount(3);
  await page.getByLabel('Estado').selectOption('Entregada');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByText('No se encontró ninguna encomienda con esa búsqueda.')).toBeVisible();
  // Sin cámara, se dice qué hacer; Esc cierra.
  await page.getByRole('button', { name: 'Escanear etiqueta' }).click();
  await expectAccessible(page, 'escanear etiqueta');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('ficha: datos, autorizar y quitar, y cambiar la clave', async ({ page }) => {
  await page.goto(url(`/panel/encomiendas?encomienda=${first}`));
  const sheet = page.getByRole('region', { name: `Encomienda ${label}` });
  await expect(sheet.getByRole('list', { name: 'Bultos' })).toContainText(`${label}-02`);
  await expect(sheet).toContainText('60×40×40 cm');
  await expect(sheet).toContainText(/Efectivo S\/ 50\.00 y Yape S\/ 21\./);
  await expect(sheet).not.toContainText('40000001');
  await expect(sheet).not.toContainText('987654321');
  await expectAccessible(page, 'ficha');
  if (CAPTURAS) await capture(page, 'ficha');

  await sheet.getByRole('button', { name: 'Ver documento o teléfono' }).click();
  await expect(page.getByRole('heading', { name: 'Ver documento o teléfono' })).toBeFocused();
  await sheet.getByRole('button', { name: 'Ver', exact: true }).click();
  await expect(sheet).toContainText('912345678');
  await expectAccessible(page, 'ver datos');
  // Cambiar de persona oculta lo que se veía.
  await sheet.getByLabel('De quién').selectOption('Remitente');
  await expect(sheet).not.toContainText('912345678');
  // Esc vuelve a la ficha, con el foco en su título.
  await sheet.getByRole('checkbox', { name: 'Documento' }).focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: `Encomienda ${label}` })).toBeFocused();

  await sheet.getByRole('button', { name: 'Autorizar a otra persona' }).click();
  await group(page, 'Remitente').getByLabel('Número').fill('40000009');
  const who = group(page, 'Quién podrá recoger');
  await who.getByLabel('Número').fill('42222222');
  await who.getByLabel('Nombres').fill('Ana');
  await who.getByLabel('Apellidos').fill('Ríos');
  await sheet.getByRole('button', { name: 'Autorizar', exact: true }).click();
  await expect(sheet.getByRole('alert')).toBeVisible();
  await group(page, 'Remitente').getByLabel('Número').fill('40000001');
  await expectAccessible(page, 'autorizar');
  await sheet.getByRole('button', { name: 'Autorizar', exact: true }).click();
  await expect(sheet.getByText('Ana Ríos ya puede recoger.')).toBeVisible();
  await expect(page.getByRole('heading', { name: `Encomienda ${label}` })).toBeFocused();
  await sheet.getByRole('button', { name: 'Quitar a Ana Ríos' }).click();
  await group(page, 'Remitente').getByLabel('Número').fill('40000001');
  await sheet.getByRole('button', { name: 'Quitar', exact: true }).click();
  await expect(sheet.getByText('Ana Ríos ya no puede recoger.')).toBeVisible();
  await expect(sheet).toContainText('Nadie más');

  // Cambiar la clave: con quien puede hacerlo sin otra persona.
  const settings = await api<Record<string, unknown>>(page, 'GET', '/api/v1/delivery-settings');
  const fourEyes = (on: boolean) =>
    api(page, 'PUT', '/api/v1/delivery-settings', { ...settings, pinResetFourEyes: on });
  await fourEyes(false);
  await page.reload();
  await sheet.getByRole('button', { name: 'Cambiar la clave' }).click();
  await group(page, 'Remitente').getByLabel('Número').fill('40000001');
  await page.getByLabel('Clave nueva (4 dígitos)').fill('9173');
  await page.getByLabel('Repite la clave').fill('9173');
  await page.getByLabel('Motivo').fill('La olvidó');
  await expectAccessible(page, 'cambiar la clave');
  await sheet.getByRole('button', { name: 'Cambiar la clave' }).click();
  await expect(sheet.getByText('Clave cambiada. La anterior ya no vale.')).toBeVisible();
  await expect(page.getByText('9173')).toHaveCount(0);

  // Con otra persona que aprueba: se pide, se espera y solo entonces se escribe.
  await fourEyes(true);
  await page.reload();
  await sheet.getByRole('button', { name: 'Cambiar la clave' }).click();
  await expect(page.getByLabel('Clave nueva (4 dígitos)')).toHaveCount(0);
  await page.getByLabel('Motivo').fill('La perdió');
  await sheet.getByRole('button', { name: 'Pedir aprobación' }).click();
  await expect(sheet.getByText(/Falta que otra persona lo apruebe/)).toBeVisible();
  await sheet.getByRole('button', { name: 'Comprobar la aprobación' }).click();
  await expect(sheet.getByText(/Falta que otra persona lo apruebe/)).toBeVisible();
  await expectAccessible(page, 'cambiar la clave: en espera');
  // La aprueba otra persona (la pantalla llega en la 9.6d): se simula su respuesta y se mira lo que se envía.
  await page.route('**/api/v1/shipment-authorizations', async (r) => {
    const res = await r.fetch();
    const body = (await res.json()) as { authorizations: { approvals: unknown[] }[] };
    for (const a of body.authorizations)
      a.approvals = [
        {
          level: 1,
          approvedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      ];
    await r.fulfill({ response: res, json: body });
  });
  await sheet.getByRole('button', { name: 'Comprobar la aprobación' }).click();
  await expect(sheet.getByText(/^Aprobado\./)).toBeVisible();
  await group(page, 'Remitente').getByLabel('Número').fill('40000001');
  await page.getByLabel('Clave nueva (4 dígitos)').fill('6604');
  await page.getByLabel('Repite la clave').fill('6604');
  const sent = page.waitForRequest('**/pin-reset');
  await sheet.getByRole('button', { name: 'Cambiar la clave' }).click();
  const asked = (await sent).postDataJSON() as { authorizationId: string; reason: string };
  expect(asked.authorizationId).toMatch(/^[0-9a-f-]{36}$/);
  expect(asked.reason).toBe('La perdió');
  // La API no se deja engañar: nadie lo aprobó.
  await expect(sheet.getByRole('alert')).toContainText('Falta la aprobación');
});

test('ficha: en camino no se devuelve ni se anula; al llegar se devuelve; lo recibido por error se anula', async ({
  page,
}) => {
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
  await api(page, 'POST', `/api/v1/transfers/${t.id}/packages`, { code: label });
  await api(page, 'POST', `/api/v1/transfers/${t.id}/ready`);
  await api(page, 'POST', `/api/v1/transfers/${t.id}/dispatch`);
  await page.goto(url(`/panel/encomiendas?encomienda=${first}`));
  const sheet = page.getByRole('region', { name: `Encomienda ${label}` });
  await expect(sheet).toContainText('Devolver o anular no está disponible: va en camino.');
  await expect(sheet.getByRole('button', { name: 'Devolver al remitente' })).toHaveCount(0);
  await expect(sheet.getByRole('list', { name: 'Traslados' })).toContainText('Camión propio');
  await expect(sheet.getByRole('list', { name: 'Seguimiento' }).getByRole('listitem').first()).toContainText(
    'En camino',
  );
  if (CAPTURAS) await capture(page, 'ficha-en-camino');
  for (const n of ['01', '02'])
    await api(page, 'POST', `/api/v1/transfers/${t.id}/receive`, {
      code: `${label}-${n}`,
      condition: n === '01' ? 'OK' : 'DAMAGED',
      notes: n === '01' ? null : 'Caja mojada',
    });
  await api(page, 'POST', `/api/v1/transfers/${t.id}/close`);
  await page.reload();
  await expect(sheet.getByRole('list', { name: 'Incidencias' })).toContainText('Caja mojada');
  await expect(sheet.getByRole('button', { name: 'Anular la recepción' })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Devolver al remitente' }).click();
  await expect(sheet).toContainText('están juntos en Almacén Agencia Centro');
  const sender = group(page, 'Remitente, en persona');
  await expect(sender.getByLabel('Nombres')).toHaveValue('Rosa');
  await sender.getByLabel('Número').fill('40000001');
  await page.getByLabel('Motivo').fill('Nadie la recogió');
  await expectAccessible(page, 'devolver');
  await sheet.getByRole('button', { name: 'Devolver 2 bultos' }).click();
  await expect(sheet.getByText('Encomienda devuelta al remitente.')).toBeVisible();
  await expect(sheet.getByText(/^Devuelta a Rosa Pinedo/)).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Devolver al remitente' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Encomiendas encontradas' })).toContainText('Devuelta');

  // La segunda, de una empresa: devolver pide a quien la recibe; aquí se anula.
  await page.goto(url(`/panel/encomiendas?encomienda=${second}`));
  await page.getByRole('button', { name: 'Devolver al remitente' }).click();
  await expect(group(page, 'Quién la recibe por la empresa').getByLabel('Documento')).not.toContainText(
    'RUC',
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Anular la recepción' }).click();
  await expect(page.getByText('No se cobró nada. Su clave queda sin efecto.')).toBeVisible();
  await page.getByLabel('Motivo').fill('Se recibió por error');
  await expectAccessible(page, 'anular');
  await page.getByRole('button', { name: 'Anular recepción' }).click();
  await expect(page.getByText('Recepción anulada.', { exact: true })).toBeVisible();
  await expect(page.getByText(/Motivo: Se recibió por error/)).toBeVisible();
});

test('impresos: etiquetas y constancia en 80 mm y A4, sin datos que no deben ir', async ({ page }) => {
  const print = (que: string) => url(`/panel/encomiendas/imprimir?encomienda=${first}&que=${que}`);
  await page.goto(print('etiquetas'));
  await expect(page.getByRole('article', { name: `Etiqueta ${label}-01` })).toBeVisible();
  await expectAccessible(page, 'etiquetas');
  expect(await printed(page, 'etiquetas-80')).toEqual({ pages: 2, mm: [80, 84] });
  if (CAPTURAS) await capture(page, 'etiquetas-80');
  await page.getByLabel('Bultos').selectOption(`${label}-02`);
  expect((await printed(page, 'etiqueta-una')).pages).toBe(1);
  await page.getByLabel('Bultos').selectOption('');
  await page.getByLabel('Formato').selectOption('Hoja A4');
  expect(await printed(page, 'etiquetas-a4')).toEqual({ pages: 1, mm: [210, 297] });
  if (CAPTURAS) await capture(page, 'etiquetas-a4');
  // El formato se recuerda en esta caja, por impreso.
  await page.reload();
  await expect(page.getByLabel('Formato')).toHaveValue('a4');
  const banned = async () => {
    const text = await page.locator('article').allInnerTexts();
    for (const secret of [PIN, '9173', '40000001', '41111111', '987654321', '912345678'])
      expect(text.join(' ')).not.toContain(secret);
  };
  await banned();
  await page.goto(print('constancia'));
  await expect(page.getByLabel('Formato')).toHaveValue('80');
  const receipt = page.getByRole('article', { name: `Constancia ${label}` });
  await expect(receipt).toContainText('Se entrega con la clave y el documento.');
  await expect(receipt).toContainText('Solo Encomiendas S.A.C.');
  await banned();
  const roll = await printed(page, 'constancia-80');
  expect([roll.pages, roll.mm[0]]).toEqual([1, 80]);
  if (CAPTURAS) await capture(page, 'constancia-80');
  await page.getByLabel('Formato').selectOption('Hoja A4');
  await expect(receipt).toContainText('28.5 kg × S/ 2.50');
  await banned();
  expect(await printed(page, 'constancia-a4')).toEqual({ pages: 1, mm: [210, 297] });
  await expectAccessible(page, 'constancia A4');
  if (CAPTURAS) await capture(page, 'constancia-a4');

  // Con textos largos y muchos bultos, nada se corta.
  await page.route(`**/api/v1/shipments/${first}`, async (r) => {
    const res = await r.fetch();
    const body = (await res.json()) as Record<string, unknown> & {
      packages: Record<string, unknown>[];
      destination: object;
      recipient: object;
    };
    const base = body.packages[0] ?? {};
    body.packages = Array.from({ length: 13 }, (_, i) => ({
      ...base,
      id: `b${i}`,
      seq: i + 1,
      label: `${label}-${String(i + 1).padStart(2, '0')}`,
      description: 'Caja de repuestos para motor fuera de borda con accesorios',
    }));
    body.destination = {
      ...body.destination,
      name: 'Agencia Puerto Principal',
      locationName: 'San Juan Bautista de Maynas',
    };
    body.recipient = {
      ...body.recipient,
      givenNames: 'María del Carmen Guadalupe',
      lastNames: 'Vásquez Panduro de Shupingahua',
    };
    await r.fulfill({ response: res, json: body });
  });
  for (const [que, format, pages] of [
    ['etiquetas', '80', 13],
    ['etiquetas', 'a4', 3],
    ['constancia', '80', 1],
    ['constancia', 'a4', null],
  ] as const) {
    await page.goto(print(que));
    await page.getByLabel('Formato').selectOption(format);
    await expect(page.locator('article').first()).toBeVisible();
    const out = await printed(page, `largo-${que}-${format}`);
    if (pages !== null) expect([que, format, out.pages]).toEqual([que, format, pages]);
    else expect(out.pages).toBeLessThanOrEqual(2);
    const cut = await page.getByRole('region', { name: 'Vista previa de la impresión' }).evaluate((root) =>
      [...root.querySelectorAll<HTMLElement>('div, article, dd, strong, span')]
        .filter((e) => getComputedStyle(e).overflow !== 'visible')
        .filter((e) => e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2)
        .filter((e) => !/\d/.test(getComputedStyle(e).webkitLineClamp))
        .map(
          (e) =>
            `${e.tagName} ${e.className.slice(0, 50)} ${e.scrollHeight}/${e.clientHeight} ${e.scrollWidth}/${e.clientWidth}`,
        ),
    );
    expect([que, format, cut]).toEqual([que, format, []]);
    if (CAPTURAS) await capture(page, `largo-${que}-${format}`);
  }
});

test('escanear: el QR impreso de un bulto abre su encomienda; sin permiso se explica', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ storageState: '.auth/encomiendas.json' });
  const page = await ctx.newPage();
  await page.goto(url(`/panel/encomiendas/imprimir?encomienda=${first}&que=etiquetas`));
  const svg = page.getByRole('img', { name: `QR del bulto ${label}-02` }).first();
  await expect(svg).toBeVisible();
  const qr = await svg.evaluate((e) => {
    const copy = e.cloneNode(true) as SVGElement;
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    copy.setAttribute('width', '500');
    copy.setAttribute('height', '500');
    copy.removeAttribute('class');
    return copy.outerHTML;
  });
  // Una cámara simulada que solo muestra ese QR.
  await page.addInitScript((svgText) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const c = canvas.getContext('2d') as CanvasRenderingContext2D;
    const img = new Image();
    img.src = `data:image/svg+xml;base64,${btoa(svgText)}`;
    setInterval(() => {
      c.fillStyle = '#fff';
      c.fillRect(0, 0, 1280, 720);
      if (img.complete) c.drawImage(img, 390, 110, 500, 500);
    }, 60);
    navigator.mediaDevices.getUserMedia = () =>
      location.search.includes('sinpermiso')
        ? Promise.reject(new DOMException('no', 'NotAllowedError'))
        : Promise.resolve(canvas.captureStream(15));
  }, qr);
  await page.goto(url('/panel/encomiendas'));
  await page.getByRole('button', { name: 'Escanear etiqueta' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: `Encomienda ${label}` })).toBeFocused();
  await expect(page.getByLabel('Código')).toHaveValue(`${label}-02`);
  await page.goto(url('/panel/encomiendas?sinpermiso=1'));
  await page.getByRole('button', { name: 'Escanear etiqueta' }).click();
  await expect(page.locator('dialog[open]')).toContainText('escribe el código que está debajo del QR');
  await expectAccessible(page, 'escanear sin permiso');
  await ctx.close();
});

for (const scheme of ['dark', 'light'] as const) {
  const name = scheme === 'dark' ? 'oscuro' : 'móvil';
  test(`${scheme === 'dark' ? 'modo oscuro' : 'móvil (390 px)'}: recibir, encomiendas e impresos`, async ({
    page,
  }) => {
    if (scheme === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
    else await page.setViewportSize({ width: 390, height: 844 });
    const check = async (what: string) => {
      if (scheme === 'light') await expectNoHorizontalScroll(page, `${what} en ${name}`);
      await expectAccessible(page, `${what} en ${name}`);
      if (CAPTURAS) await capture(page, `${what}-${name}`);
    };
    await openCounter(page);
    await pack(group(page, 'Bulto 1'), '4', ['60', '40', '40']);
    await expect(group(page, 'Bulto 1').getByText(/^Cuenta 16 kg/)).toBeVisible();
    await expect(summary(page)).toContainText('S/ 41.60');
    await check('recibir-1');
    await next(page, 'Seguir con las personas');
    await person(group(page, 'Remitente'), {
      doc: '40000001',
      names: 'Rosa',
      last: 'Pinedo',
      phone: '987654321',
    });
    await person(group(page, 'Destinatario'), {
      doc: '41111111',
      names: 'Luis',
      last: 'Tello',
      phone: '912345678',
    });
    await check('recibir-2');
    await next(page, 'Seguir con el contenido');
    await page.getByLabel('Contenido', { exact: true }).fill('Ropa');
    await page.getByLabel('El remitente leyó y acepta la declaración').check();
    await check('recibir-3');
    await next(page, 'Seguir con la clave y el cobro');
    await page.getByRole('button', { name: 'Agregar otro medio' }).click();
    await check('recibir-4');
    await page.goto(url(`/panel/encomiendas?encomienda=${first}`));
    await expect(page.getByRole('heading', { name: `Encomienda ${label}` })).toBeVisible();
    await check('encomiendas');
    await page.goto(url(`/panel/encomiendas/imprimir?encomienda=${first}&que=constancia`));
    await expect(page.locator('article').first()).toBeVisible();
    await check('constancia');
  });
}

test('sin permisos: la sección lo explica y no se ofrece lo que no se puede', async ({ page }) => {
  let permissions = ['shipments.read'];
  await page.route('**/api/v1/auth/session', async (r) => {
    const res = await r.fetch();
    const body = (await res.json()) as { permissions: string[] };
    await r.fulfill({ response: res, json: { ...body, permissions } });
  });
  await page.goto(url(`/panel/encomiendas?encomienda=${second}`));
  await expect(page.getByRole('heading', { name: /^Encomienda YE-/ })).toBeVisible();
  for (const name of [
    'Ver documento o teléfono',
    'Autorizar a otra persona',
    'Cambiar la clave',
    'Anular la recepción',
  ])
    await expect(page.getByRole('button', { name })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Recibir encomienda' })).toHaveCount(0);
  await page.goto(url('/panel/recibir'));
  await expect(page.getByText(/^Tu acceso no incluye esta sección/)).toBeVisible();
  // Quien recibe sin poder ver las encomiendas llega al mostrador, no a la lista.
  permissions = ['shipments.receive'];
  await page.goto(url('/panel/recibir'));
  await expect(page.getByLabel('Sale de')).toBeVisible();
  await page.goto(url('/panel/encomiendas'));
  await expect(page.getByText(/^Tu acceso no incluye esta sección/)).toBeVisible();
});

test('mostrador sin lo necesario: se explica qué falta', async ({ page }) => {
  for (const [key, text] of [
    ['channels', /^No tienes un mostrador/],
    ['origins', /^Ninguna sucursal recibe/],
    ['destinations', /^En ninguna sucursal se recogen/],
    ['rateTables', /^Ningún tarifario/],
  ] as const) {
    await page.unroute('**/api/v1/shipment-desk');
    await page.route('**/api/v1/shipment-desk', async (r) => {
      const res = await r.fetch();
      await r.fulfill({ response: res, json: { ...((await res.json()) as object), [key]: [] } });
    });
    await page.goto(url('/panel/recibir'));
    await expect(page.getByText(text)).toBeVisible();
  }
});
