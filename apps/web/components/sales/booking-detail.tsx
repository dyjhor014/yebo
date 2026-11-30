'use client';

import {
  ticketLabel,
  type Booking,
  type BookingItem,
  type BookingStatus,
  type DeskBoard,
  type DeskChannelsResponse,
  type DeskTrip,
  type PaymentView,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Select, Success } from '@yebo/ui/form';
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import {
  CARD,
  CARD_TITLE,
  Chip,
  DANGER_BUTTON,
  Empty,
  Loading,
  ROW_ACTION,
  fmtDate,
  today,
  type ChipTone,
} from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { alightable, boardable, exchangeOptions, isSamePlace } from '@/lib/exchange-draft';
import { bookingsApi, deskApi } from '@/lib/panel-api';
import { PAY_OPTIONS, cents, soles } from '@/lib/sale-draft';
import { errorMessage } from '@/lib/site-api';
import { TICKET_STATUS } from '@/lib/ticket-format';
import { ticketsHref } from '@/lib/ticket-link';
import { useIdempotencyKey } from '@/lib/use-idempotency-key';

export const BOOKING_STATUS: Record<BookingStatus, { label: string; tone: ChipTone }> = {
  CONFIRMED: { label: 'Confirmada', tone: 'ok' },
  HOLD: { label: 'Retenida', tone: 'warn' },
  CANCELLED: { label: 'Anulada', tone: 'none' },
  EXPIRED: { label: 'Venció', tone: 'none' },
};

type Action = { kind: 'change' | 'cancel'; item: BookingItem } | { kind: 'cancel-all' } | null;

const WHEN = new Intl.DateTimeFormat('es-PE', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'America/Lima',
});
const payLabel = (p: PaymentView) => {
  const option = p.walletBrand ?? p.method;
  const name = PAY_OPTIONS.find((o) => o.value === option)?.label ?? 'Pasarela';
  return `${name} S/ ${p.amount}${p.reference ? ` (${p.reference})` : ''}`;
};
const nameOf = (i: BookingItem) => `${i.passenger.givenNames} ${i.passenger.lastNames}`;
const TICKET_TONE: Partial<Record<NonNullable<BookingItem['ticket']>['status'], ChipTone>> = {
  ISSUED: 'ok',
  BOARDED: 'ok',
  NO_SHOW: 'warn',
};

