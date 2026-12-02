import {
  PARTY_DOC_TYPE_NAME,
  type ExceptionalReason,
  parsePackageLabel,
  type PackageStatus,
  type PartyDocType,
  type PaymentView,
  type Shipment,
  type ShipmentStatus,
  type TrackingEvent,
  type TransferStatus,
} from '@yebo/contracts';
import { PAY_OPTIONS } from './sale-draft';

/** Fase 9.6b · Textos de una encomienda en el panel y en sus impresos. */
export type ShipmentTone = 'ok' | 'warn' | 'bad' | 'none';
export const SHIPMENT_STATUS: Record<ShipmentStatus, { label: string; tone: ShipmentTone }> = {
  RECEIVED: { label: 'Recibida', tone: 'ok' },
  IN_WAREHOUSE: { label: 'En almacén', tone: 'ok' },
  IN_TRANSIT: { label: 'En camino', tone: 'ok' },
  ARRIVED: { label: 'Llegó una parte', tone: 'warn' },
  READY_FOR_PICKUP: { label: 'Lista para recoger', tone: 'ok' },
  OUT_FOR_DELIVERY: { label: 'En reparto', tone: 'ok' },
  DELIVERED: { label: 'Entregada', tone: 'none' },
  RETURNED: { label: 'Devuelta', tone: 'none' },
  CANCELLED: { label: 'Anulada', tone: 'none' },
  INCIDENT: { label: 'Con incidencia', tone: 'bad' },
};
/** Para filtrar: el reparto a domicilio todavía no existe (F9-Q6). */
export const SEARCH_STATUSES = (Object.keys(SHIPMENT_STATUS) as ShipmentStatus[]).filter(
  (s) => s !== 'OUT_FOR_DELIVERY',
);
export const PACKAGE_STATUS: Record<PackageStatus, string> = {
  STORED: 'En almacén',
  IN_TRANSIT: 'En camino',
  MISSING: 'Falta',
  LOST: 'Perdido',
  DELIVERED: 'Entregado',
  RETURNED: 'Devuelto',
  CANCELLED: 'Anulado',
};
export const TRANSFER_STATUS: Record<TransferStatus, string> = {
  DRAFT: 'cargándose',
  READY: 'listo para salir',
  IN_TRANSIT: 'en camino',
  RECEIVED: 'recibido',
  PARTIALLY_RECEIVED: 'recibido en parte',
  INCIDENT: 'con pérdida',
  CANCELLED: 'anulado',
};
export const INCIDENT_NAME = {
  DAMAGED: 'Dañado',
  MISSING: 'Faltante',
  LOST: 'Perdido',
  EXTRA: 'Llegó de más',
} as const;
export const KEY_STATUS = {
  ACTIVE: 'Activa',
  LOCKED: 'Bloqueada',
  CONSUMED: 'Usada en la entrega',
  VOIDED: 'Sin efecto',
} as const;

/** «CE» y «CPP» en las listas: los nombres largos no caben. */
/** Motivos de una entrega sin clave (9.4b). */
export const EXCEPTIONAL_REASON = {
  SENDER_UNREACHABLE: 'No se ubica al remitente',
  SENDER_CANNOT_ATTEND: 'El remitente no puede venir',
  OTHER: 'Otro',
} as const satisfies Record<ExceptionalReason, string>;
export const docName = (type: PartyDocType) =>
  type === 'CE' || type === 'CPP' ? type : PARTY_DOC_TYPE_NAME[type];
export const fullName = (p: { givenNames: string; lastNames: string | null }) =>
  [p.givenNames, p.lastNames].filter(Boolean).join(' ');
export const bultos = (n: number) => (n === 1 ? '1 bulto' : `${n} bultos`);

const WHEN = new Intl.DateTimeFormat('es-PE', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'America/Lima',
});
const DAY = new Intl.DateTimeFormat('es-PE', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'America/Lima',
});
const TIME = new Intl.DateTimeFormat('es-PE', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'America/Lima',
});
/** «29 nov., 10:18» */
export const when = (iso: string) => WHEN.format(new Date(iso));
/** «29 nov. 2026» */
export const onDay = (iso: string) => DAY.format(new Date(iso));
export const dayTime = (iso: string) => `${onDay(iso)}, ${TIME.format(new Date(iso))}`;

