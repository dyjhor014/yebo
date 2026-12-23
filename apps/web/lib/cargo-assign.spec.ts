import type { CargoDeskBoard, CargoDeskTripOffer, CargoItem } from '@yebo/contracts';
import {
  assignProblem,
  bar,
  buildAssignment,
  dropBusy,
  fitOf,
  fitRows,
  newAssignment,
  offersFor,
  spaceText,
  toggleSlot,
  zoneBars,
  type AssignDraft,
} from './cargo-assign';

const NB = ' ';
const TRIP = '0193a7b0-0000-7000-8000-000000000500';
const line = (seq: number, over: Partial<CargoItem> = {}) =>
  ({
    id: `l${seq}`,
    seq,
    kind: 'TRUCK',
    description: 'Camión',
    quantity: 1,
    unitWeightKg: '18000.000',
    dimensions: { lengthCm: 950, widthCm: 250, heightCm: 340 },
    vehicle: null,
    ...over,
  }) as CargoItem;
const digger = (seq: number) =>
  line(seq, {
    kind: 'HEAVY_MACHINERY',
    unitWeightKg: '22000.000',
    dimensions: { lengthCm: 980, widthCm: 290, heightCm: 310 },
  });
const slot = (code: string, x: number, free = true, h = 20) => ({ code, x, y: 0, w: 6, h, free });
const tightest = { from: 'Pucallpa', to: 'Contamana' };
const board = (over: { slots?: ReturnType<typeof slot>[]; freeKg?: number } = {}) =>
  ({
    trip: { id: TRIP },
    cellCm: 50,
    modality: 'RIVER',
    zones: [
      {
        code: 'VEHICULOS',
        name: 'Cubierta de vehículos',
        kind: 'VEHICLE_DECK',
        service: 'VEHICLE_TRANSPORT',
        constraints: {
          maxLengthM: 12,
          maxWidthM: 2.8,
          maxHeightM: 4.2,
          maxUnitKg: 20000,
          manualApproval: false,
        },
        slots: over.slots ?? [slot('V1', 0), slot('V2', 6, false), slot('V3', 12)],
        pools: [
          { dimension: 'WEIGHT_KG', capacity: 60000, free: over.freeKg ?? 57800, tightest },
          { dimension: 'LINEAR_M', capacity: 40, free: 34.7, tightest },
        ],
      },
      {
        code: 'CARGA',
        name: 'Cubierta de carga',
        kind: 'CARGO_DECK',
        service: 'CARGO',
        constraints: {
          maxLengthM: 12,
          maxWidthM: 4,
          maxHeightM: null,
          maxUnitKg: 25000,
          manualApproval: true,
        },
        slots: [],
        pools: [{ dimension: 'WEIGHT_KG', capacity: 40000, free: 40000, tightest }],
      },
    ],
  }) as unknown as CargoDeskBoard;
const at = (zoneCode: string, ...slotCodes: string[]) => ({ include: true, zoneCode, slotCodes });
const states = (b: CargoDeskBoard, lines: CargoItem[], d: AssignDraft, l: CargoItem) =>
  offersFor(b, lines, d, l)[0]?.slots.map((s) => s.state);

