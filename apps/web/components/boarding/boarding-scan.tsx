'use client';

import {
  DOC_TYPES,
  DOC_TYPE_NAME,
  docNumberError,
  normalizeDocNumber,
  type BoardingPassenger,
  type BoardingView,
  type DocType,
} from '@yebo/contracts';
import { Alert, Input, Select } from '@yebo/ui/form';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Empty, Loading } from '@/components/panel/kit';
import { AuthRequestError } from '@/lib/auth-client';
import {
  boardingStops,
  currentStop,
  fullName,
  infantText,
  listName,
  luggageText,
  situationOf,
} from '@/lib/boarding-draft';
import { boardingApi } from '@/lib/panel-api';
import { isTicketQr } from '@/lib/qr-scan';
import { errorMessage } from '@/lib/site-api';
import { docShort } from '@/lib/ticket-format';
import { ReasonForm, SituationText, fmtInstant, minorNote, passengerNotes, useLuggage } from './boarding-kit';
import { QrCamera } from './qr-camera';

type Screen =
  | { kind: 'scan' }
  | { kind: 'reading'; qr: string }
  /** `qr`: cómo se identificó al pasajero (null, por documento o en la lista). */
  | { kind: 'passenger'; p: BoardingPassenger; qr: string | null }
  | { kind: 'rejected'; message: string }
  /** Sin respuesta de YEBO: no se sabe si vale. Se puede reintentar sin volver a leerlo. */
  | { kind: 'offline'; qr: string; message: string }
  | { kind: 'search' }
  | { kind: 'list' };

const BIG =
  'inline-flex min-h-13 w-full items-center justify-center rounded-[var(--radius-control)] px-4 text-base font-bold disabled:opacity-60';
const BIG_PRIMARY = `${BIG} bg-action text-on-action hover:bg-action-hover`;
const BIG_SECONDARY = `${BIG} border border-control-strong bg-raised text-ink hover:bg-ink/5`;

