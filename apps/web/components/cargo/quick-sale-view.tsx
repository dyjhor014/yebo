'use client';

import {
  CARGO_ITEM_KIND_NAME,
  isVehicleKind,
  type CargoDesk,
  type CargoDeskBoard,
  type CargoDeskTrip,
  type CargoOrder,
} from '@yebo/contracts';
import { Alert, PRIMARY, SECONDARY, Select, Warning } from '@yebo/ui/form';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  CARD,
  CARD_TITLE,
  Check,
  Chip,
  Empty,
  LiveStatus,
  Loading,
  PAGE_BODY,
  PageHeader,
  useLoad,
} from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { SummaryRow } from '@/components/panel/steps';
import { PartyFields, PaymentFields } from '@/components/parcels/parcel-fields';
import { AuthRequestError } from '@/lib/auth-client';
import {
  buildOrder,
  buildQuickSale,
  classesFor,
  deskLack,
  faresFor,
  fitItem,
  kindsFor,
  newItem,
  newRoute,
  offers,
  quickFare,
  quickOrder,
  quickProblem,
  usualClass,
  type QuickDraft,
} from '@/lib/cargo-draft';
import { CARGO_STATUS, className, lineName, money, quotePrintHref } from '@/lib/cargo-format';
import { cargoApi } from '@/lib/panel-api';
import { cents } from '@/lib/sale-draft';
import { newParty, newPayment, withChannel } from '@/lib/shipment-draft';
import { when } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { useIdempotencyKey } from '@/lib/use-idempotency-key';
import { ChannelSelect, QuickVehicleFields, RouteFields } from './cargo-fields';
import { ZonePlan } from './zone-plan';

/** Venta rápida de un vehículo (Fase 10.5a, maqueta aprobada; F10-Q2): precio, pago y espacio en una pantalla. */
export function QuickSaleView() {
  const { data: desk, error, setData } = useLoad(cargoApi.desk);
  const [round, setRound] = useState<{ n: number; channelId?: string }>({ n: 0 });
  return (
    <>
      {error && (
        <>
          <PageHeader title="Venta rápida de vehículo" subtitle="Precio, pago y espacio a la vez" />
          <div className={PAGE_BODY}>
            <Alert>{error}</Alert>
          </div>
        </>
      )}
      {!desk && !error && <Loading what="el mostrador" />}
      {desk && (
        <QuickSale
          key={round.n}
          desk={desk}
          channelId={round.channelId}
          onDesk={setData}
          onRestart={(channelId) => setRound((r) => ({ n: r.n + 1, channelId }))}
        />
      )}
    </>
  );
}

const tripName = (t: CargoDeskTrip) =>
  [t.departureAt && when(t.departureAt), t.vehicle?.code ?? 'sin unidad', t.code].filter(Boolean).join(' · ');

