import { expect, test, type Browser, type Page } from '@playwright/test';
import { expectAccessible, expectNoHorizontalScroll } from '../support/a11y';
import { apiPost } from '../support/api';
import { CAPTURAS, capture } from '../support/capture';
import { E2E, hostUrl } from '../support/env';
import { followHttpRedirects } from '../support/tenant-login';

/**
 * Fase 9.6a · Tarifario, Almacenes y Ajustes de encomiendas (APIs de la 9.1 a la 9.4, maqueta 9.6), con una empresa SOLO de
 * encomiendas (sin el módulo de pasajeros):
 *  - carril: solo lo que la empresa usa;
 *  - tarifario: crear, reglas con errores en su sitio, guardar, probar el borrador, publicar, versión nueva a partir de la
 *    vigente, aviso de cambios sin guardar, programar, anular, descartar, otro equipo que guardó antes y archivar;
 *  - categorías; almacenes (alta, renombrar, archivar) y ajustes (guardar, validar, descartar);
 *  - axe (WCAG 2.1 AA) en cada pantalla y diálogo; teclado; modo oscuro y 390 px sin desplazamiento horizontal.
 */
test.describe.configure({ mode: 'serial' });

const SLUG = 'solo-encomiendas';
const HOST = `${SLUG}.${E2E.baseDomain}`;
const PASSWORD = 'solo-encomiendas-2026';
const dialog = (page: Page) => page.locator('dialog[open]');
const nav = (page: Page) => page.getByRole('navigation', { name: 'Secciones del panel' });
const lima = (offset = 0) => {
  const d = new Date(
    `${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date())}T00:00:00Z`,
  );
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

/** Llamada a la API de la empresa con el CSRF de SU cookie (el navegador también tiene la del hub). */
async function tenantCall<T>(
  page: Page,
  method: 'POST' | 'PUT' | 'GET',
  path: string,
  body?: unknown,
): Promise<T> {
  const csrf = (await page.context().cookies(hostUrl(HOST))).find(
    (c) => c.name === '__Host-yebo_csrf',
  )?.value;
  const res = await page.request.fetch(hostUrl(HOST, path), {
    method,
    data: body,
    headers: { 'X-CSRF-Token': csrf ?? '' },
  });
  if (!res.ok()) throw new Error(`${path} → ${res.status()}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function asStaff<T>(browser: Browser, run: (page: Page) => Promise<T>): Promise<T> {
  const staff = await browser.newContext({
    storageState: '.auth/staff.json',
    baseURL: hostUrl(E2E.adminHost),
  });
  try {
    const page = await staff.newPage();
    await page.goto('/empresas');
    return await run(page);
  } finally {
    await staff.close();
  }
}

test('preparación: empresa solo de encomiendas, con sus ubicaciones y sucursales', async ({ browser }) => {
  const created = await asStaff(browser, async (page) => {
    const plan = (await apiPost(page, '/api/v1/platform/plans', {
      code: 'solo-encomiendas',
      name: 'Solo encomiendas',
    })) as { id: string };
    const version = (await apiPost(page, `/api/v1/platform/plans/${plan.id}/versions`, {
      basePrice: '99.00',
      billingInterval: 'MONTHLY',
      includedUsers: 5,
      extraUserPrice: '15.00',
      trialDays: 0,
      modules: ['PARCELS'],
    })) as { id: string };
    await apiPost(page, `/api/v1/platform/plan-versions/${version.id}/publish`);
    return (await apiPost(page, '/api/v1/platform/tenants', {
      slug: SLUG,
      legalName: 'Solo Encomiendas S.A.C.',
      tradeName: 'Solo Encomiendas',
      taxIdType: 'RUC',
      taxId: '20605998877',
      planVersionId: version.id,
      services: [{ modality: 'RIVER', service: 'PARCEL' }],
      firstAdminEmail: `gerencia@${SLUG}.pe`,
    })) as { firstAdminInvitation: { link: string } };
  });
  const ctx = await browser.newContext();
  const admin = await ctx.newPage();
  await admin.goto(hostUrl(E2E.hubHost, `/invitacion#${created.firstAdminInvitation.link.split('#')[1]}`));
  await admin.getByLabel('Tu nombre completo').fill('Gerencia E2E');
  await admin.getByLabel('Crea una contraseña').fill(PASSWORD);
  await admin.getByLabel('Repite la contraseña').fill(PASSWORD);
  await admin.getByRole('button', { name: 'Crear mi cuenta y aceptar' }).click();
  await expect(admin.getByRole('heading', { name: 'Ya formas parte de Solo Encomiendas' })).toBeVisible();
  await followHttpRedirects(admin);
  await admin.goto(hostUrl(HOST, '/panel'));
  await admin.getByRole('link', { name: 'Iniciar sesión' }).click();
  await expect(admin).toHaveURL(/\/panel\//);
  for (const [name, code, agency] of [
    ['Pucallpa', 'pcl', 'Agencia Malecón'],
    ['Iquitos', 'iqt', 'Agencia Centro'],
    ['Yarinacocha', null, null],
  ] as const) {
    const place = await tenantCall<{ id: string }>(admin, 'POST', '/api/v1/locations', {
      name,
      kind: 'CITY',
      lat: null,
      lng: null,
      ubigeo: null,
      region: null,
    });
    if (code)
      await tenantCall(admin, 'POST', '/api/v1/branches', {
        code,
        locationId: place.id,
        name: agency,
        address: 'Jr. Ucayali 120',
        phones: [],
        isPickupPoint: true,
        isReceptionPoint: true,
      });
  }
  await ctx.storageState({ path: '.auth/encomiendas.json' });
  await ctx.close();
});

test.describe('con la sesión de la empresa', () => {
  test.use({ storageState: '.auth/encomiendas.json', viewport: { width: 1440, height: 900 } });

  const addRule = async (page: Page, rule: { from?: string; to?: string; kg: string; pair?: boolean }) => {
    await page.getByRole('button', { name: 'Agregar regla' }).click();
    const d = dialog(page);
    if (rule.pair) {
      await d.getByLabel('Origen').selectOption('Pucallpa');
      await d.getByLabel('Destino').selectOption('Iquitos');
    }
    await d.getByLabel('Desde (kg)').fill(rule.from ?? '0');
    await d.getByLabel('Hasta (kg)').fill(rule.to ?? '');
    await d.getByLabel('S/ por kg').fill(rule.kg);
    await d.getByRole('button', { name: 'Agregar', exact: true }).click();
  };

  test('carril: lo de encomiendas, sin la venta de pasajes', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/almacenes'));
    for (const name of ['Tarifario', 'Almacenes', 'Ajustes de encomiendas'])
      await expect(nav(page).getByRole('link', { name })).toBeVisible();
    for (const name of ['Vender', 'Reservas y boletos', 'Ajustes de venta'])
      await expect(nav(page).getByRole('link', { name, exact: true })).toHaveCount(0);
    await page.goto(hostUrl(HOST, '/panel/ajustes-venta'));
    await expect(page.getByText(/aún no tiene el módulo de pasajeros/)).toBeVisible();
  });

  test('tarifario: crear, reglas con sus errores, guardar, probar y publicar', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/tarifario'));
    await expect(page.getByText(/^Aún no hay tarifarios/)).toBeVisible();
    await expectAccessible(page, 'tarifario vacío');
    await page.getByRole('button', { name: 'Nuevo tarifario' }).click();
    await dialog(page).getByLabel('Nombre').fill('Fluvial regular');
    await expectAccessible(page, 'diálogo nuevo tarifario');
    await dialog(page).getByRole('button', { name: 'Crear tarifario' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Fluvial regular' })).toBeVisible();
    await expect(page.getByText('Sin precios vigentes')).toBeVisible();

    await page.getByRole('button', { name: 'Escribir los precios' }).click();
    await page.getByLabel('Cómo se cobra').selectOption('Mayor entre peso y volumen');
    // Sin reglas ni factor: lo dice, y la vista va al aviso.
    await page.getByRole('button', { name: 'Guardar borrador' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Agrega al menos una regla' })).toBeVisible();
    await page.getByRole('button', { name: 'Agregar regla' }).click();
    await dialog(page).getByLabel('Origen').selectOption('Pucallpa');
    await dialog(page).getByLabel('S/ por kg').fill('2,50');
    await dialog(page).getByRole('button', { name: 'Agregar', exact: true }).click();
    await expect(dialog(page).getByText(/^Indica el origen y el destino/)).toBeVisible();
    await expectAccessible(page, 'diálogo de regla con error');
    await dialog(page).getByLabel('Destino').selectOption('Iquitos');
    await dialog(page).getByLabel('Hasta (kg)').fill('50');
    await dialog(page).getByLabel('Mínimo (S/), opcional').fill('10');
    await dialog(page).getByRole('button', { name: 'Agregar', exact: true }).click();
    const rules = page.getByRole('region', { name: 'Reglas del borrador' });
    await expect(rules.getByRole('row', { name: /Pucallpa → Iquitos/ })).toContainText('0 a 50 kg');
    // Un rango que se cruza con otra regla igual no entra.
    await addRule(page, { pair: true, from: '20', kg: '2.20' });
    await expect(dialog(page).getByText('El rango se cruza con el de otra regla igual')).toBeVisible();
    await dialog(page).getByLabel('Desde (kg)').fill('50');
    await dialog(page).getByRole('button', { name: 'Agregar', exact: true }).click();
    await addRule(page, { kg: '3' });
    await expect(rules.getByRole('row')).toHaveCount(4);

    await page.getByRole('button', { name: 'Guardar borrador' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Escribe el factor volumétrico' })).toBeVisible();
    await page.getByLabel('Factor volumétrico (cm³ por kg)').fill('6000');
    await page.getByLabel('El peso sube a').selectOption('0.5 kg');
    await expect(page.getByRole('button', { name: 'Publicar…' })).toBeDisabled();
    await page.getByRole('button', { name: 'Guardar borrador' }).click();
    await expect(page.getByText('Borrador v1 guardado')).toBeAttached();
    await expect(page.getByRole('heading', { level: 2, name: 'Borrador v1' })).toBeVisible();
    await expectAccessible(page, 'borrador guardado');

    // La caja ligera se cobra por su volumen: 60×40×40 / 6000 = 16 kg × 2,50 = S/ 40.00.
    const tester = page.getByRole('region', { name: 'Probar el borrador antes de publicar' });
    await tester.getByLabel('De', { exact: true }).selectOption('Pucallpa');
    await tester.getByLabel('A', { exact: true }).selectOption('Iquitos');
    await tester.getByLabel('Peso (kg)').fill('4');
    await tester.getByRole('button', { name: 'Calcular' }).click();
    await expect(
      tester.getByText('Faltan las medidas del bulto 1: este tarifario cobra el volumen'),
    ).toBeVisible();
    await tester.getByLabel('Largo (cm)').fill('60');
    await tester.getByLabel('Ancho (cm)').fill('40');
    await tester.getByLabel('Alto (cm)').fill('40');
    await tester.getByRole('button', { name: 'Calcular' }).click();
    await expect(tester.getByText('S/ 40.00', { exact: true })).toBeVisible();
    await expect(tester.getByText(/se cobran 16 kg/)).toBeVisible();
    if (CAPTURAS) await capture(page, 'tarifario-borrador');

    await page.getByRole('button', { name: 'Publicar…' }).click();
    await expect(dialog(page).getByLabel('Vale desde')).toHaveValue(lima(0));
    await expectAccessible(page, 'diálogo publicar');
    await dialog(page).getByRole('button', { name: 'Publicar', exact: true }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Versión 1' })).toBeVisible();
    await expect(page.getByText('Vigente: v1')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Guardar borrador' })).toHaveCount(0);
    await expectAccessible(page, 'versión vigente');
  });

  test('tarifario: versión nueva desde la vigente, cambios sin guardar, otro equipo, programar y anular', async ({
    page,
  }) => {
    await page.goto(hostUrl(HOST, '/panel/tarifario'));
    await page.getByRole('button', { name: 'Cambiar precios a partir de la v1' }).click();
    const rules = page.getByRole('region', { name: 'Reglas del borrador' });
    await expect(rules.getByRole('row')).toHaveCount(4);
    // Con el teclado: editar la primera regla y aplicar.
    const edit = rules.getByRole('button', { name: /^Editar la regla 1/ });
    await edit.focus();
    await page.keyboard.press('Enter');
    await dialog(page).getByLabel('S/ por kg').fill('2.80');
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toHaveCount(0);
    await expect(rules.getByRole('row', { name: /0 a 50 kg/ })).toContainText('2.80');

    // Salir con cambios sin guardar pregunta; Esc y «Seguir editando» los conservan.
    await page.getByRole('button', { name: 'Categorías', exact: true }).click();
    await expect(dialog(page).getByRole('heading', { name: '¿Salir sin guardar?' })).toBeVisible();
    await expectAccessible(page, 'diálogo salir sin guardar');
    await page.keyboard.press('Escape');
    await expect(rules.getByRole('row', { name: /0 a 50 kg/ })).toContainText('2.80');
    await page.getByRole('button', { name: 'Guardar borrador' }).click();
    await expect(page.getByText('Borrador v2 guardado')).toBeAttached();

    // Otro equipo guardó antes: no se pisa.
    const tables = await tenantCall<{ tables: { id: string }[] }>(page, 'GET', '/api/v1/rate-tables');
    const id = tables.tables[0]?.id as string;
    const draft = await tenantCall<
      Record<string, unknown> & { revision: number; rules: Record<string, unknown>[] }
    >(page, 'GET', `/api/v1/rate-tables/${id}/versions/2`);
    await tenantCall(page, 'PUT', `/api/v1/rate-tables/${id}/draft`, {
      revision: draft.revision,
      draft: {
        chargeBasis: draft.chargeBasis,
        volumetricFactor: draft.volumetricFactor,
        weightStep: draft.weightStep,
        volumeStep: draft.volumeStep,
        amountStep: draft.amountStep,
        minCharge: '12.00',
        rules: draft.rules.map(({ id: _id, ...r }) => r),
      },
    });
    await page.getByLabel('Mínimo por envío (S/), opcional').fill('15');
    await page.getByRole('button', { name: 'Guardar borrador' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Otra persona cambió el borrador' }),
    ).toBeVisible();
    await page.getByRole('button', { name: /^v2/ }).click();
    await dialog(page).getByRole('button', { name: 'Salir sin guardar' }).click();
    await expect(page.getByLabel('Mínimo por envío (S/), opcional')).toHaveValue('12.00');

    await page.getByRole('button', { name: 'Publicar…' }).click();
    await dialog(page).getByLabel('Vale desde').fill(lima(5));
    await dialog(page).getByRole('button', { name: 'Publicar', exact: true }).click();
    await expect(page.getByText('Vigente: v1')).toBeVisible();
    await page.getByRole('button', { name: 'Anular la versión 2' }).click();
    await expectAccessible(page, 'diálogo anular versión');
    await dialog(page).getByRole('button', { name: 'Anular versión' }).click();
    await expect(page.getByText('Versión 2 anulada')).toBeAttached();

    // Descartar un borrador.
    await page.getByRole('button', { name: /^v1/ }).click();
    await page.getByRole('button', { name: 'Cambiar precios a partir de la v1' }).click();
    await page.getByRole('button', { name: 'Guardar borrador' }).click();
    await page.getByRole('button', { name: 'Descartar borrador' }).click();
    await dialog(page).getByRole('button', { name: 'Descartar borrador' }).click();
    await expect(page.getByText('Borrador descartado')).toBeAttached();

    // Archivado: de solo lectura; se restaura.
    await page.getByRole('button', { name: 'Archivar', exact: true }).click();
    await expect(page.getByText(/^Archivado: no se recibe con él/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Cambiar precios/ })).toHaveCount(0);
    await expectAccessible(page, 'tarifario archivado');
    await page.getByRole('button', { name: 'Restaurar', exact: true }).click();
    await expect(page.getByText(/^Archivado: no se recibe con él/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Renombrar', exact: true }).click();
    await dialog(page).getByLabel('Nombre').fill('Fluvial');
    await dialog(page).getByRole('button', { name: 'Guardar nombre' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Fluvial', exact: true })).toBeVisible();
  });

  test('categorías: alta con código, no se recibe, editar y archivar', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/tarifario'));
    await page.getByRole('button', { name: 'Categorías', exact: true }).click();
    await page.getByRole('button', { name: 'Agregar categoría' }).click();
    await dialog(page).getByLabel('Nombre').fill('Combustible');
    await dialog(page).getByLabel('Código').fill('1x');
    await dialog(page).getByLabel('Se recibe').uncheck();
    await dialog(page).getByRole('button', { name: 'Agregar categoría' }).click();
    await expect(dialog(page).getByText(/^Código en mayúsculas/)).toBeVisible();
    await expectAccessible(page, 'diálogo de categoría con error');
    await dialog(page).getByLabel('Código').fill('combustible');
    await dialog(page).getByRole('button', { name: 'Agregar categoría' }).click();
    const row = page.getByRole('row', { name: /COMBUSTIBLE/ });
    await expect(row).toContainText('No');
    await expectAccessible(page, 'categorías');
    await row.getByRole('button', { name: 'Editar Combustible' }).click();
    await dialog(page).getByLabel('Nombre').fill('Combustibles');
    await dialog(page).getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByText('Categoría Combustibles guardada')).toBeAttached();
    await page.getByRole('button', { name: 'Archivar Combustibles' }).click();
    await expect(row).toContainText('Archivada');
    await page.getByRole('button', { name: 'Restaurar Combustibles' }).click();
    await expect(row).toContainText('No');
    // No se recibe: no se ofrece para una regla y cotizarla lo explica.
    await page.getByRole('button', { name: 'Precios', exact: true }).click();
    const tester = page.getByRole('region', { name: 'Probar los precios vigentes' });
    await tester.getByLabel('De', { exact: true }).selectOption('Pucallpa');
    await tester.getByLabel('A', { exact: true }).selectOption('Iquitos');
    await tester.getByLabel('Categoría').selectOption('Combustibles');
    await tester.getByLabel('Peso (kg)').fill('4');
    for (const side of ['Largo (cm)', 'Ancho (cm)', 'Alto (cm)']) await tester.getByLabel(side).fill('20');
    await tester.getByRole('button', { name: 'Calcular' }).click();
    await expect(tester.getByText('La empresa no recibe «Combustibles»')).toBeVisible();
  });

  test('almacenes: los de las sucursales, agregar, renombrar, archivar y restaurar', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/almacenes'));
    const table = page.getByRole('region', { name: 'Almacenes' });
    await expect(table.getByRole('row', { name: /ALM-PCL/ })).toContainText('De sucursal');
    await expect(table.getByRole('button', { name: 'Archivar Almacén Agencia Malecón' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Agregar almacén' }).click();
    const d = dialog(page);
    await d.getByLabel('Nombre').fill('Depósito Yarina');
    await d.getByLabel('Código').fill('alm-1');
    await d.getByLabel('Ubicación').selectOption('Yarinacocha');
    await d.getByRole('button', { name: 'Agregar', exact: true }).click();
    await expect(d.getByText('ALM- es de los almacenes de sucursal')).toBeVisible();
    await expectAccessible(page, 'diálogo de almacén con error');
    await d.getByLabel('Código').fill('dep-yar');
    await d.getByRole('button', { name: 'Agregar', exact: true }).click();
    const row = table.getByRole('row', { name: /DEP-YAR/ });
    await expect(row).toContainText('Yarinacocha');
    await expectAccessible(page, 'almacenes');
    if (CAPTURAS) await capture(page, 'almacenes');
    await page.getByRole('button', { name: 'Renombrar Depósito Yarina' }).click();
    await d.getByLabel('Nombre').fill('Depósito Yarinacocha');
    await d.getByRole('button', { name: 'Guardar nombre' }).click();
    await page.getByRole('button', { name: 'Archivar Depósito Yarinacocha' }).click();
    await expect(row).toContainText('Archivado');
    await page.getByRole('button', { name: 'Restaurar Depósito Yarinacocha' }).click();
    await expect(row).not.toContainText('Archivado');
    // Uno de una sucursal está donde ella.
    await page.getByRole('button', { name: 'Agregar almacén' }).click();
    await d.getByLabel('Nombre').fill('Clasificación Iquitos');
    await d.getByLabel('Código').fill('cls-iqt');
    await d.getByLabel('Tipo').selectOption('Centro de clasificación');
    await d.getByLabel('Está en').selectOption('Una sucursal');
    await d.getByLabel('Sucursal').selectOption('Agencia Centro, Iquitos');
    await d.getByRole('button', { name: 'Agregar', exact: true }).click();
    await expect(table.getByRole('row', { name: /CLS-IQT/ })).toContainText('Iquitos');
  });

  test('ajustes: guardar los dos, validar y descartar', async ({ page }) => {
    await page.goto(hostUrl(HOST, '/panel/ajustes-encomiendas'));
    await page.getByLabel('Exigir una clave en todas las encomiendas nuevas').check();
    await page.getByLabel(/^Intentos antes de bloquear/).fill('4');
    await page.getByLabel('Permitir el pago en destino').check();
    await page.getByLabel('Permitir la entrega excepcional').check();
    await page.getByLabel(/^Dos aprobaciones/).fill('mil');
    await page.getByLabel('Documento', { exact: true }).check();
    await page.getByLabel(/^Avisar a los cuántos días/).fill('7');
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Monto en soles con hasta 2 decimales')).toBeVisible();
    await page.getByLabel(/^Dos aprobaciones/).fill('1 000,00');
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Ajustes guardados.')).toBeVisible();
    await expectAccessible(page, 'ajustes de encomiendas');
    if (CAPTURAS) await capture(page, 'ajustes-encomiendas');
    await page.reload();
    await expect(page.getByLabel('Exigir una clave en todas las encomiendas nuevas')).toBeChecked();
    await expect(page.getByLabel(/^Intentos antes de bloquear/)).toHaveValue('4');
    await expect(page.getByLabel(/^Dos aprobaciones/)).toHaveValue('1000.00');
    await expect(page.getByLabel('Documento', { exact: true })).toBeChecked();
    await expect(page.getByLabel('Firma', { exact: true })).not.toBeChecked();
    await page.getByLabel(/^Avisar a los cuántos días/).fill('');
    await page.getByRole('button', { name: 'Descartar cambios' }).click();
    await expect(page.getByLabel(/^Avisar a los cuántos días/)).toHaveValue('7');
    // Lo que falla al guardar no borra lo escrito, y lo que ya se guardó no se repite mal.
    await page.route('**/api/v1/delivery-settings', (r) =>
      r.request().method() === 'PUT' ? r.abort() : r.continue(),
    );
    await page.getByLabel(/^Intentos antes de bloquear/).fill('6');
    await page.getByLabel(/^Avisar a los cuántos días/).fill('9');
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await expect(page.getByLabel(/^Avisar a los cuántos días/)).toHaveValue('9');
    await page.unroute('**/api/v1/delivery-settings');
    await page.getByRole('button', { name: 'Guardar ajustes' }).click();
    await expect(page.getByText('Ajustes guardados.')).toBeVisible();
    const s = await tenantCall<{ deliveryPinMaxAttempts: number }>(page, 'GET', '/api/v1/shipment-settings');
    const d = await tenantCall<{ uncollectedDays: number }>(page, 'GET', '/api/v1/delivery-settings');
    expect([s.deliveryPinMaxAttempts, d.uncollectedDays]).toEqual([6, 9]);
  });

  test('almacén con bultos: se ven los que se pueden cargar', async ({ page }) => {
    await page.route('**/api/v1/warehouses', async (r) => {
      const res = await r.fetch();
      const body = (await res.json()) as { warehouses: { code: string; packages: number }[] };
      for (const w of body.warehouses) if (w.code === 'ALM-PCL') w.packages = 2;
      await r.fulfill({ response: res, json: body });
    });
    await page.route('**/api/v1/warehouses/*/packages', (r) =>
      r.fulfill({
        json: {
          packages: [1, 2].map((n) => ({
            packageId: `p${n}`,
            label: `YE-H4T9K-X2MPA-0${n}`,
            shipmentId: 's',
            destination: { id: 'b', code: 'IQT', name: 'Agencia Centro', locationName: 'Iquitos' },
            weightKg: n === 1 ? '12.500' : '4.000',
            measured: n === 1,
          })),
        },
      }),
    );
    await page.goto(hostUrl(HOST, '/panel/almacenes'));
    await page.getByRole('button', { name: 'Ver bultos de Almacén Agencia Malecón' }).click();
    const list = page.getByRole('region', { name: 'Bultos en Almacén Agencia Malecón' }).first();
    await expect(page.getByRole('heading', { name: 'Bultos en Almacén Agencia Malecón' })).toBeFocused();
    await expect(list.getByRole('row', { name: /YE-H4T9K-X2MPA-02/ })).toContainText('Faltan');
    await expect(list.getByRole('row', { name: /YE-H4T9K-X2MPA-01/ })).toContainText('12.5 kg');
    await expectAccessible(page, 'bultos de un almacén');
  });

  for (const scheme of ['dark', 'light'] as const) {
    test(`${scheme === 'dark' ? 'modo oscuro' : 'móvil (390 px)'}: tarifario, almacenes y ajustes`, async ({
      page,
    }) => {
      if (scheme === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
      else await page.setViewportSize({ width: 390, height: 844 });
      const label = scheme === 'dark' ? 'oscuro' : 'móvil';
      const check = async (what: string) => {
        if (scheme === 'light') await expectNoHorizontalScroll(page, `${what} en ${label}`);
        await expectAccessible(page, `${what} en ${label}`);
        if (CAPTURAS) await capture(page, `${what}-${label}`);
      };
      await page.goto(hostUrl(HOST, '/panel/tarifario'));
      await expect(page.getByRole('heading', { level: 2, name: 'Versión 1' })).toBeVisible();
      await check('tarifario');
      await page.getByRole('button', { name: 'Cambiar precios a partir de la v1' }).click();
      await check('borrador');
      await page.getByRole('button', { name: 'Agregar regla' }).click();
      await check('regla');
      await dialog(page).getByRole('button', { name: 'Cancelar' }).click();
      await page.getByRole('button', { name: 'Categorías', exact: true }).click();
      await dialog(page).getByRole('button', { name: 'Salir sin guardar' }).click();
      await expect(page.getByRole('heading', { level: 2, name: 'Categorías de mercancía' })).toBeVisible();
      await check('categorias');
      await page.goto(hostUrl(HOST, '/panel/almacenes'));
      await expect(page.getByRole('row', { name: /ALM-PCL/ })).toBeVisible();
      await check('almacenes');
      await page.goto(hostUrl(HOST, '/panel/ajustes-encomiendas'));
      await expect(page.getByRole('button', { name: 'Guardar ajustes' })).toBeVisible();
      await check('ajustes-encomiendas');
    });
  }
});

test('sin permisos: la sección lo explica', async ({ browser }) => {
  // La sesión dice qué puede: solo ver encomiendas (la API lo comprueba aparte).
  const ctx = await browser.newContext({ storageState: '.auth/encomiendas.json' });
  const page = await ctx.newPage();
  await page.route('**/api/v1/auth/session', async (r) => {
    const res = await r.fetch();
    const body = (await res.json()) as { permissions: string[] };
    body.permissions = ['shipments.read'];
    await r.fulfill({ response: res, json: body });
  });
  await page.goto(hostUrl(HOST, '/panel/almacenes'));
  await expect(page.getByRole('row', { name: /ALM-PCL/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Agregar almacén' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Renombrar/ })).toHaveCount(0);
  await expect(nav(page).getByRole('link', { name: 'Tarifario' })).toHaveCount(0);
  await page.goto(hostUrl(HOST, '/panel/tarifario'));
  await expect(page.getByText(/^Tu acceso no incluye esta sección/)).toBeVisible();
  await ctx.close();
});
