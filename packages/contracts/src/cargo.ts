import { z } from 'zod';
import { PriceClassCodeSchema } from './fares';
import { RateQuoteSchema } from './rates';
import { PaymentInputSchema, SALE_MAX_PAYMENTS, SaleViewSchema } from './sales';
import {
  PartyDocTypeSchema,
  PaymentModeSchema,
  ShipmentBranchSchema,
  ShipmentPartyInputSchema,
  ShipmentPartySchema,
  partyDocError,
  shipmentCheckChar,
  SHIPMENT_CODE_BODY,
} from './shipments';
import { TripStatusSchema } from './trips';
import { PersonNameSchema, normalizeDocNumber } from './customers';
import { ReceiverSchema } from './deliveries';
import {
  CargoAssignmentItemsSchema,
  CargoAssignmentSchema,
  CargoAssignmentStatusSchema,
  CargoLoadingEventSchema,
} from './cargo-assignments';
import { CARGO_MAX_ITEMS, CargoItemKindSchema, KINDS_WITH_DIMENSIONS, isVehicleKind } from './cargo-kinds';

/**
 * Fase 10.1 · Pedidos de carga y cotización (main-flows F6; data-dictionary §10; F10-Q1 a F10-Q5, Q8 y Q9).
 * - Un solo pedido para la carga general y los vehículos (F10-Q1): cada renglón dice qué es. La carga general, la
 *   sobredimensionada y la maquinaria exigen el módulo CARGO; los vehículos, VEHICLE_TRANSPORT.
 * - El precio lo calcula el servidor: el tarifario de carga (peso, volumen, metro lineal…) para la carga y la tarifa por
 *   unidad de la ruta (`fares`, VEHICLE_TRANSPORT, por clase) para los vehículos. Quien tiene `cargo.quote.override`
 *   puede fijar otro total, con su motivo: quedan los dos (F10-Q4).
 * - Una cotización tiene versiones: emitir una nueva reemplaza a la anterior. Vale los días que fija la empresa
 *   (F10-Q5); la aceptación la registra quien atiende, con los datos de quien acepta.
 * - Remitente y consignatario como en las encomiendas (F10-Q8): documento y teléfono cifrados, enmascarados al leer.
 */

// ---------------------------------------------------------------------------------------------------------------
// Código del pedido: `YC-XXXXX-XXXXX`, con el mismo alfabeto y verificador que las encomiendas (F10-Q15)
// ---------------------------------------------------------------------------------------------------------------

export const cargoLabel = (code: string): string => `YC-${code.slice(0, 5)}-${code.slice(5)}`;
export function parseCargoCode(raw: string): string | null {
  let c = raw.toUpperCase().replace(/[\s-]/g, '');
  if (c.length === 12 && c.startsWith('YC')) c = c.slice(2);
  if (!/^[2-9A-HJ-NP-Z]{10}$/.test(c)) return null;
  return shipmentCheckChar(c.slice(0, SHIPMENT_CODE_BODY)) === c.slice(SHIPMENT_CODE_BODY) ? c : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Renglones
// ---------------------------------------------------------------------------------------------------------------

export const CARGO_MAX_QUANTITY = 9999;
/** Hasta 200 t por unidad, como el máximo por unidad de una zona (layouts). */
export const CARGO_MAX_UNIT_KG = 200_000;

const OptionalNote = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(max).nullable(),
  );

const UnitKgSchema = z
  .string()
  .trim()
  .regex(/^\d{1,6}(\.\d{1,3})?$/, 'Peso en kg con hasta 3 decimales (p. ej., 18000)')
  .transform((v) => Number(v).toFixed(3))
  .refine((v) => Number(v) > 0, 'El peso es mayor que 0')
  .refine((v) => Number(v) <= CARGO_MAX_UNIT_KG, 'Hasta 200 000 kg por unidad');

/** Medidas por unidad, en cm: hasta 40 m de largo y 10 m de ancho y de alto. */
export const CargoDimensionsSchema = z
  .object({
    lengthCm: z.number().int().min(1).max(4000),
    widthCm: z.number().int().min(1).max(1000),
    heightCm: z.number().int().min(1).max(1000),
  })
  .strict();
export type CargoDimensions = z.infer<typeof CargoDimensionsSchema>;

