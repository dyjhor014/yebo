import type { BoardingStop, BoardingView, ManifestPassenger } from '@yebo/contracts';
import encodeQR from 'qr';
import {
  boardingStops,
  currentStop,
  lastTime,
  luggageText,
  manifestRows,
  manifestTotal,
  minorText,
  nameList,
  parseCrew,
  parseLuggage,
  situationOf,
  stopAction,
} from './boarding-draft';
import { SAME_QR_MS, isTicketQr, readQr, repeatFilter } from './qr-scan';

const stop = (seq: number, name: string, over: Partial<BoardingStop> = {}): BoardingStop => ({
  seq,
  name,
  allowsBoarding: seq < 2,
  plannedArrivalAt: null,
  plannedDepartureAt: null,
  actualArrivalAt: null,
  actualDepartureAt: null,
  pending: 0,
  boarded: 0,
  denied: 0,
  noShow: 0,
  ...over,
});
const AT = '2026-11-30T12:04:00.000Z';
const view = (over: Partial<BoardingStop>[] = [], status: BoardingView['trip']['status'] = 'DEPARTED') =>
  ({
    trip: { status },
    stops: ['Pucallpa', 'Contamana', 'Iquitos'].map((n, i) => stop(i, n, over[i])),
    timeEvents: [],
    passengers: [],
  }) as unknown as BoardingView;

describe('paradas y horas', () => {
  it('situación de cada pasajero: deshacer lo devuelve a por embarcar', () => {
    const p = (ticketStatus: 'ISSUED' | 'BOARDED' | 'NO_SHOW', event?: 'DENIED' | 'UNBOARDED') =>
      situationOf({ ticketStatus, lastEvent: event ? { event, method: null, reason: null, at: AT } : null });
    expect([
      p('ISSUED'),
      p('ISSUED', 'UNBOARDED'),
      p('ISSUED', 'DENIED'),
      p('BOARDED'),
      p('NO_SHOW'),
    ]).toEqual(['pending', 'pending', 'denied', 'boarded', 'noShow']);
  });

  it('la parada que toca: la primera sin salir; el destino no embarca', () => {
    expect(boardingStops(view().stops).map((s) => s.name)).toEqual(['Pucallpa', 'Contamana']);
    expect(currentStop(view().stops)?.name).toBe('Pucallpa');
    expect(currentStop(view([{ actualDepartureAt: AT }]).stops)?.name).toBe('Contamana');
    expect(currentStop(view([{ actualDepartureAt: AT }, { actualDepartureAt: AT }]).stops)?.name).toBe(
      'Contamana',
    );
    // Dejó de admitir subidas, pero tiene pasajeros vendidos.
    const odd = view([{}, { allowsBoarding: false, pending: 1 }]);
    expect(boardingStops(odd.stops)).toHaveLength(2);
  });

  it('qué se registra en cada parada, en orden; con el viaje terminado, nada', () => {
    const v = view();
    expect(stopAction(v, 0)).toEqual({ kind: 'depart', blockedBy: null });
    expect(stopAction(v, 1)).toEqual({ kind: 'arrive', blockedBy: 'Antes, la salida de Pucallpa' });
    const left = view([{ actualDepartureAt: AT }]);
    expect(stopAction(left, 0)).toBeNull();
    expect(stopAction(left, 1)).toEqual({ kind: 'arrive', blockedBy: null });
    const there = view([{ actualDepartureAt: AT }, { actualArrivalAt: AT }]);
    expect(stopAction(there, 1)).toEqual({ kind: 'depart', blockedBy: null });
    expect(stopAction(there, 2)).toEqual({ kind: 'arrive', blockedBy: 'Antes, la salida de Contamana' });
    const done = [{ actualDepartureAt: AT }, { actualDepartureAt: AT }, { actualArrivalAt: AT }];
    expect(stopAction(view(done), 2)).toBeNull();
    expect(stopAction(view([], 'ARRIVED'), 0)).toBeNull();
    expect(stopAction(view([], 'PLANNED'), 0)).toBeNull();
  });

  it('la última hora y quién la puso', () => {
    expect(lastTime(view())).toBeNull();
    const v = view([{ actualDepartureAt: AT }, { actualArrivalAt: AT }]);
    v.timeEvents = [
      { stopSeq: 0, event: 'DEPARTED', reason: null, by: 'Ana', at: AT },
      { stopSeq: 1, event: 'ARRIVED', reason: null, by: 'Luis', at: AT },
      { stopSeq: 1, event: 'ARRIVAL_REVERTED', reason: 'x', by: 'Eva', at: AT },
      { stopSeq: 1, event: 'ARRIVED', reason: null, by: 'Carla', at: AT },
    ];
    expect(lastTime(v)).toMatchObject({ kind: 'arrival', by: 'Carla', stop: { name: 'Contamana' } });
  });

  it('nombres de los no presentados', () => {
    expect(nameList(['A'])).toBe('A');
    expect(nameList(['A', 'B', 'C'])).toBe('A, B y C');
    expect(nameList(['A', 'B', 'C', 'D'], 2)).toBe('A, B y 2 más');
  });
});

