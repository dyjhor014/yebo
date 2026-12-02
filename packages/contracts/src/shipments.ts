import { z } from 'zod';
import { isValidRuc } from './agencies';
import {
  DOC_TYPE_NAME,
  PersonNameSchema,
  PhoneSchema,
  docNumberError,
  normalizeDocNumber,
} from './customers';
import {
  ParcelPackageInputSchema,
  PARCEL_MAX_PACKAGES,
  ChargeBasisSchema,
  GoodsCategorySchema,
  RateAmountSchema,
} from './rates';
import { PaymentInputSchema, SALE_MAX_PAYMENTS } from './sales';

/**
 * Fase 9.2 · Recepción de encomiendas (shipments.md §1, ADR-017; F9-Q4, Q5, Q6, Q9, Q13 y Q15).
 * - El envío va de una sucursal que recibe a otra de recojo. El precio lo calcula el servidor y se congela.
 * - Remitente y destinatario: documento y teléfono cifrados; la API los devuelve enmascarados.
 * - PIN: si la empresa lo exige, el remitente elige 4 dígitos. Nunca se genera, se devuelve ni se guarda en claro.
 */

/** Sin 0, O, 1 ni I: se confunden al dictarlos. */
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const SHIPMENT_CODE_BODY = 9;

/** Dígito verificador (Luhn mod 32): detecta un carácter cambiado y casi toda transposición. */
export function shipmentCheckChar(body: string): string {
  let factor = 2;
  let sum = 0;
  for (const c of [...body].reverse()) {
    const v = factor * CODE_ALPHABET.indexOf(c);
    sum += Math.floor(v / 32) + (v % 32);
    factor = factor === 2 ? 1 : 2;
  }
  return CODE_ALPHABET.charAt((32 - (sum % 32)) % 32);
}

/** El código de 9 valores (0 a 31) al azar más su verificador. */
export function shipmentCode(values: readonly number[]): string {
  const body = values.map((v) => CODE_ALPHABET.charAt(v)).join('');
  if (body.length !== SHIPMENT_CODE_BODY) throw new Error('El código lleva 9 valores de 0 a 31');
  return body + shipmentCheckChar(body);
}

/** «ye-abcde fghjk» → «ABCDEFGHJK», o null si no es un código bien escrito. */
export function parseShipmentCode(raw: string): string | null {
  let c = raw.toUpperCase().replace(/[\s-]/g, '');
  if (c.length === 12 && c.startsWith('YE')) c = c.slice(2);
  if (!/^[2-9A-HJ-NP-Z]{10}$/.test(c)) return null;
  return shipmentCheckChar(c.slice(0, SHIPMENT_CODE_BODY)) === c.slice(SHIPMENT_CODE_BODY) ? c : null;
}

/** Como se muestra y se dicta: `YE-XXXXX-XXXXX` (F9-Q9). */
export const shipmentLabel = (code: string): string => `YE-${code.slice(0, 5)}-${code.slice(5)}`;
/** Bulto: `YE-XXXXX-XXXXX-01`. */
export const packageLabel = (code: string, seq: number): string =>
  `${shipmentLabel(code)}-${String(seq).padStart(2, '0')}`;

// ---------------------------------------------------------------------------------------------------------------
// Ajustes
// ---------------------------------------------------------------------------------------------------------------

export const PIN_ATTEMPTS = { min: 3, max: 10 } as const;
export const ShipmentSettingsSchema = z
  .object({
    /** La empresa exige PIN en TODAS sus encomiendas nuevas; las ya recibidas conservan su regla. */
    requireDeliveryPin: z.boolean(),
    deliveryPinMaxAttempts: z.number().int().min(PIN_ATTEMPTS.min).max(PIN_ATTEMPTS.max),
    /** F9-Q4: permite el pago en destino. */
    allowPayAtDestination: z.boolean(),
  })
  .strict();
export type ShipmentSettings = z.infer<typeof ShipmentSettingsSchema>;

/** Texto (con ceros iniciales), nunca un número. */
export const DeliveryPinSchema = z.string().regex(/^[0-9]{4}$/, 'La clave son exactamente 4 dígitos');

