import { z } from 'zod';
import { CargoDimensionsSchema, CargoSettingsSchema } from './cargo';
import { CargoItemKindSchema } from './cargo-kinds';
import { ModalitySchema } from './fleet';
import {
  CapacityDimensionSchema,
  ZoneConstraintsSchema,
  ZoneKindSchema,
  type CapacityDimension,
} from './layouts';
import { ChargeBasisSchema, GoodsCategorySchema } from './rates';
import { ShipmentBranchSchema } from './shipments';
import type { FitSlot, FitZone } from './cargo-assignments';
import { slotSize } from './cargo-assignments';

/**
 * Fase 10.5a · Lo que leen las pantallas de carga (P125), con cargo.read y sin permisos de configuración: el mostrador
 * (canales, sucursales, tarifarios de carga, tarifas de vehículos de hoy y datos de los impresos) y los viajes que hacen
 * un trayecto, con lo que queda libre en sus zonas.
 */

/** Con su ubicación: las tarifas y las paradas son entre ubicaciones. */
export const CargoDeskBranchSchema = ShipmentBranchSchema.extend({ locationId: z.string() });
export type CargoDeskBranch = z.infer<typeof CargoDeskBranchSchema>;

/** La tarifa por unidad vigente hoy de una clase de vehículo, en una ruta y entre dos de sus paradas. */
export const CargoVehicleFareSchema = z.object({
  routeId: z.string(),
  routeCode: z.string(),
  routeName: z.string(),
  originLocationId: z.string(),
  destinationLocationId: z.string(),
  priceClassCode: z.string(),
  amount: z.string(),
});
export type CargoVehicleFare = z.infer<typeof CargoVehicleFareSchema>;

export const CargoDeskSchema = z.object({
  settings: CargoSettingsSchema,
  /** Canales por los que la persona atiende; el mostrador fija su sucursal de origen. */
  channels: z.array(
    z.object({ id: z.string(), name: z.string(), kind: z.string(), branchId: z.string().nullable() }),
  ),
  origins: z.array(CargoDeskBranchSchema),
  destinations: z.array(CargoDeskBranchSchema),
  /** Tarifarios de carga con una versión vigente hoy. */
  rateTables: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      chargeBasis: ChargeBasisSchema,
      needsDimensions: z.boolean(),
    }),
  ),
  categories: z.array(GoodsCategorySchema),
  vehicleFares: z.array(CargoVehicleFareSchema),
  /** Para los impresos. */
  company: z.object({ tradeName: z.string(), legalName: z.string(), taxId: z.string() }),
});
export type CargoDesk = z.infer<typeof CargoDeskSchema>;

/** El trayecto, por sucursales. */
export const CargoDeskLegQuerySchema = z
  .object({ originBranchId: z.uuid(), destinationBranchId: z.uuid() })
  .strict();
export type CargoDeskLegQuery = z.infer<typeof CargoDeskLegQuerySchema>;
export const CARGO_DESK_TRIPS_LIMIT = 30;

/** Un viaje que para en el origen (sin haber salido de ahí) y después en el destino. */
export const CargoDeskTripSchema = z.object({
  id: z.string(),
  code: z.string(),
  routeId: z.string(),
  vehicle: z.object({ code: z.string(), name: z.string() }).nullable(),
  fromSeq: z.number().int(),
  toSeq: z.number().int(),
  departureAt: z.string().nullable(),
  arrivalAt: z.string().nullable(),
});
export type CargoDeskTrip = z.infer<typeof CargoDeskTripSchema>;
/** En la lista, con lo que queda libre en todo el tramo: espacios y kilos de cada zona que lleva carga o vehículos. */
export const CargoDeskTripOfferSchema = CargoDeskTripSchema.extend({
  space: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      kind: ZoneKindSchema,
      service: z.string(),
      slots: z.object({ free: z.number().int(), total: z.number().int() }).nullable(),
      weight: z.object({ free: z.number(), capacity: z.number() }).nullable(),
    }),
  ),
});
export type CargoDeskTripOffer = z.infer<typeof CargoDeskTripOfferSchema>;
export const CargoDeskTripsResponseSchema = z.object({ trips: z.array(CargoDeskTripOfferSchema) });