describe('equipaje y tripulación', () => {
  it('equipaje: coma o punto, vacío y errores', () => {
    expect(parseLuggage('2', '18,5')).toEqual({ pieces: 2, weightKg: '18.50' });
    expect(parseLuggage('', '')).toEqual({ pieces: 0, weightKg: null });
    expect(parseLuggage('1', '')).toEqual({ pieces: 1, weightKg: null });
    for (const [p, w] of [
      ['1.5', ''],
      ['51', ''],
      ['-1', ''],
      ['1', 'mucho'],
      ['1', '1.234'],
      ['0', '3'],
    ] as const) {
      expect(parseLuggage(p, w)).toHaveProperty('error');
    }
    expect(luggageText({ pieces: 1, weightKg: null })).toBe('1 pieza');
    expect(luggageText({ pieces: 2, weightKg: '18.50' })).toBe('2 piezas, 18.50 kg');
    expect(luggageText({ pieces: 0, weightKg: null })).toBe('sin equipaje');
  });

  it('tripulación: las filas vacías no cuentan', () => {
    const row = (name: string, license = '') => ({ name, license, role: 'CAPTAIN' as const });
    expect(parseCrew([row(''), row(' Juan Tuesta ', 'PAT-778'), row('Eva Ruiz')])).toEqual([
      { name: 'Juan Tuesta', role: 'CAPTAIN', license: 'PAT-778' },
      { name: 'Eva Ruiz', role: 'CAPTAIN', license: null },
    ]);
    expect(parseCrew([row('', 'PAT-778')])).toEqual({ error: 'Escribe el nombre del tripulante 1' });
  });
});

describe('manifiesto', () => {
  const base: ManifestPassenger = {
    ticketCode: 'X',
    givenNames: 'Rosa María',
    lastNames: 'Pérez Ríos',
    docType: 'DNI',
    docNumber: '45678912',
    nationality: 'PE',
    sex: 'FEMALE',
    age: 36,
    origin: 'Pucallpa',
    destination: 'Iquitos',
    place: '2C',
    boarded: false,
    minor: null,
    infant: null,
  };
  const infant: ManifestPassenger['infant'] = {
    givenNames: 'Mateo',
    lastNames: 'Pérez Silva',
    docType: 'BIRTH_CERT',
    docNumber: 'PN88213',
    nationality: 'PE',
    sex: 'MALE',
    age: 1,
    relationship: 'MOTHER',
  };

  it('una fila por persona; el infante, debajo y sin correr la numeración', () => {
    const rows = manifestRows([base, { ...base, infant }, base]);
    expect(rows.map((r) => r.n)).toEqual(['1', '2', '2a', '3']);
    expect(rows[2]).toMatchObject({
      name: 'Pérez Silva, Mateo (infante en brazos, con el n.º 2)',
      docNumber: 'PN88213',
      sex: 'M',
      place: '2C',
    });
    expect(manifestTotal([base, { ...base, infant }])).toBe('2 pasajeros y 1 infante en brazos: 3 personas');
    expect(manifestTotal([base])).toBe('1 pasajero');
  });

  it('menor: con quién y con qué autorización', () => {
    expect(
      minorText({
        companionRelationship: 'RELATIVE',
        companionName: 'Carmen Ríos',
        authorization: { kind: 'NOTARIAL', number: 'N-2231', issuer: 'Notaría Ríos', date: '2026-11-20' },
      }),
    ).toBe('Con Carmen Ríos, familiar. Notarial N-2231, Notaría Ríos, 20/11/2026');
    expect(minorText({ companionRelationship: 'MOTHER', companionName: null, authorization: null })).toBe(
      'Con su madre',
    );
    expect(minorText({ companionRelationship: 'NONE', companionName: null, authorization: null })).toBe(
      'Viaja solo',
    );
  });
});

describe('lectura del QR', () => {
  const draw = (text: string, scale: number) => {
    const rows = encodeQR(text, 'raw', { ecc: 'medium', border: 4 });
    const side = rows.length * scale;
    const data = new Uint8ClampedArray(side * side * 4).fill(255);
    for (let y = 0; y < side; y += 1)
      for (let x = 0; x < side; x += 1)
        if (rows[Math.floor(y / scale)]?.[Math.floor(x / scale)])
          data.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
    return { width: side, height: side, data };
  };
  const payload = `YB1.${'a'.repeat(275)}.${'b'.repeat(86)}`;

  it('lee un QR del tamaño del boleto y, sin QR, no falla', () => {
    expect(readQr(draw(payload, 5))).toBe(payload);
    expect(readQr({ width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(200) })).toBeNull();
  });

  it('reconoce el de un boleto y descarta otros', () => {
    expect(isTicketQr(payload)).toBe(true);
    for (const t of ['https://yebo.pe', 'YB1.a', 'YB2.a.b', 'YB1.a.b c', ''])
      expect(isTicketQr(t)).toBe(false);
  });

  it('el mismo QR delante de la cámara no se lee dos veces seguidas', () => {
    let now = 0;
    const repeated = repeatFilter(() => now);
    expect(repeated('x')).toBe(false);
    expect(repeated('x')).toBe(true);
    expect(repeated('y')).toBe(false);
    now += SAME_QR_MS;
    expect(repeated('y')).toBe(false);
  });
});