const PlateSchema = z
  .string()
  .trim()
  .toUpperCase()
  .transform((v) => v.replace(/\s+/g, ''))
  .pipe(z.string().regex(/^[A-Z0-9-]{3,10}$/, 'Placa: letras, números y guion (p. ej., ABC-123)'));
const VehicleText = z.string().trim().min(1, 'Completa el dato').max(40);

/** F10-Q9: placa, marca, modelo y color; VIN y tarjeta de propiedad, si los tiene. */
export const CargoVehicleInputSchema = z
  .object({
    plate: PlateSchema,
    brand: VehicleText,
    model: VehicleText,
    color: VehicleText,
    vin: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
      z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-HJ-NPR-Z0-9]{17}$/, 'VIN: 17 caracteres, sin I, O ni Q')
        .nullable(),
    ),
    ownershipCard: OptionalNote(30),
  })
  .strict();
export type CargoVehicleInput = z.infer<typeof CargoVehicleInputSchema>;

export const CargoItemInputSchema = z
  .object({
    kind: CargoItemKindSchema,
    description: z.string().trim().min(3, 'Describe la carga').max(200),
    quantity: z.number().int().min(1).max(CARGO_MAX_QUANTITY),
    /** Peso declarado de UNA unidad (F10-Q9). */
    unitWeightKg: UnitKgSchema,
    dimensions: CargoDimensionsSchema.nullable(),
    /** Carga: su categoría de mercancía (las no aceptadas no se cotizan). */
    goodsCategoryId: z.uuid().nullable(),
    /** Vehículos: la clase de la tarifa por unidad (p. ej., AUTO, CAMION). */
    priceClassCode: PriceClassCodeSchema.nullable(),
    vehicle: CargoVehicleInputSchema.nullable(),
  })
  .strict()
  .superRefine((it, ctx) => {
    const issue = (message: string, path: string) => ctx.addIssue({ code: 'custom', message, path: [path] });
    const vehicle = isVehicleKind(it.kind);
    if (vehicle) {
      if (it.quantity !== 1) issue('Cada vehículo va en su propio renglón', 'quantity');
      if (it.vehicle === null) issue('Faltan la placa, la marca, el modelo y el color', 'vehicle');
      if (it.priceClassCode === null) issue('Elige la clase de tarifa del vehículo', 'priceClassCode');
      if (it.goodsCategoryId !== null)
        issue('Un vehículo no lleva categoría de mercancía', 'goodsCategoryId');
    } else {
      if (it.vehicle !== null) issue('Solo los vehículos llevan placa', 'vehicle');
      if (it.priceClassCode !== null) issue('La carga se cobra con el tarifario de carga', 'priceClassCode');
    }
    if (KINDS_WITH_DIMENSIONS.includes(it.kind) && it.dimensions === null) {
      issue('Indica el largo, el ancho y el alto', 'dimensions');
    }
  });
export type CargoItemInput = z.infer<typeof CargoItemInputSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Pedido, cotización y aceptación
// ---------------------------------------------------------------------------------------------------------------

/** Montos de la carga (valor declarado y totales), en soles: la maquinaria vale más que el tope de una encomienda. */
export const CargoAmountSchema = z
  .string()
  .trim()
  .regex(/^\d{1,9}(\.\d{1,2})?$/, 'Monto en soles con hasta 2 decimales (p. ej., 4500.50)')
  .transform((v) => {
    const [int = '0', dec = ''] = v.split('.');
    return `${int.replace(/^0+(?=\d)/, '')}.${dec.padEnd(2, '0')}`;
  })
  .refine((v) => /[1-9]/.test(v), 'El monto es mayor que 0');

export const CreateCargoOrderRequestSchema = z
  .object({
    /** El mostrador (o la agencia) que atiende el pedido. */
    channelId: z.uuid(),
    originBranchId: z.uuid(),
    destinationBranchId: z.uuid(),
    sender: ShipmentPartyInputSchema,
    /** El consignatario: quien recibe en destino. */
    recipient: ShipmentPartyInputSchema,
    description: z.string().trim().min(3, 'Describe el pedido').max(300),
    specialConditions: OptionalNote(500),
    declaredValue: CargoAmountSchema.nullable(),
    items: z.array(CargoItemInputSchema).min(1, 'Agrega al menos un renglón').max(CARGO_MAX_ITEMS),
  })
  .strict()
  .refine((o) => o.originBranchId !== o.destinationBranchId, {
    message: 'El origen y el destino son distintos',
    path: ['destinationBranchId'],
  });