function QuickSale({
  desk,
  channelId,
  onDesk,
  onRestart,
}: {
  desk: CargoDesk;
  channelId?: string;
  onDesk: (d: CargoDesk) => void;
  onRestart: (channelId: string) => void;
}) {
  const { hasModule } = usePanel();
  const kinds = kindsFor(hasModule).filter(isVehicleKind);
  const [d, setD] = useState<QuickDraft>(() => {
    const route = newRoute(desk, channelId);
    return {
      ...route,
      item: newItem('CAR', usualClass('CAR', classesFor(desk, route))),
      tripId: '',
      place: null,
      sender: newParty(),
      samePerson: true,
      recipient: newParty(),
      payments: [newPayment()],
    };
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<CargoOrder | null>(null);
  const [status, setStatus] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  /** El pedido que ya quedó registrado en un intento fallido, y con qué datos. */
  const pending = useRef<{ body: string; order: CargoOrder } | null>(null);
  const orderKey = useIdempotencyKey();
  const saleKey = useIdempotencyKey();

  const set = (patch: Partial<QuickDraft>) => {
    started.current = true;
    setError(null);
    setD((prev) => ({ ...prev, ...patch }));
  };
  const { trips, tripsError } = useTrips(d.originId, d.destinationId);
  const trip = trips?.find((t) => t.id === d.tripId);
  const { board, boardError, reloadBoard } = useBoard(d.originId, d.destinationId, trip?.id ?? '');
  const classes = classesFor(desk, d);
  const fare = quickFare(desk, d, trip);
  const fits = fitItem(d.item);
  const zones = useMemo(
    () => (board && fits ? offers(board, fits, true) : null),
    [board, fits?.kind, fits?.unitWeightKg, fits?.lengthCm, fits?.widthCm, fits?.heightCm],
  );
  const lack = deskLack(desk);

  // Lo elegido deja de valer si cambian el viaje, el trayecto o las medidas.
  useEffect(() => {
    if (!zones || !d.place) return;
    const zone = zones.find((z) => z.zone.code === d.place?.zoneCode && z.reason === null);
    const still =
      zone &&
      (zone.slots.length === 0 ||
        zone.slots.some((s) => s.slot.code === d.place?.slotCode && s.state === 'free'));
    if (!still) setD((prev) => ({ ...prev, place: null }));
  }, [zones, d.place]);
  // Con un solo pago, su monto sigue al total.
  const total = fare?.amount;
  useEffect(() => {
    if (total === undefined) return;
    setD((prev) =>
      prev.payments.length === 1 && prev.payments[0]
        ? { ...prev, payments: [{ ...prev.payments[0], amount: total }] }
        : prev,
    );
  }, [total]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (started.current && !done) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [done]);
  useEffect(() => {
    if (done) heading.current?.focus();
  }, [done]);
  useEffect(() => {
    if (error || notice) alert.current?.scrollIntoView({ block: 'nearest' });
  }, [error, notice]);

  /** Registra el pedido (o usa el que ya quedó de un intento con los mismos datos). */
  const registered = async (): Promise<CargoOrder | null> => {
    const built = buildOrder(quickOrder(d));
    if (!built.ok) {
      setError(built.message);
      return null;
    }
    const body = JSON.stringify(built.data);
    if (pending.current?.body === body) return pending.current.order;
    const stale = pending.current?.order;
    const order = await cargoApi.create(orderKey(built.data), built.data);
    pending.current = { body, order };
    // El del intento anterior tenía otros datos: no se deja por cotizar. Si no se pudo, sigue en Pedidos.
    if (stale) await cargoApi.cancel(stale.id, 'Se corrigió en la venta rápida').catch(() => undefined);
    return order;
  };
  /** Nada quedó vendido: se dice qué cambió y se vuelve a leer para elegir otra vez. */
  const refused = async (e: unknown, order: CargoOrder | null) => {
    const kept = order
      ? ` No se cobró ni se reservó nada; el pedido ${order.label} quedó registrado.`
      : ' No se cobró ni se reservó nada.';
    if (!(e instanceof AuthRequestError) || e.status !== 409)
      return setError(errorMessage(e) + (order ? kept : ''));
    const fresh = await cargoApi.desk().catch(() => null);
    if (fresh) onDesk(fresh);
    reloadBoard();
    const now = fresh && quickFare(fresh, d, trip);
    if (fare && now && now.amount !== fare.amount) {
      return setNotice(
        `El precio cambió de ${money(fare.amount)} a ${money(now.amount)} mientras atendías.${kept} Confirma el nuevo total con el cliente.`,
      );
    }
    if (e.code === 'RESOURCE_UNAVAILABLE' && d.place) {
      setD((prev) => ({ ...prev, place: null }));
      const what = d.place.slotCode ? `El espacio ${d.place.slotCode}` : 'El lugar de esa zona';
      return setNotice(`${what} se acaba de ocupar.${kept} Elige otro lugar.`);
    }
    setError(errorMessage(e) + (/[.!?]$/.test(errorMessage(e)) ? '' : '.') + kept);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setNotice(null);
    const problem = quickProblem(d, fare);
    if (problem || !fare) return setError(problem);
    const sale = buildQuickSale(d, fare);
    if (!sale.ok) return setError(sale.message);
    setBusy(true);
    setError(null);
    let order: CargoOrder | null = null;
    try {
      order = await registered();
      if (!order) return;
      const sold = await cargoApi.quickSale(order.id, saleKey({ id: order.id, ...sale.data }), sale.data);
      pending.current = null;
      setDone(sold);
      setStatus(`Venta registrada: ${sold.label}`);
    } catch (err) {
      await refused(err, order);
    } finally {
      setBusy(false);
    }
  };

  const origin = desk.origins.find((b) => b.id === d.originId);
  const destination = desk.destinations.find((b) => b.id === d.destinationId);
  const place =
    d.place?.slotCode ?? (d.place && zones?.find((z) => z.zone.code === d.place?.zoneCode)?.zone.name);
  return (
    <>
      <PageHeader
        title="Venta rápida de vehículo"
        subtitle={desk.channels.find((c) => c.id === d.channelId)?.name ?? 'Precio, pago y espacio a la vez'}
        actions={
          <>
            {!done && (
              <ChannelSelect
                desk={desk}
                value={d.channelId}
                onChange={(id) => {
                  started.current = true;
                  setD((prev) => ({ ...withChannel(prev, desk, id), tripId: '', place: null }));
                }}
              />
            )}
            <Link href="/panel/nuevo-pedido" className={`${SECONDARY} self-end`}>
              Pedido con cotización
            </Link>
          </>
        }
      />
      <div className={`${PAGE_BODY} max-w-[80rem]`}>
        <LiveStatus message={status} />
        {lack ? (
          <Empty>{lack}</Empty>
        ) : (
          <div className="flex flex-wrap items-start gap-5">
            <div className="flex min-w-0 flex-[999_1_32rem] flex-col gap-4">
              <div ref={alert} className="empty:hidden">
                {notice && (
                  <div role="alert">
                    <Warning>{notice}</Warning>
                  </div>
                )}
                {error && <Alert>{error}</Alert>}
              </div>
              {done ? (
                <section aria-labelledby="quick-done" className={CARD}>
                  <h2 id="quick-done" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
                    Venta registrada
                  </h2>
                  <Done
                    order={done}
                    departureAt={trip?.departureAt ?? null}
                    onRestart={() => onRestart(d.channelId)}
                  />
                </section>
              ) : (
                <form id="quick-form" className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
                  <section aria-labelledby="quick-vehicle" className={CARD}>
                    <h2 id="quick-vehicle" className={CARD_TITLE}>
                      1. Vehículo
                    </h2>
                    <RouteFields
                      desk={desk}
                      r={d}
                      onChange={(patch) => set({ ...patch, tripId: '', place: null })}
                    />
                    <QuickVehicleFields
                      item={d.item}
                      kinds={kinds}
                      classes={classes}
                      onChange={(patch) => set({ item: { ...d.item, ...patch } })}
                    />
                    {origin && destination && faresFor(desk, d).length === 0 && (
                      <Warning>Hoy no hay tarifa de vehículos en este trayecto: no se puede vender.</Warning>
                    )}
                  </section>
                  <section aria-labelledby="quick-trip" className={CARD}>
                    <h2 id="quick-trip" className={CARD_TITLE}>
                      2. Viaje y espacio
                    </h2>
                    {tripsError && <Alert>{tripsError}</Alert>}
                    {boardError && <Alert>{boardError}</Alert>}
                    {!origin || !destination ? (
                      <Empty>Elige el trayecto para ver los viajes.</Empty>
                    ) : trips === null ? (
                      !tripsError && <Loading what="los viajes" />
                    ) : trips.length === 0 ? (
                      <Empty>
                        Ningún viaje a la venta va de {origin.locationName} a {destination.locationName}.
                      </Empty>
                    ) : (
                      <Select
                        label="Viaje"
                        value={d.tripId}
                        onChange={(e) => set({ tripId: e.target.value, place: null })}
                        required
                      >
                        {!d.tripId && <option value="">Elige</option>}
                        {trips.map((t) => (
                          <option key={t.id} value={t.id}>
                            {tripName(t)}
                          </option>
                        ))}
                      </Select>
                    )}
                    {trip &&
                      (zones === null ? (
                        fits === null ? (
                          <Empty>Escribe el peso y las medidas del vehículo para ver dónde cabe.</Empty>
                        ) : (
                          !boardError && <Loading what="los espacios" />
                        )
                      ) : zones.length === 0 ? (
                        <Empty>
                          Este viaje no lleva vehículos de tipo{' '}
                          {CARGO_ITEM_KIND_NAME[d.item.kind].toLowerCase()}.
                        </Empty>
                      ) : (
                        <ZonePlan
                          offers={zones}
                          modality={board?.modality ?? 'RIVER'}
                          picked={d.place}
                          onPick={(p) => set({ place: p })}
                        />
                      ))}
                  </section>
                  <section aria-labelledby="quick-people" className={CARD}>
                    <h2 id="quick-people" className={CARD_TITLE}>
                      3. Personas
                    </h2>
                    <PartyFields
                      legend="Remitente, presente en el mostrador"
                      p={d.sender}
                      onChange={(sender) => set({ sender })}
                    />
                    <Check
                      label={`Recibe la misma persona${destination ? ` en ${destination.locationName}` : ''}`}
                      checked={d.samePerson}
                      onChange={(samePerson) => set({ samePerson })}
                    />
                    {!d.samePerson && (
                      <PartyFields
                        legend="Consignatario, quien recibe"
                        p={d.recipient}
                        onChange={(recipient) => set({ recipient })}
                      />
                    )}
                  </section>
                  <section aria-labelledby="quick-pay" className={CARD}>
                    <h2 id="quick-pay" className={CARD_TITLE}>
                      4. Cobro
                    </h2>
                    {fare ? (
                      <PaymentFields
                        payments={d.payments}
                        total={cents(fare.amount) ?? 0}
                        onChange={(payments) => set({ payments })}
                      />
                    ) : (
                      <Empty>El cobro aparece con el precio: elige la clase del vehículo y el viaje.</Empty>
                    )}
                  </section>
                </form>
              )}
            </div>
            <aside aria-labelledby="quick-summary" className={`${CARD} min-w-0 flex-[1_1_17rem]`}>
              <h2 id="quick-summary" className={CARD_TITLE}>
                Resumen
              </h2>
              <dl className="flex flex-col gap-2 text-sm">
                <SummaryRow label="Vehículo">
                  {[CARGO_ITEM_KIND_NAME[d.item.kind], d.item.plate.trim()].filter(Boolean).join(' ')}
                </SummaryRow>
                <SummaryRow label="Trayecto">
                  {origin && destination
                    ? `${origin.locationName} → ${destination.locationName}`
                    : 'Por elegir'}
                </SummaryRow>
                <SummaryRow label="Viaje">
                  {trip?.departureAt ? when(trip.departureAt) : 'Por elegir'}
                </SummaryRow>
                <SummaryRow label="Espacio">{place ?? 'Por elegir'}</SummaryRow>
              </dl>
              <p role="status" className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                <span className="text-base font-bold">Total</span>
                {fare ? (
                  <span className="font-display text-[1.75rem] font-extrabold tracking-[-0.02em]">
                    {money(fare.amount)}
                  </span>
                ) : (
                  <span className="text-ink-muted">
                    {trip && d.item.priceClass ? 'Sin tarifa en esa ruta' : 'Elige clase y viaje'}
                  </span>
                )}
              </p>
              <p className="text-sm text-ink-muted">
                {fare && `Tarifa de la ruta, clase ${className(fare.priceClassCode)}. `}
                Aquí no se cambia el precio: para eso, registra un pedido y cotízalo.
              </p>
              {!done && (
                <button
                  type="submit"
                  form="quick-form"
                  className={PRIMARY}
                  disabled={busy}
                  aria-busy={busy || undefined}
                >
                  {busy
                    ? 'Vendiendo…'
                    : d.place?.slotCode
                      ? `Vender y reservar ${d.place.slotCode}`
                      : 'Vender'}
                </button>
              )}
            </aside>
          </div>
        )}
      </div>
    </>
  );
}

/** Los viajes del trayecto. */
function useTrips(originId: string, destinationId: string) {
  const [state, setState] = useState<{ leg: string; trips: CargoDeskTrip[] | null; error: string | null }>({
    leg: '',
    trips: null,
    error: null,
  });
  const leg = originId && destinationId ? `${originId}:${destinationId}` : '';
  useEffect(() => {
    if (!leg) return;
    let active = true;
    cargoApi
      .trips({ originBranchId: originId, destinationBranchId: destinationId })
      .then(({ trips }) => active && setState({ leg, trips, error: null }))
      .catch((e: unknown) => active && setState({ leg, trips: null, error: errorMessage(e) }));
    return () => {
      active = false;
    };
  }, [leg]);
  const current = leg !== '' && state.leg === leg ? state : null;
  return { trips: current?.trips ?? null, tripsError: current?.error ?? null };
}

/** Lo libre del viaje elegido; `reloadBoard` lo vuelve a leer. */
function useBoard(originId: string, destinationId: string, tripId: string) {
  const [state, setState] = useState<{ id: string; board: CargoDeskBoard | null; error: string | null }>({
    id: '',
    board: null,
    error: null,
  });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!tripId) return;
    let active = true;
    cargoApi
      .board(tripId, { originBranchId: originId, destinationBranchId: destinationId })
      .then((board) => active && setState({ id: tripId, board, error: null }))
      .catch((e: unknown) => active && setState({ id: tripId, board: null, error: errorMessage(e) }));
    return () => {
      active = false;
    };
  }, [tripId, originId, destinationId, nonce]);
  const current = tripId !== '' && state.id === tripId ? state : null;
  return {
    board: current?.board ?? null,
    boardError: current?.error ?? null,
    reloadBoard: () => setNonce((n) => n + 1),
  };
}

