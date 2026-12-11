import { z } from 'zod';

/**
 * Fase 9.1 · Tarifario de encomiendas (data-dictionary §9; F9-Q1 a F9-Q3).
 * - La empresa elige en cada tarifario CÓMO se cobra (`chargeBasis`); YEBO no impone un criterio ni un factor volumétrico.
 * - Un tarifario tiene versiones: un borrador que se edita y publicadas que no cambian (ADR-010). Vale la publicada con
 *   el inicio más reciente que ya llegó; con el mismo inicio, la de número mayor (así se corrige el mismo día).
 * - Una regla vale para un par origen → destino o para todos, y para una categoría de mercancía o para todas, en un
 *   rango. Gana la más específica: par y categoría, par, categoría, general. Si el par no tiene una regla para ese
 *   rango, se busca en la siguiente.
 * - Los bultos se agrupan por categoría: cada grupo es una línea, con su regla. El mínimo de la regla vale para la línea.
 * - El cálculo usa enteros (gramos, cm³ y céntimos): el resultado no depende de la coma flotante.
 * - Fase 10.1: un tarifario es de encomiendas (PARCEL) o de carga (CARGO, F10-Q3). La carga se cobra además por metro
 *   lineal (LINEAR: el largo de cada unidad, lo que ocupa en una cubierta). Un renglón de carga lleva su cantidad.
 */
export const CHARGE_BASES = [
  'WEIGHT',
  'VOLUME',
  'GREATER_OF',
  'SUM',
  'PER_PACKAGE',
  'FIXED',
  'LINEAR',
] as const;
export const ChargeBasisSchema = z.enum(CHARGE_BASES);
export type ChargeBasis = z.infer<typeof ChargeBasisSchema>;

/** Para qué es un tarifario: encomiendas (Fase 9) o carga (Fase 10). */
export const RATE_SERVICES = ['PARCEL', 'CARGO'] as const;
export const RateServiceSchema = z.enum(RATE_SERVICES);
export type RateService = z.infer<typeof RateServiceSchema>;
/** Formas de cobro que solo tienen sentido en la carga. */
export const CARGO_ONLY_BASES: readonly ChargeBasis[] = ['LINEAR'];

export const RATE_CURRENCY = 'PEN';
export const RATE_MAX_RULES = 1000;
export const PARCEL_MAX_PACKAGES = 100;
/** Criterios que necesitan las medidas de cada bulto. */
export const BASES_WITH_VOLUME: readonly ChargeBasis[] = ['VOLUME', 'GREATER_OF', 'SUM'];
/** Criterios que necesitan las medidas (el volumen o el largo). */
export const BASES_WITH_DIMENSIONS: readonly ChargeBasis[] = [...BASES_WITH_VOLUME, 'LINEAR'];
/** Los precios que lleva cada regla según el criterio de su versión (y ningún otro). */
export const RULE_PRICES = {
  WEIGHT: ['pricePerKg'],
  VOLUME: ['pricePerM3'],
  GREATER_OF: ['pricePerKg'],
  SUM: ['pricePerKg', 'pricePerM3'],
  PER_PACKAGE: ['pricePerPackage'],
  FIXED: ['fixedPrice'],
  LINEAR: ['pricePerLinearM'],
} as const satisfies Record<ChargeBasis, readonly RulePrice[]>;
type RulePrice = 'pricePerKg' | 'pricePerM3' | 'pricePerPackage' | 'fixedPrice' | 'pricePerLinearM';
const ALL_PRICES: readonly RulePrice[] = [
  'pricePerKg',
  'pricePerM3',
  'pricePerPackage',
  'fixedPrice',
  'pricePerLinearM',
];

/** Decimal no negativo en texto, normalizado (`1.5` → `1.500`). */
const decimal = (integers: number, places: number, label: string) =>
  z
    .string()
    .trim()
    .regex(new RegExp(`^\\d{1,${integers}}(\\.\\d{1,${places}})?$`), label)
    .transform((v) => normalize(v, places));
function normalize(v: string, places: number): string {
  const [int = '0', dec = ''] = v.split('.');
  return `${int.replace(/^0+(?=\d)/, '')}.${dec.padEnd(places, '0')}`;
}
const positive = (v: string) => /[1-9]/.test(v);