/** Detalle de una reserva (8.6b): sus boletos, con reimprimir, cambiar y anular según el permiso. */
export function BookingDetail({
  booking,
  notice,
  headingRef,
  channels,
  onNotice,
  onChanged,
  onOpen,
}: {
  booking: Booking;
  /** Lo que se acaba de hacer (un cambio deja a la vista la reserva nueva). */
  notice: string | null;
  headingRef: Ref<HTMLHeadingElement>;
  channels: DeskChannelsResponse['channels'];
  onNotice: (message: string | null) => void;
  onChanged: (b: Booking) => void;
  onOpen: (id: string) => void;
}) {
  const { can } = usePanel();
  const [action, setAction] = useState<Action>(null);
  const status = BOOKING_STATUS[booking.status];
  const active = booking.items.filter((i) => i.ticket?.status === 'ISSUED');
  const canChange = can('tickets.exchange');
  const canCancel = can('tickets.cancel');
  const start = (a: Action) => {
    onNotice(null);
    setAction(a);
  };
  const finish = (b: Booking, message: string) => {
    setAction(null);
    onNotice(message);
    onChanged(b);
  };

  return (
    <section aria-labelledby="booking-detail" className={`${CARD} min-w-0 flex-[1_1_29rem]`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="booking-detail" ref={headingRef} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
          Reserva {booking.code}
        </h2>
        <Chip tone={status.tone}>{status.label}</Chip>
      </div>
      {notice && <Success>{notice}</Success>}
      <div className="flex flex-col gap-1 text-sm text-ink-muted">
        <p>
          {booking.origin} → {booking.destination} · {fmtDate(booking.travelDate)} · {booking.trip.code}
        </p>
        <p>
          {booking.channel.name}
          {booking.confirmedAt && `, ${WHEN.format(new Date(booking.confirmedAt))}`}
        </p>
        {booking.sale && booking.sale.payments.length > 0 && (
          <p>{booking.sale.payments.map(payLabel).join(' y ')}</p>
        )}
        {booking.sale && Number(booking.sale.cancelledTotal) > 0 && (
          <p>Importe anulado: S/ {booking.sale.cancelledTotal}, sin devolución registrada.</p>
        )}
        {booking.cancelReason && <p>Motivo: {booking.cancelReason}</p>}
      </div>
      {(booking.replaces || booking.replacedBy.length > 0) && (
        <p className="flex flex-wrap items-center text-sm">
          {booking.replaces && (
            <button
              type="button"
              className={ROW_ACTION}
              onClick={() => booking.replaces && onOpen(booking.replaces.id)}
            >
              Viene de la reserva {booking.replaces.code}
            </button>
          )}
          {booking.replacedBy.map((r) => (
            <button key={r.id} type="button" className={ROW_ACTION} onClick={() => onOpen(r.id)}>
              Cambió a la reserva {r.code}
            </button>
          ))}
        </p>
      )}
      <ul aria-label="Pasajeros de la reserva" className="flex flex-col">
        {booking.items.map((i) => (
          <li key={i.id} className="flex flex-col gap-2.5 border-t border-divider py-3">
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <span className="flex flex-col gap-0.5 text-sm">
                <span className="text-base font-bold">{nameOf(i)}</span>
                <span className="text-ink-muted">
                  {i.passenger.docType} {i.passenger.docNumberMasked} · lugar {i.resourceCode ?? i.zoneCode}
                  {i.infant && ` · con ${i.infant.givenNames}, en brazos`}
                </span>
                {i.ticket && (
                  <span>
                    Boleto {ticketLabel(i.ticket.code)} ·{' '}
                    {soles((cents(i.amount) ?? 0) - (cents(i.discount) ?? 0))}
                    {Number(i.discount) > 0 && ` (con descuento de S/ ${i.discount})`}
                  </span>
                )}
                {i.ticket?.closeReason && <span className="text-ink-muted">{i.ticket.closeReason}</span>}
              </span>
              {i.ticket && (
                <Chip tone={TICKET_TONE[i.ticket.status] ?? 'none'}>
                  {i.ticket.status === 'ISSUED' ? 'Emitido' : TICKET_STATUS[i.ticket.status]}
                </Chip>
              )}
            </div>
            {i.ticket && (i.ticket.status === 'ISSUED' || i.ticket.status === 'BOARDED') && (
              <div className="flex flex-wrap gap-2.5">
                <Link href={ticketsHref(booking.id, i.ticket.id, 'digital')} className={SECONDARY}>
                  Ver boleto<span className="sr-only"> de {nameOf(i)}</span>
                </Link>
                {i.ticket.status === 'ISSUED' && canChange && (
                  <button
                    type="button"
                    className={SECONDARY}
                    onClick={() => start({ kind: 'change', item: i })}
                  >
                    Cambiar<span className="sr-only"> el boleto de {nameOf(i)}</span>
                  </button>
                )}
                {i.ticket.status === 'ISSUED' && canCancel && (
                  <button
                    type="button"
                    className={DANGER_BUTTON}
                    onClick={() => start({ kind: 'cancel', item: i })}
                  >
                    Anular boleto<span className="sr-only"> de {nameOf(i)}</span>
                  </button>
                )}
              </div>
            )}
            {action?.kind === 'change' && action.item.id === i.id && (
              <ChangePanel
                booking={booking}
                item={i}
                channels={channels}
                onBack={() => setAction(null)}
                onDone={(b) => finish(b, `Boleto cambiado. La reserva nueva es ${b.code}.`)}
              />
            )}
            {action?.kind === 'cancel' && action.item.id === i.id && i.ticket && (
              <CancelPanel
                title={`¿Anular el boleto ${ticketLabel(i.ticket.code)}?`}
                label="Anular boleto"
                onBack={() => setAction(null)}
                run={(reason) => bookingsApi.cancelTicket(i.ticket?.id ?? '', reason)}
                onDone={(b) => finish(b, `Boleto de ${nameOf(i)} anulado.`)}
              >
                El lugar {i.resourceCode ?? i.zoneCode} queda libre y el QR deja de valer. No se puede
                deshacer. Lo pagado no se devuelve desde aquí: queda registrado como importe anulado.
              </CancelPanel>
            )}
          </li>
        ))}
      </ul>
      {active.length > 1 && (
        <Link href={ticketsHref(booking.id, undefined, '80')} className={`${SECONDARY} self-start`}>
          Imprimir los {active.length} boletos
        </Link>
      )}
      {booking.status === 'HOLD' && action?.kind !== 'cancel-all' && (
        <button
          type="button"
          className={`${SECONDARY} self-start`}
          onClick={() => start({ kind: 'cancel-all' })}
        >
          Liberar los lugares
        </button>
      )}
      {booking.status === 'CONFIRMED' && canCancel && active.length > 1 && action?.kind !== 'cancel-all' && (
        <button
          type="button"
          className={`${DANGER_BUTTON} self-start`}
          onClick={() => start({ kind: 'cancel-all' })}
        >
          Anular la reserva entera
        </button>
      )}
      {action?.kind === 'cancel-all' && (
        <CancelPanel
          title={
            booking.status === 'HOLD'
              ? '¿Liberar los lugares retenidos?'
              : `¿Anular la reserva ${booking.code}?`
          }
          label={booking.status === 'HOLD' ? 'Liberar los lugares' : 'Anular la reserva'}
          onBack={() => setAction(null)}
          run={(reason) => bookingsApi.cancel(booking.id, reason)}
          onDone={(b) => finish(b, booking.status === 'HOLD' ? 'Lugares liberados.' : 'Reserva anulada.')}
        >
          {booking.status === 'HOLD'
            ? 'La reserva se cierra sin cobrar y sus lugares quedan a la venta.'
            : `Se anulan sus ${active.length} boletos, los lugares quedan libres y los QR dejan de valer. No se puede deshacer. Lo pagado no se devuelve desde aquí: queda registrado como importe anulado.`}
        </CancelPanel>
      )}
    </section>
  );
}

/** Recuadro de una acción: el foco entra en su título y Esc vuelve. */
function Panel({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div
      role="group"
      aria-labelledby={id}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onBack();
      }}
      className="flex flex-col gap-3 rounded-xl border-2 border-control-strong p-4"
    >
      <h3 id={id} ref={heading} tabIndex={-1} className="font-bold outline-none">
        {title}
      </h3>
      {children}
    </div>
  );
}

