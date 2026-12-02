import { z } from 'zod';
import { PersonNameSchema, docNumberError, normalizeDocNumber } from './customers';
import { PaymentInputSchema, PositiveMoneySchema, SALE_MAX_PAYMENTS } from './sales';
import { DeliveryPinSchema, PartyDocTypeSchema, ShipmentBranchSchema, partyDocError } from './shipments';

/**
 * Fase 9.4a · Entrega de encomiendas (shipments.md §1; ADR-017; F9-Q4, Q5 y Q11).
 * - Con clave: se verifica el PIN; cada intento cuenta y al llegar al máximo se bloquea (solo lo desbloquea el reemplazo).
 * - Sin clave: el documento de quien recoge es el del destinatario o el de alguien que el remitente autorizó antes.
 * - Pago en destino: no se entrega sin cobrar.
 * - Reemplazo de la clave: solo el remitente, con su documento; la empresa puede exigir que otra persona lo apruebe.
 */
/** Evidencia (9.4b): el documento de quien recoge, una foto o su firma. */
export const EVIDENCE_KINDS = ['DOCUMENT', 'PHOTO', 'SIGNATURE'] as const;
export const EvidenceKindSchema = z.enum(EVIDENCE_KINDS);
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;
export const EVIDENCE_LABELS = {
  DOCUMENT: 'documento',
  PHOTO: 'foto',
  SIGNATURE: 'firma',
} as const satisfies Record<EvidenceKind, string>;
export const EvidenceTargetSchema = z.enum(['DELIVERY', 'INCIDENT', 'AUTHORIZATION']);
export type EvidenceTarget = z.infer<typeof EvidenceTargetSchema>;
export const EVIDENCE_PER_TARGET = 5;

export const OPERATOR_FAILURES = { min: 5, max: 50 } as const;
export const DeliverySettingsSchema = z
  .object({
    /** Con clave, además, el documento es el del destinatario o de un autorizado. */
    requireRecipientIdOnDelivery: z.boolean(),
    /** Claves erróneas por hora de una persona, entre todas las encomiendas, antes de frenarla. */
    deliveryPinOperatorLimit: z.number().int().min(OPERATOR_FAILURES.min).max(OPERATOR_FAILURES.max),
    /** El reemplazo de la clave lo aprueba otra persona (cuatro ojos). */
    pinResetFourEyes: z.boolean(),
    /** 9.4b: entrega sin la clave, con aprobación de un supervisor. Apagada por defecto. */
    exceptionalDeliveryEnabled: z.boolean(),
    /** Desde este valor declarado, la aprueban dos personas. Nulo: siempre una. */
    exceptionalDeliverySecondApprovalThreshold: PositiveMoneySchema.nullable(),
    /** Evidencia sin la que no se hace una entrega excepcional. */
    exceptionalDeliveryRequiredEvidence: z
      .array(EvidenceKindSchema)
      .max(EVIDENCE_KINDS.length)
      .refine((k) => new Set(k).size === k.length, 'Evidencia repetida'),
    /** F9-Q14: a los cuántos días se avisa de una encomienda no recogida. Nulo: sin aviso. */
    uncollectedDays: z.number().int().min(1).max(365).nullable(),
  })
  .strict();
export type DeliverySettings = z.infer<typeof DeliverySettingsSchema>;

/**
 * 9.6d · El mostrador de entrega (`shipments.deliver`): las reglas que aplica quien entrega, sin leer los ajustes
 * (`shipments.configure`); los mostradores donde cobra el pago en destino; y las sucursales donde entrega (las de su
 * ámbito, o todas las de recojo).
 */
export const DeliveryDeskSchema = z.object({
  rules: DeliverySettingsSchema.pick({
    requireRecipientIdOnDelivery: true,
    pinResetFourEyes: true,
    exceptionalDeliveryEnabled: true,
    exceptionalDeliverySecondApprovalThreshold: true,
    exceptionalDeliveryRequiredEvidence: true,
  }).extend({ deliveryPinMaxAttempts: z.number().int() }),
  channels: z.array(z.object({ id: z.string(), name: z.string(), branchId: z.string().nullable() })),
  branches: z.array(ShipmentBranchSchema),
});
export type DeliveryDesk = z.infer<typeof DeliveryDeskSchema>;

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
// ---------------------------------------------------------------------------------------------------------------
// Excepciones (9.4b; shipments.md §1.5b; F9-Q14; P53)
// ---------------------------------------------------------------------------------------------------------------

