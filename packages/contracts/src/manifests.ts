import { z } from 'zod';
import { DocTypeSchema, SexSchema } from './customers';
import {
  TravelAuthorizationKindSchema,
  CompanionRelationshipSchema,
  InfantRelationshipSchema,
} from './bookings';

/**
 * Fase 8.5 · Manifiesto de pasajeros (F8-Q9; RNAT art. 82). Por viaje o por parada de subida, **versionado**: cada
 * emisión es una versión nueva que reemplaza a la anterior y no cambia. El contenido lleva los documentos completos:
 * se guarda cifrado y cada emisión o consulta queda en el registro de accesos. Sin la marca de gestante (F8-Q12).
 */

export const CrewRoleSchema = z.enum(['DRIVER', 'CAPTAIN', 'CREW']);
export type CrewRole = z.infer<typeof CrewRoleSchema>;

/** Tripulación de la cabecera: se escribe al emitir (aún no hay registro de tripulantes). */
export const ManifestCrewSchema = z
  .object({
    name: z.string().trim().min(2).max(160),
    role: CrewRoleSchema,
    license: z.string().trim().min(1).max(40).nullable(),
  })
  .strict();
export type ManifestCrew = z.infer<typeof ManifestCrewSchema>;

export const IssueManifestRequestSchema = z
  .object({
    /** Null: todo el viaje; si no, solo quienes suben en esa parada. */
    stopSeq: z.number().int().min(0).max(49).nullable(),
    crew: z.array(ManifestCrewSchema).max(20),
  })
  .strict();
export type IssueManifestRequest = z.infer<typeof IssueManifestRequestSchema>;

export const ManifestPassengerSchema = z.object({
  ticketCode: z.string(),
  givenNames: z.string(),
  lastNames: z.string(),
  docType: DocTypeSchema,
  docNumber: z.string(),
  nationality: z.string(),
  sex: SexSchema,
  age: z.number().int(),
  origin: z.string(),
  destination: z.string(),
  place: z.string(),
  boarded: z.boolean(),
  minor: z
    .object({
      companionRelationship: CompanionRelationshipSchema,
      companionName: z.string().nullable(),
      authorization: z
        .object({
          kind: TravelAuthorizationKindSchema,
          number: z.string(),
          issuer: z.string(),
          date: z.string(),
        })
        .nullable(),
    })
    .nullable(),
  infant: z
    .object({
      givenNames: z.string(),
      lastNames: z.string(),
      docType: DocTypeSchema,
      docNumber: z.string(),
      nationality: z.string(),
      sex: SexSchema,
      age: z.number().int(),
      relationship: InfantRelationshipSchema,
    })
    .nullable(),
});
export type ManifestPassenger = z.infer<typeof ManifestPassengerSchema>;

export const ManifestContentSchema = z.object({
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
  crew: z.array(ManifestCrewSchema),
  passengers: z.array(ManifestPassengerSchema),
  /** Personas a bordo según el manifiesto: pasajeros e infantes en brazos. */
  persons: z.number().int(),
});
export type ManifestContent = z.infer<typeof ManifestContentSchema>;

export const ManifestSummarySchema = z.object({
  id: z.string(),
  tripId: z.string(),
  stopSeq: z.number().int().nullable(),
  version: z.number().int(),
  /** La última versión de su viaje o parada; las demás quedaron reemplazadas. */
  current: z.boolean(),
  passengerCount: z.number().int(),
  issuedAt: z.string(),
  /** Quién la emitió; null si ya no se sabe su nombre. */
  issuedBy: z.string().nullable(),
});
export type ManifestSummary = z.infer<typeof ManifestSummarySchema>;

export const ManifestSchema = ManifestSummarySchema.extend({ content: ManifestContentSchema });
export type Manifest = z.infer<typeof ManifestSchema>;

export const ManifestsResponseSchema = z.object({ manifests: z.array(ManifestSummarySchema) });
export type ManifestsResponse = z.infer<typeof ManifestsResponseSchema>;