function Done({
  order: o,
  departureAt,
  onRestart,
}: {
  order: CargoOrder;
  /** La salida de la parada donde sube (la del viaje puede ser otra). */
  departureAt: string | null;
  onRestart: () => void;
}) {
  const status = CARGO_STATUS[o.status];
  const [line] = o.lines;
  const [a] = o.assignments;
  const version = o.quotes[0]?.version ?? 1;
  return (
    <>
      <p className="flex flex-wrap items-center justify-between gap-3">
        <strong className="font-display text-[1.75rem] font-extrabold tracking-[-0.02em]">{o.label}</strong>
        <Chip tone={status.tone}>{status.label}</Chip>
      </p>
      <p>
        {line && lineName(line)}
        {a &&
          ` · ${when(departureAt ?? a.trip.plannedDepartureAt)} · ${a.trip.code} · ${a.slotCodes.length > 0 ? `espacio ${a.slotCodes.join(', ')}` : a.fit.zone.name}`}
        . Pagada: {money(o.sale?.total ?? '0')}.
      </p>
      <div className="flex flex-wrap gap-3">
        <a href={quotePrintHref(o.id, version)} target="_blank" rel="noopener" className={PRIMARY}>
          Imprimir cotización<span className="sr-only"> (en otra pestaña)</span>
        </a>
        <button type="button" className={SECONDARY} onClick={onRestart}>
          Otra venta rápida
        </button>
        <Link href={`/panel/pedidos?pedido=${o.id}`} className={SECONDARY}>
          Ver el pedido
        </Link>
      </div>
      <p className="text-sm text-ink-muted">
        La cotización, la aceptación, el pago y el espacio quedaron registrados juntos en el pedido.
      </p>
    </>
  );
}
