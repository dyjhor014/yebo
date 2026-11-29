import { CreateBookingRequestSchema, type DeskBoard } from '@yebo/contracts';
import {
  bookingRequest,
  cents,
  clock,
  emptyPassenger,
  isMinor,
  paidCents,
  paymentInput,
  pickedPlaces,
  ticketLabel,
  togglePlace,
} from './sale-draft';

const place = (code: string, over: object = {}) => ({
  code,
  kind: 'SEAT',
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
  tripId: '0193a7b0-0000-7000-8000-000000000001',
  fromSeq: 0,
  toSeq: 2,
  travelDate: '2026-11-30',
  personsFree: 40,
  zones: [
    { code: 'SALON', name: 'Salón', deck: 1, places: [place('1A'), place('1B')], pooled: null },
    {
      code: 'CAMAROTES',
      name: 'Camarotes',
      deck: 1,
      places: [
        place('C1', { kind: 'CABIN', asUnit: true, price: '500.00' }),
        place('C1-B1', { kind: 'BED', parentCode: 'C1' }),
        place('C1-B2', { kind: 'BED', parentCode: 'C1' }),
      ],
      pooled: null,
    },
    {
      code: 'LIBRE',
      name: 'Zona libre',
      deck: 2,
      places: [],
      pooled: { free: 10, priceClassCode: 'GENERAL', price: '60.00' },
    },
  ],
};
const sale = {
  channelId: '0193a7b0-0000-7000-8000-000000000002',
  tripId: board.tripId,
  fromSeq: 0,
  toSeq: 2,
  travelDate: board.travelDate,
};
const adult = () => {
  const d = emptyPassenger();
  Object.assign(d.person, {
    docNumber: '45678912',
    givenNames: 'Rosa',
    lastNames: 'Pérez',
    sex: 'FEMALE',
    birthDate: '1990-04-12',
  });
  return d;
};

describe('venta en el mostrador (8.6a)', () => {
  it('lugares elegidos: asientos, camas y cupos de zona, en orden y con su precio', () => {
    expect(
      pickedPlaces(board, { codes: ['1B', 'C1-B1'], zones: { LIBRE: 2 } }).map((p) => [p.label, p.price]),
    ).toEqual([
      ['asiento 1B', '80.00'],
      ['cama C1-B1', '80.00'],
      ['Zona libre, cupo 1', '60.00'],
      ['Zona libre, cupo 2', '60.00'],
    ]);
  });

  it('un camarote completo y sus camas no se eligen a la vez', () => {
    const at = (code: string) => board.zones.flatMap((z) => z.places).find((p) => p.code === code)!;
    expect(togglePlace(board, ['1A', 'C1-B1', 'C1-B2'], at('C1'))).toEqual(['1A', 'C1']);
    expect(togglePlace(board, ['1A', 'C1'], at('C1-B2'))).toEqual(['1A', 'C1-B2']);
    expect(togglePlace(board, ['1A'], at('1A'))).toEqual([]);
  });

  it('petición válida: adulto con infante y gestante, y menor con su autorización', () => {
    const mom = adult();
    mom.infant = {
      person: {
        ...adult().person,
        docType: 'BIRTH_CERT',
        docNumber: 'PN88213',
        givenNames: 'Mateo',
        birthDate: '',
        age: '1',
      },
      relationship: 'MOTHER',
    };
    mom.pregnant = true;
    mom.careAccepted = true;
    const kid = adult();
    Object.assign(kid.person, { docNumber: '73456123', birthDate: '2014-03-02' });
    Object.assign(kid, {
      companion: 'RELATIVE',
      companionName: 'Carmen Ríos',
      authNumber: 'N-2231',
      authIssuer: 'Notaría Ríos',
      authDate: '2026-11-20',
    });
    expect(isMinor(kid.person, board.travelDate)).toBe(true);
    const places = pickedPlaces(board, { codes: ['1A', '1B'], zones: {} });
    const body = bookingRequest(sale, places, [mom, kid], '1');
    expect(CreateBookingRequestSchema.safeParse(body).success).toBe(true);
    expect(body.passengers[0]).toMatchObject({ age: null, minor: null, infant: { age: 1 } });
    expect(body.passengers[1]).toMatchObject({
      infant: null,
      pregnancy: null,
      minor: { companionRelationship: 'RELATIVE', authorization: { kind: 'NOTARIAL', number: 'N-2231' } },
    });
    // Con su madre no hace falta autorización; solo, no lleva acompañante.
    kid.companion = 'MOTHER';
    expect(bookingRequest(sale, places, [mom, kid], '1').passengers[1]?.minor?.authorization).toBeNull();
    kid.companion = 'NONE';
    expect(bookingRequest(sale, places, [mom, kid], '1').passengers[1]?.minor?.companionName).toBeNull();
    // Sin aceptar el consentimiento por escrito, no pasa.
    mom.careAccepted = false;
    expect(CreateBookingRequestSchema.safeParse(bookingRequest(sale, places, [mom, kid], '1')).success).toBe(
      false,
    );
  });

  it('pagos: céntimos exactos, medios y referencias', () => {
    expect([cents('100'), cents('0,5'), cents('19.99'), cents('1.999'), cents('x'), cents('')]).toEqual([
      10000,
      50,
      1999,
      null,
      null,
      null,
    ]);
    expect(
      paidCents([
        { option: 'CASH', amount: '0.10', reference: '' },
        { option: 'YAPE', amount: '0.20', reference: '1' },
      ]),
    ).toBe(30);
    expect(paidCents([{ option: 'CASH', amount: '', reference: '' }])).toBeNull();
    expect(paymentInput({ option: 'YAPE', amount: '60', reference: ' 778 ' })).toEqual({
      method: 'WALLET',
      walletBrand: 'YAPE',
      amount: '60.00',
      reference: '778',
      provider: null,
    });
    expect(paymentInput({ option: 'CASH', amount: '1,5', reference: 'sobra' })).toMatchObject({
      method: 'CASH',
      amount: '1.50',
      reference: null,
    });
  });

  it('código del boleto y reloj de la retención', () => {
    expect(ticketLabel('H4T9KX2MPA')).toBe('YB-H4T9K-X2MPA');
    expect([clock(760), clock(5), clock(-3)]).toEqual(['12:40', '0:05', '0:00']);
  });
});