/** Monto en soles, mayor que 0, hasta S/ 99 999,99. */
export const RateAmountSchema = decimal(5, 2, 'Monto en soles con hasta 2 decimales (p. ej., 2.50)').refine(
  positive,
  'El monto es mayor que 0',
);
/** Cantidad con 3 decimales (kg) o 6 (m³, hasta el cm³). */
const KgSchema = decimal(6, 3, 'Peso en kg con hasta 3 decimales (p. ej., 12.5)');
const QuantitySchema = decimal(6, 6, 'Cantidad con hasta 6 decimales');

/** Pasos de redondeo admitidos. La cantidad sube al paso; el total va al múltiplo más cercano (la mitad, hacia arriba). */
export const WEIGHT_STEPS = ['0.001', '0.100', '0.500', '1.000'] as const;
export const VOLUME_STEPS = ['0.000001', '0.001000', '0.010000', '0.100000'] as const;
export const AMOUNT_STEPS = ['0.01', '0.10', '0.50', '1.00'] as const;
/** Metros lineales: al centímetro, a 10 cm, a medio metro o al metro. */
export const LINEAR_STEPS = ['0.01', '0.10', '0.50', '1.00'] as const;

export const GoodsCategoryCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9_]{1,23}$/, 'Código en mayúsculas (p. ej., SOBRE, ELECTRONICO)');
const NameSchema = z.string().trim().min(2, 'Escribe el nombre').max(80);

export const CreateGoodsCategoryRequestSchema = z
  .object({ code: GoodsCategoryCodeSchema, name: NameSchema, accepted: z.boolean() })
  .strict();
export type CreateGoodsCategoryRequest = z.infer<typeof CreateGoodsCategoryRequestSchema>;
export const UpdateGoodsCategoryRequestSchema = z
  .object({ name: NameSchema, accepted: z.boolean() })
  .strict();
export type UpdateGoodsCategoryRequest = z.infer<typeof UpdateGoodsCategoryRequestSchema>;
export const GoodsCategorySchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  /** F9-Q15: una categoría no aceptada se puede elegir para avisar, pero no se cotiza ni se recibe. */
  accepted: z.boolean(),
  archived: z.boolean(),
});
export type GoodsCategory = z.infer<typeof GoodsCategorySchema>;
export const GoodsCategoriesResponseSchema = z.object({ categories: z.array(GoodsCategorySchema) });
export type GoodsCategoriesResponse = z.infer<typeof GoodsCategoriesResponseSchema>;

export const RateTableRequestSchema = z.object({ name: NameSchema }).strict();
export type RateTableRequest = z.infer<typeof RateTableRequestSchema>;
/** Al crearlo se elige para qué es (no cambia después); sin indicarlo, de encomiendas. */
export const CreateRateTableRequestSchema = z
  .object({ name: NameSchema, service: RateServiceSchema.default('PARCEL') })
  .strict();
export type CreateRateTableRequest = z.infer<typeof CreateRateTableRequestSchema>;

export const RateRuleInputSchema = z
  .object({
    originLocationId: z.uuid().nullable(),
    destinationLocationId: z.uuid().nullable(),
    goodsCategoryId: z.uuid().nullable(),
    /** Rango [desde, hasta) sobre lo que se cobra: m³ con VOLUME, metros con LINEAR; kg con los demás (el volumétrico
     *  con GREATER_OF). */
    rangeFrom: QuantitySchema,
    rangeTo: QuantitySchema.nullable(),
    pricePerKg: RateAmountSchema.nullable(),
    pricePerM3: RateAmountSchema.nullable(),
    pricePerPackage: RateAmountSchema.nullable(),
    fixedPrice: RateAmountSchema.nullable(),
    /** Precio por metro lineal (LINEAR, solo carga). Sin indicarlo, ninguno. */
    pricePerLinearM: RateAmountSchema.nullable().default(null),
    /** Cargo mínimo de la línea. */
    minCharge: RateAmountSchema.nullable(),
  })
  .strict();
export type RateRuleInput = z.infer<typeof RateRuleInputSchema>;

