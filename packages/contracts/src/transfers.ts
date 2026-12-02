import { z } from 'zod';
import { PlaceSchema } from './rates';
import { ShipmentBranchSchema, parseShipmentCode, type ShipmentBranch } from './shipments';

/**
 * Fase 9.3 · Almacenes y traslados (main-flows F4; F9-Q7, Q8, Q12 y Q13).
 * - Cada sucursal tiene su almacén; la empresa agrega otros. Se traslada por bulto.
 * - Traslado: borrador (se carga) → listo (carga cerrada; en un viaje, ocupa la bodega) → en camino → recibido, recibido
 *   en parte o con pérdida. En un viaje sale al registrar la salida de su parada; sin viaje, al despacharlo.
 * - Al cerrar la recepción, lo no escaneado queda faltante: puede llegar después o confirmarse perdido.
 * - El estado del envío se deriva del de sus bultos (lo calcula la base).
 */
export const WAREHOUSE_KINDS = ['AGENCY', 'SORTING_CENTER', 'DEPOT'] as const;
export const WarehouseKindSchema = z.enum(WAREHOUSE_KINDS);
export type WarehouseKind = z.infer<typeof WarehouseKindSchema>;

const Name = z.string().trim().min(2, 'Escribe el nombre').max(100);
export const WarehouseCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{0,15}$/, 'Usa hasta 16 letras, números o guiones');
/** El de una sucursal (AGENCY) nace con ella; aquí se agregan los demás. */
export const CreateWarehouseRequestSchema = z
  .object({
    code: WarehouseCodeSchema.refine((c) => !c.startsWith('ALM-'), 'ALM- es de los almacenes de sucursal'),
    name: Name,
    kind: z.enum(['SORTING_CENTER', 'DEPOT']),
    /** De una sucursal (está donde ella) o en una ubicación: uno de los dos. */
    branchId: z.uuid().nullable(),
    locationId: z.uuid().nullable(),
  })
  .strict()
  .refine((w) => (w.branchId === null) !== (w.locationId === null), {
    message: 'Elige una sucursal o una ubicación',
    path: ['locationId'],
  });
export type CreateWarehouseRequest = z.infer<typeof CreateWarehouseRequestSchema>;
export const UpdateWarehouseRequestSchema = z.object({ name: Name }).strict();

export const WarehouseSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  kind: WarehouseKindSchema,
  branchId: z.string().nullable(),
  locationId: z.string(),
  locationName: z.string(),
  archived: z.boolean(),
  /** Bultos que están ahí ahora. */
  packages: z.number().int(),
});
export type Warehouse = z.infer<typeof WarehouseSchema>;
export const WarehousesResponseSchema = z.object({ warehouses: z.array(WarehouseSchema) });
export type WarehousesResponse = z.infer<typeof WarehousesResponseSchema>;
/** Dónde puede estar un almacén nuevo (9.6a): sucursales y ubicaciones activas. */
export const WarehousePlacesResponseSchema = z.object({
  branches: z.array(ShipmentBranchSchema),
  locations: z.array(PlaceSchema),
});
export type WarehousePlacesResponse = z.infer<typeof WarehousePlacesResponseSchema>;

export const PACKAGE_STATUSES = [
  'STORED',
  'IN_TRANSIT',
  'MISSING',
  'LOST',
  'DELIVERED',
  'RETURNED',
  'CANCELLED',
] as const;
export const PackageStatusSchema = z.enum(PACKAGE_STATUSES);
export type PackageStatus = z.infer<typeof PackageStatusSchema>;

export const TRANSFER_STATUSES = [
  'DRAFT',
  'READY',
  'IN_TRANSIT',
  'RECEIVED',
  'PARTIALLY_RECEIVED',
  'INCIDENT',
  'CANCELLED',
] as const;
export const TransferStatusSchema = z.enum(TRANSFER_STATUSES);
export type TransferStatus = z.infer<typeof TransferStatusSchema>;
export const TRANSFER_ITEM_STATUSES = [
  'PENDING',
  'RECEIVED',
  'DAMAGED',
  'MISSING',
  'LOST',
  /** Llegó sin estar en la carga. */
  'EXTRA',
  /** Faltaba y apareció en otro traslado. */
  'FOUND',
  'CANCELLED',
] as const;
export type TransferItemStatus = (typeof TRANSFER_ITEM_STATUSES)[number];
export const TRANSFER_MAX_PACKAGES = 2000;

const OptionalText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().min(2).max(max).nullable(),
  );
const Reason = z.string().trim().min(3, 'Indica el motivo').max(300);

export const TransferTripSchema = z
  .object({
    tripId: z.uuid(),
    fromSeq: z.number().int().min(0).max(48),
    toSeq: z.number().int().min(1).max(49),
    zoneCode: z.string().trim().min(1).max(12),
  })
  .strict()
  .refine((t) => t.toSeq > t.fromSeq, {
    message: 'La parada final es posterior a la inicial',
    path: ['toSeq'],
  });
export const TransferRequestSchema = z
  .object({
    originWarehouseId: z.uuid(),
    destinationWarehouseId: z.uuid(),
    /** En un viaje de la empresa: ocupa su bodega. */
    trip: TransferTripSchema.nullable(),
    /** Sin viaje: en qué va (camión propio, un tercero…). */
    carrier: OptionalText(200),
    observations: OptionalText(500),
  })
  .strict()
  .superRefine((t, ctx) => {
    if (t.originWarehouseId === t.destinationWarehouseId) {
      ctx.addIssue({
        code: 'custom',
        path: ['destinationWarehouseId'],
        message: 'El origen y el destino son distintos',
      });
    }
    if ((t.trip === null) !== (t.carrier !== null)) {
      ctx.addIssue({ code: 'custom', path: ['carrier'], message: 'Elige un viaje o describe en qué va' });
    }
  });
