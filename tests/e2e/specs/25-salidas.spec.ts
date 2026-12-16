import { expect, test, type Page, type Route } from '@playwright/test';
import { expectAccessible } from '../support/a11y';
import { E2E, hostUrl } from '../support/env';
import { renewSession } from '../support/session';

/**
 * Fase 9.8 · Salidas sin pasajeros (maqueta aprobada), en la empresa solo de encomiendas de 20-tarifario-almacenes:
 *  - el carril ofrece «Salidas» y ya no «Tarifas» (de pasajes, P101);
 *  - los viajes del día y su carga; la salida se confirma diciendo qué cargas listas salen y cuál se queda cargando;
 *  - en viaje: la llegada a la escala; deshacer pide motivo y, si en destino ya se recibe, lo explica el servidor.
 * La empresa no tiene viajes: se simulan por red (la API ya lo prueba en phase9-criterion). Celular a 390 px.
 */
test.describe.configure({ mode: 'serial' });
test.use({ storageState: '.auth/encomiendas.json', viewport: { width: 1440, height: 900 } });

const HOST = `solo-encomiendas.${E2E.baseDomain}`;
const url = (path: string) => hostUrl(HOST, path);
renewSession(hostUrl(HOST, ''), '.auth/encomiendas.json');
const rail = (page: Page) => page.getByRole('navigation', { name: 'Secciones del panel' });

const TRIP_ID = '0190a000-0000-7000-8000-000000000098';
const AT = '2026-12-03T12:12:00.000Z';
const stop = (seq: number, name: string, over: Record<string, unknown> = {}) => ({
  seq,
  name,
  allowsBoarding: seq < 2,
  plannedArrivalAt: seq === 0 ? null : seq === 1 ? '2026-12-03T20:30:00.000Z' : '2026-12-05T11:00:00.000Z',
  plannedDepartureAt: seq === 0 ? '2026-12-03T12:00:00.000Z' : seq === 1 ? '2026-12-03T21:00:00.000Z' : null,
  actualArrivalAt: null,
  actualDepartureAt: null,
  pending: 0,
  boarded: 0,
  denied: 0,
  noShow: 0,
  ...over,
});
const trip = (status: string) => ({
  id: TRIP_ID,
  code: 'PCL-IQT-261203-0700',
  status,
  routeName: 'Pucallpa - Iquitos',
  modality: 'RIVER',
  vehicle: { code: 'LANCHA-01', name: 'Lancha 01' },
  plannedDepartureAt: '2026-12-03T12:00:00.000Z',
});
const VIEWS = {
  before: {
    trip: trip('OPEN_FOR_SALE'),
    stops: [stop(0, 'Pucallpa'), stop(1, 'Contamana'), stop(2, 'Iquitos')],
    timeEvents: [],
    passengers: [],
  },
  departed: {
    trip: trip('DEPARTED'),
    stops: [stop(0, 'Pucallpa', { actualDepartureAt: AT }), stop(1, 'Contamana'), stop(2, 'Iquitos')],
    timeEvents: [{ stopSeq: 0, event: 'DEPARTED', reason: null, by: 'Elena Vela', at: AT }],
    passengers: [],
  },
  arrived: {
    trip: trip('DEPARTED'),
    stops: [
      stop(0, 'Pucallpa', { actualDepartureAt: AT }),
      stop(1, 'Contamana', { actualArrivalAt: '2026-12-03T20:41:00.000Z' }),
      stop(2, 'Iquitos'),
    ],
    timeEvents: [
      { stopSeq: 0, event: 'DEPARTED', reason: null, by: 'Elena Vela', at: AT },
      { stopSeq: 1, event: 'ARRIVED', reason: null, by: 'Elena Vela', at: '2026-12-03T20:41:00.000Z' },
    ],
    passengers: [],
  },
};
const wh = (id: string, name: string, place: string) => ({ id, code: id, name, locationName: place });
const transfer = (code: string, status: string, toSeq: number, packages: number) => ({
  id: `0190a000-0000-7000-8000-0000000${code}`,
  code: `PCL${code}`,
  label: `TR-PCL-${code}`,
  status,
  origin: wh('ALM-MAL', 'Almacén Agencia Malecón', 'Pucallpa'),
  destination:
    toSeq === 2
      ? wh('ALM-CEN', 'Almacén Agencia Centro', 'Iquitos')
      : wh('ALM-CTM', 'Almacén Puerto', 'Contamana'),
  trip: {
    id: TRIP_ID,
    code: 'PCL-IQT-261203-0700',
    fromSeq: 0,
    toSeq,
    fromName: 'Pucallpa',
    toName: toSeq === 2 ? 'Iquitos' : 'Contamana',
    zoneCode: 'BODEGA',
    vehicleCode: 'LANCHA-01',
    departureAt: '2026-12-03T12:00:00.000Z',
  },
  carrier: null,
  packages,
  createdAt: '2026-12-03T10:00:00.000Z',
  dispatchedAt: status === 'IN_TRANSIT' ? AT : null,
  closedAt: null,
});
const DESK = {
  id: TRIP_ID,
  code: 'PCL-IQT-261203-0700',
  routeName: 'Pucallpa - Iquitos',
  vehicle: { code: 'LANCHA-01', name: 'Lancha 01' },
  stops: [
    { seq: 0, name: 'Pucallpa', departedAt: null, plannedDepartureAt: '2026-12-03T12:00:00.000Z' },
    { seq: 1, name: 'Contamana', departedAt: null, plannedDepartureAt: '2026-12-03T21:00:00.000Z' },
    { seq: 2, name: 'Iquitos', departedAt: null, plannedDepartureAt: null },
  ],
  holds: [
    {
      zoneCode: 'BODEGA',
      name: 'Bodega',
      pools: [{ dimension: 'WEIGHT_KG', capacity: 100, free: [63.5, 67.5] }],
    },
  ],
};

