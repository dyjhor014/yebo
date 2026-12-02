import type { BoardingStop, TransferDeskTrip, TransferSummary } from '@yebo/contracts';
import { departing, holdLegs, loadsText, nextStop, readyText } from './departure-format';

const stop = (seq: number, over: Partial<BoardingStop> = {}): BoardingStop => ({
  seq,
  name: ['Pucallpa', 'Contamana', 'Iquitos'][seq] ?? '',
  allowsBoarding: true,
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
const AT = '2026-12-03T12:12:00.000Z';

const transfer = (
  status: TransferSummary['status'],
  fromSeq: number | null,
  packages: number,
): TransferSummary =>
  ({
    id: `${status}-${fromSeq}-${packages}`,
    status,
    packages,
    trip: fromSeq === null ? null : { fromSeq, toSeq: 2, fromName: 'Pucallpa', toName: 'Iquitos' },
  }) as unknown as TransferSummary;

describe('departing', () => {
  it('salen las listas que suben en esa parada; las que se cargan se quedan', () => {
    const r = departing(
      [
        transfer('READY', 0, 5),
        transfer('READY', 0, 2),
        transfer('DRAFT', 0, 1),
        transfer('READY', 1, 4),
        transfer('IN_TRANSIT', 0, 3),
        transfer('READY', null, 9),
      ],
      0,
    );
    expect(r.ready).toHaveLength(2);
    expect(r.loading).toHaveLength(1);
    expect(r.packages).toBe(7);
  });
  it('sin cargas en la parada', () => {
    expect(departing([transfer('READY', 1, 4)], 0)).toEqual({ ready: [], loading: [], packages: 0 });
  });
});

describe('textos', () => {
  it('cuenta cargas', () => {
    expect(readyText(1)).toBe('1 carga lista');
    expect(readyText(2)).toBe('2 cargas listas');
    expect(loadsText(0)).toBe('sin carga');
    expect(loadsText(1)).toBe('1 carga');
    expect(loadsText(3)).toBe('3 cargas');
  });
});

describe('holdLegs', () => {
  it('lo libre en kg por tramo, sin otras dimensiones', () => {
    const trip = {
      stops: [0, 1, 2].map((seq) => ({
        seq,
        name: stop(seq).name,
        departedAt: null,
        plannedDepartureAt: null,
      })),
      holds: [
        {
          zoneCode: 'BODEGA',
          name: 'Bodega',
          pools: [
            { dimension: 'WEIGHT_KG', capacity: 100, free: [63.5, 67.5] },
            { dimension: 'VOLUME_M3', capacity: 10, free: [9, 9] },
          ],
        },
        { zoneCode: 'CUB', name: 'Cubierta', pools: [{ dimension: 'UNITS', capacity: 20, free: [20, 20] }] },
      ],
    } as unknown as TransferDeskTrip;
    expect(holdLegs(trip)).toEqual([
      { key: 'BODEGA-0', label: 'Bodega · Pucallpa → Contamana', used: 0.365, text: 'quedan 63.5 de 100 kg' },
      { key: 'BODEGA-1', label: 'Bodega · Contamana → Iquitos', used: 0.325, text: 'quedan 67.5 de 100 kg' },
    ]);
  });
});

describe('nextStop', () => {
  it('sale del origen, llega y sale de la escala, y llega al destino', () => {
    expect(nextStop([stop(0), stop(1), stop(2)])).toMatchObject({ kind: 'depart', stop: { seq: 0 } });
    expect(nextStop([stop(0, { actualDepartureAt: AT }), stop(1), stop(2)])).toMatchObject({
      kind: 'arrive',
      stop: { seq: 1 },
    });
    expect(
      nextStop([stop(0, { actualDepartureAt: AT }), stop(1, { actualArrivalAt: AT }), stop(2)]),
    ).toMatchObject({ kind: 'depart', stop: { seq: 1 } });
    expect(
      nextStop([
        stop(0, { actualDepartureAt: AT }),
        stop(1, { actualArrivalAt: AT, actualDepartureAt: AT }),
        stop(2),
      ]),
    ).toMatchObject({ kind: 'arrive', stop: { seq: 2 } });
  });
  it('llegó al destino: nada más', () => {
    expect(
      nextStop([
        stop(0, { actualDepartureAt: AT }),
        stop(1, { actualArrivalAt: AT, actualDepartureAt: AT }),
        stop(2, { actualArrivalAt: AT }),
      ]),
    ).toBeNull();
  });
});
