import { z } from 'zod';
import { CustomerInputSchema, DocTypeSchema, SexSchema, type CustomerInput } from './customers';
import { SalesChannelKindSchema } from './locations';
import { SaleViewSchema } from './sales';
import { TicketSummarySchema } from './tickets';

/**
 * Fase 8.2 · Reservas y retenciones (main-flows F2; data-dictionary §8; capacity-and-inventory §5; F8-Q2 a F8-Q5,
 * F8-Q11 a F8-Q13).
 * - Una reserva es de un viaje y un tramo `[fromSeq, toSeq)`, por un canal (mostrador, en línea o agencia), con uno o
 *   varios pasajeros: cada uno ocupa **un lugar** (asiento, cama o camarote completo) o **un cupo** de una zona por
 *   personas (zona libre, hamacas), y además el aforo de la unidad.
 * - Los datos del pasajero son **obligatorios** (F8-Q3): nombres, apellidos, documento, nacionalidad, sexo y edad (la
 *   edad se calcula a la fecha del viaje si se da la fecha de nacimiento). Cada empresa puede volver obligatorios la
 *   fecha de nacimiento, el teléfono, el teléfono de emergencia y el correo.
 * - Nace como **retención** (HOLD) con vencimiento (15 minutos por defecto, de 5 a 60 por empresa; F8-Q5). Se
 *   confirma con el pago completo y emite sus boletos (8.3, `tickets.ts`); si vence antes, se libera sola.
 * - `POST /bookings` exige la cabecera `Idempotency-Key`: el reintento con la misma clave y los mismos datos devuelve
 *   la misma reserva; con otros datos, 422.
 */

export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
/** Clave de idempotencia: de 8 a 100 letras, dígitos, guiones o guiones bajos (p. ej., un UUID). */
export const IdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,100}$/, 'Idempotency-Key: de 8 a 100 letras, dígitos, guiones o guiones bajos');

/** Una reserva lleva como mucho 20 pasajeros. */
export const BOOKING_MAX_PASSENGERS = 20;
/** Edad desde la que se es adulto, y edad hasta la que (sin cumplirla) se viaja como infante en brazos (RNAT). */
export const ADULT_AGE = 18;
export const INFANT_MAX_AGE = 5;

export const BookingStatusSchema = z.enum(['HOLD', 'CONFIRMED', 'CANCELLED', 'EXPIRED']);
export type BookingStatus = z.infer<typeof BookingStatusSchema>;
export const BookingItemStatusSchema = z.enum(['HELD', 'CONFIRMED', 'CANCELLED', 'EXPIRED']);
export type BookingItemStatus = z.infer<typeof BookingItemStatusSchema>;

/** Con quién viaja un menor (F8-Q13). `NONE`: viaja solo. */
export const COMPANION_RELATIONSHIPS = ['FATHER', 'MOTHER', 'GUARDIAN', 'RELATIVE', 'OTHER', 'NONE'] as const;
export const CompanionRelationshipSchema = z.enum(COMPANION_RELATIONSHIPS);
export type CompanionRelationship = z.infer<typeof CompanionRelationshipSchema>;
/** Sin su padre ni su madre, el menor necesita autorización de viaje (Código de los Niños y Adolescentes, art. 111). */
export const needsTravelAuthorization = (r: CompanionRelationship): boolean =>
  r !== 'FATHER' && r !== 'MOTHER';

export const TravelAuthorizationKindSchema = z.enum(['NOTARIAL', 'JUDICIAL']);
export type TravelAuthorizationKind = z.infer<typeof TravelAuthorizationKindSchema>;

/** Parentesco del adulto con el infante en brazos (F8-Q11). */
export const InfantRelationshipSchema = z.enum(['FATHER', 'MOTHER', 'GUARDIAN', 'RELATIVE', 'OTHER']);
export type InfantRelationship = z.infer<typeof InfantRelationshipSchema>;

/** Datos opcionales que cada empresa puede volver obligatorios (F8-Q3). */
export const PASSENGER_OPTIONAL_FIELDS = ['birthDate', 'phone', 'emergencyPhone', 'email'] as const;
export const PassengerOptionalFieldSchema = z.enum(PASSENGER_OPTIONAL_FIELDS);
export type PassengerOptionalField = z.infer<typeof PassengerOptionalFieldSchema>;
export const PASSENGER_FIELD_NAME: Record<PassengerOptionalField, string> = {
  birthDate: 'la fecha de nacimiento',
  phone: 'el teléfono',
  emergencyPhone: 'el teléfono de emergencia',
  email: 'el correo',
};

