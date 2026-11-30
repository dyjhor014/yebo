import { z } from 'zod';
import { BookingItemSchema } from './bookings';
import { DocTypeSchema, SexSchema } from './customers';
import { ModalitySchema } from './fleet';
import { TicketStatusSchema } from './tickets';
import { TripStatusSchema } from './trips';

/**
 * Fase 8.5 · Embarque en línea (F8-Q8; F7-Q4: horas reales por parada y estados del viaje).
 * - Por viaje y parada: con el QR firmado o buscando por documento. Estados por boleto: embarcado, denegado (con motivo)
 *   y no presentado (al salir de la parada). Un embarque se puede deshacer, con motivo, antes de salir.
 * - Equipaje al embarcar (P10): piezas y peso, sin cobro.
 * - La salida real de una parada cierra su venta y su embarque, y marca a los no presentados; la primera pone el viaje
 *   DEPARTED y la llegada a la última, ARRIVED. Las horas son las del servidor. La última registrada se puede revertir con
 *   `boarding.correct` y un motivo (P19): los no presentados por esa salida vuelven a estar vigentes.
 */

/** El embarque de una parada abre 24 horas antes de su salida programada. */
export const BOARDING_OPENS_HOURS = 24;

const StopSeq = z.number().int().min(0).max(49);
const Reason = z.string().trim().min(3).max(300);

export const LuggageSchema = z
  .object({
    pieces: z.number().int().min(0).max(50),
    /** Peso total en kg, con hasta 2 decimales; null si no se pesó. */
    weightKg: z
      .string()
      .trim()
      .regex(/^\d{1,5}(\.\d{1,2})?$/, 'Peso en kg con hasta 2 decimales')
      .transform((v) => Number(v).toFixed(2))
      .nullable(),
  })
  .strict()
  .refine((l) => l.pieces > 0 || l.weightKg === null || Number(l.weightKg) === 0, {
    message: 'Sin piezas no hay peso',
    path: ['weightKg'],
  });
export type Luggage = z.infer<typeof LuggageSchema>;

export const BoardRequestSchema = z
  .object({
    stopSeq: StopSeq,
    ticket: z.union([
      z.object({ qr: z.string().min(1).max(2000) }).strict(),
      z.object({ ticketId: z.uuid() }).strict(),
    ]),
    luggage: LuggageSchema,
  })
  .strict();
export type BoardRequest = z.infer<typeof BoardRequestSchema>;

/** Lee un boleto sin embarcarlo (8.6c): quién es y qué lleva, antes de decidir. No deja registro. */
export const ScanBoardingRequestSchema = z
  .object({ stopSeq: StopSeq, qr: z.string().min(1).max(2000) })
  .strict();
export type ScanBoardingRequest = z.infer<typeof ScanBoardingRequestSchema>;

export const DenyBoardingRequestSchema = z
  .object({ stopSeq: StopSeq, ticketId: z.uuid(), reason: Reason })
  .strict();
export type DenyBoardingRequest = z.infer<typeof DenyBoardingRequestSchema>;

export const UndoBoardingRequestSchema = z.object({ ticketId: z.uuid(), reason: Reason }).strict();
export type UndoBoardingRequest = z.infer<typeof UndoBoardingRequestSchema>;

/** Búsqueda exacta por documento (del pasajero o de su infante en brazos). En el cuerpo: no queda en los registros. */
export const BoardingSearchRequestSchema = z
  .object({ docType: DocTypeSchema, docNumber: z.string().trim().min(1).max(20) })
  .strict();
export type BoardingSearchRequest = z.infer<typeof BoardingSearchRequestSchema>;

export const BoardingEventSchema = z.enum(['BOARDED', 'UNBOARDED', 'DENIED', 'NO_SHOW', 'REINSTATED']);
export type BoardingEvent = z.infer<typeof BoardingEventSchema>;
export const BoardingMethodSchema = z.enum(['QR', 'MANUAL']);
export type BoardingMethod = z.infer<typeof BoardingMethodSchema>;

