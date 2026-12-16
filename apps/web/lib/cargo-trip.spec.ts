import type { TripCargo, TripCargoLine } from '@yebo/contracts';
import {
  cargoName,
  cargoPlace,
  cargoState,
  cargoTables,
  leaveButton,
  leaving,
  linesKilos,
  loadHref,
  loadingStop,
  namesOf,
  progress,
  remaining,
  unloadingStops,
  weightBars,
} from './cargo-trip';

const AT = '2026-12-18T12:05:00.000Z';
const line = (over: Partial<TripCargoLine>): TripCargoLine => ({
  assignmentId: 'a1',
  orderId: 'o1',
  orderLabel: 'YC-AAAAA-AAAAA',
  itemSeq: 1,
  kind: 'TRUCK',
  description: 'Camión',
  quantity: 1,
  plate: 'ABC-123',
  vehicle: { brand: 'Volvo', model: 'FMX', color: 'Blanco' },
  totalWeightKg: '18000.000',
  zoneCode: 'VEHICULOS',
  zoneName: 'Cubierta de vehículos',
  slotCodes: ['V3'],
  status: 'CONFIRMED',
  fromSeq: 0,
  toSeq: 2,
  loadedAt: null,
  unloadedAt: null,
  photoIds: [],
  ...over,
});
const digger = line({
  assignmentId: 'a2',
  kind: 'HEAVY_MACHINERY',
  description: 'Excavadora',
  plate: null,
  vehicle: null,
  totalWeightKg: '22000.000',
  zoneName: 'Maquinaria',
  slotCodes: [],
  status: 'PLANNED',
});
const sacks = line({
  assignmentId: 'a3',
  kind: 'GENERAL',
  description: 'Sacos de arroz',
  quantity: 1200,
  plate: null,
  vehicle: null,
  totalWeightKg: '6000.500',
  zoneName: 'Bodega',
  slotCodes: [],
  toSeq: 1,
});
const trip = (
  lines: TripCargoLine[],
  times: [string | null, string | null][] = [
    [null, null],
    [null, null],
    [null, null],
  ],
  status: TripCargo['trip']['status'] = 'OPEN_FOR_SALE',
): TripCargo => ({
  trip: { id: 't1', code: 'PCL-IQT-261218-0700', status, vehicleCode: 'MN-02', plannedDepartureAt: AT },
  vehiclePhotos: 4,
  zones: [
    {
      code: 'VEHICULOS',
      name: 'Cubierta de vehículos',
      capacityKg: 60000,
      usedKg: 20200,
      tightest: { from: 'Pucallpa', to: 'Contamana' },
    },
  ],
  stops: ['Pucallpa', 'Contamana', 'Iquitos'].map((name, seq) => ({
    seq,
    name,
    arrivedAt: times[seq]?.[0] ?? null,
    departedAt: times[seq]?.[1] ?? null,
    load: lines.filter((l) => l.fromSeq === seq),
    unload: lines.filter((l) => l.toSeq === seq),
  })),
});
const loaded = (l: TripCargoLine) => ({ ...l, loadedAt: AT });

