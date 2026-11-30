import type { Booking, BookingItem, BookingPlace, DeskBoard, DeskTrip } from '@yebo/contracts';
import { cents, placeLabel } from './sale-draft';

/** Cambio de boleto en el panel (8.6b): los lugares del viaje nuevo y lo que pasa con el precio. */

export type ExchangeOption = {
  value: string;
  label: string;
  place: BookingPlace;
  /** Precio del pasaje en céntimos (con el cobro de su infante). */
  price: number;
};

const NATURAL = new Intl.Collator('es', { numeric: true });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Lugares que se pueden elegir: libres y con tarifa, y el suyo actual si es el mismo viaje (p. ej., cambia de tramo). */
export function exchangeOptions(board: DeskBoard, booking: Booking, item: BookingItem): ExchangeOption[] {
  const same = board.tripId === booking.trip.id;
  const infant = cents(item.infantAmount) ?? 0;
  const own = ' (su lugar actual)';
  const out: ExchangeOption[] = [];
  for (const zone of board.zones) {
    const places = [...zone.places].sort((a, b) => NATURAL.compare(a.code, b.code));
    for (const p of places) {
      const mine = same && p.code === item.resourceCode;
      if (p.price === null || (!p.free && !mine)) continue;
      const price = (cents(p.price) ?? 0) + infant;
      out.push({
        value: `r:${p.code}`,
        label: `${cap(placeLabel(p))}${mine ? own : ''}`,
        place: { resourceCode: p.code },
        price,
      });
    }
    const mine = same && item.resourceCode === null && zone.code === item.zoneCode;
    if (zone.pooled && zone.pooled.price !== null && (zone.pooled.free > 0 || mine)) {
      out.push({
        value: `z:${zone.code}`,
        label: `${zone.name}${mine ? own : ''}`,
        place: { zoneCode: zone.code },
        price: (cents(zone.pooled.price) ?? 0) + infant,
      });
    }
  }
  return out;
}

/** El mismo viaje, tramo y lugar: no hay nada que cambiar. */
export const isSamePlace = (
  booking: Booking,
  item: BookingItem,
  next: { tripId: string; fromSeq: number; toSeq: number; place: BookingPlace },
): boolean =>
  next.tripId === booking.trip.id &&
  next.fromSeq === booking.fromSeq &&
  next.toSeq === booking.toSeq &&
  ('resourceCode' in next.place
    ? next.place.resourceCode === item.resourceCode
    : next.place.zoneCode === item.zoneCode && item.resourceCode === null);

/** Los que suben y bajan en cada viaje, abiertos para ese canal. */
export const boardable = (t: DeskTrip) => t.stops.filter((s) => s.allowsBoarding && !s.closed);
export const alightable = (t: DeskTrip, fromSeq: number) =>
  t.stops.filter((s) => s.seq > fromSeq && s.allowsAlighting);

// ---------------------------------------------------------------------------------------------------------------
// Lista de reservas
// ---------------------------------------------------------------------------------------------------------------

export function bookingPeople(b: Booking): string {
  const [first] = b.items;
  if (!first) return '';
  const name = `${first.passenger.givenNames} ${first.passenger.lastNames}`;
  return b.items.length > 1 ? `${name} y ${b.items.length - 1} más` : name;
}

/** Minutos que le quedan a una retención (0 si venció). */
export function holdMinutesLeft(b: Booking, now: number): number {
  if (b.status !== 'HOLD' || !b.holdExpiresAt) return 0;
  return Math.max(0, Math.ceil((Date.parse(b.holdExpiresAt) - now) / 60_000));
}