/** Edad cumplida en `on` (AAAA-MM-DD) de quien nació en `birthDate` (AAAA-MM-DD). */
export function ageOn(birthDate: string, on: string): number {
  const [by, bm, bd] = birthDate.split('-').map(Number) as [number, number, number];
  const [y, m, d] = on.split('-').map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

const Age = z.number().int().min(0).max(120);
const Text = (max: number) => z.string().trim().min(1).max(max);

/** Lugar del pasajero: un recurso del viaje por su código (`12A`, `C3-B1`, `C3`) o una zona por personas. */
export const BookingPlaceSchema = z.union([
  z.object({ resourceCode: z.string().trim().min(1).max(40) }).strict(),
  z.object({ zoneCode: z.string().trim().min(1).max(40) }).strict(),
]);
export type BookingPlace = z.infer<typeof BookingPlaceSchema>;

export const TravelAuthorizationSchema = z
  .object({
    kind: TravelAuthorizationKindSchema,
    /** Número o referencia del documento. */
    number: Text(60),
    /** Notaría o juzgado que lo emitió. */
    issuer: Text(120),
    date: z.iso.date(),
  })
  .strict();
export type TravelAuthorization = z.infer<typeof TravelAuthorizationSchema>;

/** Menor de edad (F8-Q13): con quién viaja y, sin su padre ni su madre, la autorización de viaje. */
export const MinorDetailsSchema = z
  .object({
    companionRelationship: CompanionRelationshipSchema,
    /** Nombre de quien lo acompaña (nulo si viaja solo). */
    companionName: Text(160).nullable(),
    authorization: TravelAuthorizationSchema.nullable(),
  })
  .strict()
  .superRefine((m, ctx) => {
    if ((m.companionRelationship === 'NONE') !== (m.companionName === null)) {
      ctx.addIssue({
        code: 'custom',
        message:
          m.companionRelationship === 'NONE'
            ? 'Si viaja solo, no lleva acompañante'
            : 'Indica el nombre de quien lo acompaña',
        path: ['companionName'],
      });
    }
    if (needsTravelAuthorization(m.companionRelationship) && m.authorization === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Sin su padre ni su madre, el menor necesita la autorización de viaje (notarial o judicial)',
        path: ['authorization'],
      });
    }
    if (!needsTravelAuthorization(m.companionRelationship) && m.authorization !== null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Con su padre o su madre no hace falta la autorización',
        path: ['authorization'],
      });
    }
  });
export type MinorDetails = z.infer<typeof MinorDetailsSchema>;

/** Infante en brazos (F8-Q11): menor de 5 años sin asiento, en el boleto de un adulto. */
export const InfantInputSchema = z
  .object({
    person: CustomerInputSchema,
    age: z
      .number()
      .int()
      .min(0)
      .max(INFANT_MAX_AGE - 1)
      .nullable(),
    relationship: InfantRelationshipSchema,
  })
  .strict()
  .superRefine((p, ctx) => {
    if (p.person.birthDate === null && p.age === null) {
      ctx.addIssue({ code: 'custom', message: 'Indica la edad o la fecha de nacimiento', path: ['age'] });
    }
  });
export type InfantInput = z.infer<typeof InfantInputSchema>;

/**
 * Gestante (F8-Q12): dato de salud, sensible. Solo si la pasajera lo declara y consiente **por escrito** la finalidad
 * «Atención durante el viaje» con la versión vigente del texto. Sin semanas ni diagnóstico: solo si presentó
 * certificado médico.
 */
export const PregnancyInputSchema = z
  .object({
    medicalCertificate: z.boolean(),
    consentTextVersion: z.string().trim().min(1).max(20),
    writtenAcceptance: z.literal(true, 'Es un dato sensible: el consentimiento debe constar por escrito'),
  })
  .strict();
export type PregnancyInput = z.infer<typeof PregnancyInputSchema>;

export const BookingPassengerInputSchema = z
  .object({
    person: CustomerInputSchema,
    age: Age.nullable(),
    place: BookingPlaceSchema,
    /** Obligatorio si es menor de edad a la fecha del viaje; nulo si es adulto. */
    minor: MinorDetailsSchema.nullable(),
    infant: InfantInputSchema.nullable(),
    pregnancy: PregnancyInputSchema.nullable(),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (p.person.birthDate === null && p.age === null) {
      ctx.addIssue({ code: 'custom', message: 'Indica la edad o la fecha de nacimiento', path: ['age'] });
    }
    if (p.pregnancy !== null && p.person.sex !== 'FEMALE') {
      ctx.addIssue({
        code: 'custom',
        message: 'Solo una pasajera puede declararse gestante',
        path: ['pregnancy'],
      });
    }
  });
export type BookingPassengerInput = z.infer<typeof BookingPassengerInputSchema>;