export type TransferRequest = z.infer<typeof TransferRequestSchema>;

/** Etiqueta de un bulto (`YE-XXXXX-XXXXX-01`) o código del envío (todos sus bultos que estén ahí). */
export function parsePackageLabel(raw: string): { code: string; seq: number | null } | null {
  const whole = parseShipmentCode(raw);
  if (whole) return { code: whole, seq: null };
  const m = /^(.*\S)[\s-]+(\d{2,3})$/.exec(raw.trim());
  const code = m?.[1] ? parseShipmentCode(m[1]) : null;
  const seq = Number(m?.[2]);
  return code && seq >= 1 && seq <= 100 ? { code, seq } : null;
}

const Scan = z.string().trim().min(1).max(40);
export const LoadPackagesRequestSchema = z.object({ code: Scan }).strict();
export const PackageRefRequestSchema = z.object({ packageId: z.uuid() }).strict();
export const TransferReasonRequestSchema = z.object({ reason: Reason }).strict();
export const ReceivePackageRequestSchema = z
  .object({ code: Scan, condition: z.enum(['OK', 'DAMAGED']), notes: OptionalText(300) })
  .strict()
  .refine((r) => r.condition === 'OK' || r.notes !== null, {
    message: 'Describe el daño',
    path: ['notes'],
  });
export type ReceivePackageRequest = z.infer<typeof ReceivePackageRequestSchema>;
export const MeasurePackageRequestSchema = z
  .object({
    lengthCm: z.number().int().min(1).max(1000),
    widthCm: z.number().int().min(1).max(1000),
    heightCm: z.number().int().min(1).max(1000),
  })
  .strict();
export type MeasurePackageRequest = z.infer<typeof MeasurePackageRequestSchema>;

export const TransfersQuerySchema = z
  .object({
    status: TransferStatusSchema.optional(),
    originWarehouseId: z.uuid().optional(),
    destinationWarehouseId: z.uuid().optional(),
    tripId: z.uuid().optional(),
  })
  .strict();
export type TransfersQuery = z.infer<typeof TransfersQuerySchema>;
export const TRANSFERS_LIMIT = 100;
export const TransferTripsQuerySchema = z.object({ date: z.iso.date() }).strict();

export interface WarehouseRef {
  id: string;
  code: string;
  name: string;
  locationName: string;
}
export interface TransferTrip {
  id: string;
  code: string;
  fromSeq: number;
  toSeq: number;
  fromName: string;
  toName: string;
  zoneCode: string;
}
export interface TransferSummary {
  id: string;
  code: string;
  label: string;
  status: TransferStatus;
  origin: WarehouseRef;
  destination: WarehouseRef;
  trip: TransferTrip | null;
  carrier: string | null;
  packages: number;
  createdAt: string;
  dispatchedAt: string | null;
  closedAt: string | null;
}
export interface TransferItem {
  packageId: string;
  label: string;
  shipmentId: string;
  destination: ShipmentBranch;
  weightKg: string;
  measured: boolean;
  status: TransferItemStatus;
  damaged: boolean;
  notes: string | null;
  receivedAt: string | null;
}
export interface Transfer extends TransferSummary {
  observations: string | null;
  cancelReason: string | null;
  items: TransferItem[];
  /** De los bultos de la carga (sin los que llegaron de más). */
  weightKg: string;
  /** Null si a alguno le faltan las medidas. */
  volumeM3: string | null;
}
export interface TransfersResponse {
  transfers: TransferSummary[];
}

/** Bultos de un almacén que se pueden cargar. */
export const StoredPackageSchema = z.object({
  packageId: z.string(),
  label: z.string(),
  shipmentId: z.string(),
  destination: ShipmentBranchSchema,
  weightKg: z.string(),
  measured: z.boolean(),
});
export type StoredPackage = z.infer<typeof StoredPackageSchema>;
export const StoredPackagesResponseSchema = z.object({ packages: z.array(StoredPackageSchema) });
export type StoredPackagesResponse = z.infer<typeof StoredPackagesResponseSchema>;

/** Viajes que cargan ese día, con sus bodegas y lo libre por tramo. */
export interface TransferDeskTrip {
  id: string;
  code: string;
  routeName: string;
  vehicle: { code: string; name: string | null } | null;
  stops: { seq: number; name: string; departedAt: string | null }[];
  holds: {
    zoneCode: string;
    name: string;
    pools: { dimension: string; capacity: number; free: number[] }[];
  }[];
}
export interface TransferDeskTripsResponse {
  trips: TransferDeskTrip[];
}

export const INCIDENT_KINDS = ['DAMAGED', 'MISSING', 'LOST', 'EXTRA'] as const;
export const IncidentKindSchema = z.enum(INCIDENT_KINDS);
export type IncidentKind = z.infer<typeof IncidentKindSchema>;
export const ShipmentIncidentSchema = z.object({
  id: z.string(),
  kind: IncidentKindSchema,
  packageLabel: z.string(),
  transferLabel: z.string(),
  notes: z.string().nullable(),
  occurredAt: z.string(),
});
export type ShipmentIncident = z.infer<typeof ShipmentIncidentSchema>;
export const transferLabel = (code: string): string => `TR-${code.slice(0, 4)}-${code.slice(4)}`;
