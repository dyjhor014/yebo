import { ticketLabel, type TicketFace } from '@yebo/contracts';
import { useEffect, useRef, type ReactNode } from 'react';
import {
  TICKET_NOTE,
  ticketDay,
  ticketDocument,
  ticketDuration,
  ticketInfant,
  ticketModality,
  ticketPassenger,
  ticketStatus,
  ticketStops,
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

export type PrintFormat = 'a4' | '80' | '58';

/** Alto del rollo de 58 mm mientras no se mide (sus textos largos lo alargan). */
const ROLL_58_MM = 200;
const PX_PER_MM = 96 / 25.4;

/**
 * Los boletos en hojas: una por boleto. La página que los usa oculta lo demás al imprimir (`print:hidden`). El rollo de
 * 58 mm tiene el alto que pida el boleto más largo: la vista previa lo mide (`onHeight`) y la impresión lo usa.
 */
export function PrintSheets({
  tickets,
  format,
  logo,
  rollMm = ROLL_58_MM,
  onHeight,
}: {
  tickets: TicketFace[];
  format: PrintFormat;
  logo: string | null;
  rollMm?: number;
  onHeight?: (mm: number) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el || !onHeight || format !== '58') return;
    const measure = () => {
      const tallest = Math.max(0, ...[...el.children].map((c) => (c as HTMLElement).offsetHeight));
      if (tallest > 0) onHeight(Math.max(ROLL_58_MM, Math.ceil(tallest / PX_PER_MM) + 2));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [format, onHeight, tickets]);
  const size = { a4: 'A4', '80': '80mm 176mm', '58': `58mm ${rollMm}mm` }[format];
  return (
    <>
      <style>{`@page{size:${size};margin:0}@media print{html,body{background:#fff!important}}`}</style>
      <div ref={root}>
        {tickets.map((t) => (
          <div
            key={t.code}
            className="mx-auto mb-6 w-max break-after-page bg-white last:break-after-auto print:mb-0"
          >
            {format === 'a4' ? (
              <A4 t={t} logo={logo} />
            ) : format === '80' ? (
              <Roll80 t={t} />
            ) : (
              <Roll58 t={t} />
            )}
          </div>
        ))}
      </div>
    </>
  );
}

/** Hoja A4. Con nombres muy largos, lo que sobra pasa a una segunda hoja: nada se corta. */
function A4({ t, logo }: { t: TicketFace; logo: string | null }) {
  const infant = ticketInfant(t);
  const { stops, hidden } = ticketStops(t);
  const city = citySize([t.origin, t.destination], ['text-[1.8125rem]', 'text-xl', 'text-base']);
  const g3 = 'grid grid-cols-[1.35fr_1fr_1fr] gap-3.5';
  const when = (local: string | null) => (local === null ? '' : `${ticketDay(local)}, ${ticketTime(local)}`);
  return (
    <div
      className={`flex min-h-[296mm] w-[210mm] flex-col gap-[20px] bg-white p-[47px] text-[15px] leading-[22px] text-[#101d2b] ${EXACT}`}
    >
      <article
        aria-label={`Boleto ${ticketLabel(t.code)}`}
        className={`flex shrink-0 overflow-hidden rounded-[18px] border bg-[#f3f6f5] ${LINE}`}
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex flex-col gap-3.5 bg-[#101d2b] px-6 py-5 text-white">
            <div className="flex items-center justify-between gap-3">
              <BrandLogo size={50} name="#f3f6f5" slogan="#16c7b2" />
              <Pill t={t} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <Operator t={t} logo={logo} className="text-[17px]" />
              <span className="shrink-0 text-sm font-semibold text-[#16c7b2]">{ticketModality(t)}</span>
            </div>
          </header>
          <div className="flex flex-col gap-4 px-6 py-[22px]">
            <div className="grid grid-cols-[minmax(0,auto)_minmax(40px,1fr)_minmax(0,auto)] items-center gap-3.5">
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
            <dl className={g3}>
              <Field label="Salida" large>
                {ticketDay(t.departureLocal, { upper: true })}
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
            <dl className={`${g3} border-t pt-4 ${LINE}`}>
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
            </dl>
            <dl className={`${g3} border-t pt-4 ${LINE}`}>
              {t.vehicle && <Field label={ticketVehicleLabel(t)}>{t.vehicle.name}</Field>}
              <Field label="Reserva">{t.bookingCode}</Field>
              <Field label="Pagado">S/ {t.amount}</Field>
            </dl>
          </div>
        </div>
        <aside
          aria-label="Código de embarque"
          className="flex w-[214px] shrink-0 flex-col items-center justify-center gap-3.5 border-l-2 border-dashed border-[#8a949c] bg-[#101d2b] px-3.5 py-5 text-center"
        >
          <span className="overflow-hidden rounded-xl bg-white">
            <Qr value={t.qr} className="size-[178px]" />
          </span>
          <strong className="font-display text-lg font-extrabold whitespace-nowrap text-white">
            {ticketLabel(t.code)}
          </strong>
          {t.qr && <span className="text-sm font-semibold text-[#c5f36b]">Código para el embarque</span>}
        </aside>
      </article>
      <p className={`flex items-center gap-3 text-[13px] ${MUTED}`}>
        <span className="flex-1 border-t-2 border-dashed border-[#8a949c]" />
        Corta aquí o lleva la hoja completa
        <span className="flex-1 border-t-2 border-dashed border-[#8a949c]" />
      </p>
      <h2 className="font-display text-[22px] font-extrabold">Tu viaje, horas programadas</h2>
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b-2 border-[#101d2b]">
            <th scope="col" className="px-2.5 py-1.5">
              Parada
            </th>
            <th scope="col" className="px-2.5 py-1.5">
              Llegada
            </th>
            <th scope="col" className="px-2.5 py-1.5">
              Salida
            </th>
          </tr>
        </thead>
        <tbody>
          {stops.map((s, i) => (
            <tr key={s.seq} className={`break-inside-avoid border-b ${LINE}`}>
              <td className="px-2.5 py-1.5">
                {i === 0 || i === stops.length - 1 ? (
                  <>
                    <strong>{s.name}</strong> ({i === 0 ? 'subes aquí' : 'bajas aquí'})
                  </>
                ) : (
                  s.name
                )}
                {hidden > 0 && i === stops.length - 1 && (
                  <span className={`block text-[13px] ${MUTED}`}>antes, {hidden} paradas más</span>
                )}
              </td>
              <td className="px-2.5 py-1.5">{when(s.arrivalLocal)}</td>
              <td className="px-2.5 py-1.5">{when(s.departureLocal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-3.5">
        <Field label="Operador">
          {t.company.legalName} · RUC {t.company.taxId}
        </Field>
        {t.vehicle && (
          <Field label={ticketVehicleLabel(t)}>
            {t.vehicle.name}
            {t.vehicle.registration && ` · ${t.vehicle.registration}`}
          </Field>
        )}
        <Field label="Viaje">{t.tripCode}</Field>
        <Field label="Vendido en">
          {t.channelName}, {ticketDay(t.issuedLocal, { weekday: false })}, {ticketTime(t.issuedLocal)}
        </Field>
      </dl>
      <p>
        Presenta este boleto, impreso o en el celular, y tu documento de identidad al personal de embarque.
        Los cambios y las anulaciones se piden antes de la hora de salida. No es comprobante de pago.
      </p>
      <footer className={`mt-auto flex items-center justify-between border-t pt-3.5 ${LINE}`}>
        <BrandLogo size={44} name="#101d2b" slogan="#0b6b61" />
        <span className={`text-[13px] ${MUTED}`}>{t.company.tradeName} vende con YEBO</span>
      </footer>
    </div>
  );
}

/** Texto de una térmica: en negro y de 12 px o más (la de 203 ppp no resuelve menos). */
function Thermal({ label, children, size = 15 }: { label: string; children: string; size?: number }) {
  // Un texto largo (nombres, unidades) baja a 12 px y usa dos líneas antes que cortarse.
  const long = children.length > 22;
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs leading-tight font-semibold">{label}</dt>
      <dd
        className="line-clamp-2 font-display leading-tight font-extrabold break-words"
        style={{ fontSize: long ? 12 : size }}
      >
        {children}
      </dd>
    </div>
  );
}

/** Rollo de 80 mm: el boleto horizontal (176 × 80 mm) impreso girado, con 72 mm útiles. */
function Roll80({ t }: { t: TicketFace }) {
  const infant = ticketInfant(t);
  const city = citySize([t.origin, t.destination], ['text-[25px]', 'text-[17px]', 'text-[13px]']);
  return (
    <div className="relative h-[176mm] w-[80mm] bg-white">
      <article
        aria-label={`Boleto ${ticketLabel(t.code)}`}
        className={`absolute top-0 left-[80mm] box-border h-[80mm] w-[176mm] origin-top-left rotate-90 bg-white p-[4mm] text-black ${EXACT}`}
      >
        <div className="flex h-full overflow-hidden rounded-[10px] border-2 border-black">
          <div className="flex min-w-0 flex-1 flex-col justify-between px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2.5">
              <BrandLogo size={32} name="#000" mono />
              <strong className="min-w-0 truncate font-display text-sm font-extrabold">
                {t.company.tradeName}
              </strong>
              <span className="rounded-full border-2 border-black px-2.5 py-0.5 font-display text-xs font-extrabold whitespace-nowrap">
                {ticketStatus(t)}
              </span>
            </div>
            <div className="border-t-2 border-black" />
            <p
              className={`flex items-center justify-between gap-3 font-display leading-tight font-extrabold tracking-[-0.02em] ${city}`}
            >
              <span>{t.origin}</span>
              <svg
                width="60"
                height="18"
                viewBox="0 0 60 18"
                role="img"
                aria-label="a"
                fill="none"
                stroke="#000"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="shrink-0"
              >
                <path d="M3 9h50M46 2l8 7-8 7" />
              </svg>
              <span className="text-right">{t.destination}</span>
            </p>
            <dl className="grid grid-cols-[1.5fr_0.7fr_1.1fr] gap-2">
              <Thermal label="Salida" size={17}>
                {ticketDay(t.departureLocal, { upper: true })}
              </Thermal>
              <Thermal label="Hora" size={17}>
                {ticketTime(t.departureLocal)}
              </Thermal>
              <Thermal label="Lugar" size={17}>
                {t.place}
              </Thermal>
            </dl>
            <dl className="grid grid-cols-[1.9fr_1.4fr] gap-2">
              <Thermal label="Pasajero">{ticketPassenger(t)}</Thermal>
              <Thermal label={infant ? 'Documento e infante' : 'Documento'}>
                {[ticketDocument(t), infant].filter(Boolean).join(' · ')}
              </Thermal>
            </dl>
            <dl className="grid grid-cols-[1.5fr_0.9fr_0.9fr] gap-2">
              {t.vehicle && (
                <Thermal label={ticketVehicleLabel(t)} size={13}>
                  {t.vehicle.name}
                </Thermal>
              )}
              <Thermal label="Reserva" size={13}>
                {t.bookingCode}
              </Thermal>
              <Thermal label="Pagado" size={13}>
                {`S/ ${t.amount}`}
              </Thermal>
            </dl>
            <p className="text-xs leading-tight font-semibold">
              {t.company.legalName} · RUC {t.company.taxId}. {TICKET_NOTE}
            </p>
          </div>
          <div className="flex w-[188px] shrink-0 flex-col items-center justify-center gap-2 border-l-2 border-dashed border-black">
            <Qr value={t.qr} className="size-[180px]" />
            <strong className="font-display text-[15px] font-extrabold whitespace-nowrap">
              {ticketLabel(t.code)}
            </strong>
          </div>
        </div>
      </article>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-2 text-xs leading-[1.35] font-semibold">
      <dt>{label}</dt>
      <dd className="min-w-0 text-right font-bold break-words">{children}</dd>
    </div>
  );
}

/** Rollo de 58 mm, con 48 mm útiles. */
function Roll58({ t }: { t: TicketFace }) {
  const infant = ticketInfant(t);
  return (
    <article
      aria-label={`Boleto ${ticketLabel(t.code)}`}
      className={`box-border flex w-[58mm] flex-col gap-2 bg-white px-[5mm] py-3 text-black ${EXACT}`}
    >
      <div className="text-center">
        <BrandLogo size={30} name="#000" mono />
      </div>
      <p className="text-center font-display text-sm leading-tight font-extrabold">{t.company.tradeName}</p>
      <p className="text-center text-xs leading-tight font-semibold">
        {t.company.legalName} · RUC {t.company.taxId}
      </p>
      <div className="border-t-2 border-black" />
      <p className="text-center font-display text-xl leading-tight font-extrabold break-words">
        {t.origin}
        <br />a {t.destination}
      </p>
      <p className="text-center font-display text-base leading-tight font-extrabold">
        {ticketDay(t.departureLocal, { upper: true })}
        <br />
        {ticketTime(t.departureLocal)}
      </p>
      <div className="border-t-2 border-black" />
      <dl className="flex flex-col gap-2">
        <Row label="Lugar">{t.place}</Row>
        <Row label="Pasajero">{ticketPassenger(t)}</Row>
        <Row label="Documento">{ticketDocument(t)}</Row>
        {infant && <Row label="Infante">{infant}</Row>}
        {t.vehicle && <Row label={ticketVehicleLabel(t)}>{t.vehicle.name}</Row>}
        <Row label="Reserva">{t.bookingCode}</Row>
        <Row label="Pagado">S/ {t.amount}</Row>
        {t.status !== 'ISSUED' && <Row label="Estado">{ticketStatus(t)}</Row>}
      </dl>
      <Qr value={t.qr} className="mx-auto size-[180px]" />
      <p className="text-center font-display text-[15px] font-extrabold">{ticketLabel(t.code)}</p>
      <p className="text-center text-xs leading-[1.35] font-semibold">{TICKET_NOTE}</p>
    </article>
  );
}