export function payText(p: PaymentView): string {
  const option = p.walletBrand ?? p.method;
  return `${PAY_OPTIONS.find((o) => o.value === option)?.label ?? 'Pasarela'} S/ ${p.amount}`;
}
/** «Efectivo S/ 50.00 y Yape S/ 21.30» */
export function paysText(payments: readonly PaymentView[]): string {
  const all = payments.map(payText);
  return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} y ${all.at(-1) ?? ''}`;
}

export const eventName = (e: TrackingEvent): string =>
  e.packageLabel === null
    ? SHIPMENT_STATUS[e.status as ShipmentStatus].label
    : PACKAGE_STATUS[e.status as PackageStatus];

export const sizeText = (d: { lengthCm: number; widthCm: number; heightCm: number } | null) =>
  d ? `${d.lengthCm}×${d.widthCm}×${d.heightCm} cm` : null;

/** El código del envío de un código dictado o de la etiqueta de un bulto; null si no es de una encomienda. */
export function searchCode(raw: string): string | null {
  const text = raw.trim();
  return parsePackageLabel(text)?.code ?? null;
}

/** El envío sigue abierto: ni entregado, ni devuelto, ni anulado. */
export const isOpen = (s: Shipment) => !['DELIVERED', 'RETURNED', 'CANCELLED'].includes(s.status);

/** Qué se puede hacer según dónde están los bultos (la API decide al final). */
export function closing(s: Shipment): { canReturn: boolean; canCancel: boolean; why: string | null } {
  if (!isOpen(s)) return { canReturn: false, canCancel: false, why: null };
  const pending = s.packages.filter((p) => p.status !== 'LOST');
  const places = new Set(pending.map((p) => p.warehouse?.id ?? ''));
  const stored = pending.length > 0 && pending.every((p) => p.status === 'STORED');
  const canReturn = stored && places.size === 1;
  const why = canReturn
    ? null
    : pending.some((p) => p.status === 'IN_TRANSIT')
      ? 'va en camino'
      : pending.some((p) => p.status === 'MISSING')
        ? 'falta un bulto'
        : 'sus bultos no están juntos';
  return { canReturn, canCancel: s.status === 'RECEIVED' && canReturn, why };
}

// ---------------------------------------------------------------------------------------------------------------
// Impresos
// ---------------------------------------------------------------------------------------------------------------

export const PRINT_KINDS = ['etiquetas', 'constancia'] as const;
export type PrintKind = (typeof PRINT_KINDS)[number];
export const PRINT_FORMATS = [
  { value: '80', label: 'Térmica 80 mm' },
  { value: 'a4', label: 'Hoja A4' },
] as const;
export type ParcelPrintFormat = (typeof PRINT_FORMATS)[number]['value'];
export const isPrintKind = (v: string | null): v is PrintKind => PRINT_KINDS.some((k) => k === v);

export const printHref = (shipmentId: string, kind: PrintKind) =>
  `/panel/encomiendas/imprimir?encomienda=${shipmentId}&que=${kind}`;

/** El formato de esta caja para cada impreso, recordado en el equipo. */
const FORMAT_KEY = (kind: PrintKind) => `yebo.${kind}.formato`;
export function rememberFormat(kind: PrintKind, format: ParcelPrintFormat): void {
  try {
    window.localStorage.setItem(FORMAT_KEY(kind), format);
  } catch {
    // Sin almacenamiento (modo privado): se elige cada vez.
  }
}
export function rememberedFormat(kind: PrintKind): ParcelPrintFormat {
  try {
    return window.localStorage.getItem(FORMAT_KEY(kind)) === 'a4' ? 'a4' : '80';
  } catch {
    return '80';
  }
}

export const LABELS_PER_SHEET = 6;
export function sheets<T>(items: readonly T[], size = LABELS_PER_SHEET): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
}