/** F9-Q15. Texto PROVISIONAL hasta el del asesor legal (P5): al cambiarlo, cambia su versión. */
export const SENDER_DECLARATION = {
  version: 'provisional-1',
  text: 'Declaro que el contenido es el que describo y que no incluye mercancía prohibida por la ley ni de las categorías que la empresa no recibe.',
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Recepción
// ---------------------------------------------------------------------------------------------------------------

export const PARTY_DOC_TYPES = ['DNI', 'CE', 'PASSPORT', 'CPP', 'RUC'] as const;
export const PartyDocTypeSchema = z.enum(PARTY_DOC_TYPES);
export type PartyDocType = z.infer<typeof PartyDocTypeSchema>;
export const PARTY_DOC_TYPE_NAME: Record<PartyDocType, string> = { ...DOC_TYPE_NAME, RUC: 'RUC' };

export function partyDocError(type: PartyDocType, normalized: string): string | null {
  if (type === 'RUC') return isValidRuc(normalized) ? null : 'RUC: 11 dígitos válidos';
  return docNumberError(type, normalized);
}

export const ShipmentPartyInputSchema = z
  .object({
    docType: PartyDocTypeSchema,
    docNumber: z.string().trim().min(1).max(40).transform(normalizeDocNumber),
    /** Nombres o, con RUC, la razón social. */
    givenNames: PersonNameSchema,
    /** Apellidos; null con RUC. */
    lastNames: PersonNameSchema.nullable(),
    phone: PhoneSchema,
  })
  .strict()
  .superRefine((p, ctx) => {
    const error = partyDocError(p.docType, p.docNumber);
    if (error) ctx.addIssue({ code: 'custom', message: error, path: ['docNumber'] });
    if ((p.docType === 'RUC') !== (p.lastNames === null)) {
      ctx.addIssue({
        code: 'custom',
        message: p.docType === 'RUC' ? 'Con RUC va solo la razón social' : 'Faltan los apellidos',
        path: ['lastNames'],
      });
    }
  });
export type ShipmentPartyInput = z.infer<typeof ShipmentPartyInputSchema>;

const OptionalNote = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(max).nullable(),
  );

export const ShipmentPackageInputSchema = ParcelPackageInputSchema.extend({
  description: OptionalNote(200),
}).strict();
export type ShipmentPackageInput = z.infer<typeof ShipmentPackageInputSchema>;

const route = {
  channelId: z.uuid(),
  originBranchId: z.uuid(),
  destinationBranchId: z.uuid(),
  rateTableId: z.uuid(),
};
export const ShipmentQuoteRequestSchema = z
  .object({ ...route, packages: z.array(ParcelPackageInputSchema).min(1).max(PARCEL_MAX_PACKAGES) })
  .strict();
export type ShipmentQuoteRequest = z.infer<typeof ShipmentQuoteRequestSchema>;

export const PaymentModeSchema = z.enum(['ORIGIN', 'DESTINATION']);
export type PaymentMode = z.infer<typeof PaymentModeSchema>;

export const CreateShipmentRequestSchema = z
  .object({
    ...route,
    packages: z.array(ShipmentPackageInputSchema).min(1).max(PARCEL_MAX_PACKAGES),
    sender: ShipmentPartyInputSchema,
    recipient: ShipmentPartyInputSchema,
    description: z.string().trim().min(3, 'Describe el contenido').max(300),
    observations: OptionalNote(500),
    declaredValue: RateAmountSchema.nullable(),
    /** F9-Q15: el remitente aceptó la declaración; la versión es la del texto que se le mostró. */
    declarationVersion: z.string().trim().min(1).max(40),
    /** El total que vio el remitente: si el servidor calcula otro, 409. */
    expectedTotal: RateAmountSchema,
    paymentMode: PaymentModeSchema,
    payments: z.array(PaymentInputSchema).max(SALE_MAX_PAYMENTS),
    /** Solo, y siempre, si la empresa lo exige. */
    pin: DeliveryPinSchema.nullable(),
  })
  .strict()
  .superRefine((s, ctx) => {
    if ((s.paymentMode === 'ORIGIN') !== s.payments.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['payments'],
        message:
          s.paymentMode === 'ORIGIN'
            ? 'Registra el pago completo'
            : 'Con pago en destino no se cobra al recibir',
      });
    }
  });
export type CreateShipmentRequest = z.infer<typeof CreateShipmentRequestSchema>;

export const SHIPMENT_STATUSES = [
  'RECEIVED',
  'IN_WAREHOUSE',
  'IN_TRANSIT',
  'ARRIVED',
  'READY_FOR_PICKUP',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'RETURNED',
  'CANCELLED',
  'INCIDENT',
] as const;
export const ShipmentStatusSchema = z.enum(SHIPMENT_STATUSES);
export type ShipmentStatus = z.infer<typeof ShipmentStatusSchema>;

