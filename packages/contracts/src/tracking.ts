import { z } from 'zod';
import { ShipmentStatusSchema, type ShipmentStatus } from './shipments';
import { PackageStatusSchema, TransferStatusSchema } from './transfers';

/**
 * Fase 9.5 · Seguimiento (F9-Q10). El historial lo escribe la base con cada cambio de estado, y solo se agrega. La consulta
 * pública, solo con el código, muestra estado, ciudades, fechas y si lleva clave: nunca nombres, documentos, contenido ni
 * valor; la sucursal, solo cuando está lista para recoger.
 */
export const PUBLIC_TRACKING_STATUSES = [
  'RECEIVED',
  'IN_WAREHOUSE',
  'IN_TRANSIT',
  'READY_FOR_PICKUP',
  'DELIVERED',
  'RETURNED',
  'CANCELLED',
  /** Falta un bulto o se perdió: sin detalle. */
  'IN_REVIEW',
] as const;
export type PublicTrackingStatus = (typeof PUBLIC_TRACKING_STATUSES)[number];

/** Lo que se muestra de cada estado. `first`: es el primer evento (la recepción). */
export function publicTrackingStatus(status: ShipmentStatus, first: boolean): PublicTrackingStatus {
  switch (status) {
    case 'RECEIVED':
      // Una salida revertida vuelve a «recibida»: para el público, está en el almacén.
      return first ? 'RECEIVED' : 'IN_WAREHOUSE';
    case 'ARRIVED': // Llegó solo una parte.
    case 'IN_WAREHOUSE':
      return 'IN_WAREHOUSE';
    case 'INCIDENT':
      return 'IN_REVIEW';
    case 'OUT_FOR_DELIVERY':
      return 'IN_TRANSIT';
    default:
      return status;
  }
}

/** El código va en el cuerpo: no queda en los registros de direcciones. */
export const TrackRequestSchema = z.object({ code: z.string().trim().min(1).max(40) }).strict();
export type TrackRequest = z.infer<typeof TrackRequestSchema>;

export interface PublicTracking {
  label: string;
  companyName: string;
  status: PublicTrackingStatus;
  originCity: string;
  destinationCity: string;
  requiresPin: boolean;
  /** Dónde recogerla; solo si está lista. */
  pickup: { branchName: string; address: string; phones: string[] } | null;
  events: { status: PublicTrackingStatus; city: string | null; at: string }[];
}

/** Historial interno: del envío y de cada bulto. */
export const TrackingEventSchema = z.object({
  seq: z.number().int(),
  /** Nulo: es del envío. */
  packageLabel: z.string().nullable(),
  status: z.union([ShipmentStatusSchema, PackageStatusSchema]),
  warehouseName: z.string().nullable(),
  city: z.string().nullable(),
  occurredAt: z.string(),
});
export type TrackingEvent = z.infer<typeof TrackingEventSchema>;
/** Un traslado que llevó alguno de sus bultos (9.6b): en un viaje o en lo que se describió. */
export const TrackingTransferSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: TransferStatusSchema,
  originName: z.string(),
  destinationName: z.string(),
  tripCode: z.string().nullable(),
  carrier: z.string().nullable(),
  /** Bultos de esta encomienda. */
  packages: z.number().int(),
  dispatchedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
});
export type TrackingTransfer = z.infer<typeof TrackingTransferSchema>;
export const TrackingResponseSchema = z.object({
  events: z.array(TrackingEventSchema),
  transfers: z.array(TrackingTransferSchema),
});
export type TrackingResponse = z.infer<typeof TrackingResponseSchema>;
