import { z } from 'zod';
import type { ShipmentStatus } from './shipments';
import type { PackageStatus } from './transfers';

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
export interface TrackingEvent {
  seq: number;
  /** Nulo: es del envío. */
  packageLabel: string | null;
  status: ShipmentStatus | PackageStatus;
  warehouseName: string | null;
  city: string | null;
  occurredAt: string;
}
export interface TrackingResponse {
  events: TrackingEvent[];
}
