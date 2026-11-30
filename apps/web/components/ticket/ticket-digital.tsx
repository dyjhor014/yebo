import { ticketLabel, type TicketFace } from '@yebo/contracts';
import {
  TICKET_NOTE,
  ticketDay,
  ticketDocument,
  ticketDuration,
  ticketInfant,
  ticketModality,
  ticketPassenger,
  ticketTime,
  ticketVehicleLabel,
} from '@/lib/ticket-format';
import {
  BrandLogo,
  EXACT,
  Field,
  LINE,
  MUTED,
  Operator,
  Pill,
  Qr,
  RouteArrow,
  citySize,
} from './ticket-parts';

/** Boleto digital: horizontal con espacio (900 px) y, si no, el modo celular. Según su contenedor, no la ventana. */
export function TicketDigital({ t, logo }: { t: TicketFace; logo: string | null }) {
  return (
    <div className="@container">
      <div className="hidden @min-[56.25rem]:block">
        <Wide t={t} logo={logo} />
      </div>
      <div className="mx-auto max-w-[30rem] @min-[56.25rem]:hidden">
        <Phone t={t} logo={logo} />
      </div>
    </div>
  );
}

function Wide({ t, logo }: { t: TicketFace; logo: string | null }) {
  const infant = ticketInfant(t);
  const city = citySize([t.origin, t.destination], ['text-[2rem]', 'text-2xl', 'text-lg']);
  const row = 'grid grid-cols-[1.5fr_1fr_1.7fr_1.2fr] gap-4';
  return (
    <article
      aria-label={`Boleto ${ticketLabel(t.code)}`}
      className={`flex overflow-hidden rounded-[18px] bg-[#f3f6f5] text-[#101d2b] ${EXACT}`}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-5 bg-[#101d2b] px-7 py-5 text-white">
          <BrandLogo size={46} name="#f3f6f5" slogan="#16c7b2" />
          <Operator t={t} logo={logo} />
          <span className="flex flex-col items-end gap-1.5">
            <Pill t={t} />
            <span className="text-[0.8125rem] font-semibold whitespace-nowrap text-[#16c7b2]">
              {ticketModality(t)}
            </span>
          </span>
        </header>
        <div className="flex flex-col gap-4 px-7 pt-6 pb-5">
          <div className="grid grid-cols-[minmax(0,auto)_minmax(60px,1fr)_minmax(0,auto)] items-center gap-5">
            <p>
              <span className={`block text-[0.8125rem] font-semibold ${MUTED}`}>Sube en</span>
              <strong className={`font-display leading-tight font-extrabold tracking-[-0.02em] ${city}`}>
                {t.origin}
              </strong>
            </p>
            <RouteArrow />
            <p className="text-right">
              <span className={`block text-[0.8125rem] font-semibold ${MUTED}`}>Baja en</span>
              <strong className={`font-display leading-tight font-extrabold tracking-[-0.02em] ${city}`}>
                {t.destination}
              </strong>
            </p>
          </div>
          <dl className={row}>
            <Field label="Salida" large>
              {ticketDay(t.departureLocal, { upper: true })}
            </Field>
            <Field label="Hora" large>
              {ticketTime(t.departureLocal)}
            </Field>
            {t.arrivalLocal && (
              <Field label="Llegada estimada" large>
                {ticketDay(t.arrivalLocal, { year: false, upper: true })}, {ticketTime(t.arrivalLocal)}
              </Field>
            )}
            {t.durationMinutes !== null && (
              <Field label="Duración" large>
                {ticketDuration(t.durationMinutes)}
              </Field>
            )}
          </dl>
          <dl className={`${row} border-t pt-4 ${LINE}`}>
            <Field label="Pasajero" large>
              {ticketPassenger(t)}
              <span className="block font-sans text-sm font-medium text-[#263747]">{ticketDocument(t)}</span>
            </Field>
            <Field label="Lugar" large>
              {t.place}
            </Field>
            {t.vehicle && (
              <Field label={ticketVehicleLabel(t)} large>
                {t.vehicle.name}
              </Field>
            )}
            {infant && (
              <Field label="Infante en brazos" large>
                {infant}
              </Field>
            )}
          </dl>
          <dl className={`${row} border-t pt-4 ${LINE}`}>
            <Field label="Operador">{t.company.legalName}</Field>
            <Field label="Reserva">{t.bookingCode}</Field>
            <Field label="Emisión">
              {ticketDay(t.issuedLocal, { weekday: false })}, {ticketTime(t.issuedLocal)}
            </Field>
            <Field label="Pagado">S/ {t.amount}</Field>
          </dl>
          <p className="text-sm font-medium text-[#263747]">{TICKET_NOTE}</p>
        </div>
      </div>
      <aside
        aria-label="Código de embarque"
        className="flex w-[280px] shrink-0 flex-col items-center justify-center gap-3.5 border-l-2 border-dashed border-[#8a949c] bg-[#101d2b] px-6 py-6 text-center"
      >
        <span className="overflow-hidden rounded-[14px] bg-white">
          <Qr value={t.qr} className="size-[224px]" />
        </span>
        <strong className="font-display text-[1.1875rem] font-extrabold tracking-[0.02em] whitespace-nowrap text-white">
          {ticketLabel(t.code)}
        </strong>
        {t.qr && <span className="text-sm font-semibold text-[#c5f36b]">Código para el embarque</span>}
      </aside>
    </article>
  );
}

function Phone({ t, logo }: { t: TicketFace; logo: string | null }) {
  const infant = ticketInfant(t);
  const city = citySize([t.origin, t.destination], ['text-[2.375rem]', 'text-[1.75rem]', 'text-xl']);
  return (
    <article
      aria-label={`Boleto ${ticketLabel(t.code)}`}
      className={`flex flex-col overflow-hidden bg-[#f3f6f5] text-[#101d2b] ${EXACT}`}
    >
      <header className="flex flex-col gap-4 rounded-b-[28px] bg-[#101d2b] px-6 pt-6 pb-7 text-white">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <BrandLogo size={44} name="#f3f6f5" slogan="#16c7b2" />
          <Pill t={t} />
        </div>
        <div className="flex items-center justify-between gap-3">
          <Operator t={t} logo={logo} />
          <span className="shrink-0 text-[0.8125rem] font-semibold text-[#16c7b2]">
            {t.modality === 'RIVER' ? 'Fluvial' : 'Terrestre'}
          </span>
        </div>
        <p className="flex flex-col gap-2">
          <span className="sr-only">De </span>
          <strong className={`font-display leading-[1.05] font-extrabold tracking-[-0.03em] ${city}`}>
            {t.origin}
          </strong>
          <svg width="24" height="54" viewBox="0 0 24 54" aria-hidden="true" fill="none">
            <circle cx="12" cy="8" r="7" fill="#c5f36b" />
            <path
              d="M12 22V38"
              stroke="#16c7b2"
              strokeWidth="4"
              strokeLinecap="round"
              strokeDasharray="1 9"
            />
            <path
              d="M3 41l9 9 9-9"
              stroke="#16c7b2"
              strokeWidth="4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="sr-only"> a </span>
          <strong className={`font-display leading-[1.05] font-extrabold tracking-[-0.03em] ${city}`}>
            {t.destination}
          </strong>
        </p>
      </header>
      <div className="flex flex-col gap-4 px-6 pt-5 pb-7">
        <dl className="grid grid-cols-[1.4fr_0.8fr_1fr] gap-3">
          <Field label="Salida" large>
            {ticketDay(t.departureLocal, { year: false, upper: true })}
          </Field>
          <Field label="Hora" large>
            {ticketTime(t.departureLocal)}
          </Field>
          {t.durationMinutes !== null && (
            <Field label="Duración" large>
              {ticketDuration(t.durationMinutes)}
            </Field>
          )}
        </dl>
        <dl className={`grid grid-cols-2 gap-3 border-t pt-4 ${LINE}`}>
          <Field label="Pasajero" large className="col-span-2">
            {ticketPassenger(t)}
            <span className="block font-sans text-sm font-medium text-[#263747]">
              {ticketDocument(t)}
              {infant && ` · con ${infant}, en brazos`}
            </span>
          </Field>
          <Field label="Lugar" large>
            {t.place}
          </Field>
          {t.vehicle && (
            <Field label={ticketVehicleLabel(t)} large>
              {t.vehicle.name}
            </Field>
          )}
        </dl>
        <div className="flex flex-col items-center gap-2.5 rounded-[20px] bg-white p-4 text-center">
          <Qr value={t.qr} className="aspect-square w-full max-w-[300px]" />
          <strong className="font-display text-[1.375rem] font-extrabold tracking-[0.02em]">
            {ticketLabel(t.code)}
          </strong>
          {t.qr && (
            <span className="text-sm font-medium text-[#263747]">
              Muestra este código y tu documento al embarcar. Sube el brillo de la pantalla.
            </span>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-3">
          <Field label="Reserva">{t.bookingCode}</Field>
          <Field label="Pagado">S/ {t.amount}</Field>
        </dl>
        <p className={`text-[0.8125rem] font-medium ${MUTED}`}>
          Operador: {t.company.legalName}. No es comprobante de pago.
        </p>
      </div>
    </article>
  );
}