const units = (v: string, places: number) => BigInt(normalize(v, places).replace('.', ''));
const keyOf = (r: {
  originLocationId: string | null;
  destinationLocationId: string | null;
  goodsCategoryId: string | null;
}) => `${r.originLocationId ?? '*'}|${r.destinationLocationId ?? '*'}|${r.goodsCategoryId ?? '*'}`;

export const RateDraftSchema = z
  .object({
    chargeBasis: ChargeBasisSchema,
    /** cm³ que equivalen a 1 kg. Solo con GREATER_OF, y siempre (F9-Q2: lo escribe la empresa). */
    volumetricFactor: z.number().int().min(100).max(100_000).nullable(),
    weightStep: z.enum(WEIGHT_STEPS),
    volumeStep: z.enum(VOLUME_STEPS),
    amountStep: z.enum(AMOUNT_STEPS),
    /** Paso de los metros lineales (solo cuenta con LINEAR). */
    linearStep: z.enum(LINEAR_STEPS).default('0.01'),
    /** Cargo mínimo del envío entero. */
    minCharge: RateAmountSchema.nullable(),
    rules: z.array(RateRuleInputSchema).min(1, 'Agrega al menos una regla').max(RATE_MAX_RULES),
  })
  .strict()
  .superRefine((d, ctx) => {
    const issue = (message: string, path: (string | number)[]) =>
      ctx.addIssue({ code: 'custom', message, path });
    if ((d.chargeBasis === 'GREATER_OF') !== (d.volumetricFactor !== null)) {
      issue(
        d.volumetricFactor === null
          ? 'Escribe el factor volumétrico (cm³ por kg)'
          : 'El factor volumétrico solo se usa al cobrar el mayor entre peso y volumen',
        ['volumetricFactor'],
      );
    }
    const used: readonly RulePrice[] = RULE_PRICES[d.chargeBasis];
    d.rules.forEach((r, i) => {
      if ((r.originLocationId === null) !== (r.destinationLocationId === null)) {
        issue('Indica el origen y el destino, o ninguno (todos los pares)', ['rules', i, 'originLocationId']);
      }
      if (r.originLocationId !== null && r.originLocationId === r.destinationLocationId) {
        issue('El origen y el destino son distintos', ['rules', i, 'destinationLocationId']);
      }
      if (r.rangeTo !== null && units(r.rangeTo, 6) <= units(r.rangeFrom, 6)) {
        issue('El fin del rango es mayor que su inicio', ['rules', i, 'rangeTo']);
      }
      for (const p of ALL_PRICES) {
        if (used.includes(p) && r[p] === null) issue('Falta el precio', ['rules', i, p]);
        if (!used.includes(p) && r[p] !== null)
          issue('Ese precio no se usa con la forma de cobro elegida', ['rules', i, p]);
      }
    });
    // Un rango, una regla: los de la misma clave no se cruzan.
    const byKey = new Map<string, { i: number; from: bigint; to: bigint | null }[]>();
    d.rules.forEach((r, i) => {
      const list = byKey.get(keyOf(r)) ?? [];
      list.push({ i, from: units(r.rangeFrom, 6), to: r.rangeTo === null ? null : units(r.rangeTo, 6) });
      byKey.set(keyOf(r), list);
    });
    for (const list of byKey.values()) {
      list.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
      list.slice(1).forEach((r, k) => {
        const prev = list[k];
        if (prev && (prev.to === null || prev.to > r.from)) {
          issue('El rango se cruza con el de otra regla igual', ['rules', r.i, 'rangeFrom']);
        }
      });
    }
  });
export type RateDraft = z.infer<typeof RateDraftSchema>;

/** Guarda el borrador. `revision`: la que se leyó (null si no había borrador); si otro lo cambió, 409. */
export const SaveRateDraftRequestSchema = z
  .object({ revision: z.number().int().min(1).nullable(), draft: RateDraftSchema })
  .strict();
export type SaveRateDraftRequest = z.infer<typeof SaveRateDraftRequestSchema>;
export const PublishRateDraftRequestSchema = z
  .object({ revision: z.number().int().min(1), validFrom: z.iso.date() })
  .strict();
export type PublishRateDraftRequest = z.infer<typeof PublishRateDraftRequestSchema>;