/** La API simulada: lo que se registra cambia lo que se lee después. */
async function simulate(page: Page) {
  const state: { view: unknown; departed: boolean; calls: string[] } = {
    view: VIEWS.before,
    departed: false,
    calls: [],
  };
  const transfers = () => [
    transfer('0412', state.departed ? 'IN_TRANSIT' : 'READY', 2, 5),
    transfer('0413', state.departed ? 'IN_TRANSIT' : 'READY', 1, 2),
    transfer('0415', 'DRAFT', 2, 1),
  ];
  const json = (r: Route, body: unknown, status = 200) => r.fulfill({ status, json: body });
  await page.route('**/api/v1/boarding/trips*', (r) =>
    json(r, {
      trips: [
        {
          id: TRIP_ID,
          code: 'PCL-IQT-261203-0700',
          status: state.departed ? 'DEPARTED' : 'OPEN_FOR_SALE',
          routeName: 'Pucallpa - Iquitos',
          vehicle: { code: 'LANCHA-01', name: 'Lancha 01' },
          plannedDepartureAt: '2026-12-03T12:00:00.000Z',
          origin: 'Pucallpa',
          destination: 'Iquitos',
        },
      ],
    }),
  );
  await page.route(`**/api/v1/trips/${TRIP_ID}/boarding`, (r) => json(r, state.view));
  await page.route(/\/api\/v1\/transfers\?/, (r) => json(r, { transfers: transfers() }));
  await page.route('**/api/v1/transfer-desk/trips*', (r) => json(r, { trips: [DESK] }));
  await page.route(`**/api/v1/trips/${TRIP_ID}/stops/**`, async (r) => {
    const path = new URL(r.request().url()).pathname;
    state.calls.push(path.replace(/.*\/stops\//, ''));
    if (path.endsWith('/0/depart')) {
      state.departed = true;
      state.view = VIEWS.departed;
      return json(r, state.view);
    }
    if (path.endsWith('/1/arrive')) {
      state.view = VIEWS.arrived;
      return json(r, state.view);
    }
    // Deshacer: en Contamana ya se está recibiendo (como responde el servidor).
    return json(
      r,
      {
        error: {
          code: 'CONFLICT',
          message: 'El traslado TR-PCL-0413 ya se está recibiendo: la salida no se revierte',
          traceId: 'e2e-simulado',
        },
      },
      409,
    );
  });
  return state;
}

test('carril: «Salidas» en Operación y sin «Tarifas» de pasajes', async ({ page }) => {
  await simulate(page);
  await page.goto(url('/panel/salidas'));
  await expect(page.getByRole('heading', { level: 1, name: 'Salidas' })).toBeVisible();
  await expect(rail(page).getByRole('link', { name: 'Salidas', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  for (const name of ['Viajes', 'Programaciones', 'Rutas'])
    await expect(rail(page).getByRole('link', { name, exact: true })).toBeVisible();
  await expect(rail(page).getByRole('link', { name: 'Tarifas', exact: true })).toHaveCount(0);
  await expect(rail(page).getByRole('link', { name: 'Embarque', exact: true })).toHaveCount(0);
  await expect(page.getByText('Elige un viaje para registrar su salida o su llegada.')).toBeVisible();
});

test('registrar la salida: dice qué sale y qué se queda; la llegada; deshacer explica por qué no', async ({
  page,
}) => {
  const state = await simulate(page);
  await page.goto(url('/panel/salidas'));
  const list = page.getByRole('list', { name: 'Viajes del día' });
  await expect(list).toContainText('Pucallpa → Iquitos · 3 cargas');
  await list.getByRole('button', { name: /07:00 · PCL-IQT/ }).click();
  await expect(page).toHaveURL(new RegExp(`viaje=${TRIP_ID}`));
  await expect(list.getByRole('button', { name: /07:00 · PCL-IQT/ })).toHaveAttribute('aria-current', 'true');

  const card = page.getByRole('region', { name: /07:00 · PCL-IQT · LANCHA-01/ });
  await expect(card.getByRole('list', { name: 'Paradas' })).toContainText('Por salir');
  const loads = card.getByRole('table', { name: 'Cargas de encomiendas en este viaje' });
  await expect(loads).toContainText('TR-PCL-0412');
  await expect(loads).toContainText('Pucallpa → Contamana');
  await expect(loads.getByRole('link', { name: 'TR-PCL-0415' })).toHaveAttribute(
    'href',
    /\/panel\/traslados\?traslado=/,
  );
  await expect(card).toContainText('Bodega · Pucallpa → Contamana');
  await expect(card).toContainText('quedan 63.5 de 100 kg');
  await expect(card).toContainText('Todavía no hay horas registradas.');
  await expectAccessible(page, 'salidas: viaje por salir');

  await card.getByRole('button', { name: 'Registrar la salida de Pucallpa' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Registrar la salida de Pucallpa' });
  await expect(ask).toContainText('2 cargas listas: 7 bultos.');
  await expect(ask).toContainText('TR-PCL-0415 todavía se está cargando: no sale');
  await expect(ask.getByRole('heading')).toBeFocused();
  await expectAccessible(page, 'salidas: confirmar la salida');
  // Volver no registra nada.
  await ask.getByRole('button', { name: 'Volver' }).click();
  expect(state.calls).toEqual([]);
  await card.getByRole('button', { name: 'Registrar la salida de Pucallpa' }).click();
  await page.getByRole('button', { name: 'Registrar salida', exact: true }).click();
  await expect(card).toContainText('Salida de Pucallpa registrada.');
  expect(state.calls).toEqual(['0/depart']);
  await expect(loads).toContainText('En camino');
  await expect(card).toContainText('Salió de Pucallpa');
  await expect(card).toContainText('Elena Vela');
  await expect(list).toContainText('En viaje');

  // Deshacer la salida: el motivo es obligatorio y, si en Contamana ya se recibe, el servidor explica por qué no.
  await card.getByRole('button', { name: 'Deshacer la última' }).click();
  const form = page.getByRole('form', { name: 'Deshacer la salida de Pucallpa' });
  await expect(form).toContainText('Las cargas que salieron vuelven a «Listo»');
  await form.getByRole('button', { name: 'Deshacer la salida' }).click();
  await expect(form).toContainText('Escribe el motivo (3 caracteres o más)');
  expect(state.calls).toHaveLength(1);
  await form.getByLabel('Motivo (obligatorio)').fill('Se registró antes de soltar amarras');
  await form.getByRole('button', { name: 'Deshacer la salida' }).click();
  await expect(card.getByRole('alert')).toContainText(
    'El traslado TR-PCL-0413 ya se está recibiendo: la salida no se revierte',
  );
  expect(state.calls.at(-1)).toBe('revert-last');
  await expectAccessible(page, 'salidas: deshacer rechazado');
  await form.getByRole('button', { name: 'Volver' }).click();

  await card.getByRole('button', { name: 'Registrar la llegada a Contamana' }).click();
  await expect(card).toContainText('Llegada a Contamana registrada.');
  expect(state.calls).toEqual(['0/depart', 'revert-last', '1/arrive']);
  await expect(card.getByRole('button', { name: 'Registrar la salida de Contamana' })).toBeVisible();
  await expect(card).toContainText('Llegó a Contamana');
  await expectAccessible(page, 'salidas: en viaje');
});

test('en el celular (390 px): el viaje y su acción caben sin desbordar', async ({ browser }) => {
  const ctx = await browser.newContext({
    storageState: '.auth/encomiendas.json',
    viewport: { width: 390, height: 844 },
  });
  const page = await ctx.newPage();
  await simulate(page);
  await page.goto(url(`/panel/salidas?viaje=${TRIP_ID}`));
  const action = page.getByRole('button', { name: 'Registrar la salida de Pucallpa' });
  await expect(action).toBeVisible();
  const box = await action.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page, 'salidas en el celular');
  await ctx.close();
});
