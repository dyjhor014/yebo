'use client';

import type { BoardingPassenger, BoardingStop, BoardingView, CareListResponse } from '@yebo/contracts';
import { Dialog } from '@yebo/ui/dialog';
import { Alert, Input, PRIMARY, SECONDARY, ScrollRegion, Select, Success } from '@yebo/ui/form';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CARD,
  CARD_TITLE,
  Chip,
  Empty,
  LiveStatus,
  Loading,
  PAGE_BODY,
  ROW_ACTION,
} from '@/components/panel/kit';
import { CargoOnDeparture } from '@/components/cargo/trip-cargo';
import { CARGO_MODULES } from '@/components/panel/panel-shell';
import { usePanel } from '@/components/panel/panel-session';
import { TRIP_STATUS } from '@/components/trips/trip-kit';
import {
  boardingStops,
  currentStop,
  fullName,
  lastTime,
  listName,
  nameList,
  situationOf,
  stopAction,
} from '@/lib/boarding-draft';
import { boardingApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';
import { BoardDialog, ReasonForm, SituationText, fmtInstant, fmtTime, passengerNotes } from './boarding-kit';
import { ManifestCard } from './manifest-card';

/** Otros celulares embarcan a la vez: la ficha se pone al día sola. */
const REFRESH_MS = 30_000;

/** Embarque del viaje (8.6c, maqueta aprobada): paradas y horas reales, pasajeros, lista de atención y manifiesto. */
export function BoardingTripView({ id }: { id: string }) {
  const { can } = usePanel();
  const [view, setView] = useState<BoardingView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [status, setStatus] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<
    { kind: 'board' | 'deny' | 'undo'; p: BoardingPassenger } | 'care' | null
  >(null);
  /** Turno de la última carga: una respuesta atrasada no pisa a una más nueva. */
  const turn = useRef(0);

  const load = useCallback(async () => {
    const mine = (turn.current += 1);
    const fresh = await boardingApi.view(id);
    if (turn.current === mine) setView(fresh);
    return fresh;
  }, [id]);
  useEffect(() => {
    load().catch((e: unknown) => setError(errorMessage(e)));
    const timer = setInterval(() => {
      // Sin conexión por un momento no es un error: se reintenta en la siguiente.
      if (document.visibilityState === 'visible') load().catch(() => undefined);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  const apply = useCallback((fresh: BoardingView) => {
    turn.current += 1;
    setView(fresh);
  }, []);

  if (!view) {
    return <div className={PAGE_BODY}>{error ? <Alert>{error}</Alert> : <Loading what="el embarque" />}</div>;
  }
  const { trip, stops } = view;
  const origin = stops[0];
  const destination = stops[stops.length - 1];
  const boardable = boardingStops(stops);
  const stop = boardable.find((s) => s.seq === chosen) ?? currentStop(stops);
  const open =
    stop !== null &&
    stop.actualDepartureAt === null &&
    (trip.status === 'OPEN_FOR_SALE' || trip.status === 'DEPARTED');
  const done = async (message: string) => {
    setDialog(null);
    setStatus(message);
    setNotice(message);
    await load().catch((e: unknown) => setError(errorMessage(e)));
  };

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-divider bg-raised px-4 py-5 sm:px-8 lg:px-10">
        <div className="flex flex-col gap-1.5">
          <Link href="/panel/embarque" className="text-sm font-semibold underline underline-offset-4">
            ← Embarque
          </Link>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h1 className="font-display text-[1.625rem] font-extrabold tracking-[-0.02em]">
              Embarque · {origin?.name} → {destination?.name}
            </h1>
            <Chip tone={TRIP_STATUS[trip.status].tone}>{TRIP_STATUS[trip.status].label}</Chip>
          </div>
          <p className="text-sm text-ink-muted">
            {trip.code} · {fmtInstant(trip.plannedDepartureAt)} ·{' '}
            {trip.vehicle ? trip.vehicle.code : 'sin unidad'}
          </p>
        </div>
      </header>
      <LiveStatus message={status} />
      <div className={`${PAGE_BODY} max-w-[96rem]`}>
        {error && <Alert>{error}</Alert>}
        {notice && <Success>{notice}</Success>}
        <div className="flex flex-wrap items-start gap-5">
          <div className="flex min-w-0 flex-[3_1_34rem] flex-col gap-4">
            <StopsCard
              view={view}
              reload={load}
              onChange={apply}
              onMessage={(m) => {
                setStatus(m);
                setNotice(m);
              }}
              canCorrect={can('boarding.correct')}
            />

            {stop ? (
              <section aria-labelledby="h-passengers" className={CARD}>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <h2 id="h-passengers" className={CARD_TITLE}>
                    Suben en {stop.name}
                  </h2>
                  <div className="flex flex-wrap gap-3">
                    {open && (
                      <Link href={`/panel/embarque/${id}/escanear?parada=${stop.seq}`} className={PRIMARY}>
                        Escanear boletos
                      </Link>
                    )}
                    <button type="button" className={SECONDARY} onClick={() => setDialog('care')}>
                      Lista de atención
                    </button>
                  </div>
                </div>
                {boardable.length > 1 && (
                  <div className="max-w-72">
                    <Select
                      label="Parada"
                      value={stop.seq}
                      onChange={(e) => setChosen(Number(e.target.value))}
                    >
                      {boardable.map((s) => (
                        <option key={s.seq} value={s.seq}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
                {!open && stop.actualDepartureAt && (
                  <p className="text-sm text-ink-muted">
                    El embarque cerró con la salida de {stop.name}, {fmtInstant(stop.actualDepartureAt)}.
                  </p>
                )}
                <PassengerTable
                  passengers={view.passengers.filter((p) => p.fromSeq === stop.seq)}
                  stop={stop}
                  open={open}
                  onAction={(kind, p) => setDialog({ kind, p })}
                />
              </section>
            ) : (
              <Empty>El viaje no tiene paradas donde subir.</Empty>
            )}
          </div>
          {can('manifests.issue') && (
            <div className="flex min-w-0 flex-[1_1_22rem] flex-col gap-4">
              <ManifestCard view={view} />
            </div>
          )}
        </div>
      </div>
      {dialog === 'care' && <CareDialog tripId={id} stops={stops} onClose={() => setDialog(null)} />}
      {dialog !== null && dialog !== 'care' && dialog.kind === 'board' && (
        <BoardDialog
          p={dialog.p}
          onClose={() => setDialog(null)}
          onBoard={async (luggage) => {
            await boardingApi.board(id, {
              stopSeq: dialog.p.fromSeq,
              ticket: { ticketId: dialog.p.ticketId },
              luggage,
            });
            await done(`${fullName(dialog.p)} embarcó.`);
          }}
        />
      )}
      {dialog !== null && dialog !== 'care' && dialog.kind !== 'board' && (
        <Dialog
          title={
            dialog.kind === 'deny'
              ? `Denegar a ${dialog.p.givenNames}`
              : `Deshacer el embarque de ${dialog.p.givenNames}`
          }
          description={
            dialog.kind === 'deny'
              ? 'No sube ahora. El boleto sigue vigente: puede embarcar después, antes de la salida.'
              : 'Vuelve a estar por embarcar. Se borra el equipaje registrado.'
          }
          onRequestClose={() => setDialog(null)}
        >
          <ReasonForm
            label="Motivo"
            action={dialog.kind === 'deny' ? 'Denegar' : 'Deshacer embarque'}
            onCancel={() => setDialog(null)}
            onSubmit={async (reason) => {
              if (dialog.kind === 'deny') {
                await boardingApi.deny(id, {
                  stopSeq: dialog.p.fromSeq,
                  ticketId: dialog.p.ticketId,
                  reason,
                });
                await done(`Embarque denegado a ${fullName(dialog.p)}.`);
              } else {
                await boardingApi.undo(id, { ticketId: dialog.p.ticketId, reason });
                await done(`${fullName(dialog.p)} vuelve a estar por embarcar.`);
              }
            }}
          />
        </Dialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Paradas y horas reales
// ---------------------------------------------------------------------------------------------------------------

function planned(s: BoardingStop, i: number, last: boolean): string {
  if (i === 0) return `Sale ${fmtInstant(s.plannedDepartureAt ?? '')}`;
  const arrives = s.plannedArrivalAt ? `Llega ${fmtInstant(s.plannedArrivalAt)}` : '';
  return last || !s.plannedDepartureAt ? arrives : `${arrives} · sale ${fmtTime(s.plannedDepartureAt)}`;
}

function StopsCard({
  view,
  reload,
  onChange,
  onMessage,
  canCorrect,
}: {
  view: BoardingView;
  reload: () => Promise<BoardingView>;
  onChange: (v: BoardingView) => void;
  onMessage: (m: string) => void;
  canCorrect: boolean;
}) {
  const { can, hasModule } = usePanel();
  const freight = can('cargo.read') && CARGO_MODULES.some(hasModule);
  const { stops } = view;
  const [asking, setAsking] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = useRef<HTMLHeadingElement>(null);
  /** Al volver de la confirmación, el foco regresa al botón que la abrió. */
  const returnTo = useRef<number | null>(null);
  const last = lastTime(view);

  useEffect(() => {
    if (asking !== null) confirm.current?.focus();
  }, [asking]);

  const run = async (fn: () => Promise<BoardingView>, message: string) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await fn());
      setAsking(null);
      onMessage(message);
    } catch (e) {
      setError(errorMessage(e));
      // Otro equipo pudo adelantarse: se muestra lo que hay ahora.
      reload().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };
  const back = () => {
    returnTo.current = asking;
    setAsking(null);
  };
  /** Con la lista al día: los nombres de los no presentados salen de ella. */
  const ask = async (seq: number) => {
    setBusy(true);
    setError(null);
    try {
      await reload();
      setAsking(seq);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="h-stops" className={CARD}>
      <h2 id="h-stops" className={CARD_TITLE}>
        Paradas y horas reales
      </h2>
      {error && <Alert>{error}</Alert>}
      <ol className="flex flex-col">
        {stops.map((s, i) => {
          const isLast = i === stops.length - 1;
          const action = stopAction(view, s.seq);
          const absent = view.passengers.filter((p) => p.fromSeq === s.seq && situationOf(p) === 'pending');
          const later = boardingStops(stops).filter((x) => x.seq > s.seq);
          return (
            <li key={s.seq} className="flex flex-col gap-3 border-t border-divider py-3.5 first:border-t-0">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-base font-bold">{s.name}</span>
                  <span className="text-sm text-ink-muted">{planned(s, i, isLast)}</span>
                  {(s.actualArrivalAt || s.actualDepartureAt) && (
                    <span className="text-sm font-semibold">
                      {[
                        s.actualArrivalAt && `Llegó ${fmtInstant(s.actualArrivalAt)}`,
                        s.actualDepartureAt && `Salió ${fmtInstant(s.actualDepartureAt)}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                  <span className="flex flex-wrap gap-2">
                    {isLast ? (
                      <Chip tone="none">Destino</Chip>
                    ) : (
                      <>
                        {s.boarded > 0 && (
                          <Chip tone="ok">
                            {s.boarded} {s.boarded === 1 ? 'embarcado' : 'embarcados'}
                          </Chip>
                        )}
                        {s.pending > 0 && <Chip tone="none">{s.pending} por embarcar</Chip>}
                        {s.denied > 0 && (
                          <Chip tone="bad">
                            {s.denied} {s.denied === 1 ? 'denegado' : 'denegados'}
                          </Chip>
                        )}
                        {s.noShow > 0 && (
                          <Chip tone="warn">
                            {s.noShow} {s.noShow === 1 ? 'no presentado' : 'no presentados'}
                          </Chip>
                        )}
                        {s.boarded + s.pending + s.denied + s.noShow === 0 && (
                          <Chip tone="none">Nadie sube aquí</Chip>
                        )}
                      </>
                    )}
                  </span>
                </div>
                {action && asking !== s.seq && (
                  <div className="flex flex-col items-start gap-1 sm:items-end">
                    <button
                      type="button"
                      ref={(el) => {
                        if (el && returnTo.current === s.seq) {
                          returnTo.current = null;
                          el.focus();
                        }
                      }}
                      className={action.kind === 'depart' ? PRIMARY : SECONDARY}
                      disabled={busy || action.blockedBy !== null}
                      aria-describedby={action.blockedBy ? `why-${s.seq}` : undefined}
                      aria-label={`Registrar ${action.kind === 'depart' ? 'salida' : 'llegada'} de ${s.name}`}
                      onClick={() =>
                        action.kind === 'depart'
                          ? void ask(s.seq)
                          : void run(
                              () => boardingApi.arrive(view.trip.id, s.seq),
                              `Llegada a ${s.name} registrada.`,
                            )
                      }
                    >
                      Registrar {action.kind === 'depart' ? 'salida' : 'llegada'}
                    </button>
                    {action.blockedBy && (
                      <span id={`why-${s.seq}`} className="text-[0.8125rem] text-ink-muted">
                        {action.blockedBy}
                      </span>
                    )}
                  </div>
                )}
              </div>
              {asking === s.seq && action?.kind === 'depart' && (
                <div
                  role="alertdialog"
                  aria-labelledby={`ask-${s.seq}`}
                  aria-describedby={`ask-d-${s.seq}`}
                  onKeyDown={(e) => e.key === 'Escape' && back()}
                  className="flex flex-col gap-3 rounded-xl border border-control-strong bg-canvas p-4"
                >
                  <h3
                    ref={confirm}
                    id={`ask-${s.seq}`}
                    tabIndex={-1}
                    className="text-base font-bold outline-none"
                  >
                    ¿Registrar ahora la salida de {s.name}?
                  </h3>
                  <ul id={`ask-d-${s.seq}`} className="flex list-disc flex-col gap-1.5 pl-5 text-[0.9375rem]">
                    <li>
                      {absent.length === 0 ? (
                        'Nadie queda como no presentado.'
                      ) : (
                        <>
                          {absent.length === 1
                            ? '1 pasajero quedará como '
                            : `${absent.length} pasajeros quedarán como `}
                          <strong>{absent.length === 1 ? 'no presentado' : 'no presentados'}</strong>:{' '}
                          {nameList(absent.map(fullName))}.
                        </>
                      )}
                    </li>
                    <li>Se cierran la venta, los cambios y el embarque de {s.name}.</li>
                    {later.length > 0 && (
                      <li>
                        {nameList(later.map((x) => x.name))} {later.length === 1 ? 'sigue' : 'siguen'}{' '}
                        vendiendo.
                      </li>
                    )}
                  </ul>
                  {freight && <CargoOnDeparture tripId={view.trip.id} seq={s.seq} />}
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="button"
                      className={PRIMARY}
                      disabled={busy}
                      aria-busy={busy || undefined}
                      onClick={() =>
                        void run(
                          () => boardingApi.depart(view.trip.id, s.seq),
                          `Salida de ${s.name} registrada.`,
                        )
                      }
                    >
                      Sí, salió
                    </button>
                    <button type="button" className={SECONDARY} onClick={back}>
                      Volver
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {last && (
        <div className="flex flex-col gap-3 border-t border-divider pt-4">
          <p className="text-[0.9375rem]">
            <strong>Última hora registrada:</strong> {last.kind === 'departure' ? 'salida de' : 'llegada a'}{' '}
            {last.stop.name}, {fmtInstant(last.at)}
            {last.by && `, ${last.by}`}.
          </p>
          {canCorrect && (
            <RevertForm
              key={`${last.kind}-${last.stop.seq}-${last.at}`}
              what={last.kind === 'departure' ? 'la salida' : 'la llegada'}
              busy={busy}
              onRevert={(reason) =>
                run(
                  () => boardingApi.revertLast(view.trip.id, reason),
                  `Se revirtió la ${last.kind === 'departure' ? 'salida de' : 'llegada a'} ${last.stop.name}.`,
                )
              }
            />
          )}
        </div>
      )}
    </section>
  );
}

/** Revertir la última hora (P19, `boarding.correct`): plegado, con su motivo. */
function RevertForm({
  what,
  busy,
  onRevert,
}: {
  what: string;
  busy: boolean;
  onRevert: (reason: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);
  if (!open) {
    return (
      <button type="button" className={`${SECONDARY} self-start`} onClick={() => setOpen(true)}>
        Se registró por error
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
    <form className="flex flex-col gap-3" noValidate onSubmit={submit}>
      <Input
        label={`Motivo para revertir ${what}`}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={300}
        error={invalid ? 'Escribe el motivo (3 caracteres o más)' : undefined}
        hint={
          what === 'la salida'
            ? 'Reabre la parada y los no presentados por esa salida vuelven a estar vigentes.'
            : 'La parada vuelve a estar sin llegada.'
        }
        autoFocus
      />
      <div className="flex flex-wrap gap-3">
        <button
          type="submit"
          className={`${SECONDARY} border-danger text-danger`}
          disabled={busy}
          aria-busy={busy || undefined}
        >
          Revertir {what}
        </button>
        <button type="button" className={SECONDARY} onClick={() => setOpen(false)}>
          Volver
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Pasajeros y lista de atención
// ---------------------------------------------------------------------------------------------------------------

function PassengerTable({
  passengers,
  stop,
  open,
  onAction,
}: {
  passengers: BoardingPassenger[];
  stop: BoardingStop;
  open: boolean;
  onAction: (kind: 'board' | 'deny' | 'undo', p: BoardingPassenger) => void;
}) {
  if (passengers.length === 0) return <Empty>Nadie tiene boleto para subir en {stop.name}.</Empty>;
  return (
    <ScrollRegion label={`Pasajeros que suben en ${stop.name}`}>
      <table className="w-full min-w-[40rem] border-collapse text-left text-[0.9375rem]">
        <thead>
          <tr className="bg-canvas text-sm">
            <th scope="col" className="px-3 py-2.5 font-bold">
              Pasajero
            </th>
            <th scope="col" className="px-3 py-2.5 font-bold">
              Lugar
            </th>
            <th scope="col" className="px-3 py-2.5 font-bold">
              Embarque
            </th>
            {open && (
              <th scope="col" className="px-3 py-2.5 font-bold">
                Acción
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {passengers.map((p) => {
            const s = situationOf(p);
            return (
              <tr key={p.ticketId} className="border-t border-divider align-top">
                <th scope="row" className="px-3 py-3 font-semibold">
                  {listName(p)}
                  <span className="block text-sm font-normal text-ink-muted">{passengerNotes(p)}</span>
                </th>
                <td className="px-3 py-3">
                  <span className={p.resourceCode === null ? undefined : 'whitespace-nowrap'}>{p.place}</span>
                  <span className="block text-sm text-ink-muted">a {p.destination}</span>
                </td>
                <td className="px-3 py-3">
                  <SituationText p={p} />
                </td>
                {open && (
                  <td className="px-1 py-1.5 whitespace-nowrap">
                    {s === 'boarded' && (
                      <button
                        type="button"
                        className={ROW_ACTION}
                        aria-label={`Deshacer el embarque de ${fullName(p)}`}
                        onClick={() => onAction('undo', p)}
                      >
                        Deshacer
                      </button>
                    )}
                    {(s === 'pending' || s === 'denied') && (
                      <button
                        type="button"
                        className={ROW_ACTION}
                        aria-label={`Embarcar a ${fullName(p)}`}
                        onClick={() => onAction('board', p)}
                      >
                        Embarcar
                      </button>
                    )}
                    {s === 'pending' && (
                      <button
                        type="button"
                        className={ROW_ACTION}
                        aria-label={`Denegar a ${fullName(p)}`}
                        onClick={() => onAction('deny', p)}
                      >
                        Denegar
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

/** Gestantes con consentimiento vigente. Se pide al abrirla: cada consulta queda en el registro de accesos. */
function CareDialog({
  tripId,
  stops,
  onClose,
}: {
  tripId: string;
  stops: BoardingStop[];
  onClose: () => void;
}) {
  const [list, setList] = useState<CareListResponse['passengers'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      setList((await boardingApi.care(tripId)).passengers);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Lista de atención"
      description="Gestantes que dieron su consentimiento por escrito. Es un dato sensible: cada consulta queda en el registro de accesos."
      onRequestClose={onClose}
    >
      {error && <Alert>{error}</Alert>}
      {list === null ? (
        <button
          type="button"
          className={`${PRIMARY} self-start`}
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => void open()}
        >
          {busy ? 'Abriendo…' : 'Ver la lista'}
        </button>
      ) : list.length === 0 ? (
        <Empty>Nadie en este viaje.</Empty>
      ) : (
        <ul aria-label="Pasajeros con atención" className="flex flex-col">
          {list.map((p) => (
            <li
              key={p.ticketId}
              className="flex flex-col gap-0.5 border-t border-divider py-3 first:border-t-0"
            >
              <span className="font-bold">{fullName(p)}</span>
              <span className="text-sm text-ink-muted">
                {p.resourceCode ?? p.zoneCode} · sube en {stops[p.fromSeq]?.name}, baja en{' '}
                {stops[p.toSeq]?.name}
              </span>
              <span className="text-sm">
                Gestante · {p.medicalCertificate ? 'con certificado médico' : 'sin certificado médico'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
