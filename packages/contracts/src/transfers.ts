import { z } from 'zod';
import { PlaceSchema } from './rates';
import { ShipmentBranchSchema, parseShipmentCode } from './shipments';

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

/** «Abiertos»: los que todavía piden algo (cargar, salir, recibir o confirmar un faltante). */
export const TRANSFER_OPEN_STATUSES: readonly TransferStatus[] = [
  'DRAFT',
  'READY',
  'IN_TRANSIT',
  'PARTIALLY_RECEIVED',
];
export const TransfersQuerySchema = z
  .object({
    status: TransferStatusSchema.optional(),
    /** 9.6c: abiertos o cerrados; no va junto con `status`. */
    state: z.enum(['OPEN', 'CLOSED']).optional(),
    originWarehouseId: z.uuid().optional(),
    destinationWarehouseId: z.uuid().optional(),
    /** 9.6c: sale de él o llega a él. */
    warehouseId: z.uuid().optional(),
    tripId: z.uuid().optional(),
  })
  .strict()
  .refine((q) => !(q.status && q.state), {
    message: 'Elige un estado o abiertos y cerrados',
    path: ['state'],
  });
export type TransfersQuery = z.infer<typeof TransfersQuerySchema>;
export const TRANSFERS_LIMIT = 100;
export const TransferTripsQuerySchema = z.object({ date: z.iso.date() }).strict();

export const WarehouseRefSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  locationName: z.string(),
});
export type WarehouseRef = z.infer<typeof WarehouseRefSchema>;
export const TransferTripViewSchema = z.object({
  id: z.string(),
  code: z.string(),
  fromSeq: z.number().int(),
  toSeq: z.number().int(),
  fromName: z.string(),
  toName: z.string(),
  zoneCode: z.string(),
  /** 9.6c: la unidad y la salida prevista de la parada donde sube. */
  vehicleCode: z.string().nullable(),
  departureAt: z.string().nullable(),
});
export type TransferTrip = z.infer<typeof TransferTripViewSchema>;
export const TransferSummarySchema = z.object({
  id: z.string(),
  code: z.string(),
  label: z.string(),
  status: TransferStatusSchema,
  origin: WarehouseRefSchema,
  destination: WarehouseRefSchema,
  trip: TransferTripViewSchema.nullable(),
  carrier: z.string().nullable(),
  packages: z.number().int(),
  createdAt: z.string(),
  dispatchedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
});
export type TransferSummary = z.infer<typeof TransferSummarySchema>;
export const TransferItemSchema = z.object({
  packageId: z.string(),
  label: z.string(),
  shipmentId: z.string(),
  destination: ShipmentBranchSchema,
  weightKg: z.string(),
  measured: z.boolean(),
  status: z.enum(TRANSFER_ITEM_STATUSES),
  damaged: z.boolean(),
  notes: z.string().nullable(),
  receivedAt: z.string().nullable(),
  /** 9.6c: la incidencia de daño (o «de más») de este traslado, para sus fotos (hasta EVIDENCE_PER_TARGET). */
  incident: z.object({ id: z.string(), photos: z.array(z.string()) }).nullable(),
});
export type TransferItem = z.infer<typeof TransferItemSchema>;
/** 9.6c: la bodega del viaje en el tramo: lo libre en el tramo más lleno y lo que ocupa este traslado. */
export const TransferHoldSchema = z.object({
  name: z.string(),
  pools: z.array(
    z.object({
      dimension: z.string(),
      capacity: z.number(),
      /** Lo libre en el tramo más lleno del traslado (ya descontado lo suyo). */
      free: z.number(),
      /** Lo que ocupa este traslado (0 mientras se carga). */
      mine: z.number(),
    }),
  ),
});
export type TransferHold = z.infer<typeof TransferHoldSchema>;
export const TransferSchema = TransferSummarySchema.extend({
  observations: z.string().nullable(),
  cancelReason: z.string().nullable(),
  items: z.array(TransferItemSchema),
  /** De los bultos de la carga (sin los que llegaron de más). */
  weightKg: z.string(),
  /** Null si a alguno le faltan las medidas. */
  volumeM3: z.string().nullable(),
  hold: TransferHoldSchema.nullable(),
});
export type Transfer = z.infer<typeof TransferSchema>;
export const TransfersResponseSchema = z.object({ transfers: z.array(TransferSummarySchema) });
export type TransfersResponse = z.infer<typeof TransfersResponseSchema>;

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
export const TransferDeskTripSchema = z.object({
  id: z.string(),
  code: z.string(),
  routeName: z.string(),
  vehicle: z.object({ code: z.string(), name: z.string().nullable() }).nullable(),
  stops: z.array(
    z.object({
      seq: z.number().int(),
      name: z.string(),
      departedAt: z.string().nullable(),
      /** 9.6c: la salida prevista, para elegir el viaje. */
      plannedDepartureAt: z.string().nullable(),
    }),
  ),
  holds: z.array(
    z.object({
      zoneCode: z.string(),
      name: z.string(),
      pools: z.array(z.object({ dimension: z.string(), capacity: z.number(), free: z.array(z.number()) })),
    }),
  ),
});
export type TransferDeskTrip = z.infer<typeof TransferDeskTripSchema>;
export const TransferDeskTripsResponseSchema = z.object({ trips: z.array(TransferDeskTripSchema) });
export type TransferDeskTripsResponse = z.infer<typeof TransferDeskTripsResponseSchema>;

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
