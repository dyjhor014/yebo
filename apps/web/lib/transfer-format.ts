import {
  packageLabel,
  parsePackageLabel,
  type TransferDeskTrip,
  type Transfer,
  type TransferItem,
  type TransferItemStatus,
  type TransferStatus,
  type TransferSummary,
} from '@yebo/contracts';
import { kg } from './shipment-draft';
import type { ShipmentTone } from './shipment-format';

/** Fase 9.6c · Textos y cuentas de los traslados, en el escritorio y en el celular. */
export const TRANSFER_STATUS: Record<TransferStatus, { label: string; tone: ShipmentTone | 'dark' }> = {
  DRAFT: { label: 'Cargando', tone: 'warn' },
  READY: { label: 'Listo', tone: 'ok' },
  IN_TRANSIT: { label: 'En camino', tone: 'dark' },
  RECEIVED: { label: 'Recibido', tone: 'none' },
  PARTIALLY_RECEIVED: { label: 'Recibido en parte', tone: 'bad' },
  INCIDENT: { label: 'Cerrado con pérdida', tone: 'bad' },
  CANCELLED: { label: 'Anulado', tone: 'none' },
};
export const ITEM_STATUS: Record<TransferItemStatus, { label: string; tone: ShipmentTone }> = {
  PENDING: { label: 'Por recibir', tone: 'none' },
  RECEIVED: { label: 'Bien', tone: 'ok' },
  DAMAGED: { label: 'Dañado', tone: 'warn' },
  MISSING: { label: 'Faltante', tone: 'bad' },
  LOST: { label: 'Perdido', tone: 'bad' },
  EXTRA: { label: 'De más', tone: 'warn' },
  FOUND: { label: 'Apareció en otro', tone: 'none' },
  CANCELLED: { label: 'Anulado', tone: 'none' },
};
export const STATE_FILTERS = [
  { value: 'OPEN', label: 'Abiertos' },
  { value: 'DRAFT', label: 'En borrador' },
  { value: 'READY', label: 'Listos' },
  { value: 'IN_TRANSIT', label: 'En camino' },
  { value: 'CLOSED', label: 'Cerrados' },
] as const;
export type StateFilter = (typeof STATE_FILTERS)[number]['value'];

/** En qué va: el viaje con su unidad, o el vehículo escrito. */
export const vehicleText = (t: TransferSummary) =>
  t.trip ? [t.trip.code, t.trip.vehicleCode].filter(Boolean).join(' · ') : (t.carrier ?? '');
export const shortName = (warehouseName: string) => warehouseName.replace(/^Almacén\s+/i, '');

/** Los bultos de la carga (los que llegaron de más no son de ella). */
export const loadOf = (t: Transfer) => t.items.filter((i) => i.status !== 'EXTRA');

/** «3 de 4 bultos»: los de la carga que ya llegaron. */
export function arrived(t: Transfer): { done: number; total: number } {
  const load = loadOf(t);
  return {
    done: load.filter((i) => i.status === 'RECEIVED' || i.status === 'DAMAGED').length,
    total: load.filter((i) => i.status !== 'CANCELLED').length,
  };
}

