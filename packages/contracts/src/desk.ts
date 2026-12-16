import { z } from 'zod';
import {
  CustomerSchema,
  DataPurposeSchema,
  DocTypeSchema,
  SexSchema,
  docNumberError,
  normalizeDocNumber,
} from './customers';
import { SalesChannelKindSchema } from './locations';
import { ModalitySchema } from './fleet';
import { TripStatusSchema } from './trips';

/**
 * Fase 8.6a · Mostrador: lo que necesita **leer** quien vende (`bookings.manage`), sin darle los permisos de gestión de
 * viajes, tarifas, ubicaciones o clientes. Solo lectura: la venta sigue siendo `POST /bookings` y su confirmación.
 */

/** Canales en los que la persona puede vender desde el panel: mostradores (de sus sucursales) y agencias. */
export const DeskChannelsResponseSchema = z.object({
  channels: z.array(z.object({ id: z.string(), name: z.string(), kind: SalesChannelKindSchema })),
});
export type DeskChannelsResponse = z.infer<typeof DeskChannelsResponseSchema>;

export const DeskTripsQuerySchema = z.object({ channelId: z.uuid(), date: z.iso.date() }).strict();

export const DeskStopSchema = z.object({
  seq: z.number().int(),
  name: z.string(),
  allowsBoarding: z.boolean(),
  allowsAlighting: z.boolean(),
  /** Horas locales de la empresa (`AAAA-MM-DDTHH:mm`). */
  arrivalLocal: z.string().nullable(),
  departureLocal: z.string().nullable(),
  /** Por este canal ya no se vende desde la parada: pasó su hora (con el margen del mostrador) o el viaje ya salió. */
  closed: z.boolean(),
});
export type DeskStop = z.infer<typeof DeskStopSchema>;

export const DeskTripSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: TripStatusSchema,
  routeName: z.string(),
  modality: ModalitySchema,
  vehicle: z.object({ code: z.string(), name: z.string() }).nullable(),
  stops: z.array(DeskStopSchema),
});
export type DeskTrip = z.infer<typeof DeskTripSchema>;
/** Viajes a la venta (o en viaje) con alguna parada de subida que sale ese día. */
export const DeskTripsResponseSchema = z.object({ trips: z.array(DeskTripSchema) });
export type DeskTripsResponse = z.infer<typeof DeskTripsResponseSchema>;

export const DeskBoardQuerySchema = z
  .object({
    channelId: z.uuid(),
    fromSeq: z.coerce.number().int().min(0).max(48),
    toSeq: z.coerce.number().int().min(1).max(49),
  })
  .strict()
  .refine((q) => q.toSeq > q.fromSeq, 'La parada de destino es posterior a la de origen');
export type DeskBoardQuery = z.infer<typeof DeskBoardQuerySchema>;

export const DeskPlaceSchema = z.object({
  code: z.string(),
  kind: z.string(),
  /** El camarote del que es una cama. */
  parentCode: z.string().nullable(),
  /** Se vende completo (camarote con sus camas). */
  asUnit: z.boolean(),
  priceClassCode: z.string(),
  /** Null: sin tarifa vigente en el tramo y la fecha. */
  price: z.string().nullable(),
  /** Libre en todo el tramo. */
  free: z.boolean(),
  /** Posición en la grilla del plano. */
  x: z.number().int(),
  y: z.number().int(),
  w: z.number().int(),
  h: z.number().int(),
});
export type DeskPlace = z.infer<typeof DeskPlaceSchema>;

export const DeskZoneSchema = z.object({
  code: z.string(),
  name: z.string(),
  deck: z.number().int(),
  /** Lugares numerados (asientos, camas y camarotes); vacío en una zona por personas. */
  places: z.array(DeskPlaceSchema),
  /** Zona por personas: cupos libres en todo el tramo y su precio. */
  pooled: z
    .object({ free: z.number().int(), priceClassCode: z.string(), price: z.string().nullable() })
    .nullable(),
  /**
   * Tolva compartida (10.4): lo que queda de sus personas y de sus kilos en el tramo más lleno de cada uno, y en qué se
   * fueron esos kilos. Sin `passengerKg` (el peso por persona de la empresa) no se venden pasajes en ella.
   */
  bed: z
    .object({
      persons: z.object({ capacity: z.number(), free: z.number() }),
      weight: z.object({ capacity: z.number(), free: z.number() }),
      passengerKg: z.number().nullable(),
      usedKg: z.object({ passengers: z.number(), cargo: z.number(), blocked: z.number() }),
    })
    .nullable(),
});
export type DeskZone = z.infer<typeof DeskZoneSchema>;

export const DeskBoardSchema = z.object({
  tripId: z.string(),
  fromSeq: z.number().int(),
  toSeq: z.number().int(),
  travelDate: z.string(),
  /** Personas que aún caben en la unidad en todo el tramo (null: sin aforo total). */
  personsFree: z.number().int().nullable(),
  zones: z.array(DeskZoneSchema),
});
export type DeskBoard = z.infer<typeof DeskBoardSchema>;

/** Cliente ya registrado con ese documento exacto: solo lo que se propone en el formulario, sin sus contactos. */
export const DeskCustomerRequestSchema = z
  .object({
    docType: DocTypeSchema,
    docNumber: z.string().trim().min(1).max(40).transform(normalizeDocNumber),
  })
  .strict()
  .superRefine((c, ctx) => {
    const error = docNumberError(c.docType, c.docNumber);
    if (error) ctx.addIssue({ code: 'custom', message: error, path: ['docNumber'] });
  });
export type DeskCustomerRequest = z.infer<typeof DeskCustomerRequestSchema>;
export type DeskCustomerRequestInput = z.input<typeof DeskCustomerRequestSchema>;
export const DeskCustomerResponseSchema = z.object({
  customer: CustomerSchema.pick({ givenNames: true, lastNames: true, nationality: true, birthDate: true })
    .extend({ sex: SexSchema })
    .nullable(),
});
export type DeskCustomerResponse = z.infer<typeof DeskCustomerResponseSchema>;

/** Texto vigente del consentimiento escrito de la atención durante el viaje (gestantes). */
export const DeskCareConsentSchema = DataPurposeSchema.pick({
  name: true,
  consentText: true,
  consentTextVersion: true,
});
export type DeskCareConsent = z.infer<typeof DeskCareConsentSchema>;

/**
 * Buscar reservas sin saber el viaje (8.6b; P25): por el código del boleto o de la reserva, o por el documento exacto
 * de un pasajero o infante. Las más recientes primero, hasta 50.
 */
export const DeskSearchRequestSchema = z.union([
  z.object({ code: z.string().trim().min(1).max(40) }).strict(),
  DeskCustomerRequestSchema,
]);
export type DeskSearchRequest = z.infer<typeof DeskSearchRequestSchema>;
export type DeskSearchRequestInput = z.input<typeof DeskSearchRequestSchema>;
export const DESK_SEARCH_LIMIT = 50;
