'use client';

import {
  BOOKING_MAX_PASSENGERS,
  ConfirmBookingRequestSchema,
  CreateBookingRequestSchema,
  SALE_MAX_PAYMENTS,
  ticketLabel,
  type Booking,
  type BookingSettings,
  type DeskBoard,
  type DeskCareConsent,
  type DeskChannelsResponse,
  type DeskTrip,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Select, Success } from '@yebo/ui/form';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  CARD,
  CARD_TITLE,
  Chip,
  Empty,
  LiveStatus,
  Loading,
  PAGE_BODY,
  PageHeader,
  ROW_ACTION,
  today,
} from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { TRIP_STATUS, fmtLocal } from '@/components/trips/trip-kit';
import { AuthRequestError } from '@/lib/auth-client';
import { bookingsApi, deskApi } from '@/lib/panel-api';
import {
  PAY_OPTIONS,
  bookingRequest,
  cents,
  clock,
  emptyPassenger,
  paidCents,
  paymentInput,
  pickedPlaces,
  soles,
  type PassengerDraft,
  type PayOption,
  type PaymentDraft,
  type Picked,
} from '@/lib/sale-draft';
import { errorMessage } from '@/lib/site-api';
import { useIdempotencyKey } from '@/lib/use-idempotency-key';
import { ticketsHref, type TicketFormat } from '@/lib/ticket-link';
import { PassengerForm } from './passenger-form';
import { SeatPlan } from './seat-plan';

const STEPS = ['Viaje y tramo', 'Lugares', 'Pasajeros', 'Pago', 'Boletos'] as const;
type Step = 0 | 1 | 2 | 3 | 4;
type Segment = { trip: DeskTrip; fromSeq: number; toSeq: number };
type Discount = { itemId: string; amount: string; reason: string };
const NOTHING: Picked = { codes: [], zones: {} };

/**
 * Vender pasaje (Fase 8.6a, maqueta aprobada): viaje y tramo → lugares → pasajeros → pago → boletos, con el resumen a
 * la vista. Los lugares se retienen al terminar los pasajeros (la reserva exige sus datos), y el tiempo corre desde ahí.
 */
export function SellView() {
  const [base, setBase] = useState<{
    channels: DeskChannelsResponse['channels'];
    settings: BookingSettings;
    consent: DeskCareConsent | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([deskApi.channels(), bookingsApi.settings(), deskApi.careConsent().catch(() => null)])
      .then(([c, settings, consent]) => setBase({ channels: c.channels, settings, consent }))
      .catch((e: unknown) => setError(errorMessage(e)));
  }, []);
  const [round, setRound] = useState(0);

  return (
    <>
      <PageHeader
        title="Vender pasaje"
        subtitle="Elige el viaje, los lugares y los pasajeros; cobra y emite."
      />
      <div className={`${PAGE_BODY} max-w-[90rem]`}>
        {error && <Alert>{error}</Alert>}
        {!base && !error && <Loading what="la venta" />}
        {base &&
          (base.channels.length === 0 ? (
            <Empty>
              No hay un canal en el que puedas vender: pide a un administrador que te asigne a una sucursal o
              que active su mostrador.
            </Empty>
          ) : (
            <Sale key={round} {...base} onRestart={() => setRound((r) => r + 1)} />
          ))}
      </div>
    </>
  );
}

