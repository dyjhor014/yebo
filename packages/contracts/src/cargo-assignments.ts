import { z } from 'zod';
import { CARGO_ITEM_KIND_NAME, CARGO_MAX_ITEMS, type CargoItemKind } from './cargo-kinds';
import {
  CapacityDimensionSchema,
  ZoneConstraintsSchema,
  ZoneKindSchema,
  type CapacityDimension,
  type ZoneConstraints,
  type ZoneKind,
} from './layouts';

/**
 * Fase 10.2b · Asignación de la carga a un viaje (capacity-and-inventory, ejemplo G; F10-Q10 y F10-Q11).
 * - Cada renglón de un pedido contratado va en una zona del viaje, en el tramo del origen al destino del pedido; si la
 *   zona tiene espacios (cubierta de vehículos), en uno por unidad.
 * - Compatibilidad física: las medidas y el peso de UNA unidad contra los máximos de la zona y, con espacio, contra el
 *   largo y el ancho del espacio. Sin máximo configurado, esa medida no se comprueba. El resultado se guarda.
 * - Ocupa, todo o nada y por tramo: sus espacios y, de su zona, el peso, los metros lineales (el largo), el volumen y
 *   las unidades que la zona mida.
 * - Si la zona exige aprobación, la asignación espera (PLANNED, ocupando) a que la apruebe otra persona.
 */

// ---------------------------------------------------------------------------------------------------------------
// Qué zona recibe qué
// ---------------------------------------------------------------------------------------------------------------

/**
 * La carga general va en una bodega de carga o en una cubierta de carga; la sobredimensionada, la maquinaria y los
 * vehículos, en una cubierta de carga o en una de vehículos. En la tolva compartida (10.4), la carga general y las motos.
 */
export const ZONES_FOR_KIND: Record<CargoItemKind, readonly ZoneKind[]> = {
  GENERAL: ['HOLD', 'CARGO_DECK', 'TRUCK_BED'],
  OVERSIZED: ['CARGO_DECK', 'VEHICLE_DECK'],
  HEAVY_MACHINERY: ['CARGO_DECK', 'VEHICLE_DECK'],
  MOTORCYCLE: ['VEHICLE_DECK', 'CARGO_DECK', 'TRUCK_BED'],
  CAR: ['VEHICLE_DECK', 'CARGO_DECK'],
  PICKUP: ['VEHICLE_DECK', 'CARGO_DECK'],
  TRUCK: ['VEHICLE_DECK', 'CARGO_DECK'],
  TRACTOR: ['VEHICLE_DECK', 'CARGO_DECK'],
};

/** Una bodega solo recibe carga si es de carga (no la de encomiendas). */
export const zoneTakesKind = (kind: CargoItemKind, zone: { kind: ZoneKind; service: string }): boolean =>
  ZONES_FOR_KIND[kind].includes(zone.kind) && (zone.kind !== 'HOLD' || zone.service === 'CARGO');

// ---------------------------------------------------------------------------------------------------------------
// Compatibilidad física y ocupación
// ---------------------------------------------------------------------------------------------------------------

export const FIT_MEASURES = ['LENGTH', 'WIDTH', 'HEIGHT', 'UNIT_WEIGHT'] as const;
/** Lo que ocupa un renglón en su zona: las dimensiones de la carga (no las personas). */
export const CARGO_DIMENSIONS: readonly CapacityDimension[] = ['WEIGHT_KG', 'LINEAR_M', 'VOLUME_M3', 'UNITS'];

