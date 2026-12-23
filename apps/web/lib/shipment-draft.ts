import {
  CreateShipmentRequestSchema,
  ShipmentPartyInputSchema,
  ShipmentQuoteRequestSchema,
  type CreateShipmentRequest,
  type PartyDocType,
  type PaymentMode,
  type QuoteLine,
  type RateQuote,
  type ShipmentDesk,
  type ShipmentQuoteRequest,
} from '@yebo/contracts';
import { plain, trimZeros } from './rate-draft';
import { cents, paidCents, paymentInput, soles, type PaymentDraft } from './sale-draft';

/** Fase 9.6b · La encomienda mientras se recibe: lo que se escribe, y su paso al contrato. */
export type PackageDraft = {
  /** Solo para la lista en pantalla. */
  key: string;
  weight: string;
  length: string;
  width: string;
  height: string;
  category: string;
  description: string;
};
export type PartyDraft = {
  docType: PartyDocType;
  docNumber: string;
  givenNames: string;
  lastNames: string;
  phone: string;
};
export type ShipmentDraft = {
  channelId: string;
  originId: string;
  destinationId: string;
  rateTableId: string;
  packages: PackageDraft[];
  sender: PartyDraft;
  recipient: PartyDraft;
  description: string;
  observations: string;
  declaredValue: string;
  /** La versión de la declaración que el remitente aceptó (vacía: ninguna). */
  acceptedVersion: string;
  paymentMode: PaymentMode;
  payments: PaymentDraft[];
  pin: string;
  pinAgain: string;
};

let nextKey = 0;
export const newPackage = (): PackageDraft => ({
  key: `b${++nextKey}`,
  weight: '',
  length: '',
  width: '',
  height: '',
  category: '',
  description: '',
});
export const repeatPackage = (p: PackageDraft): PackageDraft => ({ ...p, key: `b${++nextKey}` });
export const newParty = (): PartyDraft => ({
  docType: 'DNI',
  docNumber: '',
  givenNames: '',
  lastNames: '',
  phone: '',
});
export const newPayment = (amount = ''): PaymentDraft => ({ option: 'CASH', amount, reference: '' });

const only = <T extends { id: string }>(list: readonly T[]) =>
  list.length === 1 && list[0] ? list[0].id : '';

/** Un borrador con lo que no hay que elegir ya puesto. `channelId`: el de la recepción anterior. */
export function newDraft(desk: ShipmentDesk, channelId?: string): ShipmentDraft {
  const channel = desk.channels.some((c) => c.id === channelId) ? channelId : desk.channels[0]?.id;
  const base: ShipmentDraft = {
    channelId: '',
    originId: '',
    destinationId: '',
    rateTableId: only(desk.rateTables),
    packages: [newPackage()],
    sender: newParty(),
    recipient: newParty(),
    description: '',
    observations: '',
    declaredValue: '',
    acceptedVersion: '',
    paymentMode: 'ORIGIN',
    payments: [newPayment()],
    pin: '',
    pinAgain: '',
  };
  return withChannel(base, desk, channel ?? '');
}

/** Lo que hace falta de un mostrador para elegir el trayecto (el de encomiendas y el de carga). */
type RouteDesk = {
  channels: readonly { id: string; branchId: string | null }[];
  origins: readonly { id: string }[];
  destinations: readonly { id: string }[];
};

/** El mostrador recibe en su sucursal; una agencia elige. */
export function withChannel<T extends { destinationId: string }>(
  d: T,
  desk: RouteDesk,
  channelId: string,
): T & { channelId: string; originId: string } {
  const branch = desk.channels.find((c) => c.id === channelId)?.branchId;
  const origins = originsFor(desk, channelId);
  const originId = branch ? (origins[0]?.id ?? '') : only(origins);
  const destinations = desk.destinations.filter((b) => b.id !== originId);
  return {
    ...d,
    channelId,
    originId,
    destinationId: destinations.some((b) => b.id === d.destinationId)
      ? d.destinationId
      : originId
        ? only(destinations)
        : '',
  };
}

export function originsFor<B extends { id: string }>(
  desk: { channels: RouteDesk['channels']; origins: readonly B[] },
  channelId: string,
): readonly B[] {
  const branch = desk.channels.find((c) => c.id === channelId)?.branchId;
  return branch ? desk.origins.filter((o) => o.id === branch) : desk.origins;
}

