import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { CAPTURAS, capture } from '../support/capture';
import { E2E, hostUrl } from '../support/env';
import { renewSession } from '../support/session';

/**
 * Fase 10.5e · Lo que una empresa SOLO de carga prepara por su cuenta en el panel, con la de 26-carga (va al final: agrega
 * precios y un plano que las demás no esperan):
 *  - «Tarifario» de carga con el metro lineal: crear, escribir, probar y publicar; con encomiendas también, se elige para qué;
 *  - «Tarifas» solo de vehículos, con una clase nueva;
 *  - la cubierta de vehículos y sus espacios en el editor de planos, hasta publicarla;
 *  - axe (WCAG 2.1 AA), teclado, modo oscuro y 390 px sin desplazamiento horizontal.
 */
test.describe.configure({ mode: 'serial' });
test.use({ storageState: '.auth/carga.json', viewport: { width: 1440, height: 900 } });

const HOST = `solo-carga.${E2E.baseDomain}`;
const url = (path: string) => hostUrl(HOST, path);
renewSession(url(''), '.auth/carga.json');
const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones del panel' });
const dialog = (page: Page) => page.locator('dialog[open]');

test('tarifario de carga: por metro lineal, probar una pieza y publicar', async ({ page }) => {
  await page.goto(url('/panel/tarifario'));
  for (const name of ['Tarifario', 'Tarifas'])
    await expect(nav(page).getByRole('link', { name, exact: true })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: 'Almacenes' })).toHaveCount(0);
  await expect(page.getByText(/^Precios de la carga por trayecto/)).toBeVisible();
  // El que las pruebas anteriores crearon por la API ya se ve, con su precio.
  await expect(page.getByRole('heading', { level: 2, name: 'Carga fluvial' })).toBeVisible();
  await expect(page.getByText(/^Por metro lineal .* el largo sube a 0\.1 m/)).toBeVisible();

  await page.getByRole('button', { name: 'Nuevo tarifario' }).click();
  // Solo tiene carga: no hay nada que elegir.
  await expect(dialog(page).getByLabel('Para')).toHaveCount(0);
  await dialog(page).getByLabel('Nombre').fill('Cubierta expreso');
  await dialog(page).getByRole('button', { name: 'Crear tarifario' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Cubierta expreso' })).toBeVisible();
  await page.getByRole('button', { name: 'Escribir los precios' }).click();
  await expect(page.getByLabel('El peso sube a')).toBeVisible();
  await page.getByLabel('Cómo se cobra').selectOption('Por metro lineal');
  await expect(page.getByLabel('El peso sube a')).toHaveCount(0);
  await page.getByLabel('El largo sube a').selectOption('0.5 m');
  await page.getByRole('button', { name: 'Agregar regla' }).click();
  await expect(dialog(page).getByLabel('Desde (m)')).toBeVisible();
  await dialog(page).getByLabel('S/ por metro lineal').fill('100');
  await expectAccessible(page, 'regla por metro lineal');
  await dialog(page).getByRole('button', { name: 'Agregar', exact: true }).click();
  await page.getByRole('button', { name: 'Guardar borrador' }).click();
  await expect(page.getByText('Borrador v1 guardado')).toBeAttached();

  const tester = page.getByRole('region', { name: 'Probar el borrador antes de publicar' });
  await tester.getByLabel('De', { exact: true }).selectOption('Pucallpa');
  await tester.getByLabel('A', { exact: true }).selectOption('Iquitos');
  await tester.getByLabel('Peso (kg)').fill('22000');
  await tester.getByRole('button', { name: 'Calcular' }).click();
  await expect(tester.getByRole('alert')).toContainText(
    'Faltan las medidas del renglón 1: este tarifario cobra el largo',
  );
  // 6.20 m suben a 6.50 m × S/ 100.
  await tester.getByLabel('Largo (cm)').fill('620');
  await tester.getByLabel('Ancho (cm)').fill('250');
  await tester.getByLabel('Alto (cm)').fill('300');
  await tester.getByRole('button', { name: 'Calcular' }).click();
  await expect(tester.getByText('S/ 650.00', { exact: true })).toBeVisible();
  await expect(tester.getByText(/se cobran 6\.5 m lineales/)).toBeVisible();
  await expectAccessible(page, 'borrador de carga');
  if (CAPTURAS) await capture(page, 'tarifario-carga');

  await page.getByRole('button', { name: 'Publicar…' }).click();
  await expect(
    dialog(page).getByText(/^Una versión publicada no cambia\. Vale para las cotizaciones/),
  ).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Publicar', exact: true }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Versión 1' })).toBeVisible();
  await expect(page.getByText(/^Por metro lineal .* el largo sube a 0\.5 m/)).toBeVisible();
  await expectAccessible(page, 'versión de carga');
});