/** «5 en la carga · 3 bien, 1 dañado, 1 faltante y 1 de más». */
export function receivedText(t: Transfer): string {
  const count = (s: TransferItemStatus) => t.items.filter((i) => i.status === s).length;
  const parts = [
    [count('RECEIVED'), 'bien', 'bien'],
    [count('DAMAGED'), 'dañado', 'dañados'],
    [count('MISSING'), 'faltante', 'faltantes'],
    [count('LOST'), 'perdido', 'perdidos'],
    [count('FOUND'), 'apareció en otro', 'aparecieron en otro'],
    [count('EXTRA'), 'de más', 'de más'],
    [count('PENDING'), 'por recibir', 'por recibir'],
  ]
    .filter(([n]) => Number(n) > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  const list = parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}`;
  return `${loadOf(t).length} en la carga${list ? ` · ${list}` : ''}`;
}

/** «4 bultos · 48.5 kg · 0.4 m³». */
export function loadText(t: Transfer): string {
  const n = loadOf(t).length;
  return [
    n === 1 ? '1 bulto' : `${n} bultos`,
    `${kg(t.weightKg)} kg`,
    t.volumeM3 !== null && `${kg(t.volumeM3)} m³`,
  ]
    .filter(Boolean)
    .join(' · ');
}

const DIMENSION: Record<string, { label: string; unit: string }> = {
  WEIGHT_KG: { label: 'Peso', unit: 'kg' },
  VOLUME_M3: { label: 'Volumen', unit: 'm³' },
  UNITS: { label: 'Bultos', unit: 'bultos' },
};
const num = (n: number) => trimNumber(n);
function trimNumber(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

export type HoldBar = {
  label: string;
  /** Proporciones de 0 a 1: lo ocupado por otros y lo de este traslado. */
  others: number;
  mine: number;
  text: string;
  /** No cabe: lo de este traslado pasa lo libre. */
  over: boolean;
};

/**
 * Barras de la bodega. Cargando, lo de este traslado es lo que ocuparía (la carga); listo, lo que ya ocupa. `free`
 * ya descuenta lo suyo.
 */
export function holdBars(t: Transfer): HoldBar[] {
  if (!t.hold) return [];
  const loading = t.status === 'DRAFT';
  const load: Record<string, number | null> = {
    WEIGHT_KG: Number(t.weightKg),
    VOLUME_M3: t.volumeM3 === null ? null : Math.ceil(Number(t.volumeM3) * 1000) / 1000,
    UNITS: loadOf(t).length,
  };
  return t.hold.pools.flatMap((p) => {
    const d = DIMENSION[p.dimension];
    if (!d || p.capacity <= 0) return [];
    const mine = loading ? (load[p.dimension] ?? 0) : p.mine;
    const others = Math.max(0, p.capacity - p.free - p.mine);
    const left = loading ? p.free - mine : p.free;
    return [
      {
        label: d.label,
        others: Math.min(1, others / p.capacity),
        mine: Math.min(1 - Math.min(1, others / p.capacity), mine / p.capacity),
        text:
          left < 0 ? `faltan ${num(-left)} ${d.unit}` : `quedan ${num(left)} de ${num(p.capacity)} ${d.unit}`,
        over: left < 0,
      },
    ];
  });
}

/** Cargando en un viaje cuya bodega cuenta el volumen: los bultos sin medidas. */
export function unmeasured(t: Transfer): TransferItem[] {
  const counts = t.hold?.pools.some((p) => p.dimension === 'VOLUME_M3') ?? false;
  return counts ? loadOf(t).filter((i) => !i.measured) : [];
}

/** ¿Es un bulto (o un envío) de este traslado? Por su código, sin importar cómo se escribió. */
export function findItem(t: Transfer, raw: string): TransferItem[] | null {
  const label = parsePackageLabel(raw);
  if (!label) return null;
  const code = (l: string) => parsePackageLabel(l);
  return t.items.filter((i) => {
    const c = code(i.label);
    return c?.code === label.code && (label.seq === null || c.seq === label.seq);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Nuevo traslado en un viaje
// ---------------------------------------------------------------------------------------------------------------

/** Paradas donde todavía se puede cargar (el viaje no salió de ellas), sin la última. */
export const loadStops = (trip: TransferDeskTrip) =>
  trip.stops.filter((s, i) => i < trip.stops.length - 1 && s.departedAt === null);
export const unloadStops = (trip: TransferDeskTrip, fromSeq: number) =>
  trip.stops.filter((s) => s.seq > fromSeq);

/** La parada del lugar del almacén, si el viaje pasa por ahí. */
export const stopAt = (stops: TransferDeskTrip['stops'], place: string) =>
  stops.find((s) => s.name.toLowerCase() === place.toLowerCase());

/** Lo libre de una bodega en el tramo (el tramo más lleno). */
export function holdFree(
  hold: TransferDeskTrip['holds'][number],
  fromSeq: number,
  toSeq: number,
): { dimension: string; free: number; capacity: number }[] {
  return hold.pools.map((p) => ({
    dimension: p.dimension,
    capacity: p.capacity,
    free: Math.min(...p.free.slice(fromSeq, toSeq)),
  }));
}
/** «Bodega de popa · quedan 1800 kg». */
export function holdOption(hold: TransferDeskTrip['holds'][number], fromSeq: number, toSeq: number): string {
  const weight = holdFree(hold, fromSeq, toSeq).find((p) => p.dimension === 'WEIGHT_KG');
  return weight ? `${hold.name} · quedan ${num(weight.free)} kg` : hold.name;
}

const TIME = new Intl.DateTimeFormat('es-PE', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'America/Lima',
});
/** «07:00 · PCL-IQT · LANCHA-01» */
export function tripOption(trip: TransferDeskTrip, fromSeq?: number): string {
  const stop = trip.stops.find((s) => s.seq === (fromSeq ?? loadStops(trip)[0]?.seq));
  // El código lleva la fecha y la hora, que ya se ven: basta su ruta (como en la maqueta).
  const route = trip.code.replace(/-\d{6}-\d{4}$/, '');
  return [
    stop?.plannedDepartureAt && TIME.format(new Date(stop.plannedDepartureAt)),
    route,
    trip.vehicle?.code,
  ]
    .filter(Boolean)
    .join(' · ');
}

// ---------------------------------------------------------------------------------------------------------------
// Recibir en el celular
// ---------------------------------------------------------------------------------------------------------------

export type ScanOutcome =
  /** No es una etiqueta de encomienda. */
  | { kind: 'invalid' }
  /** Es de la carga: se recibe (o ya se recibió: escanear dos veces no es un error). */
  | { kind: 'mine'; items: TransferItem[] }
  /** El código del envío sin el bulto, y ese envío no viene: hay que escanear el bulto. */
  | { kind: 'whole'; code: string }
  /** Un bulto que no está en la carga: se pregunta antes de registrarlo de más. */
  | { kind: 'other'; label: string; code: string };

/** Qué hacer con lo leído, antes de llamar a la API. */
export function scanOutcome(t: Transfer, raw: string): ScanOutcome {
  const label = parsePackageLabel(raw);
  if (!label) return { kind: 'invalid' };
  const items = findItem(t, raw) ?? [];
  if (items.length > 0) return { kind: 'mine', items };
  if (label.seq === null) return { kind: 'whole', code: label.code };
  return { kind: 'other', label: packageLabel(label.code, label.seq), code: label.code };
}

/** «Es 1 de 2 de su encomienda en este traslado». */
export function siblingsText(t: Transfer, item: TransferItem): string {
  const same = t.items.filter((i) => i.shipmentId === item.shipmentId && i.status !== 'CANCELLED');
  if (same.length < 2) return '';
  const n = same.findIndex((i) => i.packageId === item.packageId) + 1;
  return ` Es ${n} de ${same.length} de su encomienda en este traslado.`;
}

/** Los de la carga que todavía no llegaron (al cerrar, quedan faltantes). */
export const pendingOf = (t: Transfer) => t.items.filter((i) => i.status === 'PENDING');
export const faltantes = (n: number) => (n === 1 ? '1 faltante' : `${n} faltantes`);