function Sale({
  channels,
  settings,
  consent,
  onRestart,
}: {
  channels: DeskChannelsResponse['channels'];
  settings: BookingSettings;
  consent: DeskCareConsent | null;
  onRestart: () => void;
}) {
  const { can } = usePanel();
  const [step, setStep] = useState<Step>(0);
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '');
  const [segment, setSegment] = useState<Segment | null>(null);
  const [board, setBoard] = useState<DeskBoard | null>(null);
  const [picked, setPicked] = useState<Picked>(NOTHING);
  const [passengers, setPassengers] = useState<PassengerDraft[]>([]);
  const [booking, setBooking] = useState<Booking | null>(null);
  /** Lo descontado en el pago (céntimos), para que el resumen muestre lo que se cobra. */
  const [discounted, setDiscounted] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const holdKey = useIdempotencyKey();
  const heading = useRef<HTMLHeadingElement>(null);
  const channel = channels.find((c) => c.id === channelId);
  const places = board ? pickedPlaces(board, picked) : [];
  const total = booking
    ? booking.sale
      ? (cents(booking.sale.total) ?? 0)
      : (cents(booking.total) ?? 0) - discounted
    : places.reduce((s, p) => s + (cents(p.price ?? '0') ?? 0), 0);

  // Cada paso empieza en su título, también con lector de pantalla.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else heading.current?.focus();
  }, [step]);

  const go = (s: Step) => {
    setError(null);
    setStep(s);
  };
  const loadBoard = async (s: Segment) => {
    setBusy(true);
    setError(null);
    try {
      const b = await deskApi.board(s.trip.id, { channelId, fromSeq: s.fromSeq, toSeq: s.toSeq });
      setBoard(b);
      // Lo que se ocupó mientras tanto deja de estar elegido.
      const free = new Set(
        b.zones
          .flatMap((z) => z.places)
          .filter((p) => p.free && p.price)
          .map((p) => p.code),
      );
      setPicked((prev) => ({
        codes: prev.codes.filter((c) => free.has(c)),
        zones: Object.fromEntries(
          b.zones.flatMap((z) =>
            z.pooled ? [[z.code, Math.min(prev.zones[z.code] ?? 0, z.pooled.free)]] : [],
          ),
        ),
      }));
      setStep(1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const hold = async () => {
    if (!board || !segment) return;
    const body = bookingRequest(
      {
        channelId,
        tripId: board.tripId,
        fromSeq: board.fromSeq,
        toSeq: board.toSeq,
        travelDate: board.travelDate,
      },
      places,
      passengers,
      consent?.consentTextVersion ?? null,
    );
    const parsed = CreateBookingRequestSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const n =
        issue?.path[0] === 'passengers' && typeof issue.path[1] === 'number' ? issue.path[1] + 1 : null;
      setError(`${n ? `Pasajero ${n}: ` : ''}${issue?.message ?? 'Revisa los datos'}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const held = await bookingsApi.create(holdKey(body), body);
      setBooking(held);
      setStatus(`Lugares retenidos. Reserva ${held.code}`);
      setStep(3);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const release = async () => {
    if (!booking) return;
    setBusy(true);
    try {
      await bookingsApi.cancel(booking.id, 'Se corrige en el mostrador');
    } catch (e) {
      // Vencida: sus lugares ya están libres.
      if (!(e instanceof AuthRequestError && e.status === 409)) {
        setError(errorMessage(e));
        setBusy(false);
        return;
      }
    }
    setBooking(null);
    setDiscounted(0);
    setBusy(false);
    setStatus('Lugares liberados');
    if (segment) await loadBoard(segment);
  };

  const ready: Record<Step, boolean> = {
    0: segment !== null,
    1: places.length > 0,
    2: passengers.length > 0,
    3: false,
    4: false,
  };
  return (
    <div className="flex flex-wrap items-start gap-5">
      <LiveStatus message={status} />
      <div className="flex min-w-0 flex-[999_1_32rem] flex-col gap-4">
        <ol aria-label="Pasos de la venta" className="flex flex-wrap gap-2">
          {STEPS.map((name, i) => {
            const label = `${i + 1}. ${name}`;
            const current = i === step;
            // Atrás, mientras no haya retención: con ella se anula antes (no se cambian lugares ya retenidos).
            const back = i < step && !booking;
            const look = `inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 text-sm font-semibold ${
              current
                ? 'border-control-strong bg-ink text-canvas'
                : back
                  ? 'border-control bg-raised text-ink hover:border-control-strong'
                  : 'border-divider text-ink-muted'
            }`;
            return (
              <li key={name} aria-current={current ? 'step' : undefined}>
                {back ? (
                  <button type="button" className={look} onClick={() => go(i as Step)}>
                    {label}
                  </button>
                ) : (
                  <span className={look}>{label}</span>
                )}
              </li>
            );
          })}
        </ol>
        {error && (
          <div className="flex flex-col gap-2">
            <Alert>{error}</Alert>
            {step === 2 && segment && (
              <button
                type="button"
                className={`${ROW_ACTION} self-start`}
                onClick={() => void loadBoard(segment)}
              >
                Volver a elegir lugares
              </button>
            )}
          </div>
        )}
        <section aria-labelledby="sale-step" className={CARD}>
          <h2 id="sale-step" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
            {step === 4 ? 'Venta confirmada' : STEPS[step]}
          </h2>
          {step === 0 && (
            <TripStep
              channels={channels}
              channelId={channelId}
              onChannel={(id) => {
                setChannelId(id);
                setSegment(null);
              }}
              segment={segment}
              onSegment={setSegment}
            />
          )}
          {step === 1 && board && (
            <>
              <p className="text-sm text-ink-muted">
                {places.length === 0
                  ? 'Elige asientos, camas, camarotes o cupos.'
                  : places.length === 1
                    ? '1 lugar elegido.'
                    : `${places.length} lugares elegidos.`}
                {board.personsFree !== null && ` En la unidad caben ${board.personsFree} personas más.`}
              </p>
              {board.zones.length === 0 ? (
                <Empty>El viaje no tiene lugares para pasajeros en su plano.</Empty>
              ) : (
                <SeatPlan
                  board={board}
                  picked={picked}
                  max={
                    Math.min(BOOKING_MAX_PASSENGERS, board.personsFree ?? BOOKING_MAX_PASSENGERS) -
                    places.length
                  }
                  onChange={setPicked}
                />
              )}
            </>
          )}
          {step === 2 && board && (
            <form
              id="sale-passengers"
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void hold();
              }}
            >
              {places.map((p, i) => (
                <PassengerForm
                  key={p.key}
                  index={i}
                  label={p.label}
                  draft={passengers[i] ?? emptyPassenger()}
                  onChange={(d) =>
                    setPassengers((prev) =>
                      places.map((_, j) => (j === i ? d : (prev[j] ?? emptyPassenger()))),
                    )
                  }
                  travelDate={board.travelDate}
                  settings={settings}
                  consent={consent}
                />
              ))}
            </form>
          )}
          {step === 3 && booking && (
            <PaymentStep
              booking={booking}
              canDiscount={channel?.kind === 'COUNTER' && can('sales.discount')}
              onDiscount={setDiscounted}
              onRelease={() => void release()}
              onConfirmed={(b) => {
                setBooking(b);
                setStatus(`Venta confirmada. Reserva ${b.code}`);
                go(4);
              }}
            />
          )}
          {step === 4 && booking && <Done booking={booking} onRestart={onRestart} />}
        </section>
      </div>

      <Summary
        segment={segment}
        places={places.map((p) => p.label)}
        total={total}
        action={
          step === 0 ? (
            // Con `key`: si React reutilizara el botón, el clic que avanza terminaría enviando el formulario siguiente.
            <button
              key="to-places"
              type="button"
              className={PRIMARY}
              disabled={!ready[0] || busy}
              onClick={() => segment && void loadBoard(segment)}
            >
              {busy ? 'Cargando…' : 'Elegir lugares'}
            </button>
          ) : step === 1 ? (
            <button
              key="to-passengers"
              type="button"
              className={PRIMARY}
              disabled={!ready[1]}
              onClick={() => {
                setPassengers((prev) => places.map((_, i) => prev[i] ?? emptyPassenger()));
                go(2);
              }}
            >
              Datos de los pasajeros
            </button>
          ) : step === 2 ? (
            <button
              key="hold"
              type="submit"
              form="sale-passengers"
              className={PRIMARY}
              disabled={busy}
              aria-busy={busy || undefined}
            >
              {busy ? 'Reteniendo…' : 'Retener y cobrar'}
            </button>
          ) : null
        }
        hint={
          [
            'Solo se muestran viajes con la venta abierta.',
            'Elige un lugar por pasajero.',
            `Al seguir se retienen los lugares ${settings.holdMinutes} minutos.`,
            'Se confirma solo con el pago completo.',
            'Cada boleto queda en la reserva.',
          ][step] ?? ''
        }
      />
    </div>
  );
}

function Summary({
  segment,
  places,
  total,
  action,
  hint,
}: {
  segment: Segment | null;
  places: string[];
  total: number;
  action: ReactNode;
  hint: string;
}) {
  const stop = (seq: number) => segment?.trip.stops.find((s) => s.seq === seq);
  const from = segment ? stop(segment.fromSeq) : undefined;
  const to = segment ? stop(segment.toSeq) : undefined;
  return (
    <aside
      aria-labelledby="sale-summary"
      className={`${CARD} flex-[1_1_17rem] lg:sticky lg:top-6 lg:max-w-[21rem]`}
    >
      <h2 id="sale-summary" className={CARD_TITLE}>
        Resumen
      </h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-ink-muted">Viaje</dt>
        <dd className="text-right">{from?.departureLocal ? fmtLocal(from.departureLocal) : 'Sin elegir'}</dd>
        <dt className="text-ink-muted">Tramo</dt>
        <dd className="text-right">{from && to ? `${from.name} → ${to.name}` : 'Sin elegir'}</dd>
        <dt className="text-ink-muted">Lugares</dt>
        <dd className="text-right">{places.length ? places.join(', ') : 'Ninguno'}</dd>
      </dl>
      <p className="flex justify-between border-t border-divider pt-3 text-lg font-bold">
        <span>Total</span>
        <span>{soles(total)}</span>
      </p>
      {action}
      <p className="text-sm text-ink-muted">{hint}</p>
    </aside>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Viaje y tramo
// ---------------------------------------------------------------------------------------------------------------

function TripStep({
  channels,
  channelId,
  onChannel,
  segment,
  onSegment,
}: {
  channels: DeskChannelsResponse['channels'];
  channelId: string;
  onChannel: (id: string) => void;
  segment: Segment | null;
  onSegment: (s: Segment | null) => void;
}) {
  const [date, setDate] = useState(today());
  const [trips, setTrips] = useState<DeskTrip[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [from, setFrom] = useState(segment ? (stopName(segment.trip, segment.fromSeq) ?? '') : '');
  const [to, setTo] = useState(segment ? (stopName(segment.trip, segment.toSeq) ?? '') : '');

  useEffect(() => {
    let active = true;
    setTrips(null);
    setError(null);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    deskApi
      .trips(channelId, date)
      .then((r) => active && setTrips(r.trips))
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [channelId, date]);

  const boarding = (t: DeskTrip) =>
    t.stops.filter((s) => s.allowsBoarding && !s.closed && s.departureLocal?.startsWith(date));
  const origins = unique((trips ?? []).flatMap((t) => boarding(t).map((s) => s.name)));
  const origin = origins.includes(from) ? from : (origins[0] ?? '');
  const options = (trips ?? []).flatMap((t) => {
    const o = boarding(t).find((s) => s.name === origin);
    if (!o) return [];
    return [{ trip: t, origin: o, ends: t.stops.filter((s) => s.seq > o.seq && s.allowsAlighting) }];
  });
  const destinations = unique(options.flatMap((o) => o.ends.map((s) => s.name)));
  const destination = destinations.includes(to) ? to : (destinations[destinations.length - 1] ?? '');
  const matches = options.flatMap((o) => {
    const end = o.ends.find((s) => s.name === destination);
    return end ? [{ ...o, end }] : [];
  });
  // Una elección que ya no está entre los viajes mostrados deja de valer.
  const chosen = matches.find(
    (m) => m.trip.id === segment?.trip.id && m.origin.seq === segment.fromSeq && m.end.seq === segment.toSeq,
  );
  const stale = trips !== null && segment !== null && !chosen;
  useEffect(() => {
    if (stale) onSegment(null);
  }, [stale, onSegment]);

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Select label="Canal" value={channelId} onChange={(e) => onChannel(e.target.value)}>
          {channels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Input
          label="Fecha"
          type="date"
          value={date}
          min={today()}
          onChange={(e) => setDate(e.target.value)}
          required
        />
        <Select
          label="Sube en"
          value={origin}
          onChange={(e) => setFrom(e.target.value)}
          disabled={origins.length === 0}
        >
          {origins.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </Select>
        <Select
          label="Baja en"
          value={destination}
          onChange={(e) => setTo(e.target.value)}
          disabled={destinations.length === 0}
        >
          {destinations.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </Select>
      </div>
      {error && <Alert>{error}</Alert>}
      {!trips && !error && <Loading what="los viajes" />}
      {trips && matches.length === 0 && (
        <Empty>No hay viajes con la venta abierta ese día. Prueba con otra fecha.</Empty>
      )}
      {matches.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="pb-2 text-sm font-medium">Viajes de ese día</legend>
          {matches.map((m) => {
            const on = m.trip.id === chosen?.trip.id;
            return (
              <label
                key={m.trip.id}
                className={`flex min-h-16 cursor-pointer flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border px-4 py-3 ${
                  on
                    ? 'border-2 border-control-strong bg-canvas'
                    : 'border-divider hover:border-control-strong'
                }`}
              >
                <span className="flex items-center gap-3">
                  <input
                    type="radio"
                    name="trip"
                    className="size-5 shrink-0"
                    checked={on}
                    onChange={() => onSegment({ trip: m.trip, fromSeq: m.origin.seq, toSeq: m.end.seq })}
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="font-bold">
                      {fmtLocal(m.origin.departureLocal ?? '')}
                      {m.trip.vehicle && ` · ${m.trip.vehicle.name}`}
                    </span>
                    <span className="text-[0.8125rem] text-ink-muted">
                      {m.trip.code}
                      {m.end.arrivalLocal && ` · llega ${fmtLocal(m.end.arrivalLocal)}`}
                    </span>
                  </span>
                </span>
                <Chip tone={TRIP_STATUS[m.trip.status].tone}>{TRIP_STATUS[m.trip.status].label}</Chip>
              </label>
            );
          })}
        </fieldset>
      )}
    </>
  );
}

const unique = (names: string[]) => [...new Set(names)];
const stopName = (t: DeskTrip, seq: number) => t.stops.find((s) => s.seq === seq)?.name;

// ---------------------------------------------------------------------------------------------------------------
// 4. Pago
// ---------------------------------------------------------------------------------------------------------------

function PaymentStep({
  booking,
  canDiscount,
  onDiscount,
  onRelease,
  onConfirmed,
}: {
  booking: Booking;
  canDiscount: boolean;
  onDiscount: (cents: number) => void;
  onRelease: () => void;
  onConfirmed: (b: Booking) => void;
}) {
  const [payments, setPayments] = useState<PaymentDraft[]>([
    { option: 'CASH', amount: booking.total, reference: '' },
  ]);
  const [discounts, setDiscounts] = useState<Discount[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const left = useCountdown(booking.holdExpiresAt);
  const key = useIdempotencyKey();
  const total = (cents(booking.total) ?? 0) - discounts.reduce((s, d) => s + (cents(d.amount) ?? 0), 0);
  const paid = paidCents(payments);
  const expired = left <= 0;
  const set = (i: number, patch: Partial<PaymentDraft>) =>
    setPayments((prev) => prev.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = {
      payments: total === 0 ? [] : payments.map(paymentInput),
      discounts: discounts.map((d) => ({
        itemId: d.itemId,
        amount: ((cents(d.amount) ?? 0) / 100).toFixed(2),
        reason: d.reason.trim(),
      })),
    };
    const parsed = ConfirmBookingRequestSchema.safeParse(body);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Revisa los pagos');
      return;
    }
    if (total !== 0 && paid !== total) {
      setError(
        paid === null
          ? 'Escribe el monto de cada pago (p. ej., 80.00).'
          : `Los pagos suman ${soles(paid)} y el total es ${soles(total)}.`,
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onConfirmed(await bookingsApi.confirm(booking.id, key(body), body));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
      {expired ? (
        <Alert>La retención venció y los lugares quedaron libres. Vuelve a elegirlos para seguir.</Alert>
      ) : (
        <p className="rounded-[var(--radius-control)] bg-warning-surface px-3.5 py-3 font-semibold text-warning">
          Reserva {booking.code}: lugares retenidos.{' '}
          <span role="timer" aria-live="off">
            Quedan {clock(left)}
          </span>
        </p>
      )}
      {error && <Alert>{error}</Alert>}
      {payments.map((p, i) => (
        <div
          key={i}
          role="group"
          aria-label={`Pago ${i + 1}`}
          className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_auto]"
        >
          <Select
            label="Medio"
            value={p.option}
            onChange={(e) => set(i, { option: e.target.value as PayOption })}
          >
            {PAY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          <Input
            label="Monto (S/)"
            inputMode="decimal"
            value={p.amount}
            onChange={(e) => set(i, { amount: e.target.value })}
            required
          />
          {p.option === 'CASH' ? (
            <p className="pb-3 text-sm text-ink-muted">El monto exacto, sin referencia.</p>
          ) : (
            <Input
              label="N.º de operación"
              value={p.reference}
              onChange={(e) => set(i, { reference: e.target.value })}
              required
              maxLength={100}
              autoComplete="off"
            />
          )}
          {payments.length > 1 && (
            <button
              type="button"
              className={SECONDARY}
              aria-label={`Quitar el pago ${i + 1}`}
              onClick={() => setPayments((prev) => prev.filter((_, j) => j !== i))}
            >
              Quitar
            </button>
          )}
        </div>
      ))}
      {payments.length < SALE_MAX_PAYMENTS && (
        <button
          type="button"
          className={`${SECONDARY} self-start`}
          onClick={() =>
            setPayments((prev) => [
              ...prev,
              {
                option: 'YAPE',
                amount: paid !== null && paid < total ? ((total - paid) / 100).toFixed(2) : '',
                reference: '',
              },
            ])
          }
        >
          Agregar otro pago
        </button>
      )}
      {canDiscount && (
        <Discounts
          booking={booking}
          discounts={discounts}
          onChange={(next) => {
            setDiscounts(next);
            // Con un solo pago, su monto sigue al total.
            const off = next.reduce((s, d) => s + (cents(d.amount) ?? 0), 0);
            const t = (cents(booking.total) ?? 0) - off;
            onDiscount(off);
            setPayments((prev) =>
              prev.length === 1 && prev[0]
                ? [{ ...prev[0], amount: (Math.max(0, t) / 100).toFixed(2) }]
                : prev,
            );
          }}
        />
      )}
      <p role="status" className="font-bold">
        {total === 0
          ? 'No hay nada que cobrar.'
          : `Pagos ${paid === null ? 'incompletos' : soles(paid)} de ${soles(total)}${paid === total ? ': completo' : ''}`}
      </p>
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={PRIMARY} disabled={busy || expired} aria-busy={busy || undefined}>
          {busy ? 'Confirmando…' : 'Confirmar venta'}
        </button>
        <button type="button" className={SECONDARY} disabled={busy} onClick={onRelease}>
          Liberar y volver a lugares
        </button>
      </div>
    </form>
  );
}

function Discounts({
  booking,
  discounts,
  onChange,
}: {
  booking: Booking;
  discounts: Discount[];
  onChange: (d: Discount[]) => void;
}) {
  const free = booking.items.filter((i) => !discounts.some((d) => d.itemId === i.id));
  const name = (id: string) => {
    const p = booking.items.find((i) => i.id === id)?.passenger;
    return p ? `${p.givenNames} ${p.lastNames}` : '';
  };
  return (
    <div className="flex flex-col gap-3 border-t border-divider pt-3">
      {discounts.map((d, i) => {
        const set = (patch: Partial<Discount>) =>
          onChange(discounts.map((x, j) => (j === i ? { ...x, ...patch } : x)));
        return (
          <div
            key={d.itemId}
            role="group"
            aria-label={`Descuento de ${name(d.itemId)}`}
            className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_2fr_auto]"
          >
            <p className="pb-3 text-sm font-semibold">{name(d.itemId)}</p>
            <Input
              label="Descuento (S/)"
              inputMode="decimal"
              value={d.amount}
              onChange={(e) => set({ amount: e.target.value })}
              required
            />
            <Input
              label="Motivo"
              value={d.reason}
              onChange={(e) => set({ reason: e.target.value })}
              required
              minLength={3}
              maxLength={300}
            />
            <button
              type="button"
              className={SECONDARY}
              aria-label={`Quitar el descuento de ${name(d.itemId)}`}
              onClick={() => onChange(discounts.filter((_, j) => j !== i))}
            >
              Quitar
            </button>
          </div>
        );
      })}
      {free[0] && (
        <div className="flex flex-wrap gap-2">
          {free.map((i) => (
            <button
              key={i.id}
              type="button"
              className={ROW_ACTION}
              onClick={() => onChange([...discounts, { itemId: i.id, amount: '', reason: '' }])}
            >
              Descuento a {i.passenger.givenNames} {i.passenger.lastNames}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Segundos que quedan hasta `iso`, cada segundo. */
function useCountdown(iso: string | null): number {
  const end = iso ? Date.parse(iso) : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (end - now) / 1000;
}

// ---------------------------------------------------------------------------------------------------------------
// 5. Boletos
// ---------------------------------------------------------------------------------------------------------------

function Done({ booking, onRestart }: { booking: Booking; onRestart: () => void }) {
  const n = booking.items.length;
  return (
    <>
      <Success>
        Reserva <strong>{booking.code}</strong> confirmada.{' '}
        {n === 1 ? '1 boleto emitido.' : `${n} boletos emitidos.`}
      </Success>
      <ul aria-label="Boletos emitidos" className="flex flex-col">
        {booking.items.map((i) => (
          <li
            key={i.id}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-divider py-3 first:border-t-0"
          >
            <span className="flex flex-col gap-0.5">
              <span className="font-bold">
                {i.passenger.givenNames} {i.passenger.lastNames} · {i.resourceCode ?? i.zoneCode}
              </span>
              <span className="text-sm text-ink-muted">
                {booking.origin} → {booking.destination}
                {i.infant && ` · con ${i.infant.givenNames}, en brazos`}
              </span>
              <span className="font-display text-lg font-extrabold">
                {i.ticket ? ticketLabel(i.ticket.code) : ''}
              </span>
            </span>
            <span className="flex flex-wrap gap-2">
              <TicketLink booking={booking.id} ticket={i.ticket?.id} format="80" who={nameOf(i)}>
                Térmica
              </TicketLink>
              <TicketLink booking={booking.id} ticket={i.ticket?.id} format="a4" who={nameOf(i)}>
                PDF
              </TicketLink>
              <TicketLink booking={booking.id} ticket={i.ticket?.id} format="digital" who={nameOf(i)}>
                Digital y enlace
              </TicketLink>
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-3">
        <button type="button" className={PRIMARY} onClick={onRestart}>
          Nueva venta
        </button>
        {n > 1 && (
          <TicketLink booking={booking.id} format="80" who={`los ${n} pasajeros`}>
            Imprimir los {n} en térmica
          </TicketLink>
        )}
      </div>
    </>
  );
}

const nameOf = (i: Booking['items'][number]) => `${i.passenger.givenNames} ${i.passenger.lastNames}`;

/** En otra pestaña: la venta terminada sigue a la vista. */
function TicketLink({
  booking,
  ticket,
  format,
  who,
  children,
}: {
  booking: string;
  ticket?: string;
  format: TicketFormat;
  who: string;
  children: ReactNode;
}) {
  return (
    <a href={ticketsHref(booking, ticket, format)} target="_blank" rel="noopener" className={SECONDARY}>
      {children}
      <span className="sr-only"> de {who} (en otra pestaña)</span>
    </a>
  );
}