test('con encomiendas y carga, cada tarifario dice para qué es y se elige al crearlo', async ({ page }) => {
  // La empresa solo tiene carga: el otro módulo se simula en la sesión del panel.
  await page.route('**/api/v1/auth/session', async (r) => {
    const res = await r.fetch();
    const body = (await res.json()) as { modules: string[] };
    await r.fulfill({ response: res, json: { ...body, modules: [...body.modules, 'PARCELS'] } });
  });
  await page.goto(url('/panel/tarifario'));
  await expect(page.getByText(/^Precios de las encomiendas y la carga/)).toBeVisible();
  const list = page.getByRole('region', { name: 'Tarifarios' });
  await expect(list.getByText('Carga', { exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: 'Nuevo tarifario' }).click();
  const service = dialog(page).getByLabel('Para');
  await expect(service.getByRole('option')).toHaveText(['Encomiendas', 'Carga']);
  await expectAccessible(page, 'nuevo tarifario con los dos servicios');
  // Lo elegido es lo que se envía; el módulo que falta de verdad lo rechaza la API.
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/rate-tables'));
  await dialog(page).getByLabel('Nombre').fill('Encomiendas rápidas');
  await dialog(page).getByRole('button', { name: 'Crear tarifario' }).click();
  expect((await sent).postDataJSON()).toEqual({ name: 'Encomiendas rápidas', service: 'PARCEL' });
  await expect(dialog(page).getByRole('alert')).toContainText('no tiene habilitado el módulo de encomiendas');
});

test('tarifas: solo de vehículos, con una clase nueva', async ({ page }) => {
  await page.goto(url('/panel/tarifas'));
  await expect(page.getByLabel('Servicio').getByRole('option')).toHaveText(['Transporte de vehículos']);
  const table = page.getByRole('region', { name: 'Tabla de precios' });
  await expect(table.getByRole('button', { name: 'S/ 1,500.00' })).toBeVisible();
  await page.getByLabel('Nueva clase de precio').fill('tractor');
  await page.getByRole('button', { name: 'Agregar clase' }).click();
  await table.getByRole('button', { name: 'Pucallpa a Iquitos, Tractor: sin precio. Poner precio' }).click();
  await page.getByLabel('Precio (S/)').fill('900');
  await page.getByRole('button', { name: 'Guardar el precio' }).click();
  await expect(table.getByRole('button', { name: 'S/ 900.00' })).toBeVisible();
  await expectAccessible(page, 'tarifas de vehículos');
  if (CAPTURAS) await capture(page, 'tarifas-vehiculos');
});

test('editor de planos: la cubierta de vehículos con sus espacios, hasta publicarla', async ({ page }) => {
  await page.goto(url('/panel/planos'));
  await page.getByRole('button', { name: 'Nuevo plano' }).click();
  const d = dialog(page);
  await d.getByRole('radio', { name: /En blanco/ }).check();
  await d.getByLabel('Nombre', { exact: true }).fill('Chata de vehículos');
  await d.getByLabel('Largo del piso 1 (m)').fill('24');
  await d.getByLabel('Ancho (m)').fill('10');
  await d.getByRole('button', { name: 'Crear plano' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Chata de vehículos/ })).toBeVisible();
  const spaces = page.getByRole('group', { name: 'Espacios de vehículos' });
  await expect(spaces).toHaveCount(0);
  const create = page.getByRole('group', { name: 'Crear zona' });
  await create.getByRole('combobox', { name: 'Tipo', exact: true }).selectOption('Cubierta de vehículos');
  await create.getByLabel('Largo (m)').fill('21');
  await create.getByRole('button', { name: /^Crear la zona en / }).click();
  await expect(page.getByRole('heading', { name: 'Zona · Cubierta de vehículos' })).toBeVisible();
  await expect(page.getByText(/se vende por espacios, un vehículo en cada uno/)).toBeVisible();
  // Sin espacios no hay nada que vender: no se publica.
  await expect(
    page.getByRole('button', { name: 'La zona «Cubierta de vehículos» no tiene ningún elemento que vender' }),
  ).toBeVisible();
  const number = async (label: string, value: string) => {
    const input = page.getByRole('textbox', { name: label, exact: true });
    await input.fill(value);
    await input.press('Enter');
  };
  await number('Peso (kg)', '60000');
  await number('Peso máximo por unidad (kg)', '30000');

  await spaces.getByLabel('Largo (m)').fill('0');
  await spaces.getByRole('button', { name: 'Añadir 1 espacio' }).click();
  await expect(page.getByText(/^Escribe el ancho y el largo del espacio/)).toBeVisible();
  await spaces.getByLabel('Ancho (m)').fill('3');
  await spaces.getByLabel('Largo (m)').fill('10');
  await spaces.getByLabel('Cuántos').fill('8');
  await spaces.getByRole('button', { name: 'Añadir 8 espacios' }).click();
  await expect(page.getByText(/^Espacios V1 a V6 .*solo caben 6 de 8$/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Espacio de vehículo V1' })).toBeVisible();
  await expect(page.getByText('Cubierta de vehículos · 1 vehículo')).toBeVisible();
  await expect(page.getByText('Vacía: VEHICULO.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Listo para publicar' })).toBeVisible();

  // Más ancho pisa a V2 y se avisa; se deshace. Con el teclado se quita el último.
  await page.getByRole('button', { name: 'Ensanchar V1' }).click();
  await expect(page.getByRole('button', { name: 'V1 y V2 se solapan' })).toBeVisible();
  await page.getByRole('button', { name: 'Estrechar V1' }).click();
  await expect(page.getByRole('heading', { name: 'Listo para publicar' })).toBeVisible();
  await page.getByRole('button', { name: /^Espacio de vehículo V6,/ }).click();
  await page.keyboard.press('Delete');
  await expect(page.getByRole('button', { name: /^Espacio de vehículo V6,/ })).toHaveCount(0);
  await expect(page.locator('dt', { hasText: 'Espacios de vehículos' }).locator('+ dd')).toHaveText('5');
  await expectAccessible(page, 'editor con la cubierta de vehículos');
  if (CAPTURAS) await capture(page, 'editor-vehiculos');

  await expect(page.getByText(/^Guardado en el borrador/)).toBeVisible();
  await page.getByRole('button', { name: 'Publicar versión 1…' }).click();
  await expect(dialog(page).getByText('5 espacios de vehículos.')).toBeVisible();
  await page.getByRole('button', { name: 'Publicar la versión 1' }).click();
  await expect(page.getByText('Versión 1 publicada')).toBeAttached();
  await expect(page.getByText(/60 t · 5 espacios de vehículos/)).toBeVisible();
  await expectAccessible(page, 'plano publicado con espacios de vehículos');
});

for (const [name, colorScheme, viewport] of [
  ['oscuro', 'dark', { width: 1440, height: 900 }],
  ['390 px', 'light', { width: 390, height: 844 }],
] as const) {
  test.describe(name, () => {
    test.use({ colorScheme, viewport });
    test(`precios y plano en ${name}`, async ({ page }) => {
      await page.goto(url('/panel/tarifario'));
      await page.getByRole('button', { name: /^Cambiar precios a partir de/ }).click();
      await expect(page.getByLabel('El largo sube a')).toBeVisible();
      await expectAccessible(page, `tarifario de carga en ${name}`);
      await expectNoHorizontalScroll(page, `tarifario de carga en ${name}`);
      await page.goto(url('/panel/tarifas'));
      await expect(page.getByRole('region', { name: 'Tabla de precios' })).toBeVisible();
      await expectAccessible(page, `tarifas en ${name}`);
      await expectNoHorizontalScroll(page, `tarifas en ${name}`);
      await page.goto(url('/panel/planos'));
      await page.getByRole('link', { name: 'Chata de vehículos', exact: true }).click();
      // La primera vez se abre un borrador nuevo; después, el plano ya entra en el editor.
      const edit = page.getByRole('button', { name: 'Editar en una versión nueva' });
      const spaces = page.getByRole('group', { name: 'Espacios de vehículos' });
      await expect(edit.or(spaces)).toBeVisible();
      if (await edit.isVisible()) await edit.click();
      await expect(spaces).toBeVisible();
      if (CAPTURAS) await capture(page, `editor-${colorScheme}-${viewport.width}`);
      await expectAccessible(page, `editor en ${name}`);
      await expectNoHorizontalScroll(page, `editor en ${name}`);
    });
  });
}
