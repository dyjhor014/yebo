import { packageLabel, type Transfer, type TransferDeskTrip, type TransferItem } from '@yebo/contracts';
import { fitSide } from './photo';
import {
  arrived,
  faltantes,
  holdBars,
  holdFree,
  holdOption,
  loadStops,
  loadText,
  receivedText,
  scanOutcome,
  siblingsText,
  stopAt,
  tripOption,
  unloadStops,
  unmeasured,
  vehicleText,
} from './transfer-format';

const A = 'M3VT6HQ9CB';
const B = 'K8PX4RN2DP';
const item = (code: string, seq: number, over: Partial<TransferItem> = {}): TransferItem => ({
  packageId: `${code}${seq}`,
  label: packageLabel(code, seq),
  shipmentId: code,
  destination: { id: 'd', code: 'IQT', name: 'Agencia Iquitos', locationName: 'Iquitos' },
  weightKg: '10.000',
  measured: true,
  status: 'PENDING',
  damaged: false,
  notes: null,
  receivedAt: null,
  incident: null,
  ...over,
});
const transfer = (items: TransferItem[], over: Partial<Transfer> = {}): Transfer =>
  ({
    id: 't',
    code: '7K2M9QXA',
    label: 'TR-7K2M-9QXA',
    status: 'DRAFT',
    origin: { id: 'o', code: 'PCL', name: 'Almacén Malecón', locationName: 'Pucallpa' },
    destination: { id: 'x', code: 'IQT', name: 'Almacén Centro', locationName: 'Iquitos' },
    trip: null,
    carrier: 'Camión de tercero, U1A-234',
    packages: items.length,
    createdAt: '2026-12-01T10:00:00Z',
    dispatchedAt: null,
    closedAt: null,
    observations: null,
    cancelReason: null,
    items,
    weightKg: '48.500',
    volumeM3: '0.400000',
    hold: null,
    ...over,
  }) as Transfer;
const hold = (pools: { dimension: string; capacity: number; free: number; mine: number }[]) => ({
  name: 'Bodega de popa',
  pools,
});

describe('textos del traslado', () => {
  it('en qué va: el viaje con su unidad, o el vehículo escrito', () => {
    const t = transfer([]);
    expect(vehicleText(t)).toBe('Camión de tercero, U1A-234');
    expect(
      vehicleText({
        ...t,
        carrier: null,
        trip: {
          id: 'v',
          code: 'PCL-IQT-261203-0700',
          fromSeq: 0,
          toSeq: 2,
          fromName: 'Pucallpa',
          toName: 'Iquitos',
          zoneCode: 'BODEGA',
          vehicleCode: 'LANCHA-01',
          departureAt: null,
        },
      }),
    ).toBe('PCL-IQT-261203-0700 · LANCHA-01');
  });
  it('la carga: bultos, kilos y m³ (sin volumen si falta una medida); lo de más no es de la carga', () => {
    const t = transfer([item(A, 1), item(A, 2), item(B, 1, { status: 'EXTRA' })]);
    expect(loadText(t)).toBe('2 bultos · 48.5 kg · 0.4 m³');
    expect(loadText({ ...t, items: [item(A, 1)], volumeM3: null })).toBe('1 bulto · 48.5 kg');
  });
  it('lo recibido: «3 bien, 1 dañado, 1 faltante y 1 de más»', () => {
    const t = transfer([
      item(A, 1, { status: 'RECEIVED' }),
      item(A, 2, { status: 'DAMAGED', damaged: true }),
      item(A, 3, { status: 'MISSING' }),
      item(B, 1, { status: 'RECEIVED' }),
      item(B, 2, { status: 'RECEIVED' }),
      item('T2WK7XA8NX', 1, { status: 'EXTRA' }),
    ]);
    expect(receivedText(t)).toBe('5 en la carga · 3 bien, 1 dañado, 1 faltante y 1 de más');
    expect(arrived(t)).toEqual({ done: 4, total: 5 });
    expect(receivedText(transfer([item(A, 1, { status: 'RECEIVED' })]))).toBe('1 en la carga · 1 bien');
    expect(receivedText(transfer([]))).toBe('0 en la carga');
  });
  it('faltantes en singular y plural', () => {
    expect([faltantes(1), faltantes(3)]).toEqual(['1 faltante', '3 faltantes']);
  });
});

describe('la bodega del tramo', () => {
  it('cargando: lo de este traslado es la carga; quedan lo libre menos ella', () => {
    const t = transfer([item(A, 1), item(A, 2)], {
      hold: hold([
        { dimension: 'WEIGHT_KG', capacity: 5000, free: 1800, mine: 0 },
        { dimension: 'VOLUME_M3', capacity: 14, free: 4.8, mine: 0 },
      ]),
    });
    const [weight, volume] = holdBars(t);
    expect(weight).toEqual({
      label: 'Peso',
      others: 3200 / 5000,
      mine: 48.5 / 5000,
      text: 'quedan 1751.5 de 5000 kg',
      over: false,
    });
    expect(volume?.text).toBe('quedan 4.4 de 14 m³');
  });
  it('listo: lo suyo ya está ocupado y no se descuenta otra vez', () => {
    const t = transfer([item(A, 1)], {
      status: 'READY',
      hold: hold([{ dimension: 'WEIGHT_KG', capacity: 100, free: 39, mine: 61 }]),
    });
    expect(holdBars(t)).toEqual([
      { label: 'Peso', others: 0, mine: 0.61, text: 'quedan 39 de 100 kg', over: false },
    ]);
  });
  it('no cabe: dice cuánto falta; las barras no pasan del 100 %', () => {
    const t = transfer([item(A, 1)], {
      weightKg: '60.000',
      hold: hold([
        { dimension: 'WEIGHT_KG', capacity: 100, free: 40, mine: 0 },
        { dimension: 'UNITS', capacity: 0, free: 0, mine: 0 },
      ]),
    });
    expect(holdBars(t)).toEqual([
      { label: 'Peso', others: 0.6, mine: 0.4, text: 'faltan 20 kg', over: true },
    ]);
  });
  it('el volumen de la carga sube al milésimo', () => {
    const t = transfer([item(A, 1)], {
      volumeM3: '0.035100',
      hold: hold([{ dimension: 'VOLUME_M3', capacity: 1, free: 1, mine: 0 }]),
    });
    expect(holdBars(t)[0]?.text).toBe('quedan 0.964 de 1 m³');
  });
  it('sin viaje no hay barras ni medidas que pedir; con m³, los que no tienen medidas', () => {
    const t = transfer([item(A, 1, { measured: false }), item(B, 1)]);
    expect([holdBars(t), unmeasured(t)]).toEqual([[], []]);
    const weightOnly = { ...t, hold: hold([{ dimension: 'WEIGHT_KG', capacity: 9, free: 9, mine: 0 }]) };
    expect(unmeasured(weightOnly)).toEqual([]);
    const withVolume = { ...t, hold: hold([{ dimension: 'VOLUME_M3', capacity: 9, free: 9, mine: 0 }]) };
    expect(unmeasured(withVolume).map((i) => i.label)).toEqual([packageLabel(A, 1)]);
  });
});