describe('la carga del viaje (10.5c)', () => {
  it('nombra cada renglón, su lugar y el peso de varios', () => {
    expect(cargoName(line({}))).toBe('Camión ABC-123');
    expect(cargoName(sacks)).toBe('Sacos de arroz · 1 200 unidades');
    expect([cargoPlace(line({})), cargoPlace(sacks)]).toEqual(['V3', 'Bodega']);
    expect(linesKilos([line({}), sacks])).toBe('24 000.5 kg');
    expect(namesOf([line({}), digger])).toBe('Camión ABC-123 (YC-AAAAA-AAAAA) y Excavadora (YC-AAAAA-AAAAA)');
  });

  it('el estado sigue las horas del viaje', () => {
    const before = trip([]);
    const sailing = trip([], [[null, AT]], 'DEPARTED');
    const there = trip(
      [],
      [
        [null, AT],
        [AT, AT],
        [AT, null],
      ],
      'ARRIVED',
    );
    expect(cargoState(before, line({})).label).toBe('Por cargar');
    expect(cargoState(before, digger).label).toBe('Espera aprobación');
    expect(cargoState(before, loaded(line({}))).label).toBe('Cargado');
    expect(cargoState(sailing, loaded(line({}))).label).toBe('En viaje');
    expect(cargoState(there, loaded(line({}))).label).toBe('Por bajar');
    expect(cargoState(there, { ...loaded(line({})), unloadedAt: AT }).label).toBe('Descargado');
  });

  it('se carga donde está el viaje y se baja donde ya llegó, también lo que quedó de antes', () => {
    const all = [loaded(line({})), loaded(sacks), line({ assignmentId: 'a4', fromSeq: 1 })];
    expect(loadingStop(trip(all))?.name).toBe('Pucallpa');
    expect(unloadingStops(trip(all))).toEqual([]);
    const sailing = trip(all, [[null, AT]], 'DEPARTED');
    expect([loadingStop(sailing), unloadingStops(sailing)]).toEqual([null, []]);
    const midway = trip(
      all,
      [
        [null, AT],
        [AT, null],
      ],
      'DEPARTED',
    );
    expect(loadingStop(midway)?.name).toBe('Contamana');
    expect(unloadingStops(midway).map((s) => [s.name, s.unload.length])).toEqual([['Contamana', 1]]);
    const end = trip(
      all,
      [
        [null, AT],
        [AT, AT],
        [AT, null],
      ],
      'ARRIVED',
    );
    expect(loadingStop(end)).toBeNull();
    // Lo que no se cargó no se ofrece para bajar.
    expect(unloadingStops(end).map((s) => [s.name, s.unload.length])).toEqual([
      ['Contamana', 1],
      ['Iquitos', 1],
    ]);
    expect(loadingStop(trip(all, undefined, 'CANCELLED'))).toBeNull();
  });

  it('las tablas: lo que sube antes de salir y lo que va a bordo, por destino', () => {
    const all = [loaded(line({})), loaded(sacks), digger];
    expect(cargoTables(trip(all)).map((t) => [t.key, t.lines.length])).toEqual([['up-0', 3]]);
    expect(cargoTables(trip(all, [[null, AT]], 'DEPARTED')).map((t) => [t.key, t.lines.length])).toEqual([
      ['down-1', 1],
      ['down-2', 1],
    ]);
  });

  it('al salir: lo cargado sale y lo demás pierde su lugar', () => {
    const out = leaving(trip([loaded(line({})), sacks, digger]), 0);
    expect([out.going, out.unloaded, out.pending, out.left].map((x) => x.length)).toEqual([1, 1, 1, 2]);
    expect([leaveButton(0), leaveButton(1), leaveButton(2)]).toEqual([
      'Registrar salida',
      'Salir sin 1 renglón',
      'Salir sin 2 renglones',
    ]);
  });

  it('el avance y lo que falta', () => {
    expect(progress(1, 4, 'cargado')).toBe('1 de 4 renglones cargados');
    expect(progress(1, 1, 'descargado')).toBe('1 de 1 renglón descargado');
    const at = (lines: TripCargoLine[]) => remaining(trip(lines).stops[0]!);
    expect(at([loaded(line({})), sacks, digger])).toBe('Falta 1 renglón por cargar y 1 espera aprobación.');
    expect(at([sacks, sacks])).toBe('Faltan 2 renglones por cargar.');
    expect(at([digger])).toBe('1 espera aprobación.');
    expect(at([loaded(sacks)])).toBe('Está cargado todo lo que sube aquí.');
  });

  it('el peso de cada zona y los enlaces del celular', () => {
    expect(weightBars(trip([]))).toEqual([
      expect.objectContaining({
        key: 'VEHICULOS',
        label: 'Cubierta de vehículos · peso · Pucallpa → Contamana',
        text: 'quedan 39 800 de 60 000 kg',
      }),
    ]);
    expect([loadHref('t1'), loadHref('t1', 'descargar')]).toEqual([
      '/panel/salidas/cargar?viaje=t1',
      '/panel/salidas/cargar?viaje=t1&hacer=descargar',
    ]);
  });
});