export const CargoFitSchema = z.object({
  zone: z.object({
    code: z.string(),
    name: z.string(),
    kind: ZoneKindSchema,
    constraints: ZoneConstraintsSchema.nullable(),
  }),
  /** Los espacios asignados, con su largo y su ancho (del plano). */
  slots: z.array(z.object({ code: z.string(), lengthCm: z.number(), widthCm: z.number() })),
  /** Una unidad, como se declaró. */
  unit: z.object({
    lengthCm: z.number().nullable(),
    widthCm: z.number().nullable(),
    heightCm: z.number().nullable(),
    weightKg: z.string(),
  }),
  /** Cada comprobación hecha: medidas en cm y peso en kg. */
  checks: z.array(
    z.object({
      measure: z.enum(FIT_MEASURES),
      limit: z.enum(['ZONE', 'SLOT']),
      slotCode: z.string().nullable(),
      value: z.number(),
      max: z.number(),
    }),
  ),
  occupies: z.array(z.object({ dimension: CapacityDimensionSchema, quantity: z.string() })),
});
export type CargoFit = z.infer<typeof CargoFitSchema>;

export interface FitItem {
  seq: number;
  kind: CargoItemKind;
  quantity: number;
  /** Por unidad, con 3 decimales (p. ej., `18000.000`). */
  unitWeightKg: string;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
}
export interface FitZone {
  code: string;
  name: string;
  kind: ZoneKind;
  service: string;
  constraints: ZoneConstraints | null;
  /** Las dimensiones que la zona mide en este viaje (sus cupos). */
  dimensions: readonly CapacityDimension[];
  /** La zona reparte espacios (cubierta de vehículos). */
  hasSlots: boolean;
}
export interface FitSlot {
  code: string;
  lengthCm: number;
  widthCm: number;
}
export type FitResult = { ok: true; fit: CargoFit } | { ok: false; message: string };

const meters = (cm: number) => `${(cm / 100).toFixed(2)} m`;
const MEASURE_NAME = { LENGTH: 'largo', WIDTH: 'ancho', HEIGHT: 'alto' } as const;
const COUNTS = { LINEAR_M: 'los metros lineales', VOLUME_M3: 'el volumen' } as const;

/** El largo y el ancho de un espacio del plano: su lado mayor y su lado menor (sirve con cualquier giro). */
export function slotSize(
  element: { w: number; h: number },
  cellCm: number,
): { lengthCm: number; widthCm: number } {
  return {
    lengthCm: Math.max(element.w, element.h) * cellCm,
    widthCm: Math.min(element.w, element.h) * cellCm,
  };
}

/**
 * ¿Cabe el renglón en la zona (y en sus espacios)? Devuelve la compatibilidad y lo que ocupa, o el primer motivo por el
 * que no cabe. No consulta la disponibilidad: eso lo hace el motor de inventario, en la misma transacción.
 */
