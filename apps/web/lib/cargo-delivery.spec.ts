import type { CargoItem, CargoOrder } from '@yebo/contracts';
import {
  deliverLabel,
  orderLook,
  photoGroups,
  plateLabel,
  refusal,
  vehicleLines,
  waitText,
} from './cargo-delivery';

const line = (over: Partial<CargoItem>): CargoItem => ({
  id: `l${over.seq ?? 1}`,
  seq: 1,
  kind: 'PICKUP',
  description: 'Camioneta',
  quantity: 1,
  unitWeightKg: '2050.000',
  dimensions: null,
  goodsCategory: null,
  priceClassCode: 'CAMIONETA',
  vehicle: {
    plate: 'FGH-321',
    brand: 'Nissan',
    model: 'Frontier',
    color: 'Azul',
    vin: null,
    ownershipCard: null,
  },
  ...over,
});
const sacks = line({
  seq: 2,
  kind: 'GENERAL',
  description: 'Sacos',
  quantity: 3,
  unitWeightKg: '50.000',
  vehicle: null,
});
const order = (lines: CargoItem[], over: object = {}) =>
  ({ lines, assignments: [], evidence: [], ...over }) as unknown as CargoOrder;

describe('entregar carga (10.5d)', () => {
  it('dice qué se entrega sin mostrar la placa', () => {
    const one = order([line({})]);
    expect(orderLook(one)).toBe('Nissan Frontier azul · 2 050 kg');
    expect(orderLook(one)).not.toContain('FGH-321');
    expect(orderLook(order([line({}), sacks]))).toBe('2 renglones · 2 200 kg');
    expect([deliverLabel(one), deliverLabel(order([sacks])), deliverLabel(order([line({}), sacks]))]).toEqual(
      ['Entregar la camioneta', 'Entregar la carga', 'Entregar los 2 renglones'],
    );
    expect(vehicleLines(order([line({}), sacks]))).toHaveLength(1);
  });

  it('pide la placa de cada vehículo por su nombre', () => {
    expect(plateLabel(line({}), false)).toBe('Placa de la camioneta');
    expect(plateLabel(line({ kind: 'TRUCK', seq: 2 }), true)).toBe(
      'Placa del camión Nissan Frontier azul (renglón 2)',
    );
  });

  it('cuenta la espera por días de Lima', () => {
    // 04:30 UTC del 17 es todavía 16 en Lima.
    const now = new Date('2026-12-17T04:30:00Z');
    expect([
      waitText('2026-12-16T13:00:00Z', now),
      waitText('2026-12-15T23:00:00Z', now),
      waitText('2026-12-13T13:00:00Z', now),
      waitText(null, now),
    ]).toEqual(['Hoy', '1 día', '3 días', '—']);
  });

  it('explica por qué no se entregó y cuándo lo resuelve el remitente', () => {
    expect(refusal('La placa FGH-312 no es de este pedido').text).toMatch(
      /^La placa FGH-312 no es la del pedido\. No se entregó/,
    );
    const who = refusal(
      'El documento no es el del consignatario ni el de alguien autorizado por el remitente',
    );
    expect([who.sender, who.text]).toEqual([true, expect.stringContaining('No se entregó')]);
    expect(refusal('El pedido ya fue entregado')).toEqual({
      text: 'El pedido ya fue entregado',
      sender: false,
    });
  });

  it('agrupa las fotos por dónde se tomaron', () => {
    const o = order([line({})], {
      assignments: [
        { id: 'a2', itemSeq: 1, trip: { code: 'T2' } },
        { id: 'a1', itemSeq: 1, trip: { code: 'T1' } },
      ],
      evidence: [
        { id: 'e1', assignmentId: 'a2', deliveryId: null },
        { id: 'e2', assignmentId: 'a2', deliveryId: null },
        { id: 'e3', assignmentId: null, deliveryId: 'd1' },
      ],
    });
    expect(photoGroups(o)).toEqual([
      { title: 'Al cargar: camioneta FGH-321, T2', ids: ['e1', 'e2'] },
      { title: 'Al entregar', ids: ['e3'] },
    ]);
  });
});
