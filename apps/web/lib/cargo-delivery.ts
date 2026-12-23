import { isVehicleKind, type CargoItem, type CargoItemKind, type CargoOrder } from '@yebo/contracts';
import { lineName, lower, renglones, totalKilos } from './cargo-format';

/** Fase 10.5d · Textos para entregar la carga. */
const ARTICLE: Partial<Record<CargoItemKind, 'la' | 'el'>> = {
  MOTORCYCLE: 'la',
  PICKUP: 'la',
  CAR: 'el',
  TRUCK: 'el',
  TRACTOR: 'el',
};
const KIND: Partial<Record<CargoItemKind, string>> = {
  MOTORCYCLE: 'moto',
  PICKUP: 'camioneta',
  CAR: 'auto',
  TRUCK: 'camión',
  TRACTOR: 'tractor',
};
const look = (l: CargoItem) =>
  l.vehicle
    ? [l.vehicle.brand, l.vehicle.model, l.vehicle.color.toLowerCase()].filter(Boolean).join(' ')
    : '';

export const vehicleLines = (o: CargoOrder) => o.lines.filter((l) => isVehicleKind(l.kind));

/** «Placa de la camioneta»; con varios vehículos, además cuál es: «Placa del camión Volvo FH rojo». */
export function plateLabel(l: CargoItem, several: boolean): string {
  const what = `${ARTICLE[l.kind] === 'la' ? 'de la' : 'del'} ${KIND[l.kind] ?? 'vehículo'}`;
  return `Placa ${what}${several ? ` ${look(l)} (renglón ${l.seq})` : ''}`;
}
/** Qué se entrega, sin la placa: quien entrega escribe la que ve. */
export function orderLook(o: CargoOrder): string {
  const [first] = o.lines;
  const what = o.lines.length === 1 && first ? look(first) || lineName(first) : renglones(o.lines.length);
  return `${what} · ${totalKilos(o.lines)}`;
}
/** «Entregar la camioneta» o «Entregar los 2 renglones». */
export function deliverLabel(o: CargoOrder): string {
  const [first] = o.lines;
  if (o.lines.length !== 1 || !first) return `Entregar los ${o.lines.length} renglones`;
  const article = ARTICLE[first.kind];
  return article ? `Entregar ${article} ${KIND[first.kind] ?? ''}` : 'Entregar la carga';
}

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' });
const dayOf = (d: Date) => Date.parse(`${DAY.format(d)}T00:00:00Z`) / 86_400_000;
/** «Hoy», «1 día» o «3 días», por días del calendario de Lima. */
export function waitText(since: string | null, now = new Date()): string {
  if (!since) return '—';
  const days = Math.max(0, dayOf(now) - dayOf(new Date(since)));
  return days === 0 ? 'Hoy' : days === 1 ? '1 día' : `${days} días`;
}

/** Por qué la API no entregó, con lo que toca hacer. `sender`: lo resuelve el remitente autorizando a alguien. */
export function refusal(message: string): { text: string; sender: boolean } {
  const other = /^La placa (\S+) no es de este pedido/.exec(message)?.[1];
  if (other)
    return {
      text: `La placa ${other} no es la del pedido. No se entregó. Revisa el vehículo antes de intentarlo otra vez.`,
      sender: false,
    };
  if (message.startsWith('El documento no es el del consignatario'))
    return {
      text: 'Ese documento no es el del consignatario ni el de una persona autorizada. No se entregó. El remitente puede autorizar a alguien más con su documento.',
      sender: true,
    };
  return { text: message, sender: false };
}

/** Dónde se tomó cada foto: al cargar cada renglón o al entregar. */
export function photoGroups(o: CargoOrder): { title: string; ids: string[] }[] {
  const groups = o.assignments
    .map((a) => {
      const line = o.lines.find((l) => l.seq === a.itemSeq);
      return {
        title: `Al cargar: ${line ? lower(lineName(line)) : `renglón ${a.itemSeq}`}, ${a.trip.code}`,
        ids: o.evidence.filter((e) => e.assignmentId === a.id).map((e) => e.id),
      };
    })
    .reverse();
  return [
    ...groups,
    { title: 'Al entregar', ids: o.evidence.filter((e) => e.deliveryId !== null).map((e) => e.id) },
  ].filter((g) => g.ids.length > 0);
}