export const ParcelPackageInputSchema = z
  .object({
    weightKg: KgSchema.refine(positive, 'El peso es mayor que 0'),
    /** Medidas en cm enteros; las exige el criterio que cobra volumen. */
    dimensions: z
      .object({
        lengthCm: z.number().int().min(1).max(1000),
        widthCm: z.number().int().min(1).max(1000),
        heightCm: z.number().int().min(1).max(1000),
      })
      .strict()
      .nullable(),
    goodsCategoryId: z.uuid().nullable(),
  })
  .strict();
export type ParcelPackageInput = z.infer<typeof ParcelPackageInputSchema>;

export const RateQuoteRequestSchema = z
  .object({
    originLocationId: z.uuid(),
    destinationLocationId: z.uuid(),
    /** Fecha de la recepción en el calendario de la empresa (hoy si falta). */
    date: z.iso.date().nullable().default(null),
    /** Calcula con el borrador, para probarlo antes de publicar. */
    draft: z.boolean().default(false),
    packages: z.array(ParcelPackageInputSchema).min(1).max(PARCEL_MAX_PACKAGES),
  })
  .strict()
  .refine((q) => q.originLocationId !== q.destinationLocationId, {
    message: 'El origen y el destino son distintos',
    path: ['destinationLocationId'],
  });
export type RateQuoteRequest = z.infer<typeof RateQuoteRequestSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------------------------------------------

export const RateRuleSchema = RateRuleInputSchema.extend({ id: z.string() });
export type RateRule = RateRuleInput & { id: string };
/** CURRENT: la que vale hoy. SCHEDULED: aún no empieza. PAST: la reemplazó otra. */
export const RateVersionPhaseSchema = z.enum(['DRAFT', 'SCHEDULED', 'CURRENT', 'PAST', 'CANCELLED']);
export type RateVersionPhase = z.infer<typeof RateVersionPhaseSchema>;
export const RateVersionSummarySchema = z.object({
  id: z.string(),
  version: z.number().int(),
  revision: z.number().int(),
  phase: RateVersionPhaseSchema,
  chargeBasis: ChargeBasisSchema,
  validFrom: z.string().nullable(),
  publishedAt: z.string().nullable(),
  rules: z.number().int(),
});
export type RateVersionSummary = z.infer<typeof RateVersionSummarySchema>;
export const RateTableSchema = z.object({
  id: z.string(),
  name: z.string(),
  service: RateServiceSchema,
  archived: z.boolean(),
  versions: z.array(RateVersionSummarySchema),
});
export type RateTable = z.infer<typeof RateTableSchema>;
export const RateTablesResponseSchema = z.object({ tables: z.array(RateTableSchema) });
export type RateTablesResponse = z.infer<typeof RateTablesResponseSchema>;
export const RateVersionSchema = RateVersionSummarySchema.omit({ rules: true }).extend({
  volumetricFactor: z.number().int().nullable(),
  weightStep: z.enum(WEIGHT_STEPS),
  volumeStep: z.enum(VOLUME_STEPS),
  amountStep: z.enum(AMOUNT_STEPS),
  linearStep: z.enum(LINEAR_STEPS),
  minCharge: z.string().nullable(),
  rules: z.array(RateRuleSchema),
});
export type RateVersion = z.infer<typeof RateVersionSchema>;

/** Ubicaciones activas para elegir el par de una regla (9.6a): quien configura tarifas no gestiona ubicaciones. */
export const PlaceSchema = z.object({ id: z.string(), name: z.string() });
export type Place = z.infer<typeof PlaceSchema>;
export const RatePlacesResponseSchema = z.object({ locations: z.array(PlaceSchema) });
export type RatePlacesResponse = z.infer<typeof RatePlacesResponseSchema>;

