import { z } from 'zod';

/**
 * Códigos de error estables expuestos por la API.
 * El cliente decide su comportamiento por `code`, nunca por el texto del mensaje.
 */
export const ErrorCode = z.enum([
  'VALIDATION_FAILED',
  'BAD_REQUEST',
  'UNAUTHENTICATED',
  /** El token se emitió con otra versión de permisos: el cliente lo renueva en silencio (identity-and-sessions §7). */
  'PERMISSIONS_CHANGED',
  'FORBIDDEN',
  /** El estado del tenant (suspendido, vencido, cancelado) no permite esta operación (ADR-023, multitenancy §5). */
  'TENANT_RESTRICTED',
  /** La empresa no tiene habilitado el módulo de la operación (plan, servicios o excepción de YEBO; multitenancy §6). */
  'MODULE_NOT_ENABLED',
  'NOT_FOUND',
  'CONFLICT',
  /** Fase 7.4: el recurso (asiento, cama, camarote, espacio) ya está ocupado en el tramo pedido (capacity-and-inventory §3). */
  'RESOURCE_UNAVAILABLE',
  /** Fase 7.4: un cupo por cantidad (zona, bodega, aforo) no alcanza en algún tramo (capacity-and-inventory §4). */
  'CAPACITY_EXCEEDED',
  /** Fase 8.2: la misma `Idempotency-Key` ya se usó con otros datos (422). */
  'IDEMPOTENCY_KEY_REUSED',
  /** Fase 9.2: la empresa exige el PIN de entrega y no vino, o no lo exige y vino (422; shipments.md §1.1). */
  'DELIVERY_PIN_REQUIRED',
  'DELIVERY_PIN_NOT_ALLOWED',
  /** Fase 9.4: clave errónea (422) o bloqueada por intentos (423). */
  'DELIVERY_PIN_INVALID',
  'DELIVERY_PIN_LOCKED',
  'PAYLOAD_TOO_LARGE',
  'RATE_LIMITED',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_ERROR',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ValidationIssueSchema = z.object({
  path: z.array(z.union([z.string(), z.number()])),
  message: z.string(),
  code: z.string(),
});
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

/** Formato único de error de la API (system-overview §6, api-conventions). */
export const ErrorResponseSchema = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    traceId: z.string(),
    issues: z.array(ValidationIssueSchema).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