export function fitCargo(item: FitItem, zone: FitZone, slots: readonly FitSlot[]): FitResult {
  const fail = (message: string): FitResult => ({ ok: false, message });
  const line = `el renglón ${item.seq}`;
  if (!zoneTakesKind(item.kind, zone)) {
    return fail(
      `La zona «${zone.name}» no recibe ${CARGO_ITEM_KIND_NAME[item.kind].toLowerCase()} (${line})`,
    );
  }
  if (zone.hasSlots && slots.length !== item.quantity) {
    return fail(
      item.quantity === 1
        ? `Elige un espacio de «${zone.name}» para ${line}`
        : `Elige ${item.quantity} espacios de «${zone.name}» para ${line}, uno por unidad`,
    );
  }
  if (!zone.hasSlots && slots.length > 0) {
    return fail(`La zona «${zone.name}» no tiene espacios: ${line} va sin espacio`);
  }
  const counted = zone.dimensions.filter((d) => CARGO_DIMENSIONS.includes(d));
  if (!zone.hasSlots && counted.length === 0) {
    return fail(`La zona «${zone.name}» no tiene capacidad configurada`);
  }

  const size = { LENGTH: item.lengthCm, WIDTH: item.widthCm, HEIGHT: item.heightCm };
  const checks: CargoFit['checks'] = [];
  const c = zone.constraints;
  const zoneMax = {
    LENGTH: c?.maxLengthM ?? null,
    WIDTH: c?.maxWidthM ?? null,
    HEIGHT: c?.maxHeightM ?? null,
  };
  for (const measure of ['LENGTH', 'WIDTH', 'HEIGHT'] as const) {
    const maxM = zoneMax[measure];
    if (maxM === null) continue;
    const value = size[measure];
    if (value === null) {
      return fail(
        `Faltan las medidas del renglón ${item.seq}: la zona «${zone.name}» limita el ${MEASURE_NAME[measure]}`,
      );
    }
    const max = Math.round(maxM * 100);
    if (value > max) {
      return fail(
        `${capital(line)} no cabe en «${zone.name}»: mide ${meters(value)} de ${MEASURE_NAME[measure]} y el máximo es ${meters(max)}`,
      );
    }
    checks.push({ measure, limit: 'ZONE', slotCode: null, value, max });
  }
  if (c?.maxUnitKg != null) {
    const value = Number(item.unitWeightKg);
    if (value > c.maxUnitKg) {
      return fail(
        `${capital(line)} no cabe en «${zone.name}»: pesa ${trimKg(item.unitWeightKg)} kg por unidad y el máximo es ${c.maxUnitKg} kg`,
      );
    }
    checks.push({ measure: 'UNIT_WEIGHT', limit: 'ZONE', slotCode: null, value, max: c.maxUnitKg });
  }
  for (const slot of slots) {
    for (const measure of ['LENGTH', 'WIDTH'] as const) {
      const value = size[measure];
      if (value === null) {
        return fail(`Faltan las medidas del renglón ${item.seq}: se comparan con el espacio ${slot.code}`);
      }
      const max = measure === 'LENGTH' ? slot.lengthCm : slot.widthCm;
      if (value > max) {
        return fail(
          `${capital(line)} no cabe en el espacio ${slot.code}: mide ${meters(value)} de ${MEASURE_NAME[measure]} y el espacio, ${meters(max)}`,
        );
      }
      checks.push({ measure, limit: 'SLOT', slotCode: slot.code, value, max });
    }
  }

  const occupies: CargoFit['occupies'] = [];
  for (const dimension of counted) {
    if (dimension === 'WEIGHT_KG') {
      const grams = BigInt(item.unitWeightKg.replace('.', '')) * BigInt(item.quantity);
      occupies.push({ dimension, quantity: decimal(grams, 3) });
    } else if (dimension === 'UNITS') {
      occupies.push({ dimension, quantity: String(item.quantity) });
    } else if (dimension === 'LINEAR_M' || dimension === 'VOLUME_M3') {
      const { lengthCm, widthCm, heightCm } = item;
      if (lengthCm === null || (dimension === 'VOLUME_M3' && (widthCm === null || heightCm === null))) {
        return fail(
          `Faltan las medidas del renglón ${item.seq}: la zona «${zone.name}» cuenta ${COUNTS[dimension]}`,
        );
      }
      if (dimension === 'LINEAR_M') {
        occupies.push({ dimension, quantity: decimal(BigInt(lengthCm * item.quantity), 2) });
      } else {
        // Sube al litro (milésimo de m³): nunca ocupa menos de lo real.
        const cm3 = lengthCm * (widthCm as number) * (heightCm as number) * item.quantity;
        occupies.push({ dimension, quantity: decimal(BigInt(Math.ceil(cm3 / 1000)), 3) });
      }
    }
  }
  return {
    ok: true,
    fit: {
      zone: { code: zone.code, name: zone.name, kind: zone.kind, constraints: zone.constraints },
      slots: slots.map((s) => ({ code: s.code, lengthCm: s.lengthCm, widthCm: s.widthCm })),
      unit: {
        lengthCm: item.lengthCm,
        widthCm: item.widthCm,
        heightCm: item.heightCm,
        weightKg: item.unitWeightKg,
      },
      checks,
      occupies,
    },
  };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const trimKg = (kg: string) => kg.replace(/\.?0+$/, '');
/** Entero escalado a texto con `places` decimales (p. ej., 1234, 2 → `12.34`). */
function decimal(scaled: bigint, places: number): string {
  const s = scaled.toString().padStart(places + 1, '0');
  return `${s.slice(0, -places)}.${s.slice(-places)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Peticiones
// ---------------------------------------------------------------------------------------------------------------

const PlanCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{0,11}$/, 'Código del plano: hasta 12 letras, números o guiones');

export const CargoAssignmentItemSchema = z
  .object({
    /** El número del renglón en el pedido. */
    itemSeq: z.number().int().min(1).max(CARGO_MAX_ITEMS),
    zoneCode: PlanCode,
    /** Con espacios (cubierta de vehículos): uno por unidad. Sin ellos, vacío. */
    slotCodes: z.array(PlanCode).max(CARGO_MAX_ITEMS),
  })
  .strict();
export type CargoAssignmentItem = z.infer<typeof CargoAssignmentItemSchema>;

export const CargoAssignmentItemsSchema = z
  .array(CargoAssignmentItemSchema)
  .min(1, 'Elige al menos un renglón')
  .max(CARGO_MAX_ITEMS)
  .superRefine((items, ctx) => {
    const seqs = new Set<number>();
    const slots = new Set<string>();
    items.forEach((it, i) => {
      if (seqs.has(it.itemSeq)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'itemSeq'],
          message: `El renglón ${it.itemSeq} va una sola vez`,
        });
      }
      seqs.add(it.itemSeq);
      for (const code of it.slotCodes) {
        if (slots.has(code)) {
          ctx.addIssue({
            code: 'custom',
            path: [i, 'slotCodes'],
            message: `El espacio ${code} va una sola vez`,
          });
        }
        slots.add(code);
      }
    });
  });

/** Asignar renglones de un pedido contratado a un viaje: todos o ninguno. */
export const AssignCargoRequestSchema = z
  .object({ tripId: z.uuid(), items: CargoAssignmentItemsSchema })
  .strict();
export type AssignCargoRequest = z.infer<typeof AssignCargoRequestSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------------------------------------------

export const CARGO_ASSIGNMENT_STATUSES = ['PLANNED', 'CONFIRMED', 'REJECTED', 'RELEASED'] as const;
export const CargoAssignmentStatusSchema = z.enum(CARGO_ASSIGNMENT_STATUSES);
export type CargoAssignmentStatus = z.infer<typeof CargoAssignmentStatusSchema>;

export const CargoAssignmentSchema = z.object({
  id: z.string(),
  itemSeq: z.number().int(),
  trip: z.object({ id: z.string(), code: z.string(), plannedDepartureAt: z.string() }),
  fromSeq: z.number().int(),
  toSeq: z.number().int(),
  zoneCode: z.string(),
  slotCodes: z.array(z.string()),
  status: CargoAssignmentStatusSchema,
  needsApproval: z.boolean(),
  fit: CargoFitSchema,
  requestedAt: z.string(),
  /** La aprobación o el rechazo (con su motivo). */
  decision: z.object({ approved: z.boolean(), reason: z.string().nullable(), at: z.string() }).nullable(),
  release: z.object({ reason: z.string(), at: z.string() }).nullable(),
  /** Fase 10.3a: cuándo se cargó en su parada de origen y se descargó en la de destino. */
  loadedAt: z.string().nullable(),
  unloadedAt: z.string().nullable(),
});
export type CargoAssignment = z.infer<typeof CargoAssignmentSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Fase 10.3a · Carga y descarga
// ---------------------------------------------------------------------------------------------------------------

export const CARGO_LOADING_EVENTS = ['LOADED', 'UNLOADED', 'LOAD_REVERTED'] as const;
export const CargoLoadingEventSchema = z.enum(CARGO_LOADING_EVENTS);
export type CargoLoadingEvent = z.infer<typeof CargoLoadingEventSchema>;

/** Al cargar o descargar: el estado en que llega (opcional, por ejemplo «rayón en la puerta izquierda»). */
export const CargoLoadingRequestSchema = z
  .object({
    notes: z
      .string()
      .trim()
      .min(3, 'Escribe al menos 3 caracteres')
      .max(500, 'Escribe como mucho 500 caracteres')
      .nullable()
      .default(null),
  })
  .strict();
export type CargoLoadingRequest = z.infer<typeof CargoLoadingRequestSchema>;
