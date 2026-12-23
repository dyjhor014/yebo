import {
  CARGO_ONLY_BASES,
  CHARGE_BASES,
  RULE_PRICES,
  RateDraftSchema,
  type ChargeBasis,
  type RateDraft,
  type RateService,
  type RateRuleInput,
  type RateVersion,
} from '@yebo/contracts';

/** Fase 9.6a · El borrador del tarifario mientras se escribe: textos como se ven, y su paso al contrato. */
export type RulePrice = (typeof RULE_PRICES)[ChargeBasis][number];
export type RuleForm = {
  /** Solo para la lista en pantalla. */
  key: string;
  /** Vacíos los dos: todos los pares. */
  origin: string;
  destination: string;
  /** Vacía: todas. */
  category: string;
  from: string;
  /** Vacío: sin fin. */
  to: string;
  prices: Record<RulePrice, string>;
  min: string;
};
export type RateForm = {
  basis: ChargeBasis;
  factor: string;
  weightStep: RateDraft['weightStep'];
  volumeStep: RateDraft['volumeStep'];
  amountStep: RateDraft['amountStep'];
  /** Paso de los metros lineales: solo cuenta con LINEAR (10.5e). */
  linearStep: RateDraft['linearStep'];
  min: string;
  rules: RuleForm[];
};

export const BASIS_NAME: Record<ChargeBasis, string> = {
  WEIGHT: 'Por peso',
  VOLUME: 'Por volumen',
  GREATER_OF: 'Mayor entre peso y volumen',
  SUM: 'Peso más volumen',
  PER_PACKAGE: 'Por bulto',
  FIXED: 'Monto fijo',
  LINEAR: 'Por metro lineal',
};
export const PRICE_NAME: Record<RulePrice, string> = {
  pricePerKg: 'S/ por kg',
  pricePerM3: 'S/ por m³',
  pricePerPackage: 'S/ por bulto',
  fixedPrice: 'S/ en total',
  pricePerLinearM: 'S/ por metro lineal',
};
/** En qué se miden los rangos. */
export const rangeUnit = (basis: ChargeBasis) =>
  basis === 'VOLUME' ? 'm³' : basis === 'LINEAR' ? 'm' : 'kg';
/** Para qué es un tarifario, como se muestra. */
export const SERVICE_NAME: Record<RateService, string> = { PARCEL: 'Encomiendas', CARGO: 'Carga' };
/** Las formas de cobro de cada servicio: el metro lineal es solo de la carga (Fase 10.1). */
export const basesOf = (service: RateService): readonly ChargeBasis[] =>
  service === 'CARGO' ? CHARGE_BASES : CHARGE_BASES.filter((b) => !CARGO_ONLY_BASES.includes(b));
export const pricesOf = (basis: ChargeBasis): readonly RulePrice[] => RULE_PRICES[basis];

const NO_PRICES: Record<RulePrice, string> = {
  pricePerKg: '',
  pricePerM3: '',
  pricePerPackage: '',
  fixedPrice: '',
  pricePerLinearM: '',
};
let nextKey = 0;
export const newRule = (): RuleForm => ({
  key: `r${++nextKey}`,
  origin: '',
  destination: '',
  category: '',
  from: '0',
  to: '',
  prices: { ...NO_PRICES },
  min: '',
});
export const newForm = (): RateForm => ({
  basis: 'WEIGHT',
  factor: '',
  weightStep: '0.001',
  volumeStep: '0.000001',
  amountStep: '0.10',
  linearStep: '0.01',
  min: '',
  rules: [],
});

/** «1 250,5» y «0.500000» → «1250.5» y «0.5». Vacío queda vacío. */
export const plain = (text: string) => text.replace(/\s/g, '').replace(',', '.');
export const trimZeros = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);

