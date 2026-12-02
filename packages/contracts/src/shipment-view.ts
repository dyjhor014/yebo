import { z } from 'zod';
import {
  DeliverySchema,
  KeyStatusSchema,
  PickupAuthorizationSchema,
  ShipmentCancellationSchema,
  ShipmentEvidenceSchema,
  ShipmentPickupChangeSchema,
} from './deliveries';
import { RateQuoteSchema } from './rates';
import { SaleViewSchema } from './sales';
import { ShipmentPartySchema, ShipmentSummarySchema } from './shipments';
import { PackageStatusSchema, ShipmentIncidentSchema } from './transfers';

/** La ficha de una encomienda. Aparte de `shipments.ts`: reúne la entrega y los traslados, que dependen de él. */
export const ShipmentPackageSchema = z.object({
  id: z.string(),
  seq: z.number().int(),
  label: z.string(),
  description: z.string().nullable(),
  weightKg: z.string(),
  dimensions: z
    .object({ lengthCm: z.number().int(), widthCm: z.number().int(), heightCm: z.number().int() })
    .nullable(),
  goodsCategory: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** Fase 9.3: dónde está. */
  status: PackageStatusSchema,
  warehouse: z.object({ id: z.string(), name: z.string() }).nullable(),
});
export type ShipmentPackage = z.infer<typeof ShipmentPackageSchema>;
export const ShipmentSchema = ShipmentSummarySchema.omit({ packages: true }).extend({
  packages: z.array(ShipmentPackageSchema),
  sender: ShipmentPartySchema,
  recipient: ShipmentPartySchema,
  description: z.string(),
  observations: z.string().nullable(),
  declaredValue: z.string().nullable(),
  declarationVersion: z.string(),
  /** La cotización congelada al recibir. */
  quote: RateQuoteSchema,
  sale: SaleViewSchema.nullable(),
  incidents: z.array(ShipmentIncidentSchema),
  /** Fase 9.4: null si no lleva clave. */
  keyStatus: KeyStatusSchema.nullable(),
  pickupAuthorizations: z.array(PickupAuthorizationSchema),
  deliveries: z.array(DeliverySchema),
  /** Fase 9.4b: fotos (privadas) y la anulación de su recepción, si la hubo. */
  evidence: z.array(ShipmentEvidenceSchema),
  cancellation: ShipmentCancellationSchema.nullable(),
  /** Fase 9.4c: los cambios de la sucursal de recojo, del primero al último. */
  pickupChanges: z.array(ShipmentPickupChangeSchema),
});
export type Shipment = z.infer<typeof ShipmentSchema>;