/** Por código, por documento del remitente o del destinatario, o las más recientes. */
export const ShipmentsQuerySchema = z
  .object({
    code: z.string().trim().max(30).optional(),
    docType: PartyDocTypeSchema.optional(),
    docNumber: z.string().trim().min(1).max(40).transform(normalizeDocNumber).optional(),
    originBranchId: z.uuid().optional(),
    /** 9.6b: las que llegan a una sucursal, o en un estado. */
    destinationBranchId: z.uuid().optional(),
    status: ShipmentStatusSchema.optional(),
  })
  .strict()
  .superRefine((q, ctx) => {
    if ((q.docType === undefined) !== (q.docNumber === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['docNumber'],
        message: 'Indica el tipo y el número de documento',
      });
    }
    if (q.code !== undefined && q.docType !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['code'], message: 'Busca por código o por documento' });
    }
  });
export type ShipmentsQuery = z.infer<typeof ShipmentsQuerySchema>;
export const SHIPMENTS_LIMIT = 50;

export const PartyRoleSchema = z.enum(['SENDER', 'RECIPIENT']);
export type PartyRole = z.infer<typeof PartyRoleSchema>;
export const PARTY_PII_FIELDS = ['docNumber', 'phone'] as const;
export const RevealPartyRequestSchema = z
  .object({
    fields: z
      .array(z.enum(PARTY_PII_FIELDS))
      .min(1)
      .max(PARTY_PII_FIELDS.length)
      .refine((f) => new Set(f).size === f.length, 'Campos repetidos'),
    purpose: z.enum(['CUSTOMER_SERVICE', 'DATA_REQUEST']),
  })
  .strict();
export type RevealPartyRequest = z.infer<typeof RevealPartyRequestSchema>;
export const RevealPartyResponseSchema = z.object({
  docNumber: z.string().optional(),
  phone: z.string().optional(),
});
export type RevealPartyResponse = z.infer<typeof RevealPartyResponseSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------------------------------------------

export const ShipmentBranchSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  locationName: z.string(),
});
export type ShipmentBranch = z.infer<typeof ShipmentBranchSchema>;
export const ShipmentPartySchema = z.object({
  docType: PartyDocTypeSchema,
  docNumberMasked: z.string(),
  givenNames: z.string(),
  lastNames: z.string().nullable(),
  phoneMasked: z.string(),
});
export type ShipmentParty = z.infer<typeof ShipmentPartySchema>;
export const ShipmentSummarySchema = z.object({
  id: z.string(),
  code: z.string(),
  label: z.string(),
  status: ShipmentStatusSchema,
  origin: ShipmentBranchSchema,
  destination: ShipmentBranchSchema,
  senderName: z.string(),
  recipientName: z.string(),
  packages: z.number().int(),
  total: z.string(),
  paymentMode: PaymentModeSchema,
  paid: z.boolean(),
  /** «Entrega protegida con clave». El PIN no existe en ninguna respuesta. */
  requiresPin: z.boolean(),
  receivedAt: z.string(),
});
export type ShipmentSummary = z.infer<typeof ShipmentSummarySchema>;
export const ShipmentsResponseSchema = z.object({ shipments: z.array(ShipmentSummarySchema) });
export type ShipmentsResponse = z.infer<typeof ShipmentsResponseSchema>;

/** Lo que necesita el mostrador para recibir. */
export const ShipmentDeskSchema = z.object({
  settings: ShipmentSettingsSchema,
  declaration: z.object({ version: z.string(), text: z.string() }),
  /** Canales por los que la persona puede recibir; el mostrador fija su sucursal de origen. */
  channels: z.array(
    z.object({ id: z.string(), name: z.string(), kind: z.string(), branchId: z.string().nullable() }),
  ),
  origins: z.array(ShipmentBranchSchema),
  destinations: z.array(ShipmentBranchSchema),
  /** Tarifarios con una versión vigente hoy. */
  rateTables: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      chargeBasis: ChargeBasisSchema,
      needsDimensions: z.boolean(),
    }),
  ),
  categories: z.array(GoodsCategorySchema),
});
export type ShipmentDesk = z.infer<typeof ShipmentDeskSchema>;

/** Lo que necesita quien consulta encomiendas (9.6b): filtrar, saber si el cambio de clave se aprueba e imprimir. */
export const ShipmentOptionsSchema = z.object({
  branches: z.array(ShipmentBranchSchema),
  pinResetFourEyes: z.boolean(),
  /** Para la constancia y las etiquetas. */
  company: z.object({ tradeName: z.string(), legalName: z.string(), taxId: z.string() }),
});
export type ShipmentOptions = z.infer<typeof ShipmentOptionsSchema>;
