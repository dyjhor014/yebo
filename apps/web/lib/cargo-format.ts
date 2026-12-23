import {
  CARGO_ITEM_KIND_NAME,
  isVehicleKind,
  type CargoAssignment,
  type CargoDimensions,
  type CargoItem,
  type CargoItemKind,
  type CargoOrder,
  type CargoOrderStatus,
  type CargoPricing,
  type CargoQuote,
  type CargoTrackingEvent,
  type QuoteAcceptanceVia,
  type QuoteLine,
} from '@yebo/contracts';
import { trimZeros } from './rate-draft';
import { cents, soles } from './sale-draft';
import type { ShipmentTone } from './shipment-format';

/** Fase 10.5a · Textos de un pedido de carga en el panel y en sus impresos. */
export const CARGO_STATUS: Record<CargoOrderStatus, { label: string; tone: ShipmentTone }> = {
  REQUESTED: { label: 'Por cotizar', tone: 'warn' },
  QUOTED: { label: 'Cotizado', tone: 'ok' },
  APPROVED: { label: 'Aceptado', tone: 'ok' },
  CONTRACTED: { label: 'Contratado', tone: 'ok' },
  SCHEDULED: { label: 'Programado', tone: 'ok' },
  LOADED: { label: 'Cargado', tone: 'ok' },
  IN_TRANSIT: { label: 'En viaje', tone: 'ok' },
  UNLOADED: { label: 'Descargado', tone: 'ok' },
  DELIVERED: { label: 'Entregado', tone: 'none' },
  CANCELLED: { label: 'Anulado', tone: 'none' },
};
export const ASSIGNMENT_STATUS: Record<CargoAssignment['status'], { label: string; tone: ShipmentTone }> = {
  PLANNED: { label: 'Espera aprobación', tone: 'warn' },
  CONFIRMED: { label: 'Confirmado', tone: 'ok' },
  REJECTED: { label: 'Rechazado', tone: 'bad' },
  RELEASED: { label: 'Liberado', tone: 'none' },
};
export const VIA_NAME: Record<QuoteAcceptanceVia, string> = {
  IN_PERSON: 'En persona',
  PHONE: 'Por teléfono',
  MESSAGE: 'Por mensaje',
};

const NBSP = '\u00a0';
export const groups = (v: string) => v.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
/** «2676.00» → «S/ 2 676.00». */
export function money(amount: string): string {
  const c = cents(amount);
  return c === null ? `S/ ${amount}` : soles(c);
}
/** «18000.000» → «18 000 kg». */
export function kilos(kg: string): string {
  const [int = '0', dec] = trimZeros(kg).split('.');
  return `${groups(int)}${dec ? `.${dec}` : ''}${NBSP}kg`;
}
export const meters = (cm: number) => (cm / 100).toFixed(2);
/** «9.50 × 2.50 × 3.40 m» */
export const sizeM = (d: CargoDimensions | null) =>
  d ? `${meters(d.lengthCm)} × ${meters(d.widthCm)} × ${meters(d.heightCm)} m` : null;

/** El peso de todo: unidades por peso, en gramos para no perder nada. */
export function totalKilos(items: readonly { quantity: number; unitWeightKg: string }[]): string {
  const grams = items.reduce((n, i) => n + i.quantity * Math.round(Number(i.unitWeightKg) * 1000), 0);
  return kilos((grams / 1000).toFixed(3));
}
export const renglones = (n: number) => (n === 1 ? '1 renglón' : `${n} renglones`);
export const vehiculos = (n: number) => (n === 1 ? '1 vehículo' : `${n} vehículos`);
/** «2 renglones · 1 vehículo»; si todo son vehículos, solo eso. */
export const contents = (items: number, vehicles: number) =>
  vehicles === items
    ? vehiculos(vehicles)
    : [renglones(items), vehicles > 0 && vehiculos(vehicles)].filter(Boolean).join(' · ');
export const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** La clase de tarifa es un código que escribe la empresa: los de siempre se leen con su nombre. */
const CLASS_NAME: Record<string, string> = {
  AUTO: 'Auto',
  CAMION: 'Camión',
  CAMIONETA: 'Camioneta',
  MOTO: 'Moto',
  TRACTOR: 'Tractor',
  VEHICULO: 'Vehículo',
};
export const className = (code: string) =>
  CLASS_NAME[code] ?? code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ');

/** «Camión ABC-123» o «Excavadora sobre orugas». */
export const lineName = (l: Pick<CargoItem, 'kind' | 'description' | 'vehicle'>) =>
  l.vehicle ? `${CARGO_ITEM_KIND_NAME[l.kind]} ${l.vehicle.plate}` : l.description;
/** Debajo: qué es, cuánto pesa y cuánto mide (por unidad, si son varias). */
export function lineDetail(l: CargoItem): string {
  const what = l.vehicle
    ? `${l.vehicle.brand} ${l.vehicle.model} ${l.vehicle.color.toLowerCase()}`
    : (l.goodsCategory?.name ?? CARGO_ITEM_KIND_NAME[l.kind]);
  const each = l.quantity > 1 ? ' cada una' : '';
  return [
    what,
    l.quantity > 1 && `${groups(String(l.quantity))} unidades`,
    `${kilos(l.unitWeightKg)}${each}`,
    sizeM(l.dimensions),
  ]
    .filter(Boolean)
    .join(' · ');
}

// ---------------------------------------------------------------------------------------------------------------
// El cálculo, renglón por renglón
// ---------------------------------------------------------------------------------------------------------------

/** `seq`: el primer renglón que cobra; el redondeo no tiene. */
export type PricingRow = { seq: number | null; label: string; base: string; amount: string };