describe('qué se escaneó', () => {
  const t = transfer([item(A, 1), item(A, 2, { status: 'RECEIVED' }), item(B, 1)]);
  it('un bulto de la carga, como sea que se escribió', () => {
    expect(scanOutcome(t, 'ye m3vt6 hq9cb 02')).toEqual({ kind: 'mine', items: [t.items[1]] });
  });
  it('el código del envío: sus bultos de la carga; si no viene, hay que escanear el bulto', () => {
    expect(scanOutcome(t, packageLabel(A, 1).slice(0, -3))).toEqual({
      kind: 'mine',
      items: [t.items[0], t.items[1]],
    });
    expect(scanOutcome(t, 'YE-T2WK7-XA8NX')).toEqual({ kind: 'whole', code: 'T2WK7XA8NX' });
  });
  it('un bulto que no viene: se pregunta; uno de un envío que sí viene, también', () => {
    expect(scanOutcome(t, 'YE-T2WK7-XA8NX-01')).toEqual({
      kind: 'other',
      label: 'YE-T2WK7-XA8NX-01',
      code: 'T2WK7XA8NX',
    });
    expect(scanOutcome(t, packageLabel(A, 3)).kind).toBe('other');
  });
  it('lo que no es una etiqueta', () => {
    expect(scanOutcome(t, 'https://ejemplo.pe')).toEqual({ kind: 'invalid' });
  });
  it('«Es 1 de 2 de su encomienda»: solo si van varios', () => {
    expect(siblingsText(t, t.items[1] as TransferItem)).toBe(' Es 2 de 2 de su encomienda en este traslado.');
    expect(siblingsText(t, t.items[2] as TransferItem)).toBe('');
  });
});

describe('nuevo traslado en un viaje', () => {
  const trip: TransferDeskTrip = {
    id: 'v',
    code: 'PCL-IQT-261203-0700',
    routeName: 'Pucallpa - Iquitos',
    vehicle: { code: 'LANCHA-01', name: null },
    stops: [
      {
        seq: 0,
        name: 'Pucallpa',
        departedAt: '2026-12-03T12:00:00Z',
        plannedDepartureAt: '2026-12-03T12:00:00Z',
      },
      { seq: 1, name: 'Contamana', departedAt: null, plannedDepartureAt: '2026-12-03T22:00:00Z' },
      { seq: 2, name: 'Requena', departedAt: null, plannedDepartureAt: '2026-12-04T10:00:00Z' },
      { seq: 3, name: 'Iquitos', departedAt: null, plannedDepartureAt: null },
    ],
    holds: [
      {
        zoneCode: 'POPA',
        name: 'Bodega de popa',
        pools: [{ dimension: 'WEIGHT_KG', capacity: 5000, free: [4000, 1800, 2500] }],
      },
    ],
  };
  it('carga donde el viaje no salió todavía, nunca en la última; descarga después', () => {
    expect(loadStops(trip).map((s) => s.name)).toEqual(['Contamana', 'Requena']);
    expect(unloadStops(trip, 1).map((s) => s.name)).toEqual(['Requena', 'Iquitos']);
    expect(stopAt(trip.stops, 'iquitos')?.seq).toBe(3);
    expect(stopAt(trip.stops, 'Lima')).toBeUndefined();
  });
  it('el viaje: la hora de salida donde carga, su ruta y la unidad', () => {
    expect(tripOption(trip)).toBe('17:00 · PCL-IQT · LANCHA-01');
    expect(tripOption(trip, 2)).toBe('05:00 · PCL-IQT · LANCHA-01');
  });
  it('lo libre de la bodega es el del tramo más lleno', () => {
    expect(holdFree(trip.holds[0] as TransferDeskTrip['holds'][number], 1, 3)).toEqual([
      { dimension: 'WEIGHT_KG', capacity: 5000, free: 1800 },
    ]);
    expect(holdOption(trip.holds[0] as TransferDeskTrip['holds'][number], 2, 3)).toBe(
      'Bodega de popa · quedan 2500 kg',
    );
  });
});

describe('la foto del daño', () => {
  it('a lo más 1600 px de lado, sin agrandar', () => {
    expect(fitSide(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitSide(3000, 4000)).toEqual({ width: 1200, height: 1600 });
    expect(fitSide(800, 600)).toEqual({ width: 800, height: 600 });
  });
});
