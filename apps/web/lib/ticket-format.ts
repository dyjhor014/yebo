import { DOC_TYPE_NAME, type TicketFace, type TicketStatus } from '@yebo/contracts';

/** Textos del boleto (8.6b), iguales en el digital, el PDF y las térmicas. Fechas locales `AAAA-MM-DDTHH:mm`. */

const DAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const ticketTime = (local: string): string => local.slice(11, 16);

/** «lun 30 nov 2026» (o sin el año). */
export function ticketDay(local: string, { year = true, upper = false, weekday = true } = {}): string {
  const [y, m, d] = local.slice(0, 10).split('-').map(Number) as [number, number, number];
  const dow = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? '';
  const text = `${weekday ? `${dow} ` : ''}${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`;
  return upper ? cap(text) : text;
}

/** «≈ 36 h», «≈ 1 h 30 min», «≈ 45 min». */
export function ticketDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `≈ ${[h > 0 && `${h} h`, (m > 0 || h === 0) && `${m} min`].filter(Boolean).join(' ')}`;
}

export const ticketPassenger = (t: TicketFace): string =>
  `${t.passenger.givenNames} ${t.passenger.lastNames}`;
/** «Partida de nacimiento» y los nombres largos no caben en un boleto. */
const DOC_SHORT: Partial<Record<TicketFace['passenger']['docType'], string>> = {
  CE: 'CE',
  CPP: 'CPP',
  BIRTH_CERT: 'Partida',
};
export const docShort = (type: TicketFace['passenger']['docType']): string =>
  DOC_SHORT[type] ?? DOC_TYPE_NAME[type];
export const ticketDocument = (t: TicketFace): string =>
  `${docShort(t.passenger.docType)} ${t.passenger.docNumberMasked}`;

const age = (years: number) => (years === 0 ? 'menos de 1 año' : years === 1 ? '1 año' : `${years} años`);
export const ticketInfant = (t: TicketFace): string | null =>
  t.infant && `${t.infant.givenNames}, ${age(t.infant.age)}`;

export const ticketModality = (t: TicketFace): string =>
  t.modality === 'RIVER' ? 'Transporte fluvial' : 'Transporte terrestre';
export const ticketVehicleLabel = (t: TicketFace): string => (t.modality === 'RIVER' ? 'Embarcación' : 'Bus');

export const TICKET_STATUS: Record<TicketStatus, string> = {
  ISSUED: 'Confirmado',
  CHECKED_IN: 'Registrado',
  BOARDED: 'Embarcado',
  COMPLETED: 'Viajó',
  NO_SHOW: 'No presentado',
  CANCELLED: 'Anulado',
  REFUNDED: 'Reembolsado',
  EXCHANGED: 'Cambiado',
};
export const ticketStatus = (t: TicketFace): string =>
  t.tripCancelled ? 'Viaje cancelado' : TICKET_STATUS[t.status];

export const TICKET_NOTE =
  'Presenta tu boleto y tu documento de identidad al personal de embarque. No es comprobante de pago.';

/** Paradas del PDF: con muchas, la de subida, la de bajada y cuántas hay en medio (para que quepan en una hoja). */
export const MAX_STOPS = 6;
export function ticketStops(t: TicketFace): { stops: TicketFace['stops']; hidden: number } {
  if (t.stops.length <= MAX_STOPS) return { stops: t.stops, hidden: 0 };
  return {
    stops: [...t.stops.slice(0, MAX_STOPS - 1), ...t.stops.slice(-1)],
    hidden: t.stops.length - MAX_STOPS,
  };
}