export type CreateCargoOrderRequest = z.infer<typeof CreateCargoOrderRequestSchema>;

/** Con qué se calcula: el tarifario de carga (si hay carga) y la ruta de la tarifa (si hay vehículos). */
export const CargoQuoteRequestSchema = z
  .object({ rateTableId: z.uuid().nullable(), routeId: z.uuid().nullable() })
  .strict();
export type CargoQuoteRequest = z.infer<typeof CargoQuoteRequestSchema>;

const ReasonSchema = z.string().trim().min(3, 'Escribe el motivo').max(300);

export const IssueCargoQuoteRequestSchema = z
  .object({
    rateTableId: z.uuid().nullable(),
    routeId: z.uuid().nullable(),
    /** El total calculado que vio quien cotiza: si el servidor calcula otro, 409. */
    expectedComputedTotal: CargoAmountSchema,
    /** F10-Q4: otro total, con `cargo.quote.override` y su motivo. */
    finalTotal: CargoAmountSchema.nullable(),
    overrideReason: ReasonSchema.nullable(),
  })
  .strict()
  .superRefine((q, ctx) => {
    if ((q.finalTotal === null) !== (q.overrideReason === null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['overrideReason'],
        message: q.finalTotal === null ? 'El motivo va con otro total' : 'Escribe por qué cambia el total',
      });
    }
  });
export type IssueCargoQuoteRequest = z.infer<typeof IssueCargoQuoteRequestSchema>;

export const QUOTE_ACCEPTANCE_VIAS = ['IN_PERSON', 'PHONE', 'MESSAGE'] as const;
export const QuoteAcceptanceViaSchema = z.enum(QUOTE_ACCEPTANCE_VIAS);
export type QuoteAcceptanceVia = z.infer<typeof QuoteAcceptanceViaSchema>;

/** Quien acepta: nombre y documento (F10-Q5). */
export const QuoteAcceptorInputSchema = z
  .object({
    docType: PartyDocTypeSchema,
    docNumber: z.string().trim().min(1).max(40).transform(normalizeDocNumber),
    givenNames: PersonNameSchema,
    lastNames: PersonNameSchema.nullable(),
  })
  .strict()
  .superRefine((p, ctx) => {
    const error = partyDocError(p.docType, p.docNumber);
    if (error) ctx.addIssue({ code: 'custom', message: error, path: ['docNumber'] });
    if ((p.docType === 'RUC') !== (p.lastNames === null)) {
      ctx.addIssue({
        code: 'custom',
        message: p.docType === 'RUC' ? 'Con RUC va solo la razón social' : 'Faltan los apellidos',
        path: ['lastNames'],
      });
    }
  });
export type QuoteAcceptorInput = z.infer<typeof QuoteAcceptorInputSchema>;

export const AcceptCargoQuoteRequestSchema = z
  .object({
    via: QuoteAcceptanceViaSchema,
    acceptedBy: QuoteAcceptorInputSchema,
    /** El total que aceptó el cliente: si no es el de esa versión, 409. */
    expectedTotal: CargoAmountSchema,
  })
  .strict();
export type AcceptCargoQuoteRequest = z.infer<typeof AcceptCargoQuoteRequestSchema>;

export const ReasonRequestSchema = z.object({ reason: ReasonSchema }).strict();
export type ReasonRequest = z.infer<typeof ReasonRequestSchema>;

/**
 * F10-Q5: días que vale una cotización (sin valor impuesto) y sus términos (texto de la empresa, provisional, P5).
 * F10-Q7 (10.2a): si la empresa permite contratar con el pago en destino (apagado por defecto, como F9-Q4).
 */
export const CargoSettingsSchema = z
  .object({
    quoteValidDays: z.number().int().min(1).max(90).nullable(),
    quoteTerms: OptionalNote(4000),
    allowPayAtDestination: z.boolean(),
    /** Fase 10.3b (F10-Q9): un vehículo se carga después de tomarle las 4 fotos de su estado. */
    vehiclePhotosOnLoad: z.boolean().default(false),
  })
  .strict();