export const BoardingPassengerSchema = z.object({
  ticketId: z.string(),
  ticketCode: z.string(),
  ticketStatus: TicketStatusSchema,
  bookingCode: z.string(),
  givenNames: z.string(),
  lastNames: z.string(),
  docType: DocTypeSchema,
  docNumberMasked: z.string(),
  sex: SexSchema,
  age: z.number().int(),
  fromSeq: z.number().int(),
  toSeq: z.number().int(),
  origin: z.string(),
  destination: z.string(),
  resourceCode: z.string().nullable(),
  zoneCode: z.string().nullable(),
  /** «Asiento 2C», «Cama C1-B1» o el nombre de la zona. */
  place: z.string(),
  minor: BookingItemSchema.shape.minor,
  infant: z.object({ givenNames: z.string(), lastNames: z.string(), age: z.number().int() }).nullable(),
  /** Lo último registrado en el embarque. */
  lastEvent: z
    .object({
      event: BoardingEventSchema,
      method: BoardingMethodSchema.nullable(),
      reason: z.string().nullable(),
      at: z.string(),
    })
    .nullable(),
  /** Equipaje registrado, si está embarcado. */
  luggage: z.object({ pieces: z.number().int(), weightKg: z.string().nullable() }).nullable(),
});
export type BoardingPassenger = z.infer<typeof BoardingPassengerSchema>;

export const BoardingStopSchema = z.object({
  seq: z.number().int(),
  name: z.string(),
  allowsBoarding: z.boolean(),
  plannedArrivalAt: z.string().nullable(),
  plannedDepartureAt: z.string().nullable(),
  actualArrivalAt: z.string().nullable(),
  actualDepartureAt: z.string().nullable(),
  /** Pasajeros que suben en la parada, por situación. */
  pending: z.number().int(),
  boarded: z.number().int(),
  denied: z.number().int(),
  noShow: z.number().int(),
});
export type BoardingStop = z.infer<typeof BoardingStopSchema>;

export const RevertTimeRequestSchema = z.object({ reason: Reason }).strict();
export type RevertTimeRequest = z.infer<typeof RevertTimeRequestSchema>;

export const StopTimeEventSchema = z.object({
  stopSeq: z.number().int(),
  event: z.enum(['ARRIVED', 'DEPARTED', 'ARRIVAL_REVERTED', 'DEPARTURE_REVERTED']),
  reason: z.string().nullable(),
  /** Quién la registró; null si ya no se sabe su nombre. */
  by: z.string().nullable(),
  at: z.string(),
});
export type StopTimeEvent = z.infer<typeof StopTimeEventSchema>;

export const BoardingViewSchema = z.object({
  trip: z.object({
    id: z.string(),
    code: z.string(),
    status: TripStatusSchema,
    routeName: z.string(),
    modality: ModalitySchema,
    vehicle: z.object({ code: z.string(), name: z.string() }).nullable(),
    plannedDepartureAt: z.string(),
  }),
  stops: z.array(BoardingStopSchema),
  /** Llegadas, salidas y reversiones, en orden. */
  timeEvents: z.array(StopTimeEventSchema),
  passengers: z.array(BoardingPassengerSchema),
});
export type BoardingView = z.infer<typeof BoardingViewSchema>;

/** Viajes de un día (8.6c): a la venta, en viaje o que ya llegaron, con alguna parada ese día. */
export const BoardingTripsQuerySchema = z.object({ date: z.iso.date() }).strict();
export const BoardingTripSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: TripStatusSchema,
  routeName: z.string(),
  vehicle: z.object({ code: z.string(), name: z.string() }).nullable(),
  plannedDepartureAt: z.string(),
  origin: z.string(),
  destination: z.string(),
});
export type BoardingTrip = z.infer<typeof BoardingTripSchema>;
export const BoardingTripsResponseSchema = z.object({ trips: z.array(BoardingTripSchema) });
export type BoardingTripsResponse = z.infer<typeof BoardingTripsResponseSchema>;

export const BoardingSearchResponseSchema = z.object({ passengers: z.array(BoardingPassengerSchema) });
export type BoardingSearchResponse = z.infer<typeof BoardingSearchResponseSchema>;

/** Lista de atención (F8-Q12): gestantes con consentimiento vigente. Cada consulta queda en el registro de accesos. */
export const CareListResponseSchema = z.object({
  passengers: z.array(
    z.object({
      ticketId: z.string(),
      ticketCode: z.string(),
      givenNames: z.string(),
      lastNames: z.string(),
      fromSeq: z.number().int(),
      toSeq: z.number().int(),
      resourceCode: z.string().nullable(),
      zoneCode: z.string().nullable(),
      pregnant: z.boolean(),
      medicalCertificate: z.boolean(),
    }),
  ),
});
export type CareListResponse = z.infer<typeof CareListResponseSchema>;
