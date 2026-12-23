import type { Booking, BookingItem, DeskBoard } from '@yebo/contracts';
import { bookingPeople, exchangeOptions, holdMinutesLeft, isSamePlace } from './exchange-draft';

const place = (code: string, over: object = {}) => ({
  code,
  kind: 'SEAT' as const,
  parentCode: null,
  asUnit: false,
  priceClassCode: 'GENERAL',
  price: '80.00',
  free: true,
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  ...over,
});
const board: DeskBoard = {
  tripId: 'T1',
  fromSeq: 0,
  toSeq: 2,
  travelDate: '2026-11-30',
  personsFree: 10,
  zones: [
    {
      code: 'SALON',
      name: 'Salón',
      deck: 0,
      places: [place('10A'), place('2A', { free: false }), place('2B', { price: null }), place('1A')],
      pooled: null,
      bed: null,
    },
    {
      code: 'LIBRE',
      name: 'Zona libre',
      deck: 0,
      places: [],
      pooled: { free: 0, priceClassCode: 'GENERAL', price: '60.00' },
      bed: null,
    },
  ],
};
const item = (over: object = {}) =>
  ({
    resourceCode: '2A',
    zoneCode: 'SALON',
    infantAmount: '5.00',
    passenger: { givenNames: 'Rosa', lastNames: 'Pérez' },
    ...over,
  }) as unknown as BookingItem;
const booking = (over: object = {}) =>
  ({
    trip: { id: 'T1', code: 'X' },
    fromSeq: 0,
    toSeq: 2,
    status: 'HOLD',
    holdExpiresAt: '2026-11-29T10:00:00.000Z',
    items: [item()],
    ...over,
  }) as unknown as Booking;

describe('cambio de boleto (8.6b)', () => {
  it('libres con tarifa, en orden natural, y el suyo si es el mismo viaje; con el cobro del infante', () => {
    expect(exchangeOptions(board, booking(), item()).map((o) => [o.value, o.label, o.price])).toEqual([
      ['r:1A', 'Asiento 1A', 8500],
      ['r:2A', 'Asiento 2A (su lugar actual)', 8500],
      ['r:10A', 'Asiento 10A', 8500],
    ]);
    // En otro viaje, el 2A ocupado no es el suyo.
    expect(
      exchangeOptions(board, booking({ trip: { id: 'T9', code: 'Y' } }), item()).map((o) => o.value),
    ).toEqual(['r:1A', 'r:10A']);
    // Su zona por personas, aunque no queden cupos para otros.
    expect(
      exchangeOptions(board, booking(), item({ resourceCode: null, zoneCode: 'LIBRE' })).map((o) => o.value),
    ).toEqual(['r:1A', 'r:10A', 'z:LIBRE']);
  });

  it('el mismo viaje, tramo y lugar no es un cambio', () => {
    const next = { tripId: 'T1', fromSeq: 0, toSeq: 2, place: { resourceCode: '2A' } };
    expect(isSamePlace(booking(), item(), next)).toBe(true);
    expect(isSamePlace(booking(), item(), { ...next, toSeq: 1 })).toBe(false);
    expect(isSamePlace(booking(), item(), { ...next, place: { resourceCode: '1A' } })).toBe(false);
    expect(isSamePlace(booking(), item(), { ...next, place: { zoneCode: 'SALON' } })).toBe(false);
  });

  it('pasajeros y minutos de la retención', () => {
    expect(bookingPeople(booking())).toBe('Rosa Pérez');
    expect(bookingPeople(booking({ items: [item(), item(), item()] }))).toBe('Rosa Pérez y 2 más');
    const at = (iso: string) => holdMinutesLeft(booking(), Date.parse(iso));
    expect([at('2026-11-29T09:52:10Z'), at('2026-11-29T10:00:01Z')]).toEqual([8, 0]);
    expect(holdMinutesLeft(booking({ status: 'CONFIRMED' }), 0)).toBe(0);
  });
});