/** El tramo más lleno entre el origen y el destino: de qué parada a cuál. */
export const CargoSegmentSchema = z.object({ from: z.string(), to: z.string() });

/** Una zona que puede llevar carga o vehículos, con lo libre en TODO el tramo. Las medidas del plano, en celdas. */
export const CargoDeskZoneSchema = z.object({
  code: z.string(),
  name: z.string(),
  kind: ZoneKindSchema,
  service: z.string(),
  constraints: ZoneConstraintsSchema.nullable(),
  slots: z.array(
    z.object({
      code: z.string(),
      x: z.number(),
      y: z.number(),
      w: z.number(),
      h: z.number(),
      free: z.boolean(),
    }),
  ),
  pools: z.array(
    z.object({
      dimension: CapacityDimensionSchema,
      capacity: z.number(),
      free: z.number(),
      tightest: CargoSegmentSchema,
    }),
  ),
});
export type CargoDeskZone = z.infer<typeof CargoDeskZoneSchema>;

export const CargoDeskBoardSchema = z.object({
  trip: CargoDeskTripSchema,
  /** La proa (o el frente) del plano está arriba. */
  modality: ModalitySchema,
  cellCm: z.number(),
  zones: z.array(CargoDeskZoneSchema),
});
export type CargoDeskBoard = z.infer<typeof CargoDeskBoardSchema>;

/** La zona del mostrador, como la pide `fitCargo`: la pantalla comprueba las medidas igual que el servidor. */
export const deskFitZone = (z: CargoDeskZone): FitZone => ({
  code: z.code,
  name: z.name,
  kind: z.kind,
  service: z.service,
  constraints: z.constraints,
  dimensions: z.pools.map((p): CapacityDimension => p.dimension),
  hasSlots: z.slots.length > 0,
});
export const deskFitSlot = (slot: CargoDeskZone['slots'][number], cellCm: number): FitSlot => ({
  code: slot.code,
  ...slotSize(slot, cellCm),
});

// ---------------------------------------------------------------------------------------------------------------
// Fase 10.5b · Por aprobar
// ---------------------------------------------------------------------------------------------------------------

/** Una asignación que espera la decisión de otra persona (F10-Q11), con lo necesario para decidir. */
export const CargoApprovalSchema = z.object({
  id: z.string(),
  order: z.object({
    id: z.string(),
    label: z.string(),
    senderName: z.string(),
    specialConditions: z.string().nullable(),
  }),
  item: z.object({
    seq: z.number().int(),
    kind: CargoItemKindSchema,
    description: z.string(),
    quantity: z.number().int(),
    unitWeightKg: z.string(),
    dimensions: CargoDimensionsSchema.nullable(),
    plate: z.string().nullable(),
  }),
  /** `mine`: la pidió quien consulta, y no puede decidirla. Sin nombre si la persona ya no está en la empresa. */
  requestedBy: z.object({ name: z.string().nullable(), mine: z.boolean() }),
  requestedAt: z.string(),
  trip: z.object({
    id: z.string(),
    code: z.string(),
    vehicleCode: z.string().nullable(),
    departureAt: z.string().nullable(),
    originName: z.string(),
    destinationName: z.string(),
  }),
  zoneName: z.string(),
  slotCodes: z.array(z.string()),
  /** Los cupos de su zona en el tramo más lleno. `used` ya incluye `own`, lo que ocupa este renglón. */
  pools: z.array(
    z.object({
      dimension: CapacityDimensionSchema,
      capacity: z.number(),
      used: z.number(),
      own: z.number(),
      tightest: CargoSegmentSchema,
    }),
  ),
});
export type CargoApproval = z.infer<typeof CargoApprovalSchema>;
export const CARGO_APPROVALS_LIMIT = 50;
export const CargoApprovalsResponseSchema = z.object({
  approvals: z.array(CargoApprovalSchema),
  /** Cuántas esperan en total (la lista muestra las más próximas a salir). */
  total: z.number().int(),
});
export type CargoApprovalsResponse = z.infer<typeof CargoApprovalsResponseSchema>;
