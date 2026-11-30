/** Formatos de la página de boletos del panel (8.6b). */
export const TICKET_FORMATS = [
  { value: 'digital', label: 'Digital y enlace' },
  { value: 'a4', label: 'PDF A4' },
  { value: '80', label: 'Térmica 80 mm' },
  { value: '58', label: 'Térmica 58 mm' },
] as const;
export type TicketFormat = (typeof TICKET_FORMATS)[number]['value'];
export const isTicketFormat = (v: string | null): v is TicketFormat =>
  TICKET_FORMATS.some((f) => f.value === v);

/** Los boletos vigentes de una reserva o, con `ticket`, solo ese. */
export function ticketsHref(booking: string, ticket: string | undefined, format: TicketFormat): string {
  return `/panel/boletos?reserva=${booking}${ticket ? `&boleto=${ticket}` : ''}&formato=${format}`;
}

/** Ancho del rollo de esta caja: se recuerda en el equipo, y «Térmica» abre el último usado. */
const ROLL_KEY = 'yebo.rollo';
export function rememberRoll(format: TicketFormat): void {
  if (format !== '80' && format !== '58') return;
  try {
    window.localStorage.setItem(ROLL_KEY, format);
  } catch {
    // Sin almacenamiento (modo privado): se elige cada vez.
  }
}
export function rememberedRoll(): '80' | '58' | null {
  try {
    const v = window.localStorage.getItem(ROLL_KEY);
    return v === '80' || v === '58' ? v : null;
  } catch {
    return null;
  }
}