export const QuoteLineSchema = z.object({
  goodsCategoryId: z.string().nullable(),
  ruleId: z.string(),
  packages: z.number().int(),
  /** Suma de los pesos reales. */
  weightKg: z.string(),
  volumeM3: z.string().nullable(),
  /** Lo que se cobra, ya redondeado: kg (volumétrico con GREATER_OF) y m³, según el criterio. */
  billedKg: z.string().nullable(),
  billedM3: z.string().nullable(),
  /** Metros lineales cobrados: solo con LINEAR (10.1). */
  billedLinearM: z.string().optional(),
  /** Antes del mínimo de la regla. */
  computed: z.string(),
  minApplied: z.boolean(),
  amount: z.string(),
  /** Los precios de su regla (9.6b: se muestran e imprimen). Faltan en lo congelado antes. */
  prices: z
    .object({
      pricePerKg: z.string().nullable(),
      pricePerM3: z.string().nullable(),
      pricePerPackage: z.string().nullable(),
      fixedPrice: z.string().nullable(),
      /** Solo con LINEAR (10.1). */
      pricePerLinearM: z.string().nullable().optional(),
    })
    .optional(),
});
export type QuoteLine = z.infer<typeof QuoteLineSchema>;
export const RateQuoteSchema = z.object({
  rateTableId: z.string(),
  versionId: z.string(),
  version: z.number().int(),
  chargeBasis: ChargeBasisSchema,
  currency: z.string(),
  /** cm³ por kg, si se cobra el mayor entre peso y volumen. */
  volumetricFactor: z.number().int().nullable(),
  amountStep: z.enum(AMOUNT_STEPS),
  lines: z.array(QuoteLineSchema),
  subtotal: z.string(),
  minApplied: z.boolean(),
  total: z.string(),
});
export type RateQuote = z.infer<typeof RateQuoteSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Cálculo
// ---------------------------------------------------------------------------------------------------------------

/** La cotización no se puede calcular: `index`, el bulto (si es de uno). */
export class RateQuoteError extends Error {
  constructor(
    readonly reason: 'DIMENSIONS_REQUIRED' | 'NO_RULE',
    readonly index: number | null,
    readonly goodsCategoryId: string | null = null,
  ) {
    super(reason);
  }
}

const format = (v: bigint, places: number) => {
  const s = v.toString().padStart(places + 1, '0');
  return `${s.slice(0, -places)}.${s.slice(-places)}`;
};
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const ceilTo = (v: bigint, step: bigint) => ceilDiv(v, step) * step;
const roundDiv = (a: bigint, b: bigint) => (2n * a + b) / (2n * b);

/** La regla más específica que cubre esa cantidad (en 6 decimales). */
export function matchRateRule<R extends RateRuleInput>(
  rules: readonly R[],
  q: { originLocationId: string; destinationLocationId: string; goodsCategoryId: string | null },
  measure: bigint,
): R | null {
  const pair = [q.originLocationId, q.destinationLocationId] as const;
  const keys = [
    [...pair, q.goodsCategoryId],
    [...pair, null],
    [null, null, q.goodsCategoryId],
    [null, null, null],
  ] as const;
  for (const [o, d, c] of keys) {
    const hit = rules.find(
      (r) =>
        r.originLocationId === o &&
        r.destinationLocationId === d &&
        r.goodsCategoryId === c &&
        measure >= units(r.rangeFrom, 6) &&
        (r.rangeTo === null || measure < units(r.rangeTo, 6)),
    );
    if (hit) return hit;
  }
  return null;
}

/** Un bulto, o un renglón de carga con `quantity` unidades iguales (peso y medidas por unidad). */
export type RatePackage = ParcelPackageInput & { quantity?: number };