/** Lo guardado (un borrador o una versión que se copia), como se escribe. */
export function formOf(v: RateVersion): RateForm {
  return {
    basis: v.chargeBasis,
    factor: v.volumetricFactor === null ? '' : String(v.volumetricFactor),
    weightStep: v.weightStep,
    volumeStep: v.volumeStep,
    amountStep: v.amountStep,
    linearStep: v.linearStep,
    min: v.minCharge ?? '',
    rules: v.rules.map((r) => ({
      ...newRule(),
      origin: r.originLocationId ?? '',
      destination: r.destinationLocationId ?? '',
      category: r.goodsCategoryId ?? '',
      from: trimZeros(r.rangeFrom),
      to: r.rangeTo === null ? '' : trimZeros(r.rangeTo),
      prices: {
        pricePerKg: r.pricePerKg ?? '',
        pricePerM3: r.pricePerM3 ?? '',
        pricePerPackage: r.pricePerPackage ?? '',
        fixedPrice: r.fixedPrice ?? '',
        pricePerLinearM: r.pricePerLinearM ?? '',
      },
      min: r.minCharge ?? '',
    })),
  };
}

const orNull = (text: string) => plain(text) || null;

function ruleInput(
  r: RuleForm,
  basis: ChargeBasis,
): Omit<RateRuleInput, 'rangeFrom'> & { rangeFrom: string } {
  // Solo los precios de la forma de cobro elegida: al cambiarla, los demás no se envían.
  const price = (p: RulePrice) => (pricesOf(basis).includes(p) ? orNull(r.prices[p]) : null);
  return {
    originLocationId: r.origin || null,
    destinationLocationId: r.destination || null,
    goodsCategoryId: r.category || null,
    rangeFrom: plain(r.from) || '0',
    rangeTo: orNull(r.to),
    pricePerKg: price('pricePerKg'),
    pricePerM3: price('pricePerM3'),
    pricePerPackage: price('pricePerPackage'),
    fixedPrice: price('fixedPrice'),
    pricePerLinearM: price('pricePerLinearM'),
    minCharge: orNull(r.min),
  };
}

export type DraftResult =
  | { ok: true; draft: RateDraft }
  /** `rule`: la posición de la regla que falla, o null si es del borrador. */
  | { ok: false; message: string; rule: number | null; field: string };

export function buildDraft(f: RateForm): DraftResult {
  const factor = plain(f.factor);
  const parsed = RateDraftSchema.safeParse({
    chargeBasis: f.basis,
    volumetricFactor: f.basis === 'GREATER_OF' && factor !== '' ? Number(factor) : null,
    weightStep: f.weightStep,
    volumeStep: f.volumeStep,
    amountStep: f.amountStep,
    linearStep: f.linearStep,
    minCharge: orNull(f.min),
    rules: f.rules.map((r) => ruleInput(r, f.basis)),
  });
  if (parsed.success) return { ok: true, draft: parsed.data };
  const issue = parsed.error.issues[0];
  const path = issue?.path ?? [];
  const inRule = path[0] === 'rules' && typeof path[1] === 'number' ? path[1] : null;
  const message =
    path[0] === 'volumetricFactor' && factor !== '' ? FACTOR : (issue?.message ?? 'Revisa los datos');
  return { ok: false, message, rule: inRule, field: String(path[inRule === null ? 0 : 2] ?? '') };
}
const FACTOR = 'El factor volumétrico es un entero de 100 a 100 000 cm³ por kg';

/**
 * La regla en su diálogo: null si está bien. Las demás ya se revisaron al entrar: cuentan por sus rangos, no por un
 * precio que falte porque cambió la forma de cobro.
 */
export function ruleError(r: RuleForm, f: RateForm): string | null {
  const others = f.rules.filter((x) => x.key !== r.key).map((x) => ({ ...x, prices: r.prices, min: '' }));
  const all = buildDraft({ ...f, factor: '5000', min: '', rules: [...others, r] });
  return all.ok ? null : all.message;
}

/** «Pucallpa → Iquitos», «Todos los pares». */
export function pairLabel(
  r: Pick<RuleForm, 'origin' | 'destination'>,
  places: ReadonlyMap<string, string>,
): string {
  if (!r.origin && !r.destination) return 'Todos los pares';
  const name = (id: string) => (id ? (places.get(id) ?? 'Ubicación archivada') : '…');
  return `${name(r.origin)} → ${name(r.destination)}`;
}
export function rangeLabel(r: Pick<RuleForm, 'from' | 'to'>, unit: string): string {
  const from = plain(r.from) || '0';
  if (!plain(r.to)) return from === '0' ? 'Todo' : `Desde ${from} ${unit}`;
  return `${from} a ${plain(r.to)} ${unit}`;
}