export type CargoSettings = z.infer<typeof CargoSettingsSchema>;

/**
 * Fase 10.2a · Contratar (F10-Q7): el pago completo de la cotización aceptada, en un mostrador de la sucursal de origen
 * o en una agencia; o, si la empresa lo permite, en destino (se cobra al entregar, en la 10.3).
 */
export const ContractCargoOrderRequestSchema = z
  .object({
    /** El mostrador (o la agencia) donde se contrata y se cobra. */
    channelId: z.uuid(),
    /** El total aceptado que se cobra: si no es el de la cotización aceptada, 409. */
    expectedTotal: CargoAmountSchema,
    paymentMode: PaymentModeSchema,
    payments: z.array(PaymentInputSchema).max(SALE_MAX_PAYMENTS),
  })
  .strict()
  .superRefine((c, ctx) => {
    if ((c.paymentMode === 'ORIGIN') !== c.payments.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['payments'],
        message:
          c.paymentMode === 'ORIGIN'
            ? 'Registra el pago completo'
            : 'Con pago en destino no se cobra al contratar',
      });
    }
  });
export type ContractCargoOrderRequest = z.infer<typeof ContractCargoOrderRequestSchema>;

/**
 * Fase 10.2b · Venta rápida de vehículos en el mostrador (F10-Q2): en una sola operación se cotiza con la tarifa de la
 * ruta (sin ajuste), se anota la aceptación de quien está presente, se contrata con el pago completo y se asigna al
 * viaje. Solo para un pedido recién registrado que trae solo vehículos y cuyos espacios no exigen aprobación.
 */
export const QuickCargoSaleRequestSchema = z
  .object({
    /** El mostrador (o la agencia) que atiende y cobra. */
    channelId: z.uuid(),
    /** La ruta de la tarifa de los vehículos. */
    routeId: z.uuid(),
    /** El total que vio el cliente: si el calculado es otro, 409. */
    expectedTotal: CargoAmountSchema,
    acceptedBy: QuoteAcceptorInputSchema,
    payments: z.array(PaymentInputSchema).min(1, 'Registra el pago completo').max(SALE_MAX_PAYMENTS),
    tripId: z.uuid(),
    items: CargoAssignmentItemsSchema,
  })
  .strict();
export type QuickCargoSaleRequest = z.infer<typeof QuickCargoSaleRequestSchema>;

export const CARGO_ORDER_STATUSES = [
  'REQUESTED',
  'QUOTED',
  'APPROVED',
  'CONTRACTED',
  'SCHEDULED',
  'LOADED',
  'IN_TRANSIT',
  'UNLOADED',
  'DELIVERED',
  'CANCELLED',
] as const;
export const CargoOrderStatusSchema = z.enum(CARGO_ORDER_STATUSES);
export type CargoOrderStatus = z.infer<typeof CargoOrderStatusSchema>;

export const CargoOrdersQuerySchema = z
  .object({
    code: z.string().trim().max(30).optional(),
    docType: PartyDocTypeSchema.optional(),
    docNumber: z.string().trim().min(1).max(40).transform(normalizeDocNumber).optional(),
    status: CargoOrderStatusSchema.optional(),
    /** Fase 10.5d: lo que se recoge en una sucursal; así, primero lo más antiguo. */
    destinationBranchId: z.uuid().optional(),
  })
  .strict()
  .superRefine((q, ctx) => {
    if ((q.docType === undefined) !== (q.docNumber === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['docNumber'],
        message: 'Indica el tipo y el número de documento',
      });
    }
    if (q.code !== undefined && q.docType !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['code'], message: 'Busca por código o por documento' });
    }
  });
export type CargoOrdersQuery = z.infer<typeof CargoOrdersQuerySchema>;
export const CARGO_ORDERS_LIMIT = 50;

// ---------------------------------------------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------------------------------------------

/** Precio de un vehículo: la tarifa por unidad de la ruta, por su clase. */
export const CargoFareLineSchema = z.object({
  itemSeq: z.number().int(),
  fareId: z.string(),
  priceClassCode: z.string(),
  quantity: z.number().int(),
  unitPrice: z.string(),
  amount: z.string(),
});
export type CargoFareLine = z.infer<typeof CargoFareLineSchema>;