function CancelPanel({
  title,
  label,
  onBack,
  run,
  onDone,
  children,
}: {
  title: string;
  label: string;
  onBack: () => void;
  run: (reason: string) => Promise<Booking>;
  onDone: (b: Booking) => void;
  children: ReactNode;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(await run(reason.trim()));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Panel title={title} onBack={onBack}>
      <p className="text-sm leading-5">{children}</p>
      {error && <Alert>{error}</Alert>}
      <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
        <Input
          label="Motivo"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required
          minLength={3}
          maxLength={300}
          autoComplete="off"
        />
        <div className="flex flex-wrap gap-3">
          <button type="submit" className={DANGER_BUTTON} disabled={busy} aria-busy={busy || undefined}>
            {busy ? 'Un momento…' : label}
          </button>
          <button type="button" className={SECONDARY} disabled={busy} onClick={onBack}>
            Volver
          </button>
        </div>
      </form>
    </Panel>
  );
}

function ChangePanel({
  booking,
  item,
  channels,
  onBack,
  onDone,
}: {
  booking: Booking;
  item: BookingItem;
  channels: DeskChannelsResponse['channels'];
  onBack: () => void;
  onDone: (b: Booking) => void;
}) {
  // Las horas de cierre y los lugares, con el canal de la reserva si es propio; la API decide siempre con el suyo.
  const channelId = (channels.find((c) => c.id === booking.channel.id) ?? channels[0])?.id ?? '';
  const [date, setDate] = useState(booking.travelDate);
  const [trips, setTrips] = useState<DeskTrip[] | null>(null);
  const [tripId, setTripId] = useState('');
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [board, setBoard] = useState<DeskBoard | null>(null);
  const [choice, setChoice] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useIdempotencyKey();

  useEffect(() => {
    let active = true;
    setTrips(null);
    setTripId('');
    setError(null);
    if (!channelId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    deskApi
      .trips(channelId, date)
      .then((r) => {
        if (!active) return;
        const open = r.trips.filter((t) => boardable(t).some((s) => s.departureLocal?.startsWith(date)));
        setTrips(open);
        setTripId((open.find((t) => t.id === booking.trip.id) ?? open[0])?.id ?? '');
      })
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [channelId, date, booking.trip.id]);

  const trip = trips?.find((t) => t.id === tripId);
  const origins = trip ? boardable(trip).filter((s) => s.departureLocal?.startsWith(date)) : [];
  // Las mismas paradas de la reserva, si el viaje las tiene.
  const origin =
    origins.find((s) => s.seq === from) ?? origins.find((s) => s.name === booking.origin) ?? origins[0];
  const ends = trip && origin ? alightable(trip, origin.seq) : [];
  const end =
    ends.find((s) => s.seq === to) ?? ends.find((s) => s.name === booking.destination) ?? ends.at(-1);
  const originSeq = origin?.seq;
  const endSeq = end?.seq;

  useEffect(() => {
    let active = true;
    setBoard(null);
    setChoice('');
    if (!tripId || originSeq === undefined || endSeq === undefined) return;
    deskApi
      .board(tripId, { channelId, fromSeq: originSeq, toSeq: endSeq })
      .then((b) => active && setBoard(b))
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [tripId, channelId, originSeq, endSeq]);

  const options = board
    ? exchangeOptions(board, booking, item).filter(
        (o) =>
          !isSamePlace(booking, item, { tripId, fromSeq: board.fromSeq, toSeq: board.toSeq, place: o.place }),
      )
    : [];
  const chosen = options.find((o) => o.value === choice);
  const paid = cents(item.amount) ?? 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!board || !chosen) return;
    const body = {
      tripId: board.tripId,
      fromSeq: board.fromSeq,
      toSeq: board.toSeq,
      passengers: [{ itemId: item.id, place: chosen.place }],
      reason: reason.trim(),
    };
    setBusy(true);
    setError(null);
    try {
      onDone(await bookingsApi.exchange(booking.id, key(body), body));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Panel title={`Cambiar el boleto de ${nameOf(item)}`} onBack={onBack}>
      {!channelId ? (
        <Empty>
          No tienes un canal de venta con el que ver los viajes: pide que te asignen a una sucursal.
        </Empty>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Fecha"
              type="date"
              value={date}
              min={today()}
              onChange={(e) => setDate(e.target.value)}
              required
            />
            <div className="sm:col-span-2">
              <Select
                label="Viaje"
                value={tripId}
                disabled={!trips || trips.length === 0}
                onChange={(e) => {
                  setTripId(e.target.value);
                  setFrom(null);
                  setTo(null);
                }}
              >
                {(trips ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {[
                      boardable(t)
                        .find((s) => s.departureLocal?.startsWith(date))
                        ?.departureLocal?.slice(11, 16),
                      t.routeName,
                      t.vehicle?.name,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </option>
                ))}
              </Select>
            </div>
            <Select
              label="Sube en"
              value={originSeq ?? ''}
              disabled={origins.length === 0}
              onChange={(e) => setFrom(Number(e.target.value))}
            >
              {origins.map((s) => (
                <option key={s.seq} value={s.seq}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Select
              label="Baja en"
              value={endSeq ?? ''}
              disabled={ends.length === 0}
              onChange={(e) => setTo(Number(e.target.value))}
            >
              {ends.map((s) => (
                <option key={s.seq} value={s.seq}>
                  {s.name}
                </option>
              ))}
            </Select>
            <div className="sm:col-span-2">
              <Select
                label="Lugar"
                value={choice}
                disabled={options.length === 0}
                onChange={(e) => setChoice(e.target.value)}
                required
              >
                <option value="">Elige un lugar</option>
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label} · {soles(o.price)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="sm:col-span-2">
              <Input
                label="Motivo"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                required
                minLength={3}
                maxLength={200}
                autoComplete="off"
              />
            </div>
          </div>
          {!trips && !error && <Loading what="los viajes" />}
          {trips?.length === 0 && <Empty>No hay viajes con la venta abierta ese día.</Empty>}
          {trips && trips.length > 0 && board && options.length === 0 && (
            <Empty>No quedan lugares con tarifa en ese tramo.</Empty>
          )}
          {error && <Alert>{error}</Alert>}
          {chosen && (
            <p role="status" className="text-sm">
              Su pasaje es de {soles(paid)} y el nuevo, de {soles(chosen.price)}. Se emite un boleto nuevo y
              el anterior deja de valer.
            </p>
          )}
          <p className="text-sm text-ink-muted">
            Si el nuevo cuesta menos, se conserva lo pagado, sin devolución. Si cuesta más, no se puede
            cambiar todavía.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              className={PRIMARY}
              disabled={busy || !chosen}
              aria-busy={busy || undefined}
            >
              {busy ? 'Cambiando…' : 'Cambiar boleto'}
            </button>
            <button type="button" className={SECONDARY} disabled={busy} onClick={onBack}>
              Volver
            </button>
          </div>
        </form>
      )}
    </Panel>
  );
}