/** Embarque en el celular (8.6c, maqueta aprobada): escanear, equipaje, rechazos con su motivo, documento y lista. */
export function BoardingScan({ id }: { id: string }) {
  const asked = useSearchParams().get('parada');
  const [view, setView] = useState<BoardingView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>({ kind: 'scan' });
  const [done, setDone] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const turn = useRef(0);

  const load = useCallback(async () => {
    const fresh = await boardingApi.view(id);
    setView(fresh);
  }, [id]);
  useEffect(() => {
    load().catch((e: unknown) => setError(errorMessage(e)));
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load().catch(() => undefined);
    }, 30_000);
    return () => clearInterval(timer);
  }, [load]);
  // Cada resultado se anuncia y recibe el foco; al volver a escanear, no se mueve.
  useEffect(() => {
    if (screen.kind !== 'scan' && screen.kind !== 'reading') title.current?.focus();
  }, [screen]);

  const stops = view ? boardingStops(view.stops) : [];
  const stop = view ? (stops.find((s) => String(s.seq) === asked) ?? currentStop(view.stops)) : null;
  const stopSeq = stop?.seq;
  const go = useCallback((next: Screen) => {
    turn.current += 1;
    setScreen(next);
  }, []);

  const read = useCallback(
    async (qr: string) => {
      if (stopSeq === undefined) return;
      setDone(null);
      if (!isTicketQr(qr)) return go({ kind: 'rejected', message: 'Ese QR no es de un boleto' });
      go({ kind: 'reading', qr });
      const mine = turn.current;
      const show = (next: Screen) => turn.current === mine && go(next);
      try {
        const p = await boardingApi.scan(id, stopSeq, qr);
        navigator.vibrate?.(80);
        show({ kind: 'passenger', p, qr });
      } catch (e) {
        navigator.vibrate?.([80, 60, 80]);
        // Un rechazo lo decide la API (409 o 404); lo demás es no haber podido preguntar.
        if (e instanceof AuthRequestError && (e.status === 409 || e.status === 404)) {
          show({ kind: 'rejected', message: e.message });
        } else {
          show({ kind: 'offline', qr, message: errorMessage(e) });
        }
      }
    },
    [go, id, stopSeq],
  );
  const finish = async (message: string) => {
    setDone(message);
    go({ kind: 'scan' });
    await load().catch(() => undefined);
  };

  if (!view || !stop) {
    return (
      <main className="px-4 py-6">
        {error ? (
          <Alert>{error}</Alert>
        ) : view ? (
          <Empty>El viaje no tiene paradas donde subir.</Empty>
        ) : (
          <Loading what="el embarque" />
        )}
        <Link
          href={`/panel/embarque/${id}`}
          className="mt-4 inline-flex min-h-11 items-center font-semibold underline"
        >
          Volver al viaje
        </Link>
      </main>
    );
  }
  const total = stop.boarded + stop.pending + stop.denied + stop.noShow;
  const closed =
    stop.actualDepartureAt !== null ||
    (view.trip.status !== 'OPEN_FOR_SALE' && view.trip.status !== 'DEPARTED');
  const here = view.passengers.filter((p) => p.fromSeq === stop.seq);
  const heading = 'font-display text-[1.375rem] font-extrabold tracking-[-0.01em] outline-none';

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[34rem] flex-col">
      <header className="yebo-rail flex flex-col gap-1.5 bg-rail px-4 pt-2 pb-4 text-on-rail">
        <Link
          href={`/panel/embarque/${id}`}
          className="inline-flex min-h-11 items-center self-start text-sm font-semibold"
        >
          ← Salir del embarque
        </Link>
        <h1 className="font-display text-xl font-extrabold [overflow-wrap:anywhere]">
          Embarque en {stop.name}
        </h1>
        <p className="text-[0.8125rem] text-on-rail-muted">
          {fmtInstant(stop.plannedDepartureAt ?? view.trip.plannedDepartureAt)} ·{' '}
          {view.trip.vehicle?.code ?? 'sin unidad'}
        </p>
        <p role="status" className="text-[0.9375rem] font-semibold">
          {stop.boarded} de {total} embarcados
        </p>
      </header>
      <main className="flex flex-1 flex-col gap-4 p-4">
        {closed ? (
          <Empty>
            {stop.actualDepartureAt
              ? `El embarque en ${stop.name} cerró: el viaje salió ${fmtInstant(stop.actualDepartureAt)}.`
              : 'El viaje no está en curso: no se puede embarcar.'}
          </Empty>
        ) : (
          <>
            {done && screen.kind === 'scan' && (
              <p role="status" className="rounded-xl bg-success-surface p-3.5 font-semibold text-success">
                {done}
              </p>
            )}
            <QrCamera paused={screen.kind !== 'scan'} onText={(t) => void read(t)} />
            {screen.kind === 'scan' && (
              <button type="button" className={BIG_SECONDARY} onClick={() => go({ kind: 'search' })}>
                Buscar por documento
              </button>
            )}
            {screen.kind === 'reading' && (
              <p role="status" className="py-10 text-center text-ink-muted">
                Comprobando el boleto…
              </p>
            )}
            {screen.kind === 'rejected' && (
              <>
                <div role="alert" className="flex flex-col gap-1.5 rounded-2xl bg-danger p-4 text-raised">
                  <p className="text-[0.9375rem] font-semibold">No puede embarcar</p>
                  <h2 ref={title} tabIndex={-1} className={heading}>
                    {screen.message}
                  </h2>
                </div>
                <p className="text-[0.9375rem]">
                  Comprueba la fecha y la parada del boleto. Si el pasajero lo cambió, pide el boleto nuevo.
                </p>
                <button type="button" className={BIG_PRIMARY} onClick={() => go({ kind: 'scan' })}>
                  Escanear otro
                </button>
                <button type="button" className={BIG_SECONDARY} onClick={() => go({ kind: 'search' })}>
                  Buscar por documento
                </button>
              </>
            )}
            {screen.kind === 'offline' && (
              <>
                <div
                  role="alert"
                  className="flex flex-col gap-1.5 rounded-2xl bg-warning-surface p-4 text-warning"
                >
                  <h2 ref={title} tabIndex={-1} className={heading}>
                    No se pudo comprobar el boleto
                  </h2>
                  <p className="text-[0.9375rem]">{screen.message}</p>
                </div>
                <button type="button" className={BIG_PRIMARY} onClick={() => void read(screen.qr)}>
                  Reintentar
                </button>
                <button type="button" className={BIG_SECONDARY} onClick={() => go({ kind: 'scan' })}>
                  Escanear otro
                </button>
              </>
            )}
            {screen.kind === 'passenger' && (
              <PassengerCard
                key={screen.p.ticketId}
                tripId={id}
                p={screen.p}
                qr={screen.qr}
                stopSeq={stop.seq}
                title={title}
                onDone={finish}
                onBack={() => go({ kind: 'scan' })}
              />
            )}
            {screen.kind === 'search' && (
              <SearchForm tripId={id} title={title} onPick={(p) => go({ kind: 'passenger', p, qr: null })} />
            )}
            {screen.kind === 'list' && (
              <>
                <h2 ref={title} tabIndex={-1} className={heading}>
                  Suben en {stop.name}
                </h2>
                {here.length === 0 ? (
                  <Empty>Nadie tiene boleto para subir aquí.</Empty>
                ) : (
                  <ul aria-label={`Pasajeros que suben en ${stop.name}`} className="flex flex-col gap-2.5">
                    {here.map((p) => (
                      <li key={p.ticketId}>
                        <PickButton p={p} onPick={() => go({ kind: 'passenger', p, qr: null })} />
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </>
        )}
      </main>
      {!closed && (
        <nav
          aria-label="Embarque"
          className="sticky bottom-0 grid grid-cols-3 border-t border-divider bg-raised pb-[env(safe-area-inset-bottom)]"
        >
          {(
            [
              ['scan', 'Escanear'],
              ['search', 'Buscar'],
              ['list', 'Lista'],
            ] as const
          ).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              aria-current={screen.kind === kind ? 'page' : undefined}
              className={`min-h-14 border-t-3 text-sm font-bold focus-visible:outline-offset-[-4px] ${
                screen.kind === kind ? 'border-action' : 'border-transparent'
              }`}
              onClick={() => {
                setDone(null);
                go({ kind });
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}

function PickButton({ p, onPick }: { p: BoardingPassenger; onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      className="flex w-full flex-col gap-1 rounded-2xl border border-control bg-raised p-3.5 text-left hover:bg-ink/5"
    >
      <span className="font-bold">{listName(p)}</span>
      <span className="text-sm text-ink-muted">
        {p.place} · {passengerNotes(p)}
      </span>
      <SituationText p={p} />
    </button>
  );
}

function PassengerCard({
  tripId,
  p,
  qr,
  stopSeq,
  title,
  onDone,
  onBack,
}: {
  tripId: string;
  p: BoardingPassenger;
  qr: string | null;
  stopSeq: number;
  title: React.RefObject<HTMLHeadingElement | null>;
  onDone: (message: string) => Promise<void>;
  onBack: () => void;
}) {
  const { fields, read } = useLuggage();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const situation = situationOf(p);
  const elsewhere = p.fromSeq !== stopSeq;
  const canBoard = !elsewhere && (situation === 'pending' || situation === 'denied');
  const boarded = situation === 'boarded';
  const name = fullName(p);

  const board = async (e: FormEvent) => {
    e.preventDefault();
    const luggage = read();
    if (!luggage) return;
    setBusy(true);
    setError(null);
    try {
      await boardingApi.board(tripId, {
        stopSeq,
        ticket: qr === null ? { ticketId: p.ticketId } : { qr },
        luggage,
      });
      await onDone(`${name} embarcó · ${p.place} · ${luggageText(luggage)}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  const rows = [
    ['Lugar', p.place],
    ['Baja en', p.destination],
    ['Documento', `${docShort(p.docType)} ${p.docNumberMasked}`],
    ['Edad', `${p.age}`],
    ...(p.infant ? [['Infante en brazos', infantText(p.infant)]] : []),
    ...(p.minor ? [['Menor', minorNote(p.minor).replace(/^menor(, )?/, '') || 'sin acompañante']] : []),
    ...(boarded ? [['Equipaje', luggageText(p.luggage)]] : []),
  ] as [string, string][];

  return (
    <>
      <div
        className={`flex flex-col gap-1 rounded-2xl p-4 ${
          canBoard ? 'bg-success text-raised' : 'bg-warning-surface text-warning'
        }`}
      >
        <p className="text-[0.9375rem] font-semibold">
          {elsewhere
            ? `Sube en ${p.origin}, no aquí`
            : boarded
              ? 'Ya embarcó'
              : situation === 'noShow'
                ? 'No se presentó'
                : situation === 'denied'
                  ? `Denegado antes: ${p.lastEvent?.reason ?? 'sin motivo'}`
                  : qr === null
                    ? 'Por embarcar: comprueba su documento'
                    : 'Boleto válido'}
        </p>
        <h2
          ref={title}
          tabIndex={-1}
          className="font-display text-2xl font-extrabold [overflow-wrap:anywhere] outline-none"
        >
          {name}
        </h2>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 rounded-2xl border border-divider bg-raised p-4 text-[0.9375rem]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-ink-muted">{label}</dt>
            <dd className="text-right font-semibold [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      {asking ? (
        <section aria-label={boarded ? 'Deshacer el embarque' : 'Denegar el embarque'}>
          <ReasonForm
            label={boarded ? 'Motivo para deshacer el embarque' : 'Motivo para denegar'}
            action={boarded ? 'Deshacer embarque' : 'Denegar'}
            onCancel={() => setAsking(false)}
            onSubmit={async (reason) => {
              if (boarded) {
                await boardingApi.undo(tripId, { ticketId: p.ticketId, reason });
                await onDone(`${name} vuelve a estar por embarcar`);
              } else {
                await boardingApi.deny(tripId, { stopSeq, ticketId: p.ticketId, reason });
                await onDone(`Embarque denegado a ${name}`);
              }
            }}
          />
        </section>
      ) : (
        <form className="flex flex-col gap-3" noValidate onSubmit={(e) => void board(e)}>
          {error && <Alert>{error}</Alert>}
          {canBoard && fields}
          {canBoard && (
            <button type="submit" className={BIG_PRIMARY} disabled={busy} aria-busy={busy || undefined}>
              {busy ? 'Embarcando…' : 'Embarcar'}
            </button>
          )}
          {!elsewhere && (situation === 'pending' || boarded) && (
            <button
              type="button"
              className={`${BIG} border border-danger bg-raised text-danger`}
              disabled={busy}
              onClick={() => setAsking(true)}
            >
              {boarded ? 'Deshacer con motivo' : 'Denegar con motivo'}
            </button>
          )}
          <button type="button" className={BIG_SECONDARY} disabled={busy} onClick={onBack}>
            Escanear otro
          </button>
        </form>
      )}
    </>
  );
}

function SearchForm({
  tripId,
  title,
  onPick,
}: {
  tripId: string;
  title: React.RefObject<HTMLHeadingElement | null>;
  onPick: (p: BoardingPassenger) => void;
}) {
  const [docType, setDocType] = useState<DocType>('DNI');
  const [number, setNumber] = useState('');
  const [invalid, setInvalid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<BoardingPassenger[] | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const normalized = normalizeDocNumber(number);
    const bad = docNumberError(docType, normalized);
    setInvalid(bad);
    setFound(null);
    if (bad) return;
    setBusy(true);
    setError(null);
    try {
      setFound((await boardingApi.search(tripId, docType, normalized)).passengers);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={(e) => void submit(e)}>
      <h2
        ref={title}
        tabIndex={-1}
        className="font-display text-[1.375rem] font-extrabold tracking-[-0.01em] outline-none"
      >
        Buscar por documento
      </h2>
      {error && <Alert>{error}</Alert>}
      <Select
        label="Tipo de documento"
        value={docType}
        onChange={(e) => setDocType(e.target.value as DocType)}
      >
        {DOC_TYPES.map((t) => (
          <option key={t} value={t}>
            {DOC_TYPE_NAME[t]}
          </option>
        ))}
      </Select>
      <Input
        label="Número"
        value={number}
        onChange={(e) => setNumber(e.target.value)}
        inputMode={docType === 'DNI' ? 'numeric' : 'text'}
        autoComplete="off"
        error={invalid ?? undefined}
        hint="Del pasajero o de su infante en brazos."
      />
      <button type="submit" className={BIG_PRIMARY} disabled={busy} aria-busy={busy || undefined}>
        {busy ? 'Buscando…' : 'Buscar'}
      </button>
      <div role="status" className="flex flex-col gap-2.5">
        {found?.length === 0 && <Empty>Nadie en este viaje tiene ese documento.</Empty>}
        {found?.map((p) => (
          <PickButton key={p.ticketId} p={p} onPick={() => onPick(p)} />
        ))}
      </div>
    </form>
  );
}