/** Cotiza unos bultos con una versión del tarifario. Lanza `RateQuoteError` si falta un dato o una regla. */
export function computeRateQuote(
  v: Omit<RateDraft, 'rules' | 'linearStep'> & {
    linearStep?: RateDraft['linearStep'];
    rules: readonly RateRule[];
  },
  q: {
    originLocationId: string;
    destinationLocationId: string;
    packages: readonly RatePackage[];
  },
): Pick<RateQuote, 'lines' | 'subtotal' | 'minApplied' | 'total'> {
  const basis = v.chargeBasis;
  const withVolume = BASES_WITH_VOLUME.includes(basis);
  const groups = new Map<
    string | null,
    { n: number; grams: bigint; billed: bigint; cm3: bigint | null; cm: bigint }
  >();
  q.packages.forEach((p, i) => {
    const qty = BigInt(p.quantity ?? 1);
    const grams = units(p.weightKg, 3);
    const cm3 = p.dimensions
      ? BigInt(p.dimensions.lengthCm) * BigInt(p.dimensions.widthCm) * BigInt(p.dimensions.heightCm)
      : null;
    if (BASES_WITH_DIMENSIONS.includes(basis) && cm3 === null) {
      throw new RateQuoteError('DIMENSIONS_REQUIRED', i);
    }
    // El mayor de los dos, unidad por unidad: el peso volumétrico sube al gramo.
    const volumetric =
      basis === 'GREATER_OF' ? ceilDiv((cm3 ?? 0n) * 1000n, BigInt(v.volumetricFactor ?? 1)) : 0n;
    const g = groups.get(p.goodsCategoryId) ?? { n: 0, grams: 0n, billed: 0n, cm3: 0n, cm: 0n };
    groups.set(p.goodsCategoryId, {
      n: g.n + Number(qty),
      grams: g.grams + grams * qty,
      billed: g.billed + (volumetric > grams ? volumetric : grams) * qty,
      cm3: g.cm3 === null || cm3 === null ? null : g.cm3 + cm3 * qty,
      cm: g.cm + BigInt(p.dimensions?.lengthCm ?? 0) * qty,
    });
  });

  const lines: QuoteLine[] = [];
  let subtotal = 0n;
  for (const [goodsCategoryId, g] of groups) {
    const billedGrams = ceilTo(g.billed, units(v.weightStep, 3));
    const billedCm3 = withVolume ? ceilTo(g.cm3 ?? 0n, units(v.volumeStep, 6)) : 0n;
    // Metros lineales en cm: el paso en metros con 2 decimales es el paso en cm.
    const billedCm = basis === 'LINEAR' ? ceilTo(g.cm, units(v.linearStep ?? '0.01', 2)) : 0n;
    const measure =
      basis === 'VOLUME' ? billedCm3 : basis === 'LINEAR' ? billedCm * 10_000n : billedGrams * 1000n;
    const rule = matchRateRule(v.rules, { ...q, goodsCategoryId }, measure);
    if (!rule) throw new RateQuoteError('NO_RULE', null, goodsCategoryId);
    const cents = (p: RulePrice) => units(rule[p] ?? '0', 2);
    const kg = roundDiv(cents('pricePerKg') * billedGrams, 1000n);
    const m3 = roundDiv(cents('pricePerM3') * billedCm3, 1_000_000n);
    const computed = {
      WEIGHT: () => kg,
      GREATER_OF: () => kg,
      VOLUME: () => m3,
      SUM: () => kg + m3,
      PER_PACKAGE: () => cents('pricePerPackage') * BigInt(g.n),
      FIXED: () => cents('fixedPrice'),
      LINEAR: () => roundDiv(cents('pricePerLinearM') * billedCm, 100n),
    }[basis]();
    const min = rule.minCharge === null ? 0n : units(rule.minCharge, 2);
    const amount = computed < min ? min : computed;
    subtotal += amount;
    lines.push({
      goodsCategoryId,
      ruleId: rule.id,
      packages: g.n,
      weightKg: format(g.grams, 3),
      volumeM3: g.cm3 === null ? null : format(g.cm3, 6),
      billedKg:
        basis === 'WEIGHT' || basis === 'GREATER_OF' || basis === 'SUM' ? format(billedGrams, 3) : null,
      billedM3: basis === 'VOLUME' || basis === 'SUM' ? format(billedCm3, 6) : null,
      // Solo al cobrar el metro lineal: lo congelado de las encomiendas queda como antes de la 10.1.
      ...(basis === 'LINEAR' ? { billedLinearM: format(billedCm, 2) } : {}),
      computed: format(computed, 2),
      minApplied: computed < min,
      amount: format(amount, 2),
      prices: {
        pricePerKg: rule.pricePerKg,
        pricePerM3: rule.pricePerM3,
        pricePerPackage: rule.pricePerPackage,
        fixedPrice: rule.fixedPrice,
        ...(basis === 'LINEAR' ? { pricePerLinearM: rule.pricePerLinearM } : {}),
      },
    });
  }
  const min = v.minCharge === null ? 0n : units(v.minCharge, 2);
  const step = units(v.amountStep, 2);
  const base = subtotal < min ? min : subtotal;
  // Nunca gratis por redondeo: al menos un paso.
  const rounded = roundDiv(base, step) * step;
  return {
    lines,
    subtotal: format(subtotal, 2),
    minApplied: subtotal < min,
    total: format(rounded === 0n ? step : rounded, 2),
  };
}