/** «9.8 m lineales × S/ 120.00» */
function baseOf(l: QuoteLine): string {
  const p = l.prices;
  const times = (quantity: string, price: string | null | undefined) =>
    price && `${quantity} × ${money(price)}`;
  const parts = [
    l.billedLinearM && times(`${trimZeros(l.billedLinearM)} m lineales`, p?.pricePerLinearM),
    l.billedKg && times(kilos(l.billedKg), p?.pricePerKg),
    l.billedM3 && times(`${trimZeros(l.billedM3)} m³`, p?.pricePerM3),
    p?.pricePerPackage && times(String(l.packages), p.pricePerPackage),
    p?.fixedPrice && 'Precio fijo',
  ].filter(Boolean);
  return [parts.join(' + ') || 'Tarifario de carga', l.minApplied && 'mínimo de la regla']
    .filter(Boolean)
    .join(', ');
}

/** Cómo se llega al total calculado: cada vehículo, y la carga agrupada por categoría como la cobra el tarifario. */
export function pricingRows(
  p: CargoPricing,
  lines: readonly CargoItem[],
  routeName: (id: string) => string | undefined,
): PricingRow[] {
  const route = p.routeId ? routeName(p.routeId) : undefined;
  const rows: PricingRow[] = p.fares.map((f) => {
    const line = lines.find((l) => l.seq === f.itemSeq);
    return {
      seq: f.itemSeq,
      label: `${f.itemSeq} · ${line ? lineName(line) : className(f.priceClassCode)}`,
      base: `Tarifa ${className(f.priceClassCode)}${route ? `, ruta ${route}` : ''}`,
      amount: f.amount,
    };
  });
  const goods = lines.filter((l) => !isVehicleKind(l.kind));
  for (const l of p.rate?.lines ?? []) {
    const own = goods.filter((g) => (g.goodsCategory?.id ?? null) === l.goodsCategoryId);
    rows.push({
      seq: own[0]?.seq ?? null,
      label: own.map((g) => `${g.seq} · ${lineName(g)}`).join(', ') || 'Carga',
      base: baseOf(l),
      amount: l.amount,
    });
  }
  rows.sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity));
  const { rate } = p;
  if (rate) {
    const diff = (cents(rate.total) ?? 0) - (cents(rate.subtotal) ?? 0);
    if (diff !== 0) {
      rows.push({
        seq: null,
        label: rate.minApplied ? 'Mínimo por pedido' : `Redondeo a ${money(rate.amountStep)}`,
        base: 'Tarifario de carga',
        amount: (diff / 100).toFixed(2),
      });
    }
  }
  return rows;
}
/** Con signo si resta («− S/ 0.04»). */
export const signed = (amount: string) =>
  amount.startsWith('-') ? `− ${money(amount.slice(1))}` : money(amount);

export function quotePhase(
  q: CargoQuote,
  newest: CargoQuote | undefined,
  day: (iso: string) => string,
): string {
  switch (q.phase) {
    case 'SENT':
      return `Vale hasta el ${day(q.validUntil)}`;
    case 'EXPIRED':
      return `Venció el ${day(q.validUntil)}`;
    case 'ACCEPTED':
      return 'Aceptada';
    case 'SUPERSEDED':
      return newest ? `Reemplazada por la versión ${q.version + 1}` : 'Reemplazada';
    case 'REJECTED':
      return `No se aceptó${q.closed?.reason ? `: ${q.closed.reason}` : ''}`;
    case 'CANCELLED':
      return 'Anulada con el pedido';
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Estado y seguimiento
// ---------------------------------------------------------------------------------------------------------------

const LOADING_EVENT = { LOADED: 'cargado', UNLOADED: 'descargado', LOAD_REVERTED: 'carga deshecha' } as const;
/** «Contratado» o «Renglón 1 cargado». */
export function cargoEventName(e: CargoTrackingEvent): string {
  if (e.event && e.itemSeq !== null) return `Renglón ${e.itemSeq} ${LOADING_EVENT[e.event]}`;
  if (e.status === 'REQUESTED') return 'Registrado';
  return e.status ? CARGO_STATUS[e.status].label : 'Cambio';
}

export const isActive = (a: CargoAssignment) => a.status === 'PLANNED' || a.status === 'CONFIRMED';
/** Cada renglón con su viaje de ahora (o sin él). */
export const placements = (o: CargoOrder) =>
  o.lines.map((line) => ({
    line,
    assignment: o.assignments.find((a) => a.itemSeq === line.seq && isActive(a)) ?? null,
  }));
/** Contratado y sin nada cargado: todavía se anula, con su devolución. */
export const canRefund = (o: CargoOrder) =>
  (o.status === 'CONTRACTED' || o.status === 'SCHEDULED') &&
  !o.assignments.some((a) => isActive(a) && a.loadedAt !== null);
export const beforeContract = (s: CargoOrderStatus) =>
  s === 'REQUESTED' || s === 'QUOTED' || s === 'APPROVED';

export const quotePrintHref = (orderId: string, version: number) =>
  `/panel/pedidos/imprimir?pedido=${orderId}&version=${version}`;

/** «1 camión y 1 maquinaria pesada» */
export function kindsText(items: readonly { kind: CargoItemKind }[]): string {
  const counts = new Map<CargoItemKind, number>();
  for (const { kind } of items) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, n]) =>
    isVehicleKind(kind)
      ? `${n} ${plural(lower(CARGO_ITEM_KIND_NAME[kind]), n)}`
      : `${renglones(n)} de ${lower(CARGO_ITEM_KIND_NAME[kind])}`,
  );
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} y ${parts.at(-1) ?? ''}`;
}
export const plural = (name: string, n: number) =>
  n === 1 ? name : name === 'camión' ? 'camiones' : /[aeiou]$/.test(name) ? `${name}s` : `${name}es`;