describe('asignar a un viaje', () => {
  const pair = [line(1), digger(2)];

  it('propone la primera zona donde cabe cada renglón, sin elegir el espacio', () => {
    expect(newAssignment(board(), pair)).toEqual({ 1: at('VEHICULOS'), 2: at('CARGA') });
    // Lo que ningún sitio recibe queda fuera del viaje.
    const sacks = line(3, { kind: 'GENERAL' });
    const deck = { ...board(), zones: board().zones.slice(0, 1) };
    expect(newAssignment(deck, [sacks])[3]).toEqual({ include: false, zoneCode: '', slotCodes: [] });
  });
  it('un renglón no puede tomar el espacio ni los kilos de otro del mismo pedido', () => {
    const two = [line(1), line(2)];
    const draft = { 1: at('VEHICULOS', 'V1'), 2: at('VEHICULOS') };
    expect(states(board(), two, draft, line(2))).toEqual(['taken', 'busy', 'free']);
    expect(
      states(board(), two, { ...draft, 1: { ...at('VEHICULOS', 'V1'), include: false } }, line(2)),
    ).toEqual(['free', 'busy', 'free']);
    const tight = board({ freeKg: 30000 });
    expect(offersFor(tight, two, draft, line(2))[0]?.reason).toMatch(/solo quedan 12000 kg/);
    expect(assignProblem(tight, two, draft)).toMatch(/^Renglón 1: .*solo quedan 12000 kg/);
    // El segundo se propone en la otra zona si en la primera ya no caben los dos.
    expect(newAssignment(tight, two)[2]).toEqual(at('CARGA'));
  });
  it('dice lo primero que falta', () => {
    expect(assignProblem(board(), pair, { 1: at('VEHICULOS'), 2: at('CARGA') })).toBe(
      'Renglón 1: elige un espacio en «Cubierta de vehículos»',
    );
    expect(assignProblem(board(), pair, { 1: at('VEHICULOS', 'V1'), 2: at('VEHICULOS') })).toMatch(
      /renglón 2 no cabe en «Cubierta de vehículos»/,
    );
    expect(assignProblem(board(), pair, { 1: at('VEHICULOS', 'V1'), 2: at('CARGA') })).toBeNull();
    const none = { 1: { ...at('VEHICULOS'), include: false }, 2: { ...at('CARGA'), include: false } };
    expect(assignProblem(board(), pair, none)).toBe('Elige al menos un renglón para este viaje');
  });
  it('varias unidades: un espacio por cada una, y lo dice si no alcanzan', () => {
    const twins = line(1, { kind: 'OVERSIZED', quantity: 2, unitWeightKg: '3000.000' });
    expect(states(board(), [twins], {}, twins)).toEqual(['free', 'busy', 'free']);
    expect(offersFor(board(), [twins], {}, twins)[0]?.reason).toBeNull();
    let place = toggleSlot(at('VEHICULOS'), 'V1', 2);
    expect(assignProblem(board(), [twins], { 1: place })).toMatch(/elige 2 espacios/);
    place = toggleSlot(place, 'V3', 2);
    expect(assignProblem(board(), [twins], { 1: place })).toBeNull();
    expect(toggleSlot(place, 'V2', 2).slotCodes).toEqual(['V3', 'V2']);
    expect(toggleSlot(place, 'V1', 2).slotCodes).toEqual(['V3']);
    const one = board({ slots: [slot('V1', 0), slot('V2', 6, false)] });
    expect(offersFor(one, [twins], {}, twins)[0]?.reason).toBe(
      'Necesita 2 espacios y solo queda 1 donde quepa.',
    );
  });
  it('si ocupan un espacio mientras se elige, lo suelta y dice cuál', () => {
    const draft = { 1: at('VEHICULOS', 'V3'), 2: at('CARGA') };
    expect(dropBusy(board(), draft).lost).toEqual([]);
    const gone = dropBusy(board({ slots: [slot('V1', 0), slot('V3', 12, false)] }), draft);
    expect(gone).toEqual({ draft: { 1: at('VEHICULOS'), 2: at('CARGA') }, lost: ['V3'] });
  });
  it('pide solo los renglones que van en este viaje', () => {
    const built = buildAssignment(TRIP, pair, {
      1: at('VEHICULOS', 'V1'),
      2: { ...at('CARGA'), include: false },
    });
    if (!built.ok) throw new Error(built.message);
    expect(built.data).toEqual({
      tripId: TRIP,
      items: [{ itemSeq: 1, zoneCode: 'VEHICULOS', slotCodes: ['V1'] }],
    });
  });
});

describe('compatibilidad y ocupación', () => {
  it('manda el máximo más corto, el de la zona o el del espacio elegido', () => {
    const [deck] = offersFor(board(), [line(1)], {}, line(1));
    if (!deck) throw new Error('sin zona');
    const rows = fitRows(fitOf(line(1)), deck, ['V1']);
    expect(rows.map((r) => [r.measure, r.declared, r.max, r.fits])).toEqual([
      ['Largo', `9.50${NB}m`, `10.00${NB}m (V1)`, true],
      ['Ancho', `2.50${NB}m`, `2.80${NB}m`, true],
      ['Alto', `3.40${NB}m`, `4.20${NB}m`, true],
      ['Peso', `18${NB}000${NB}kg`, `20${NB}000${NB}kg`, true],
    ]);
    const heavy = fitRows(fitOf(digger(1)), deck, []);
    expect(heavy.map((r) => r.fits)).toEqual([true, false, true, false]);
    expect(fitRows(fitOf(line(1, { dimensions: null })), deck, [])[0]).toMatchObject({
      declared: null,
      fits: null,
    });
  });
  it('las barras separan lo ocupado de lo de este pedido y dicen lo que queda', () => {
    const zone = board().zones[0];
    if (!zone) throw new Error('sin zona');
    const [kg, m] = zoneBars(zone, [line(1)], { 1: at('VEHICULOS', 'V1') });
    expect(kg).toMatchObject({
      label: 'Peso · Pucallpa → Contamana',
      text: `quedan 39${NB}800 de 60${NB}000${NB}kg`,
      ownPct: 30,
    });
    expect(m?.text).toBe(`quedan 25.2 de 40${NB}m`);
    // Nunca se pasa del ancho de la barra ni queda en negativo.
    expect(bar({ dimension: 'WEIGHT_KG', capacity: 100, used: 80, own: 50 })).toMatchObject({
      text: `quedan 0 de 100${NB}kg`,
      usedPct: 80,
      ownPct: 20,
    });
  });
  it('lo libre de un viaje, solo de las zonas que sirven', () => {
    const z = (over: object) => ({
      code: 'Z',
      name: 'Cubierta',
      kind: 'VEHICLE_DECK',
      service: 'X',
      ...over,
    });
    const offer = {
      space: [
        z({ slots: { free: 5, total: 6 }, weight: { free: 57800, capacity: 60000 } }),
        z({ name: 'Otra', slots: { free: 0, total: 2 }, weight: null }),
        z({ name: 'Bodega', kind: 'HOLD', service: 'CARGO', slots: null, weight: null }),
      ],
    } as unknown as CargoDeskTripOffer;
    expect(spaceText(offer, ['TRUCK'])).toEqual([
      `Cubierta: 5 espacios y 57${NB}800${NB}kg libres`,
      'Otra: sin espacios libres',
    ]);
    expect(spaceText(offer, ['GENERAL'])).toEqual(['Bodega']);
  });
});
