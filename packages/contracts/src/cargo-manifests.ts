import { z } from 'zod';
import { CargoItemKindSchema } from './cargo-kinds';
import { PartyDocTypeSchema } from './shipments';

/**
 * Fase 10.3c · Manifiesto de carga y de vehículos (F10-Q15), por viaje o por parada, versionado y cifrado como el de
 * pasajeros (8.5). Lista lo que viaja: lo confirmado de las paradas que aún no salen y lo cargado de las que ya salieron.
 */
export const IssueCargoManifestRequestSchema = z
  .object({
    /** Null: todo el viaje; si no, solo lo que sube en esa parada. */
    stopSeq: z.number().int().min(0).max(49).nullable(),
  })
  .strict();
export type IssueCargoManifestRequest = z.infer<typeof IssueCargoManifestRequestSchema>;

/** Remitente o consignatario, con su documento completo (el contenido va cifrado). */
export const CargoManifestPartySchema = z.object({
  docType: PartyDocTypeSchema,
  docNumber: z.string(),
  /** Nombres o razón social. */
  givenNames: z.string(),
  lastNames: z.string().nullable(),
});

export const CargoManifestLineSchema = z.object({
  /** Código del pedido (YC-…) y número de renglón. */
  orderLabel: z.string(),
  itemSeq: z.number().int(),
  kind: CargoItemKindSchema,
  description: z.string(),
  quantity: z.number().int(),
  unitWeightKg: z.string(),
  totalWeightKg: z.string(),
  lengthCm: z.number().int().nullable(),
  widthCm: z.number().int().nullable(),
  heightCm: z.number().int().nullable(),
  /** Solo los vehículos. */
  vehicle: z
    .object({
      plate: z.string(),
      brand: z.string(),
      model: z.string(),
      color: z.string(),
      vin: z.string().nullable(),
      ownershipCard: z.string().nullable(),
    })
    .nullable(),
  sender: CargoManifestPartySchema,
  recipient: CargoManifestPartySchema,
  origin: z.string(),
  destination: z.string(),
  zone: z.string(),
  slots: z.array(z.string()),
  loaded: z.boolean(),
  unloaded: z.boolean(),
});
export type CargoManifestLine = z.infer<typeof CargoManifestLineSchema>;

export const CargoManifestContentSchema = z.object({
  company: z.object({ legalName: z.string(), tradeName: z.string(), taxId: z.string() }),
  trip: z.object({
    code: z.string(),
    route: z.string(),
    modality: z.enum(['LAND', 'RIVER']),
    plannedDepartureAt: z.string(),
    /** Parada de subida (null: todo el viaje). */
    stop: z.object({ seq: z.number().int(), name: z.string() }).nullable(),
  }),
  vehicle: z.object({ code: z.string(), name: z.string(), registration: z.string() }).nullable(),
  lines: z.array(CargoManifestLineSchema),
  totals: z.object({
    lines: z.number().int(),
    units: z.number().int(),
    vehicles: z.number().int(),
    weightKg: z.string(),
  }),
});
export type CargoManifestContent = z.infer<typeof CargoManifestContentSchema>;

export const CargoManifestSummarySchema = z.object({
  id: z.string(),
  tripId: z.string(),
  stopSeq: z.number().int().nullable(),
  version: z.number().int(),
  /** La última versión de su viaje o parada; las demás quedaron reemplazadas. */
  current: z.boolean(),
  lineCount: z.number().int(),
  issuedAt: z.string(),
  /** Quién la emitió; null si ya no se sabe su nombre. */
  issuedBy: z.string().nullable(),
});
export type CargoManifestSummary = z.infer<typeof CargoManifestSummarySchema>;

export const CargoManifestSchema = CargoManifestSummarySchema.extend({ content: CargoManifestContentSchema });
export type CargoManifest = z.infer<typeof CargoManifestSchema>;

export const CargoManifestsResponseSchema = z.object({ manifests: z.array(CargoManifestSummarySchema) });
export type CargoManifestsResponse = z.infer<typeof CargoManifestsResponseSchema>;