export const CargoPricingSchema = z.object({
  /** La carga general, con el tarifario de carga (null si el pedido solo trae vehículos). */
  rate: RateQuoteSchema.nullable(),
  /** Los vehículos, con la tarifa de la ruta. */
  routeId: z.string().nullable(),
  fares: z.array(CargoFareLineSchema),
  computedTotal: z.string(),
});
export type CargoPricing = z.infer<typeof CargoPricingSchema>;

export const CARGO_QUOTE_STATUSES = ['SENT', 'ACCEPTED', 'SUPERSEDED', 'REJECTED', 'CANCELLED'] as const;
export const CargoQuoteStatusSchema = z.enum(CARGO_QUOTE_STATUSES);
/** EXPIRED: enviada y ya vencida (se calcula: no hay un proceso que la cambie). */
export const CargoQuotePhaseSchema = z.enum([...CARGO_QUOTE_STATUSES, 'EXPIRED']);
export type CargoQuotePhase = z.infer<typeof CargoQuotePhaseSchema>;

export const CargoQuoteSchema = CargoPricingSchema.extend({
  id: z.string(),
  version: z.number().int(),
  phase: CargoQuotePhaseSchema,
  total: z.string(),
  overrideReason: z.string().nullable(),
  /** Último día en que se puede aceptar (calendario de la empresa). */
  validUntil: z.string(),
  terms: z.string().nullable(),
  issuedAt: z.string(),
  accepted: z
    .object({
      via: QuoteAcceptanceViaSchema,
      docType: PartyDocTypeSchema,
      docNumberMasked: z.string(),
      givenNames: z.string(),
      lastNames: z.string().nullable(),
      at: z.string(),
    })
    .nullable(),
  closed: z.object({ reason: z.string().nullable(), at: z.string() }).nullable(),
});
export type CargoQuote = z.infer<typeof CargoQuoteSchema>;

export const CargoItemSchema = z.object({
  id: z.string(),
  seq: z.number().int(),
  kind: CargoItemKindSchema,
  description: z.string(),
  quantity: z.number().int(),
  unitWeightKg: z.string(),
  dimensions: CargoDimensionsSchema.nullable(),
  goodsCategory: z.object({ id: z.string(), name: z.string() }).nullable(),
  priceClassCode: z.string().nullable(),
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
});
export type CargoItem = z.infer<typeof CargoItemSchema>;

export const CargoOrderSummarySchema = z.object({
  id: z.string(),
  code: z.string(),
  label: z.string(),
  status: CargoOrderStatusSchema,
  origin: ShipmentBranchSchema,
  destination: ShipmentBranchSchema,
  senderName: z.string(),
  recipientName: z.string(),
  items: z.number().int(),
  vehicles: z.number().int(),
  requestedAt: z.string(),
  /** Fase 10.5d: lo que falta cobrar al entregar (null: nada), y desde cuándo espera descargado. */
  toCollect: z.string().nullable(),
  unloadedAt: z.string().nullable(),
});
export type CargoOrderSummary = z.infer<typeof CargoOrderSummarySchema>;
export const CargoOrdersResponseSchema = z.object({ orders: z.array(CargoOrderSummarySchema) });
export type CargoOrdersResponse = z.infer<typeof CargoOrdersResponseSchema>;

