import {
  BookingSettingsSchema,
  UpdateBookingSettingsSchema,
  ExchangeBookingRequestSchema,
  CreateBookingRequestSchema,
  IdempotencyKeySchema,
  MinorDetailsSchema,
  ageOn,
} from './bookings';

const person = (docNumber: string, over: object = {}) => ({
  givenNames: 'Rosa',
  lastNames: 'Pérez',
  docType: 'DNI',
  docNumber,
  nationality: 'PE',
  sex: 'FEMALE',
  birthDate: null,
  phone: null,
  emergencyPhone: null,
  email: null,
  ...over,
});
const passenger = (docNumber: string, over: object = {}) => ({
  person: person(docNumber),
  age: 30,
  place: { resourceCode: '1A' },
  minor: null,
  infant: null,
  pregnancy: null,
  ...over,
});
const body = (passengers: object[], over: object = {}) => ({
  channelId: '0193a7b0-0000-7000-8000-000000000001',
  tripId: '0193a7b0-0000-7000-8000-000000000002',
  fromSeq: 0,
  toSeq: 2,
  passengers,
  ...over,
});
const messages = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
  r.error?.issues.map((i) => i.message) ?? [];

describe('reservas', () => {
  it('edad cumplida a una fecha, con y sin cumpleaños pasado', () => {
    expect(ageOn('1990-04-12', '2026-04-11')).toBe(35);
    expect(ageOn('1990-04-12', '2026-04-12')).toBe(36);
    expect(ageOn('2026-01-01', '2026-12-31')).toBe(0);
    expect(ageOn('2027-01-01', '2026-12-31')).toBe(-1);
  });

  it('una reserva: tramo en orden, sin personas ni lugares repetidos, edad o fecha de nacimiento', () => {
    expect(CreateBookingRequestSchema.safeParse(body([passenger('12345678')])).success).toBe(true);
    expect(
      messages(CreateBookingRequestSchema.safeParse(body([passenger('12345678')], { toSeq: 0 }))),
    ).toContain('La parada de destino es posterior a la de origen');
    expect(
      messages(
        CreateBookingRequestSchema.safeParse(
          body([passenger('12345678'), passenger('12 345 678', { place: { resourceCode: '1B' } })]),
        ),
      ),
    ).toContain('Una persona aparece dos veces en la reserva');
    expect(
      messages(CreateBookingRequestSchema.safeParse(body([passenger('12345678'), passenger('87654321')]))),
    ).toContain('Un lugar aparece dos veces en la reserva');
    expect(
      messages(CreateBookingRequestSchema.safeParse(body([passenger('12345678', { age: null })]))),
    ).toContain('Indica la edad o la fecha de nacimiento');
    expect(CreateBookingRequestSchema.safeParse(body([])).success).toBe(false);
  });

  it('menores: acompañante y autorización de viaje sin su padre ni su madre', () => {
    const minor = (o: object) => MinorDetailsSchema.safeParse(o);
    expect(
      minor({ companionRelationship: 'MOTHER', companionName: 'Rosa', authorization: null }).success,
    ).toBe(true);
    expect(
      messages(minor({ companionRelationship: 'RELATIVE', companionName: 'Tía', authorization: null })),
    ).toEqual(['Sin su padre ni su madre, el menor necesita la autorización de viaje (notarial o judicial)']);
    const auth = { kind: 'NOTARIAL', number: '12-2026', issuer: 'Notaría Pérez', date: '2026-11-01' };
    expect(minor({ companionRelationship: 'NONE', companionName: null, authorization: auth }).success).toBe(
      true,
    );
    expect(
      messages(minor({ companionRelationship: 'NONE', companionName: 'Alguien', authorization: auth })),
    ).toEqual(['Si viaja solo, no lleva acompañante']);
    expect(
      messages(minor({ companionRelationship: 'FATHER', companionName: 'Papá', authorization: auth })),
    ).toEqual(['Con su padre o su madre no hace falta la autorización']);
  });

  it('gestante: solo una pasajera y con aceptación por escrito; infante menor de 5 años', () => {
    const pregnancy = { medicalCertificate: false, consentTextVersion: '1', writtenAcceptance: true };
    expect(CreateBookingRequestSchema.safeParse(body([passenger('12345678', { pregnancy })])).success).toBe(
      true,
    );
    expect(
      messages(
        CreateBookingRequestSchema.safeParse(
          body([passenger('12345678', { person: person('12345678', { sex: 'MALE' }), pregnancy })]),
        ),
      ),
    ).toContain('Solo una pasajera puede declararse gestante');
    expect(
      CreateBookingRequestSchema.safeParse(
        body([passenger('12345678', { pregnancy: { ...pregnancy, writtenAcceptance: false } })]),
      ).success,
    ).toBe(false);
    const infant = (age: number) => ({
      person: person('PN1234', { docType: 'BIRTH_CERT' }),
      age,
      relationship: 'MOTHER',
    });
    expect(
      CreateBookingRequestSchema.safeParse(body([passenger('12345678', { infant: infant(4) })])).success,
    ).toBe(true);
    expect(
      CreateBookingRequestSchema.safeParse(body([passenger('12345678', { infant: infant(5) })])).success,
    ).toBe(false);
  });

  it('clave de idempotencia y ajustes de la venta', () => {
    expect(IdempotencyKeySchema.safeParse('0193a7b0-0000-7000-8000-000000000001').success).toBe(true);
    expect(IdempotencyKeySchema.safeParse('corta').success).toBe(false);
    expect(IdempotencyKeySchema.safeParse('con espacios y más').success).toBe(false);
    expect(
      BookingSettingsSchema.parse({
        holdMinutes: 15,
        requiredPassengerFields: ['phone'],
        infantFareAmount: '10',
        counterGraceMinutes: 0,
        passengerWeightKg: '80.5',
      }),
    ).toEqual({
      holdMinutes: 15,
      requiredPassengerFields: ['phone'],
      infantFareAmount: '10.00',
      counterGraceMinutes: 0,
      passengerWeightKg: '80.500',
    });
    expect(
      BookingSettingsSchema.safeParse({
        holdMinutes: 4,
        requiredPassengerFields: [],
        infantFareAmount: '0',
        counterGraceMinutes: 0,
        passengerWeightKg: '80.5',
      }).success,
    ).toBe(false);
    expect(
      BookingSettingsSchema.safeParse({
        holdMinutes: 15,
        requiredPassengerFields: ['phone', 'phone'],
        infantFareAmount: '0',
        counterGraceMinutes: 0,
        passengerWeightKg: '80.5',
      }).success,
    ).toBe(false);
  });

  it('peso por persona en la tolva (10.4): de 1 a 300 kg, o sin fijar; al guardar es opcional', () => {
    const base = {
      holdMinutes: 15,
      requiredPassengerFields: [],
      infantFareAmount: '0',
      counterGraceMinutes: 0,
    };
    const weight = (passengerWeightKg: unknown) =>
      BookingSettingsSchema.safeParse({ ...base, passengerWeightKg });
    for (const ok of ['1', '80.125', '300', null]) expect(weight(ok).success).toBe(true);
    for (const bad of ['0.999', '300.001', '80.1234', '', 80]) expect(weight(bad).success).toBe(false);
    expect(BookingSettingsSchema.safeParse(base).success).toBe(false);
    expect(UpdateBookingSettingsSchema.parse(base)).not.toHaveProperty('passengerWeightKg');
  });

  it('cambio (8.4): tramo, pasajeros y lugares sin repetir, y motivo', () => {
    const id = (n: number) => `0193a7b0-0000-7000-8000-00000000000${n}`;
    const base = {
      tripId: id(1),
      fromSeq: 0,
      toSeq: 2,
      passengers: [
        { itemId: id(2), place: { resourceCode: '1A' } },
        { itemId: id(3), place: { zoneCode: 'LIBRE' } },
      ],
      reason: '  Cambio de fecha ',
    };
    expect(ExchangeBookingRequestSchema.parse(base).reason).toBe('Cambio de fecha');
    const ok = (over: object) => ExchangeBookingRequestSchema.safeParse({ ...base, ...over }).success;
    const one = { itemId: id(2), place: { resourceCode: '1A' } };
    expect(ok({ toSeq: 0 })).toBe(false);
    expect(ok({ passengers: [] })).toBe(false);
    expect(ok({ passengers: [one, { ...one, place: { resourceCode: '1B' } }] })).toBe(false);
    expect(ok({ passengers: [one, { ...one, itemId: id(3) }] })).toBe(false);
    expect(ok({ reason: 'x' })).toBe(false);
    expect(ok({ payments: [] })).toBe(false);
  });
});