const docKey = (p: CustomerInput) => `${p.docType}|${p.docNumber}`;

export const CreateBookingRequestSchema = z
  .object({
    channelId: z.uuid(),
    tripId: z.uuid(),
    fromSeq: z.number().int().min(0).max(48),
    toSeq: z.number().int().min(1).max(49),
    passengers: z.array(BookingPassengerInputSchema).min(1).max(BOOKING_MAX_PASSENGERS),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.toSeq <= b.fromSeq) {
      ctx.addIssue({
        code: 'custom',
        message: 'La parada de destino es posterior a la de origen',
        path: ['toSeq'],
      });
    }
    const people = b.passengers.flatMap((p) => [p.person, ...(p.infant ? [p.infant.person] : [])]);
    if (new Set(people.map(docKey)).size !== people.length) {
      ctx.addIssue({
        code: 'custom',
        message: 'Una persona aparece dos veces en la reserva',
        path: ['passengers'],
      });
    }
    const places = b.passengers.flatMap((p) => ('resourceCode' in p.place ? [p.place.resourceCode] : []));
    if (new Set(places).size !== places.length) {
      ctx.addIssue({
        code: 'custom',
        message: 'Un lugar aparece dos veces en la reserva',
        path: ['passengers'],
      });
    }
  });
export type CreateBookingRequest = z.infer<typeof CreateBookingRequestSchema>;

export const CancelBookingRequestSchema = z.object({ reason: z.string().trim().min(3).max(300) }).strict();
export type CancelBookingRequest = z.infer<typeof CancelBookingRequestSchema>;

/**
 * Cambio de boletos (8.4; F8-Q7): los pasajeros indicados pasan, juntos, a otro viaje, tramo o lugar, en una reserva
 * nueva de la misma venta. Sin aumento de precio: si el pasaje nuevo cuesta más que el pagado, 409; si cuesta menos, se
 * conserva el importe pagado (sin devolución; los reembolsos llegan con la caja, Fase 11).
 */
export const ExchangeBookingRequestSchema = z
  .object({
    tripId: z.uuid(),
    fromSeq: z.number().int().min(0).max(48),
    toSeq: z.number().int().min(1).max(49),
    passengers: z
      .array(z.object({ itemId: z.uuid(), place: BookingPlaceSchema }).strict())
      .min(1)
      .max(BOOKING_MAX_PASSENGERS),
    reason: z.string().trim().min(3).max(200),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.toSeq <= b.fromSeq) {
      ctx.addIssue({
        code: 'custom',
        message: 'La parada de destino es posterior a la de origen',
        path: ['toSeq'],
      });
    }
    if (new Set(b.passengers.map((p) => p.itemId)).size !== b.passengers.length) {
      ctx.addIssue({ code: 'custom', message: 'Un pasajero aparece dos veces', path: ['passengers'] });
    }
    const places = b.passengers.flatMap((p) => ('resourceCode' in p.place ? [p.place.resourceCode] : []));
    if (new Set(places).size !== places.length) {
      ctx.addIssue({ code: 'custom', message: 'Un lugar aparece dos veces', path: ['passengers'] });
    }
  });
export type ExchangeBookingRequest = z.infer<typeof ExchangeBookingRequestSchema>;

export const BookingsQuerySchema = z.object({ tripId: z.uuid() }).strict();
export type BookingsQuery = z.infer<typeof BookingsQuerySchema>;

// ---------------------------------------------------------------------------------------------------------------
// Respuestas (los documentos, enmascarados)
// ---------------------------------------------------------------------------------------------------------------

const PassengerViewSchema = z.object({
  customerId: z.string(),
  givenNames: z.string(),
  lastNames: z.string(),
  docType: DocTypeSchema,
  docNumberMasked: z.string(),
  nationality: z.string(),
  sex: SexSchema,
  /** Edad a la fecha del viaje. */
  age: z.number().int(),
});

export const BookingItemSchema = z.object({
  id: z.string(),
  status: BookingItemStatusSchema,
  passenger: PassengerViewSchema,
  /** Recurso ocupado (asiento, cama o camarote) o zona por personas. */
  resourceCode: z.string().nullable(),
  zoneCode: z.string().nullable(),
  priceClassCode: z.string(),
  fareId: z.string(),
  /** Precio de la tarifa copiado al reservar (no cambia aunque cambie la tarifa). */
  fareAmount: z.string(),
  infantAmount: z.string(),
  amount: z.string(),
  minor: z
    .object({
      companionRelationship: CompanionRelationshipSchema,
      companionName: z.string().nullable(),
      authorization: TravelAuthorizationSchema.nullable(),
    })
    .nullable(),
  infant: PassengerViewSchema.extend({ relationship: InfantRelationshipSchema }).nullable(),
  /** Fase 8.3: descuento manual de su línea de venta y su boleto (el vigente o, si se anuló o cambió, el suyo). */
  discount: z.string(),
  ticket: TicketSummarySchema.nullable(),
});
export type BookingItem = z.infer<typeof BookingItemSchema>;