export const CargoOrderSchema = CargoOrderSummarySchema.extend({
  sender: ShipmentPartySchema,
  recipient: ShipmentPartySchema,
  description: z.string(),
  specialConditions: z.string().nullable(),
  declaredValue: z.string().nullable(),
  lines: z.array(CargoItemSchema),
  quotes: z.array(CargoQuoteSchema),
  /** 10.2a: la contratación (modo de pago y cuándo) y su venta con los pagos (null con pago en destino). */
  contract: z.object({ paymentMode: PaymentModeSchema, at: z.string() }).nullable(),
  sale: SaleViewSchema.nullable(),
  /** 10.2b: las asignaciones a viajes, de la más reciente a la más antigua (también las rechazadas y liberadas). */
  assignments: z.array(CargoAssignmentSchema),
  /** Fase 10.3b: a quién más deja recoger el remitente, la entrega y las fotos. */
  pickupAuthorizations: z.array(
    z.object({
      id: z.string(),
      docType: PartyDocTypeSchema,
      docNumberMasked: z.string(),
      givenNames: z.string(),
      lastNames: z.string(),
      revokedAt: z.string().nullable(),
    }),
  ),
  delivery: z
    .object({
      relationship: z.enum(['RECIPIENT', 'AUTHORIZED']),
      docType: PartyDocTypeSchema,
      docNumberMasked: z.string(),
      givenNames: z.string(),
      lastNames: z.string(),
      notes: z.string().nullable(),
      at: z.string(),
      /** Fase 10.5d: quién entregó (null si ya no se sabe) y en qué sucursal. */
      deliveredBy: z.string().nullable(),
      branchName: z.string(),
    })
    .nullable(),
  evidence: z.array(
    z.object({
      id: z.string(),
      assignmentId: z.string().nullable(),
      deliveryId: z.string().nullable(),
      at: z.string(),
    }),
  ),
  /**
   * La anulación. Con la 10.3c, la de un pedido contratado lleva lo cobrado al anularlo y lo que se devuelve (null en
   * las anteriores a contratar).
   */
  cancellation: z
    .object({
      reason: z.string(),
      at: z.string(),
      paidAmount: z.string().nullable(),
      refundAmount: z.string().nullable(),
    })
    .nullable(),
});
export type CargoOrder = z.infer<typeof CargoOrderSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Fase 10.3a · Seguimiento interno y carga del viaje
// ---------------------------------------------------------------------------------------------------------------

/** Un cambio de estado del pedido o una carga o descarga de un renglón, con su lugar. */
export const CargoTrackingEventSchema = z.object({
  seq: z.number().int(),
  itemSeq: z.number().int().nullable(),
  status: CargoOrderStatusSchema.nullable(),
  event: CargoLoadingEventSchema.nullable(),
  tripCode: z.string().nullable(),
  city: z.string().nullable(),
  at: z.string(),
});
export type CargoTrackingEvent = z.infer<typeof CargoTrackingEventSchema>;

/** Cada carga, carga deshecha y descarga, con sus notas y su parada. */
export const CargoLoadingRecordSchema = z.object({
  itemSeq: z.number().int(),
  event: CargoLoadingEventSchema,
  tripCode: z.string(),
  stopName: z.string(),
  notes: z.string().nullable(),
  at: z.string(),
});
export type CargoLoadingRecord = z.infer<typeof CargoLoadingRecordSchema>;

export const CargoTrackingSchema = z.object({
  events: z.array(CargoTrackingEventSchema),
  loadings: z.array(CargoLoadingRecordSchema),
});
export type CargoTracking = z.infer<typeof CargoTrackingSchema>;

/** Un renglón que sube o baja en una parada del viaje. */
export const TripCargoLineSchema = z.object({
  assignmentId: z.string(),
  orderId: z.string(),
  orderLabel: z.string(),
  itemSeq: z.number().int(),
  kind: CargoItemKindSchema,
  description: z.string(),
  quantity: z.number().int(),
  plate: z.string().nullable(),
  /** Fase 10.5c: cómo reconocerlo en el muelle (solo los vehículos) y cuánto pesa todo el renglón. */
  vehicle: z.object({ brand: z.string(), model: z.string(), color: z.string() }).nullable(),
  totalWeightKg: z.string(),
  zoneCode: z.string(),
  zoneName: z.string(),
  slotCodes: z.array(z.string()),
  status: CargoAssignmentStatusSchema,
  fromSeq: z.number().int(),
  toSeq: z.number().int(),
  loadedAt: z.string().nullable(),
  unloadedAt: z.string().nullable(),
  /** Las fotos ya tomadas al cargarlo, en orden. */
  photoIds: z.array(z.string()),
});
export type TripCargoLine = z.infer<typeof TripCargoLineSchema>;

