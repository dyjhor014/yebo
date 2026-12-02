'use client';

import type { BoardingTrip, BoardingView, TransferDeskTrip, TransferSummary } from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Success } from '@yebo/ui/form';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { fmtInstant, fmtTime } from '@/components/boarding/boarding-kit';
import {
  CARD,
  CARD_TITLE,
  Chip,
  DANGER_BUTTON,
  Empty,
  LiveStatus,
  Loading,
  PageHeader,
  today,
} from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { TRIP_STATUS } from '@/components/trips/trip-kit';
import { lastTime } from '@/lib/boarding-draft';
import {
  departing,
  holdLegs,
  legText,
  loadsText,
  nextStop,
  packagesText,
  readyText,
} from '@/lib/departure-format';
import { boardingApi, transfersApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';
import { TRANSFER_STATUS } from '@/lib/transfer-format';

/** Otros equipos registran a la vez: la ficha se pone al día sola. */
const REFRESH_MS = 30_000;

/**
 * Salidas (Fase 9.8, maqueta aprobada): los viajes del día, su salida y llegada, y la carga que llevan. Para la empresa
 * de encomiendas (con o sin pasajes): la salida despacha sus cargas listas (F9-Q12).
 */
export function DeparturesView() {
  const params = useSearchParams();
  const router = useRouter();
  const { can } = usePanel();
  const cargo = can('shipments.read');
  const [date, setDate] = useState(() => today());
  const [trips, setTrips] = useState<BoardingTrip[] | null>(null);
  const [loads, setLoads] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const selected = params.get('viaje');

  const select = (id: string) => router.replace(`/panel/salidas?viaje=${id}`, { scroll: false });

  const loadTrips = useCallback(
    async (live: () => boolean = () => true) => {
      setError(null);
      try {
        const r = await boardingApi.trips(date);
        if (!live()) return;
        setTrips(r.trips);
        if (cargo) {
          const counts = await Promise.all(
            r.trips.map(async (t) => {
              const { transfers } = await transfersApi.list({ tripId: t.id });
              return [t.id, transfers.filter((x) => x.status !== 'CANCELLED').length] as const;
            }),
          );
          if (live()) setLoads(Object.fromEntries(counts));
        }
      } catch (e) {
        if (live()) setError(errorMessage(e));
      }
    },
    [date, cargo],
  );
  useEffect(() => {
    if (!date) return;
    let live = true;
    setTrips(null);
    void loadTrips(() => live);
    return () => {
      live = false;
    };
  }, [date, loadTrips]);

  return (
    <>
      <PageHeader
        title="Salidas"
        subtitle="Registra la salida y la llegada de cada viaje. La salida despacha sus cargas."
      />
      <div className="flex w-full max-w-[96rem] flex-wrap items-start gap-5 px-4 py-6 sm:px-8 lg:px-10">
        <section aria-labelledby="h-trips" className={`${CARD} min-w-0 flex-[1_1_18rem] lg:max-w-[25rem]`}>
          <h2 id="h-trips" className={CARD_TITLE}>
            Viajes del día
          </h2>
          <div className="max-w-56">
            <Input label="Fecha" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          {error && <Alert>{error}</Alert>}
          {!trips ? (
            !error && date !== '' && <Loading what="los viajes" />
          ) : trips.length === 0 ? (
            <Empty>No hay viajes con paradas ese día.</Empty>
          ) : (
            <ul aria-label="Viajes del día" className="flex flex-col gap-2">
              {trips.map((t) => {
                const on = t.id === selected;
                return (
                  <li
                    key={t.id}
                    className={`flex flex-col gap-1.5 rounded-[0.625rem] p-3 ${on ? 'border-2 border-ink bg-canvas' : 'border border-divider'}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        aria-current={on ? 'true' : undefined}
                        onClick={() => select(t.id)}
                        className="min-h-11 text-left text-[0.9375rem] font-bold underline underline-offset-4"
                      >
                        {fmtTime(t.plannedDepartureAt)} · {t.code.replace(/-\d{6}-\d{4}$/, '')}
                        <span className="block font-semibold">
                          {t.vehicle ? t.vehicle.code : 'Sin unidad'}
                        </span>
                      </button>
                      <Chip tone={TRIP_STATUS[t.status].tone}>{TRIP_STATUS[t.status].label}</Chip>
                    </div>
                    <p className="text-sm text-ink-muted">
                      {t.origin} → {t.destination}
                      {cargo && loads[t.id] !== undefined && ` · ${loadsText(loads[t.id] ?? 0)}`}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-sm text-ink-muted">
            Los viajes a la venta, en viaje o que ya llegaron, con alguna parada ese día.
          </p>
        </section>
        {selected ? (
          <DepartureTrip
            key={selected}
            id={selected}
            date={date}
            cargo={cargo}
            onChanged={() => void loadTrips()}
          />
        ) : (
          trips &&
          trips.length > 0 && (
            <p className="flex-[999_1_30rem] py-4 text-ink-muted">
              Elige un viaje para registrar su salida o su llegada.
            </p>
          )
        )}
      </div>
    </>
  );
}

function DepartureTrip({
  id,
  date,
  cargo,
  onChanged,
}: {
  id: string;
  date: string;
  cargo: boolean;
  onChanged: () => void;
}) {
  const { can } = usePanel();
  const [view, setView] = useState<BoardingView | null>(null);
  const [transfers, setTransfers] = useState<TransferSummary[] | null>(null);
  const [desk, setDesk] = useState<TransferDeskTrip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirmTitle = useRef<HTMLHeadingElement>(null);
  const turn = useRef(0);

  const load = useCallback(async () => {
    const mine = (turn.current += 1);
    const [fresh, list, deskTrips] = await Promise.all([
      boardingApi.view(id),
      cargo ? transfersApi.list({ tripId: id }) : Promise.resolve(null),
      cargo ? transfersApi.deskTrips(date).catch(() => null) : Promise.resolve(null),
    ]);
    if (turn.current !== mine) return;
    setView(fresh);
    setTransfers(list ? list.transfers.filter((t) => t.status !== 'CANCELLED') : null);
    setDesk(deskTrips?.trips.find((t) => t.id === id) ?? null);
  }, [id, date, cargo]);
  useEffect(() => {
    load().catch((e: unknown) => setError(errorMessage(e)));
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load().catch(() => undefined);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  useEffect(() => {
    if (asking) confirmTitle.current?.focus();
  }, [asking]);

  if (!view) {
    return (
      <div className="flex-[999_1_34rem]">{error ? <Alert>{error}</Alert> : <Loading what="el viaje" />}</div>
    );
  }
  const { trip, stops } = view;
  const running = trip.status === 'OPEN_FOR_SALE' || trip.status === 'DEPARTED';
  const next = running ? nextStop(stops) : null;
  const last = lastTime(view);
  const goes = next?.kind === 'depart' && transfers ? departing(transfers, next.stop.seq) : null;
  const legs = desk ? holdLegs(desk) : [];

  const run = async (fn: () => Promise<BoardingView>, message: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setView(await fn());
      setAsking(false);
      setNotice(message);
      setStatus(message);
      onChanged();
      await load().catch(() => undefined);
    } catch (e) {
      setError(errorMessage(e));
      load().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="h-trip" className={`${CARD} min-w-0 flex-[999_1_34rem]`}>
      <LiveStatus message={status} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="h-trip" className={CARD_TITLE}>
          {fmtTime(trip.plannedDepartureAt)} · {trip.code.replace(/-\d{6}-\d{4}$/, '')} ·{' '}
          {trip.vehicle ? trip.vehicle.code : 'sin unidad'}
        </h2>
        <Chip tone={TRIP_STATUS[trip.status].tone}>{TRIP_STATUS[trip.status].label}</Chip>
      </div>
      <p className="text-sm text-ink-muted">
        {stops.map((s) => s.name).join(' → ')} · sale {fmtInstant(trip.plannedDepartureAt)}
      </p>

      <ol aria-label="Paradas" className="flex flex-col">
        {stops.map((s, i) => {
          const isLast = i === stops.length - 1;
          const done = isLast ? s.actualArrivalAt !== null : s.actualDepartureAt !== null;
          const isNext = next?.stop.seq === s.seq;
          const prevision =
            i === 0
              ? `Sale ${fmtTime(s.plannedDepartureAt ?? trip.plannedDepartureAt)}`
              : [
                  s.plannedArrivalAt && `Llega ${fmtInstant(s.plannedArrivalAt)}`,
                  !isLast && s.plannedDepartureAt && `sale ${fmtTime(s.plannedDepartureAt)}`,
                ]
                  .filter(Boolean)
                  .join(' · ');
          const real = [
            s.actualArrivalAt && `Llegó ${fmtTime(s.actualArrivalAt)}`,
            s.actualDepartureAt && `Salió ${fmtTime(s.actualDepartureAt)}`,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <li
              key={s.seq}
              className="grid grid-cols-[1.125rem_1fr_auto] items-start gap-3.5 border-t border-divider py-3 first:border-t-0"
            >
              <span
                aria-hidden="true"
                className={`mt-1 size-4 rounded-full ${done ? 'border-2 border-action bg-action' : isNext ? 'border-[3px] border-ink bg-raised' : 'border-2 border-control-strong bg-raised'}`}
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <strong className="text-[0.9375rem]">{s.name}</strong>
                <span className="text-sm text-ink-muted">{prevision}</span>
              </span>
              <span className="text-right text-sm">
                {real || (isNext ? (next.kind === 'depart' ? 'Por salir' : 'Por llegar') : '—')}
              </span>
            </li>
          );
        })}
      </ol>

      {notice && <Success>{notice}</Success>}
      {error && <Alert>{error}</Alert>}

      {next && !asking && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className={PRIMARY}
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() =>
                next.kind === 'depart'
                  ? setAsking(true)
                  : void run(
                      () => boardingApi.arrive(trip.id, next.stop.seq),
                      `Llegada a ${next.stop.name} registrada.`,
                    )
              }
            >
              {next.kind === 'depart'
                ? `Registrar la salida de ${next.stop.name}`
                : `Registrar la llegada a ${next.stop.name}`}
            </button>
          </div>
          {next.kind === 'depart' && (
            <p className="text-sm text-ink-muted">
              Al registrar la salida, las cargas listas salen con el viaje y sus encomiendas pasan a «En
              camino».
            </p>
          )}
        </div>
      )}

      {next?.kind === 'depart' && asking && (
        <div
          role="alertdialog"
          aria-labelledby="ask-depart"
          aria-describedby="ask-depart-d"
          onKeyDown={(e) => e.key === 'Escape' && setAsking(false)}
          className="flex flex-col gap-3 rounded-[0.625rem] border-2 border-ink bg-raised p-4"
        >
          <h3 ref={confirmTitle} id="ask-depart" tabIndex={-1} className="text-base font-bold outline-none">
            Registrar la salida de {next.stop.name}
          </h3>
          <div id="ask-depart-d" className="flex flex-col gap-3">
            <p className="text-[0.9375rem]">
              Hora: ahora.{' '}
              {goes === null ? (
                'Las cargas listas que suben aquí salen con el viaje.'
              ) : goes.ready.length === 0 ? (
                'No sale ninguna carga desde aquí.'
              ) : (
                <>
                  Salen con el viaje <strong>{readyText(goes.ready.length)}</strong>:{' '}
                  {packagesText(goes.packages)}.
                </>
              )}
            </p>
            {goes && goes.loading.length > 0 && (
              <p className="rounded-lg bg-warning-surface px-3 py-2.5 text-sm text-warning">
                {goes.loading.map((t) => t.label).join(', ')}{' '}
                {goes.loading.length === 1
                  ? 'todavía se está cargando: no sale'
                  : 'todavía se están cargando: no salen'}{' '}
                con el viaje y sus bultos se quedan en el almacén. Si deben ir, ciérralas en Traslados antes
                de registrar la salida.
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className={PRIMARY}
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() =>
                void run(
                  () => boardingApi.depart(trip.id, next.stop.seq),
                  `Salida de ${next.stop.name} registrada.`,
                )
              }
            >
              Registrar salida
            </button>
            <button type="button" className={SECONDARY} onClick={() => setAsking(false)}>
              Volver
            </button>
          </div>
        </div>
      )}

      {last && can('boarding.correct') && (
        <RevertForm
          key={`${last.kind}-${last.stop.seq}-${last.at}`}
          what={`${last.kind === 'departure' ? 'la salida de' : 'la llegada a'} ${last.stop.name}`}
          departure={last.kind === 'departure'}
          busy={busy}
          onRevert={(reason) =>
            run(
              () => boardingApi.revertLast(trip.id, reason),
              `Se deshizo ${last.kind === 'departure' ? 'la salida de' : 'la llegada a'} ${last.stop.name}.`,
            )
          }
        />
      )}

      {cargo && (
        <>
          <h3 className="pt-2 text-[0.9375rem] font-bold">Carga del viaje</h3>
          {!transfers ? (
            <Loading what="la carga" />
          ) : transfers.length === 0 ? (
            <p className="text-sm text-ink-muted">Este viaje no lleva cargas de encomiendas.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[30rem] border-collapse text-left text-sm">
                <caption className="pb-2 text-left text-sm text-ink-muted">
                  Cargas de encomiendas en este viaje
                </caption>
                <thead>
                  <tr className="bg-canvas">
                    <th scope="col" className="px-3 py-2.5">
                      Carga
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Tramo
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right">
                      Bultos
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Estado
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {transfers.map((t) => (
                    <tr key={t.id} className="border-t border-divider">
                      <th scope="row" className="px-3 py-1 font-normal">
                        <Link
                          href={`/panel/traslados?traslado=${t.id}`}
                          className="inline-flex min-h-11 items-center font-bold whitespace-nowrap underline underline-offset-4"
                        >
                          {t.label}
                        </Link>
                      </th>
                      <td className="px-3 py-2.5">{legText(t)}</td>
                      <td className="px-3 py-2.5 text-right">{t.packages}</td>
                      <td className="px-3 py-2.5">
                        <Chip tone={TRANSFER_STATUS[t.status].tone}>{TRANSFER_STATUS[t.status].label}</Chip>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {legs.map((l) => (
            <div key={l.key} className="flex flex-col gap-1.5">
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <span className="font-semibold">{l.label}</span>
                <span>{l.text}</span>
              </div>
              <div aria-hidden="true" className="h-2.5 overflow-hidden rounded-full bg-ink/10">
                <span className="block h-full bg-rail" style={{ width: `${(l.used * 100).toFixed(1)}%` }} />
              </div>
            </div>
          ))}
          <p className="text-sm text-ink-muted">
            {legs.length > 0 && 'La bodega cuenta lo que ya está cargado. '}Las cargas se arman en Traslados.
          </p>
        </>
      )}

      <h3 className="pt-2 text-[0.9375rem] font-bold">Horas registradas</h3>
      {view.timeEvents.length === 0 ? (
        <p className="text-sm text-ink-muted">Todavía no hay horas registradas.</p>
      ) : (
        <ul className="flex flex-col text-sm">
          {view.timeEvents.map((e, i) => (
            <li key={`${e.at}-${i}`} className="py-1.5">
              {EVENT[e.event]} {stops[e.stopSeq]?.name} · {fmtInstant(e.at)}
              {e.by && ` · ${e.by}`}
              {e.reason && ` · «${e.reason}»`}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const EVENT: Record<BoardingView['timeEvents'][number]['event'], string> = {
  DEPARTED: 'Salió de',
  ARRIVED: 'Llegó a',
  DEPARTURE_REVERTED: 'Se deshizo la salida de',
  ARRIVAL_REVERTED: 'Se deshizo la llegada a',
};

/** Deshacer la última hora (P19, `boarding.correct`): plegado, con su motivo. */
function RevertForm({
  what,
  departure,
  busy,
  onRevert,
}: {
  what: string;
  departure: boolean;
  busy: boolean;
  onRevert: (reason: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);
  if (!open) {
    return (
      <button type="button" className={`${DANGER_BUTTON} self-start`} onClick={() => setOpen(true)}>
        Deshacer la última
      </button>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 3) return setInvalid(true);
    setInvalid(false);
    void onRevert(reason.trim());
  };
  return (
    <form
      noValidate
      onSubmit={submit}
      aria-labelledby="h-revert"
      className="flex flex-col gap-3 rounded-[0.625rem] border-2 border-danger bg-raised p-4"
    >
      <h3 id="h-revert" className="text-base font-bold">
        Deshacer {what}
      </h3>
      <p className="text-[0.9375rem]">
        Es para una hora registrada por error.
        {departure && ' Las cargas que salieron vuelven a «Listo» y sus encomiendas al almacén.'}
      </p>
      <Input
        label="Motivo (obligatorio)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={300}
        error={invalid ? 'Escribe el motivo (3 caracteres o más)' : undefined}
        hint="Queda en el historial con tu nombre."
        autoFocus
      />
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={DANGER_BUTTON} disabled={busy} aria-busy={busy || undefined}>
          Deshacer {departure ? 'la salida' : 'la llegada'}
        </button>
        <button type="button" className={SECONDARY} onClick={() => setOpen(false)}>
          Volver
        </button>
      </div>
    </form>
  );
}
