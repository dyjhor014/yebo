import { z } from 'zod';
import { DocTypeSchema } from './customers';
import { PaymentInputSchema, PositiveMoneySchema, SALE_MAX_PAYMENTS } from './sales';

/**
 * Fase 8.3 · Confirmación con pago y boletos (main-flows F2; F8-Q1, F8-Q6 y F8-Q10; ADR-011).
 * - `POST /bookings/{id}/confirm` (con `Idempotency-Key`) confirma una retención vigente con el **pago completo**: los
 *   pagos suman exactamente el total menos los descuentos. En una transacción: la venta, sus líneas y pagos, la reserva
 *   y sus pasajeros CONFIRMED, sus lugares confirmados en el inventario y un boleto ISSUED por pasajero.
 * - Descuento manual (F8-Q10): solo en el mostrador, con el permiso `sales.discount` y un motivo, por pasajero.
 * - Cada boleto lleva un código legible y un **QR firmado** con la clave Ed25519 de la empresa (ADR-011): el embarque
 *   verifica la firma; un QR alterado, de otra empresa o de otro viaje se rechaza.
 */

export const DiscountInputSchema = z
  .object({
    itemId: z.uuid(),
    amount: PositiveMoneySchema,
    reason: z.string().trim().min(3).max(300),
  })
  .strict();
export type DiscountInput = z.infer<typeof DiscountInputSchema>;

export const ConfirmBookingRequestSchema = z
  .object({
    /** Vacío solo si no hay nada que cobrar (p. ej., todo con descuento o tarifas en cero). */
    payments: z.array(PaymentInputSchema).max(SALE_MAX_PAYMENTS),
    discounts: z
      .array(DiscountInputSchema)
      // Como mucho, un descuento por pasajero (BOOKING_MAX_PASSENGERS; sin importarlo para no crear un ciclo).
      .max(20)
      .refine((d) => new Set(d.map((x) => x.itemId)).size === d.length, 'Un descuento por pasajero'),
  })
  .strict();
export type ConfirmBookingRequest = z.infer<typeof ConfirmBookingRequestSchema>;
export type ConfirmBookingRequestInput = z.input<typeof ConfirmBookingRequestSchema>;

export const TicketStatusSchema = z.enum([
  'ISSUED',
  'CHECKED_IN',
  'BOARDED',
  'COMPLETED',
  'NO_SHOW',
  'CANCELLED',
  'REFUNDED',
  'EXCHANGED',
]);
export type TicketStatus = z.infer<typeof TicketStatusSchema>;

// ---------------------------------------------------------------------------------------------------------------
// QR firmado (ADR-011)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Formato del QR, versión 1: `YB1.<carga>.<firma>`, ambas en base64url sin relleno. La carga es el JSON de
 * `TicketQrPayload`; la firma es Ed25519 sobre los bytes ASCII de `YB1.<carga>` con la clave `k` de la empresa `t`.
 */
export const TICKET_QR_VERSION = 1;
export const TICKET_QR_PREFIX = 'YB1';

export const TicketQrPayloadSchema = z
  .object({
    /** Versión de la carga. */
    v: z.literal(TICKET_QR_VERSION),
    /** Empresa. */
    t: z.uuid(),
    /** Clave de firma. */
    k: z.uuid(),
    /** Boleto y su código. */
    i: z.uuid(),
    c: z.string().regex(/^[2-9A-HJ-NP-Z]{10}$/),
    /** Viaje y tramo `[o, d)`. */
    r: z.uuid(),
    o: z.number().int().min(0),
    d: z.number().int().min(1),
  })
  .strict();
export type TicketQrPayload = z.infer<typeof TicketQrPayloadSchema>;

export const TicketSummarySchema = z.object({
  id: z.string(),
  code: z.string(),
  status: TicketStatusSchema,
  issuedAt: z.string(),
  /** Texto del QR (se imprime en el boleto). */
  qr: z.string(),
  /** Fase 8.4: anulado o cambiado, cuándo y por qué, y el boleto que lo reemplaza. */
  closedAt: z.string().nullable(),
  closeReason: z.string().nullable(),
  replacedBy: z.object({ id: z.string(), code: z.string() }).nullable(),
});
export type TicketSummary = z.infer<typeof TicketSummarySchema>;

/** Lo que se imprime en el boleto (80 mm o A4): sin el documento completo, solo enmascarado. */
export const TicketViewSchema = TicketSummarySchema.extend({
  company: z.object({ tradeName: z.string() }),
  booking: z.object({ id: z.string(), code: z.string() }),
  trip: z.object({ id: z.string(), code: z.string() }),
  fromSeq: z.number().int(),
  toSeq: z.number().int(),
  origin: z.string(),
  destination: z.string(),
  /** Salida programada desde la parada de origen (ISO) y su fecha en el calendario de la empresa. */
  departureAt: z.string(),
  travelDate: z.string(),
  passenger: z.object({
    givenNames: z.string(),
    lastNames: z.string(),
    docType: DocTypeSchema,
    docNumberMasked: z.string(),
    age: z.number().int(),
  }),
  infant: z.object({ givenNames: z.string(), lastNames: z.string(), age: z.number().int() }).nullable(),
  resourceCode: z.string().nullable(),
  zoneCode: z.string().nullable(),
  priceClassCode: z.string(),
  currency: z.literal('PEN'),
  /** Lo pagado por este pasajero (precio menos descuento). */
  amount: z.string(),
  channel: z.object({ name: z.string() }),
});
export type TicketView = z.infer<typeof TicketViewSchema>;

export const VerifyTicketRequestSchema = z.object({ qr: z.string().min(1).max(2000) }).strict();
export type VerifyTicketRequest = z.infer<typeof VerifyTicketRequestSchema>;

/** Por qué un QR no vale. */
export const TicketRejectionSchema = z.enum([
  /** No tiene el formato `YB1.<carga>.<firma>` o la carga no es válida. */
  'MALFORMED',
  /** De otra empresa. */
  'OTHER_COMPANY',
  /** Firmado con una clave que la empresa no tiene. */
  'UNKNOWN_KEY',
  /** La firma no corresponde a la carga (QR alterado o falsificado). */
  'BAD_SIGNATURE',
  /** El boleto no existe o sus datos (viaje, tramo, código) no coinciden con el QR. */
  'NOT_FOUND',
  /** Bien firmado, pero anulado (8.4). */
  'CANCELLED',
  /** Bien firmado, pero se cambió por otro boleto (8.4). */
  'EXCHANGED',
]);
export type TicketRejection = z.infer<typeof TicketRejectionSchema>;

export const VerifyTicketResponseSchema = z.discriminatedUnion('valid', [
  z.object({ valid: z.literal(true), ticket: TicketViewSchema }),
  z.object({ valid: z.literal(false), reason: TicketRejectionSchema, message: z.string() }),
]);
export type VerifyTicketResponse = z.infer<typeof VerifyTicketResponseSchema>;

/** Claves públicas de la empresa para verificar sus QR sin conexión (Fase 14). */
export const TicketSigningKeysResponseSchema = z.object({
  keys: z.array(
    z.object({
      id: z.string(),
      algorithm: z.literal('Ed25519'),
      /** SPKI DER en base64. */
      publicKey: z.string(),
      status: z.enum(['ACTIVE', 'RETIRED']),
      createdAt: z.string(),
    }),
  ),
});
export type TicketSigningKeysResponse = z.infer<typeof TicketSigningKeysResponseSchema>;