/** La carga activa del viaje, parada por parada: qué se carga y qué se descarga en cada una. */
export const TripCargoSchema = z.object({
  trip: z.object({
    id: z.string(),
    code: z.string(),
    status: TripStatusSchema,
    vehicleCode: z.string().nullable(),
    plannedDepartureAt: z.string(),
  }),
  /** Las fotos que la empresa pide antes de cargar un vehículo (0: ninguna). */
  vehiclePhotos: z.number().int(),
  /** El peso de cada zona con carga, en su tramo más lleno (cuenta todo lo que la ocupa). */
  zones: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      capacityKg: z.number(),
      usedKg: z.number(),
      tightest: z.object({ from: z.string(), to: z.string() }),
    }),
  ),
  stops: z.array(
    z.object({
      seq: z.number().int(),
      name: z.string(),
      arrivedAt: z.string().nullable(),
      departedAt: z.string().nullable(),
      load: z.array(TripCargoLineSchema),
      unload: z.array(TripCargoLineSchema),
    }),
  ),
});
export type TripCargo = z.infer<typeof TripCargoSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Fase 10.3b · Entrega y seguimiento público (F10-Q13 y F10-Q15)
// ---------------------------------------------------------------------------------------------------------------

/** Fotos del estado de un vehículo al cargarlo, cuando la empresa las pide (adelante, atrás y los dos lados). */
export const CARGO_VEHICLE_LOAD_PHOTOS = 4;
/** Fotos por asignación o por entrega. */
export const CARGO_EVIDENCE_PER_TARGET = 8;

/**
 * Entregar: quien recoge (el consignatario o alguien autorizado por el remitente) con su documento y, si el pedido lleva
 * vehículos, la placa de cada uno, verificada a la vista.
 */
export const CargoDeliverRequestSchema = z
  .object({
    receiver: ReceiverSchema,
    plates: z.array(PlateSchema).max(CARGO_MAX_ITEMS).default([]),
    notes: OptionalNote(500).refine((v) => v === null || v.length >= 3, 'Escribe al menos 3 caracteres'),
  })
  .strict();
export type CargoDeliverRequest = z.infer<typeof CargoDeliverRequestSchema>;

/** El estado público: sin datos de las personas, del contenido ni las placas. */
export const PUBLIC_CARGO_STATUSES = [
  'REGISTERED',
  'CONTRACTED',
  'SCHEDULED',
  'LOADED',
  'IN_TRANSIT',
  'ARRIVED',
  'DELIVERED',
  'CANCELLED',
] as const;
export const PublicCargoStatusSchema = z.enum(PUBLIC_CARGO_STATUSES);
export type PublicCargoStatus = z.infer<typeof PublicCargoStatusSchema>;
export const publicCargoStatus = (s: CargoOrderStatus): PublicCargoStatus =>
  s === 'REQUESTED' || s === 'QUOTED' || s === 'APPROVED' ? 'REGISTERED' : s === 'UNLOADED' ? 'ARRIVED' : s;

export const PublicCargoTrackingSchema = z.object({
  label: z.string(),
  companyName: z.string(),
  status: PublicCargoStatusSchema,
  originCity: z.string(),
  destinationCity: z.string(),
  /** Qué lleva, sin descripción ni placa: el tipo y la cantidad de cada renglón. */
  units: z.array(z.object({ kind: CargoItemKindSchema, quantity: z.number().int() })),
  /** Dónde recogerla; solo cuando llegó. */
  pickup: z.object({ branchName: z.string(), address: z.string(), phones: z.array(z.string()) }).nullable(),
  events: z.array(z.object({ status: PublicCargoStatusSchema, city: z.string().nullable(), at: z.string() })),
});
export type PublicCargoTracking = z.infer<typeof PublicCargoTrackingSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Fase 10.3c · Anulación con devolución (F10-Q14)
// ---------------------------------------------------------------------------------------------------------------

/** Lo que se devuelve, en soles: de 0 a lo cobrado (sin penalidades calculadas; la política está en los términos). */
export const RefundAmountSchema = z
  .string()
  .trim()
  .regex(/^\d{1,9}(\.\d{1,2})?$/, 'Monto en soles con hasta 2 decimales (p. ej., 4500.50)')
  .transform((v) => {
    const [int = '0', dec = ''] = v.split('.');
    return `${int.replace(/^0+(?=\d)/, '')}.${dec.padEnd(2, '0')}`;
  });

/** Anular un pedido contratado antes de cargarlo: el motivo y cuánto se devuelve (lo decide quien tiene cargo.refund). */
export const RefundCargoOrderRequestSchema = z
  .object({ reason: ReasonSchema, refundAmount: RefundAmountSchema })
  .strict();
export type RefundCargoOrderRequest = z.infer<typeof RefundCargoOrderRequestSchema>;