export const BookingSchema = z.object({
  id: z.string(),
  code: z.string(),
  /** El guardado; una retención vencida que el job aún no cerró se muestra EXPIRED. */
  status: BookingStatusSchema,
  holdExpiresAt: z.string().nullable(),
  channel: z.object({ id: z.string(), code: z.string(), name: z.string(), kind: SalesChannelKindSchema }),
  trip: z.object({ id: z.string(), code: z.string() }),
  fromSeq: z.number().int(),
  toSeq: z.number().int(),
  origin: z.string(),
  destination: z.string(),
  /** Fecha del viaje (salida de la parada de origen) en el calendario de la empresa: la de la tarifa y la edad. */
  travelDate: z.string(),
  currency: z.literal('PEN'),
  total: z.string(),
  items: z.array(BookingItemSchema),
  createdAt: z.string(),
  cancelledAt: z.string().nullable(),
  cancelReason: z.string().nullable(),
  /** Fase 8.3: la venta que la confirmó, con sus pagos. */
  confirmedAt: z.string().nullable(),
  sale: SaleViewSchema.nullable(),
  /** Fase 8.4: la reserva de la que nació por un cambio y las que la reemplazaron. */
  replaces: z.object({ id: z.string(), code: z.string() }).nullable(),
  replacedBy: z.array(z.object({ id: z.string(), code: z.string() })),
});
export type Booking = z.infer<typeof BookingSchema>;

export const BookingsResponseSchema = z.object({ bookings: z.array(BookingSchema) });
export type BookingsResponse = z.infer<typeof BookingsResponseSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Ajustes de la venta por empresa
// ---------------------------------------------------------------------------------------------------------------

export const BOOKING_HOLD_MINUTES = { min: 5, max: 60, default: 15 } as const;
/** Margen del mostrador tras la salida programada (P12). En línea y agencia cierran siempre a la hora programada. */
export const COUNTER_GRACE_MINUTES = { min: 0, max: 720, default: 0 } as const;

const Money = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, 'Monto en soles con hasta 2 decimales')
  .transform((v) => Number(v).toFixed(2));

/** Peso que cada pasajero de la tolva suma a su cupo de kilos (Fase 10.4), en kg. */
export const PASSENGER_WEIGHT_KG = { min: 1, max: 300 } as const;
const PassengerWeight = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.\d{1,3})?$/, 'Peso en kg con hasta 3 decimales')
  .refine(
    (v) => Number(v) >= PASSENGER_WEIGHT_KG.min && Number(v) <= PASSENGER_WEIGHT_KG.max,
    `El peso por persona va de ${PASSENGER_WEIGHT_KG.min} a ${PASSENGER_WEIGHT_KG.max} kg`,
  )
  .transform((v) => Number(v).toFixed(3));

export const BookingSettingsSchema = z
  .object({
    holdMinutes: z.number().int().min(BOOKING_HOLD_MINUTES.min).max(BOOKING_HOLD_MINUTES.max),
    /** Datos opcionales que la empresa exige en cada pasajero. */
    requiredPassengerFields: z
      .array(PassengerOptionalFieldSchema)
      .max(PASSENGER_OPTIONAL_FIELDS.length)
      .refine((f) => new Set(f).size === f.length, 'Campos repetidos'),
    /** Cobro del registro de un infante en brazos (cero por defecto, F8-Q11). */
    infantFareAmount: Money,
    /** Minutos después de la salida programada de la parada de subida en que el mostrador aún vende (retrasos). */
    counterGraceMinutes: z.number().int().min(COUNTER_GRACE_MINUTES.min).max(COUNTER_GRACE_MINUTES.max),
    /** Peso por persona en la tolva compartida (F10-Q12). Sin valor impuesto: null hasta que la empresa lo fija. */
    passengerWeightKg: PassengerWeight.nullable(),
  })
  .strict();
/** Al guardar, `passengerWeightKg` es opcional: si no viene, se queda como está. */
export const UpdateBookingSettingsSchema = BookingSettingsSchema.partial({ passengerWeightKg: true });
export type UpdateBookingSettings = z.infer<typeof UpdateBookingSettingsSchema>;
export type BookingSettings = z.infer<typeof BookingSettingsSchema>;
export type BookingSettingsInput = z.input<typeof BookingSettingsSchema>;
