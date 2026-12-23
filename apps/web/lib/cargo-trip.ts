import { CARGO_ITEM_KIND_NAME, type TripCargo, type TripCargoLine } from '@yebo/contracts';
import { bar, type Bar } from './cargo-assign';
import { groups, lower, renglones, totalKilos } from './cargo-format';
import type { ShipmentTone } from './shipment-format';

/** Fase 10.5c · La carga de un viaje: qué sube y qué baja en cada parada, en «Salidas» y en el celular del muelle. */
export type TripCargoStop = TripCargo['stops'][number];

/** «Camión ABC-123», «Excavadora sobre orugas» o «Sacos de arroz · 120 unidades». */
export const cargoName = (l: TripCargoLine) =>
  l.plate
    ? `${CARGO_ITEM_KIND_NAME[l.kind]} ${l.plate}`
    : l.quantity > 1
      ? `${l.description} · ${groups(String(l.quantity))} unidades`
      : l.description;
/** Cómo reconocerlo: «Volvo FMX blanco» o «Maquinaria pesada». */
export const cargoLook = (l: TripCargoLine) =>
  l.vehicle
    ? [l.vehicle.brand, l.vehicle.model, l.vehicle.color.toLowerCase()].filter(Boolean).join(' ')
    : CARGO_ITEM_KIND_NAME[l.kind];
/** Su espacio («V3») o, sin espacios, su zona. */
export const cargoPlace = (l: TripCargoLine) => l.slotCodes.join(', ') || l.zoneName;

const weightOf = (l: TripCargoLine) => ({ quantity: 1, unitWeightKg: l.totalWeightKg });
export const linesKilos = (lines: readonly TripCargoLine[]) => totalKilos(lines.map(weightOf));

export const isPending = (l: TripCargoLine) => l.status === 'PLANNED';
export const stopAt = (t: TripCargo, seq: number) => t.stops.find((s) => s.seq === seq);
const departed = (t: TripCargo, seq: number) => Boolean(stopAt(t, seq)?.departedAt);
const arrived = (t: TripCargo, seq: number) => Boolean(stopAt(t, seq)?.arrivedAt);

export function cargoState(t: TripCargo, l: TripCargoLine): { label: string; tone: ShipmentTone } {
  if (l.unloadedAt) return { label: 'Descargado', tone: 'ok' };
  if (l.loadedAt) {
    if (arrived(t, l.toSeq)) return { label: 'Por bajar', tone: 'warn' };
    return departed(t, l.fromSeq) ? { label: 'En viaje', tone: 'ok' } : { label: 'Cargado', tone: 'ok' };
  }
  return isPending(l) ? { label: 'Espera aprobación', tone: 'warn' } : { label: 'Por cargar', tone: 'warn' };
}

export const allLines = (t: TripCargo) => t.stops.flatMap((s) => s.load);

/** La parada donde está el viaje por salir: ahí se carga. Null si va en camino o ya terminó. */
export const loadingStop = (t: TripCargo): TripCargoStop | null =>
  t.trip.status === 'OPEN_FOR_SALE' || t.trip.status === 'DEPARTED'
    ? (t.stops.slice(0, -1).find((s, i) => !s.departedAt && (i === 0 || s.arrivedAt !== null)) ?? null)
    : null;

/** Lo que ya se puede bajar: las paradas donde el viaje llegó, con lo que de verdad subió. */
export const unloadingStops = (t: TripCargo): TripCargoStop[] =>
  t.stops
    .filter((s) => s.arrivedAt !== null)
    .map((s) => ({ ...s, unload: s.unload.filter((l) => l.loadedAt) }))
    .filter((s) => s.unload.length > 0);

export type CargoTable = { key: string; side: 'load' | 'unload'; stop: string; lines: TripCargoLine[] };
/** Las tablas de «Salidas»: lo que sube en las paradas por salir y lo que va a bordo (o ya bajó), por su destino. */
export function cargoTables(t: TripCargo): CargoTable[] {
  const up = t.stops
    .filter((s) => !s.departedAt && s.load.length > 0)
    .map((s) => ({ key: `up-${s.seq}`, side: 'load' as const, stop: s.name, lines: s.load }));
  const down = t.stops
    .map((s) => ({
      key: `down-${s.seq}`,
      side: 'unload' as const,
      stop: s.name,
      lines: s.unload.filter((l) => l.loadedAt && departed(t, l.fromSeq)),
    }))
    .filter((g) => g.lines.length > 0);
  return [...up, ...down];
}

/** Al salir de una parada: lo cargado sale; lo demás pierde su lugar (F10-Q11). */
export function leaving(t: TripCargo, seq: number) {
  const here = stopAt(t, seq)?.load ?? [];
  const left = here.filter((l) => !l.loadedAt);
  return {
    going: here.filter((l) => l.loadedAt),
    unloaded: left.filter((l) => !isPending(l)),
    pending: left.filter(isPending),
    left,
  };
}

const list = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names.at(-1) ?? ''}`;
/** «Excavadora (YC-…) no está cargada»… dicho sin género: «sin cargar: …». */
export const namesOf = (lines: readonly TripCargoLine[]) =>
  list(lines.map((l) => `${cargoName(l)} (${l.orderLabel})`));

export const leaveButton = (left: number) =>
  left === 0 ? 'Registrar salida' : `Salir sin ${renglones(left)}`;

/** «2 de 4 renglones cargados» */
export const progress = (done: number, total: number, what: 'cargado' | 'descargado') =>
  `${done} de ${renglones(total)} ${total === 1 ? what : `${what}s`}`;

/** Lo que falta en la parada después de cargar uno. */
export function remaining(stop: TripCargoStop): string {
  const wait = stop.load.filter((l) => !l.loadedAt && isPending(l)).length;
  const rest = stop.load.filter((l) => !l.loadedAt && !isPending(l)).length;
  const falta = rest === 0 ? '' : `${rest === 1 ? 'Falta' : 'Faltan'} ${renglones(rest)} por cargar`;
  const espera = wait === 0 ? '' : `${wait === 1 ? '1 espera' : `${wait} esperan`} aprobación`;
  if (!falta && !espera) return 'Está cargado todo lo que sube aquí.';
  return `${[falta, espera].filter(Boolean).join(' y ')}.`;
}

/** Lo que queda de peso en cada zona con carga. */
export const weightBars = (t: TripCargo): Bar[] =>
  t.zones.map((z) => {
    const b = bar({
      dimension: 'WEIGHT_KG',
      capacity: z.capacityKg,
      used: z.usedKg,
      own: 0,
      tightest: z.tightest,
    });
    return { ...b, key: z.code, label: `${z.name} · ${lower(b.label)}` };
  });

/** Adelante, atrás y los dos lados: el orden en que se piden las fotos de un vehículo. */
export const PHOTO_SIDES = ['Adelante', 'Atrás', 'Lado izquierdo', 'Lado derecho'] as const;

export const loadHref = (tripId: string, side: 'cargar' | 'descargar' = 'cargar') =>
  `/panel/salidas/cargar?viaje=${tripId}${side === 'descargar' ? '&hacer=descargar' : ''}`;