export const EXCEPTIONAL_REASONS = ['SENDER_UNREACHABLE', 'SENDER_CANNOT_ATTEND', 'OTHER'] as const;
export const ExceptionalReasonSchema = z.enum(EXCEPTIONAL_REASONS);
export type ExceptionalReason = z.infer<typeof ExceptionalReasonSchema>;

/** Pide entregar sin la clave: solo al destinatario, con su documento y el motivo explicado. */
export const ExceptionalRequestSchema = z
  .object({
    reasonCode: ExceptionalReasonSchema,
    reason: z.string().trim().min(20, 'Explica el motivo (al menos 20 caracteres)').max(300),
    receiver: ReceiverSchema,
  })
  .strict();
export type ExceptionalRequest = z.infer<typeof ExceptionalRequestSchema>;
export const ExceptionalDeliverRequestSchema = z
  .object({ authorizationId: z.uuid(), receiver: ReceiverSchema, notes: Notes })
  .strict();
export type ExceptionalDeliverRequest = z.infer<typeof ExceptionalDeliverRequestSchema>;

/** Se devuelve al remitente: él mismo o, si es una empresa (RUC), quien la representa. */
export const ReturnRequestSchema = z
  .object({ sender: PartyDocumentSchema, receiver: ReceiverSchema, reason: Reason })
  .strict();
export type ReturnRequest = z.infer<typeof ReturnRequestSchema>;
/** Anula una recepción equivocada, que no salió de su sucursal. */
export const CancelShipmentRequestSchema = z.object({ reason: Reason }).strict();
export type CancelShipmentRequest = z.infer<typeof CancelShipmentRequestSchema>;

export const EXCEPTIONS_MAX_DAYS = 92;
export const ExceptionsQuerySchema = z
  .object({ from: z.iso.date(), to: z.iso.date(), branchId: z.uuid().optional() })
  .strict()
  .refine((q) => q.from <= q.to, { message: 'El rango está al revés', path: ['to'] })
  .refine((q) => Date.parse(q.to) - Date.parse(q.from) < EXCEPTIONS_MAX_DAYS * 86_400_000, {
    message: `Hasta ${EXCEPTIONS_MAX_DAYS} días`,
    path: ['to'],
  });
export type ExceptionsQuery = z.infer<typeof ExceptionsQuerySchema>;

export const ExceptionalDeliverySchema = z.object({
  deliveryId: z.string(),
  shipmentId: z.string(),
  shipmentLabel: z.string(),
  branchName: z.string(),
  declaredValue: z.string().nullable(),
  reasonCode: ExceptionalReasonSchema,
  reason: z.string(),
  operatorName: z.string().nullable(),
  approvers: z.array(
    z.object({ level: z.number().int(), name: z.string().nullable(), approvedAt: z.string() }),
  ),
  deliveredAt: z.string(),
});
export type ExceptionalDelivery = z.infer<typeof ExceptionalDeliverySchema>;
export const ExceptionalDeliveriesResponseSchema = z.object({
  deliveries: z.array(ExceptionalDeliverySchema),
});
export const UncollectedShipmentSchema = z.object({
  shipmentId: z.string(),
  label: z.string(),
  branchId: z.string(),
  branchName: z.string(),
  arrivedAt: z.string(),
  daysWaiting: z.number().int(),
});
export type UncollectedShipment = z.infer<typeof UncollectedShipmentSchema>;
/** Sin el ajuste de la empresa (`days` nulo), ninguna. */
export const UncollectedResponseSchema = z.object({
  days: z.number().int().nullable(),
  shipments: z.array(UncollectedShipmentSchema),
});
export const ShipmentEvidenceSchema = z.object({
  id: z.string(),
  kind: EvidenceKindSchema,
  target: EvidenceTargetSchema,
  targetId: z.string(),
  createdAt: z.string(),
});
export type ShipmentEvidence = z.infer<typeof ShipmentEvidenceSchema>;
export const ShipmentCancellationSchema = z.object({
  reason: z.string(),
  saleCode: z.string().nullable(),
  cancelledAt: z.string(),
});
export type ShipmentCancellation = z.infer<typeof ShipmentCancellationSchema>;

/**
 * Fase 9.4c · Cambiar la sucursal de recojo (P77 y P87): a otra sucursal del mismo distrito (o de la misma ubicación),
 * antes de entregar. El precio, la clave y las autorizaciones no cambian; las etiquetas impresas muestran la anterior.
 */
