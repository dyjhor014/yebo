import { z } from 'zod';
import { PersonNameSchema, docNumberError, normalizeDocNumber } from './customers';
import { PaymentInputSchema, SALE_MAX_PAYMENTS } from './sales';
import { DeliveryPinSchema, PartyDocTypeSchema, partyDocError, type PartyDocType } from './shipments';

/**
 * Fase 9.4a · Entrega de encomiendas (shipments.md §1; ADR-017; F9-Q4, Q5 y Q11).
 * - Con clave: se verifica el PIN; cada intento cuenta y al llegar al máximo se bloquea (solo lo desbloquea el reemplazo).
 * - Sin clave: el documento de quien recoge es el del destinatario o el de alguien que el remitente autorizó antes.
 * - Pago en destino: no se entrega sin cobrar.
 * - Reemplazo de la clave: solo el remitente, con su documento; la empresa puede exigir que otra persona lo apruebe.
 */
export const OPERATOR_FAILURES = { min: 5, max: 50 } as const;
export const DeliverySettingsSchema = z
  .object({
    /** Con clave, además, el documento es el del destinatario o de un autorizado. */
    requireRecipientIdOnDelivery: z.boolean(),
    /** Claves erróneas por hora de una persona, entre todas las encomiendas, antes de frenarla. */
    deliveryPinOperatorLimit: z.number().int().min(OPERATOR_FAILURES.min).max(OPERATOR_FAILURES.max),
    /** El reemplazo de la clave lo aprueba otra persona (cuatro ojos). */
    pinResetFourEyes: z.boolean(),
  })
  .strict();
export type DeliverySettings = z.infer<typeof DeliverySettingsSchema>;

/** Documento con el que se identifica el remitente (también su RUC). */
export const PartyDocumentSchema = z
  .object({
    docType: PartyDocTypeSchema,
    docNumber: z.string().trim().min(1).max(40).transform(normalizeDocNumber),
  })
  .strict()
  .superRefine((d, ctx) => {
    const error = partyDocError(d.docType, d.docNumber);
    if (error) ctx.addIssue({ code: 'custom', message: error, path: ['docNumber'] });
  });
export type PartyDocument = z.infer<typeof PartyDocumentSchema>;

/** Quien recoge es una persona: nunca con RUC. */
export const ReceiverSchema = z
  .object({
    docType: z.enum(['DNI', 'CE', 'PASSPORT', 'CPP']),
    docNumber: z.string().trim().min(1).max(40).transform(normalizeDocNumber),
    givenNames: PersonNameSchema,
    lastNames: PersonNameSchema,
  })
  .strict()
  .superRefine((r, ctx) => {
    const error = docNumberError(r.docType, r.docNumber);
    if (error) ctx.addIssue({ code: 'custom', message: error, path: ['docNumber'] });
  });
export type Receiver = z.infer<typeof ReceiverSchema>;

const Notes = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().trim().min(2).max(300).nullable(),
);
const Reason = z.string().trim().min(3, 'Indica el motivo').max(300);

export const DeliverRequestSchema = z
  .object({ pin: DeliveryPinSchema.nullable(), receiver: ReceiverSchema, notes: Notes })
  .strict();
export type DeliverRequest = z.infer<typeof DeliverRequestSchema>;

export const CollectRequestSchema = z
  .object({ channelId: z.uuid(), payments: z.array(PaymentInputSchema).min(1).max(SALE_MAX_PAYMENTS) })
  .strict();
export type CollectRequest = z.infer<typeof CollectRequestSchema>;

/** El remitente, con su documento, autoriza a otra persona a recoger (F9-Q11). */
export const AuthorizePickupRequestSchema = z
  .object({ sender: PartyDocumentSchema, person: ReceiverSchema })
  .strict();
export type AuthorizePickupRequest = z.infer<typeof AuthorizePickupRequestSchema>;

/** El remitente, con su documento, elige una clave nueva. `authorizationId`: la aprobación, con cuatro ojos. */
export const ResetPinRequestSchema = z
  .object({
    sender: PartyDocumentSchema,
    pin: DeliveryPinSchema,
    reason: Reason,
    authorizationId: z.uuid().nullable(),
  })
  .strict();
export type ResetPinRequest = z.infer<typeof ResetPinRequestSchema>;

export const RequestAuthorizationSchema = z.object({ reason: Reason }).strict();
/** Una aprobación vale 15 minutos. */
export const APPROVAL_MINUTES = 15;

export interface ShipmentAuthorization {
  id: string;
  kind: 'PIN_RESET';
  reason: string;
  requestedAt: string;
  approvals: { level: number; approvedAt: string; expiresAt: string }[];
  consumedAt: string | null;
}
export interface PickupAuthorization {
  id: string;
  docType: PartyDocType;
  docNumberMasked: string;
  givenNames: string;
  lastNames: string;
  revoked: boolean;
}
export interface Delivery {
  id: string;
  method: 'PIN' | 'STANDARD';
  relationship: 'RECIPIENT' | 'AUTHORIZED' | 'KEY_HOLDER';
  receiver: { docType: PartyDocType; docNumberMasked: string; givenNames: string; lastNames: string };
  branchName: string;
  packages: number;
  notes: string | null;
  deliveredAt: string;
}
/** Estado de la clave: nunca la clave. */
export interface KeyStatus {
  status: 'ACTIVE' | 'LOCKED' | 'CONSUMED';
  failedAttempts: number;
}