export type Built<T> = { ok: true; data: T } | { ok: false; message: string };
const fail = (message: string) => ({ ok: false as const, message });

/** Las medidas: todas o ninguna. */
function dimensions(p: PackageDraft) {
  const sides = [p.length, p.width, p.height].map(plain);
  if (sides.every((s) => s === '')) return null;
  return { lengthCm: Number(sides[0]), widthCm: Number(sides[1]), heightCm: Number(sides[2]) };
}
const packageInput = (p: PackageDraft) => ({
  weightKg: plain(p.weight),
  dimensions: dimensions(p),
  goodsCategoryId: p.category || null,
});
const route = (d: ShipmentDraft) => ({
  channelId: d.channelId,
  originBranchId: d.originId,
  destinationBranchId: d.destinationId,
  rateTableId: d.rateTableId,
});

/** Lo que falta para cotizar, o la petición. */
export function buildQuote(d: ShipmentDraft): Built<ShipmentQuoteRequest> {
  if (!d.originId) return fail('Elige de dónde sale');
  if (!d.destinationId) return fail('Elige a dónde llega');
  if (!d.rateTableId) return fail('Elige el tarifario');
  const parsed = ShipmentQuoteRequestSchema.safeParse({
    ...route(d),
    packages: d.packages.map(packageInput),
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const [issue] = parsed.error.issues;
  return fail(packageProblem(issue?.path ?? [], issue?.message));
}
function packageProblem(path: readonly PropertyKey[], message?: string): string {
  const at = path[0] === 'packages' && typeof path[1] === 'number' ? `Bulto ${path[1] + 1}: ` : '';
  return path.includes('dimensions')
    ? `${at}largo, ancho y alto en cm enteros, de 1 a 1000`
    : `${at}${lower(message ?? 'revisa los datos', at)}`;
}
const lower = (text: string, prefix: string) =>
  prefix ? text.charAt(0).toLowerCase() + text.slice(1) : text;

export function partyInput(p: PartyDraft) {
  return {
    docType: p.docType,
    docNumber: p.docNumber,
    givenNames: p.givenNames,
    lastNames: p.docType === 'RUC' ? null : p.lastNames,
    phone: p.phone,
  };
}
export function partyProblem(
  who: 'Remitente' | 'Destinatario' | 'Consignatario',
  p: PartyDraft,
): string | null {
  const parsed = ShipmentPartyInputSchema.safeParse(partyInput(p));
  if (parsed.success) return null;
  const [issue] = parsed.error.issues;
  const field = String(issue?.path[0] ?? '');
  const missing: Record<string, string> = {
    docNumber: 'escribe el número de documento',
    givenNames: p.docType === 'RUC' ? 'escribe la razón social' : 'escribe los nombres',
    lastNames: 'escribe los apellidos',
    phone: 'escribe el teléfono',
  };
  // El formulario ya exige los campos: vacío es solo espacios.
  const empty = p[field as keyof PartyDraft]?.trim() === '';
  const message = empty ? missing[field] : undefined;
  if (message) return `${who}: ${message}`;
  return `${who}: ${issue?.code === 'custom' ? issue.message : (missing[field] ?? 'revisa los datos')}`;
}

export function contentProblem(d: ShipmentDraft, desk: ShipmentDesk): string | null {
  if (d.description.trim().length < 3) return 'Describe el contenido';
  if (plain(d.declaredValue) !== '' && !amount(d.declaredValue))
    return 'Valor declarado en soles, mayor que 0 y con hasta 2 decimales (p. ej., 650.00)';
  if (d.acceptedVersion !== desk.declaration.version) return 'El remitente debe aceptar la declaración';
  return null;
}
export const amount = (text: string): string | null => {
  const c = cents(plain(text));
  return c !== null && c > 0 && c < 10_000_000 ? (c / 100).toFixed(2) : null;
};

export function pinProblem(pin: string, again: string): string | null {
  if (!/^[0-9]{4}$/.test(pin)) return 'La clave son exactamente 4 dígitos';
  return pin === again ? null : 'Las dos claves no son iguales: que el remitente las escriba otra vez';
}

export function payProblem(d: Pick<ShipmentDraft, 'paymentMode' | 'payments'>, total: number): string | null {
  if (d.paymentMode === 'DESTINATION') return null;
  const paid = paidCents(d.payments);
  if (paid === null) return 'Escribe el monto de cada pago (p. ej., 50.00)';
  if (d.payments.some((p) => (cents(p.amount) ?? 0) <= 0)) return 'Cada pago es mayor que 0';
  if (d.payments.some((p) => p.option !== 'CASH' && p.reference.trim() === ''))
    return 'Escribe el número de operación de cada pago que no es en efectivo';
  return paid === total ? null : `Los pagos suman ${soles(paid)} y el total es ${soles(total)}`;
}

/** Los pasos que se llenan, en orden. */
export const RECEIVE_STEPS = [
  'Trayecto y bultos',
  'Personas',
  'Contenido',
  'Clave y cobro',
  'Listo',
] as const;
export type ReceiveStep = 0 | 1 | 2 | 3 | 4;

/** El primer problema de un paso, o null si se puede seguir. */
export function stepProblem(
  step: ReceiveStep,
  d: ShipmentDraft,
  desk: ShipmentDesk,
  quote: RateQuote | null,
): string | null {
  switch (step) {
    case 0: {
      const q = buildQuote(d);
      if (!q.ok) return q.message;
      return quote ? null : 'Espera el precio antes de seguir';
    }
    case 1:
      return partyProblem('Remitente', d.sender) ?? partyProblem('Destinatario', d.recipient);
    case 2:
      return contentProblem(d, desk);
    case 3:
      return (
        (desk.settings.requireDeliveryPin ? pinProblem(d.pin, d.pinAgain) : null) ??
        payProblem(d, cents(quote?.total ?? '') ?? 0)
      );
    default:
      return null;
  }
}

export function buildShipment(
  d: ShipmentDraft,
  desk: ShipmentDesk,
  quote: RateQuote,
): Built<CreateShipmentRequest> {
  const parsed = CreateShipmentRequestSchema.safeParse({
    ...route(d),
    packages: d.packages.map((p) => ({ ...packageInput(p), description: p.description })),
    sender: partyInput(d.sender),
    recipient: partyInput(d.recipient),
    description: d.description,
    observations: d.observations,
    declaredValue: amount(d.declaredValue),
    declarationVersion: d.acceptedVersion,
    expectedTotal: quote.total,
    paymentMode: d.paymentMode,
    payments: d.paymentMode === 'ORIGIN' ? d.payments.map(paymentInput) : [],
    pin: desk.settings.requireDeliveryPin ? d.pin : null,
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const [issue] = parsed.error.issues;
  return fail(packageProblem(issue?.path ?? [], issue?.message));
}

// ---------------------------------------------------------------------------------------------------------------
// Pesos, volumen y lo que explica el precio
// ---------------------------------------------------------------------------------------------------------------

/** Gramos de «12.5»; null si no es un peso. */
function grams(text: string): number | null {
  const v = plain(text);
  return /^\d{1,6}(\.\d{1,3})?$/.test(v) ? Math.round(Number(v) * 1000) : null;
}
const kgText = (g: number) => trimZeros((g / 1000).toFixed(3));
/** «12.500» → «12.5». */
export const kg = (text: string) => trimZeros(text);

/** «2 · 16.5 kg · 0.132 m³»; sin las medidas de todos, sin volumen. */
export function packagesText(packages: readonly PackageDraft[]): string {
  let g = 0;
  let cm3: number | null = 0;
  for (const p of packages) {
    g += grams(p.weight) ?? 0;
    const dim = dimensions(p);
    const v = dim ? dim.lengthCm * dim.widthCm * dim.heightCm : NaN;
    cm3 = cm3 === null || !Number.isFinite(v) || v <= 0 ? null : cm3 + v;
  }
  return [
    String(packages.length),
    g > 0 && `${kgText(g)} kg`,
    cm3 !== null && cm3 > 0 && `${trimZeros((cm3 / 1_000_000).toFixed(6))} m³`,
  ]
    .filter(Boolean)
    .join(' · ');
}

type Sides = { lengthCm: number; widthCm: number; heightCm: number };
/** Lo que pesa por su volumen, hacia arriba al gramo (el mismo cálculo del contrato). */
export const volumetricGrams = (s: Sides, factor: number) =>
  Math.ceil((s.lengthCm * s.widthCm * s.heightCm * 1000) / factor);

/** El peso que cuenta de un bulto, si se cobra el mayor entre su peso y su volumen. */
export function countedKg(weightKg: string, sides: Sides | null, factor: number | null): string | null {
  const g = grams(weightKg);
  if (factor === null || g === null || !sides) return null;
  return kgText(Math.max(g, volumetricGrams(sides, factor)));
}

export function packageNote(p: PackageDraft, factor: number | null): string | null {
  const g = grams(p.weight);
  const s = dimensions(p);
  if (factor === null || g === null || s === null) return null;
  const v = volumetricGrams(s, factor);
  if (!Number.isFinite(v) || v <= 0) return null;
  return v > g
    ? `Cuenta ${kgText(v)} kg por su volumen: pesa ${kgText(g)} kg`
    : `Cuenta ${kgText(g)} kg: pesa lo mismo o más que su volumen (${kgText(v)} kg)`;
}

export type SummaryRow = { label: string; value: string };
const prefixOf = (quote: RateQuote, line: QuoteLine, name: (id: string) => string | undefined) =>
  quote.lines.length === 1
    ? ''
    : `${line.goodsCategoryId ? (name(line.goodsCategoryId) ?? 'Otra categoría') : 'Sin categoría'}: `;

const rounding = (q: RateQuote) => (q.minApplied ? 0 : (cents(q.total) ?? 0) - (cents(q.subtotal) ?? 0));

/** Las filas del resumen, antes del total. `name`: el nombre de una categoría. */
export function quoteRows(q: RateQuote, name: (id: string) => string | undefined): SummaryRow[] {
  const rows: SummaryRow[] = [];
  for (const l of q.lines) {
    const at = prefixOf(q, l, name);
    const row = (label: string, value: string) =>
      rows.push({ label: at ? at + label.charAt(0).toLowerCase() + label.slice(1) : label, value });
    const billed = [l.billedKg && `${kg(l.billedKg)} kg`, l.billedM3 && `${kg(l.billedM3)} m³`].filter(
      Boolean,
    );
    if (billed.length > 0) row('Se cobran', billed.join(' y '));
    if (l.prices?.pricePerKg) row('Precio por kg', `S/ ${l.prices.pricePerKg}`);
    if (l.prices?.pricePerM3) row('Precio por m³', `S/ ${l.prices.pricePerM3}`);
    if (l.prices?.pricePerPackage) row('Precio por bulto', `S/ ${l.prices.pricePerPackage}`);
    if (l.prices?.fixedPrice) row('Precio fijo', `S/ ${l.prices.fixedPrice}`);
    if (l.minApplied) row('Mínimo', `S/ ${l.amount}`);
  }
  rows.push({ label: 'Subtotal', value: `S/ ${q.subtotal}` });
  const diff = rounding(q);
  if (q.minApplied) rows.push({ label: 'Mínimo por envío', value: 'Aplicado' });
  if (diff !== 0)
    rows.push({
      label: `Redondeo a S/ ${q.amountStep}`,
      value: `${diff > 0 ? '+' : '−'} ${soles(Math.abs(diff))}`,
    });
  return rows;
}

/** El cobro en una línea, para la constancia: «28.5 kg × S/ 2.50, redondeado a S/ 0.10». */
export function quoteText(q: RateQuote): string {
  const lines = q.lines.map((l) => {
    const p = l.prices;
    const parts = [
      l.billedKg && p?.pricePerKg && `${kg(l.billedKg)} kg × S/ ${p.pricePerKg}`,
      l.billedM3 && p?.pricePerM3 && `${kg(l.billedM3)} m³ × S/ ${p.pricePerM3}`,
      p?.pricePerPackage && `${l.packages} × S/ ${p.pricePerPackage}`,
      p?.fixedPrice && `S/ ${p.fixedPrice} fijo`,
    ].filter(Boolean);
    // Lo recibido antes de la 9.6b no guardó sus precios.
    if (parts.length === 0) return `S/ ${l.amount}`;
    return parts.join(' + ') + (l.minApplied ? ` (mínimo S/ ${l.amount})` : '');
  });
  return (
    lines.join(' + ') +
    (q.minApplied ? ', mínimo por envío' : '') +
    (rounding(q) !== 0 ? `, redondeado a S/ ${q.amountStep}` : '')
  );
}