export const ChangePickupRequestSchema = z.object({ branchId: z.uuid(), reason: Reason }).strict();
export type ChangePickupRequest = z.infer<typeof ChangePickupRequestSchema>;
export const PickupOptionsSchema = z.object({
  /** Null si ya no se puede cambiar (entregada, devuelta o anulada). */
  closedReason: z.string().nullable(),
  branches: z.array(ShipmentBranchSchema),
});
export type PickupOptions = z.infer<typeof PickupOptionsSchema>;
export const ShipmentPickupChangeSchema = z.object({
  from: z.string(),
  to: z.string(),
  reason: z.string(),
  changedAt: z.string(),
});
export type ShipmentPickupChange = z.infer<typeof ShipmentPickupChangeSchema>;

/** Una aprobación vale 15 minutos. */
export const APPROVAL_MINUTES = 15;

export const ShipmentAuthorizationSchema = z.object({
  id: z.string(),
  kind: z.enum(['PIN_RESET', 'EXCEPTIONAL_DELIVERY']),
  shipmentId: z.string(),
  shipmentLabel: z.string(),
  reasonCode: ExceptionalReasonSchema.nullable(),
  reason: z.string(),
  requiredApprovals: z.number().int(),
  requestedAt: z.string(),
  approvals: z.array(z.object({ level: z.number().int(), approvedAt: z.string(), expiresAt: z.string() })),
  consumedAt: z.string().nullable(),
});
export type ShipmentAuthorization = z.infer<typeof ShipmentAuthorizationSchema>;
/**
 * 9.6d · Un pedido por aprobar, con lo que necesita quien decide: quién lo pidió (y si fue quien consulta), si ya lo
 * aprobó, la sucursal de recojo, el valor declarado y, en una entrega excepcional, la destinataria (siempre recoge ella).
 */
export const PendingAuthorizationSchema = ShipmentAuthorizationSchema.extend({
  requestedBy: z.string().nullable(),
  mine: z.boolean(),
  approvedByMe: z.boolean(),
  branchName: z.string(),
  declaredValue: z.string().nullable(),
  recipient: z
    .object({ name: z.string(), docType: PartyDocTypeSchema, docNumberMasked: z.string() })
    .nullable(),
  /** La evidencia que se subió con el pedido (el documento y la firma se ven con permiso y queda registrado). */
  evidence: z.array(z.object({ id: z.string(), kind: EvidenceKindSchema })),
});
export type PendingAuthorization = z.infer<typeof PendingAuthorizationSchema>;
export const ShipmentAuthorizationsResponseSchema = z.object({
  authorizations: z.array(PendingAuthorizationSchema),
});
export type ShipmentAuthorizationsResponse = z.infer<typeof ShipmentAuthorizationsResponseSchema>;
export const PickupAuthorizationSchema = z.object({
  id: z.string(),
  docType: PartyDocTypeSchema,
  docNumberMasked: z.string(),
  givenNames: z.string(),
  lastNames: z.string(),
  revoked: z.boolean(),
});
export type PickupAuthorization = z.infer<typeof PickupAuthorizationSchema>;
/** Las personas que el remitente puede autorizar a la vez. */
export const PICKUP_MAX_PEOPLE = 5;
export const DeliverySchema = z.object({
  id: z.string(),
  /** `RETURN` es la devolución al remitente (9.4b). */
  method: z.enum(['PIN', 'STANDARD', 'EXCEPTIONAL', 'RETURN']),
  relationship: z.enum(['RECIPIENT', 'AUTHORIZED', 'KEY_HOLDER', 'SENDER', 'SENDER_AGENT']),
  /** El pedido aprobado de una entrega excepcional. */
  authorizationId: z.string().nullable(),
  receiver: z.object({
    docType: PartyDocTypeSchema,
    docNumberMasked: z.string(),
    givenNames: z.string(),
    lastNames: z.string(),
  }),
  branchName: z.string(),
  /** 9.6d: quién entregó (null si fue el soporte de YEBO o no se conoce su nombre). */
  deliveredBy: z.string().nullable(),
  packages: z.number().int(),
  notes: z.string().nullable(),
  deliveredAt: z.string(),
});
export type Delivery = z.infer<typeof DeliverySchema>;
/** Estado de la clave: nunca la clave. */
export const KeyStatusSchema = z.object({
  /** `VOIDED`: quedó sin efecto (entrega excepcional, devolución o anulación). */
  status: z.enum(['ACTIVE', 'LOCKED', 'CONSUMED', 'VOIDED']),
  failedAttempts: z.number().int(),
});
export type KeyStatus = z.infer<typeof KeyStatusSchema>;
