'use client';

import { CARGO_EVIDENCE_PER_TARGET, type TripCargo, type TripCargoLine } from '@yebo/contracts';
import { Alert, Textarea, Warning } from '@yebo/ui/form';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Chip, Empty, Loading } from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import {
  BIG_DANGER,
  BIG_PRIMARY,
  BIG_SECONDARY,
  PHONE_HEADING,
  PHONE_NAV,
  PhoneFrame,
  phoneTab,
} from '@/components/panel/phone';
import { kilos } from '@/lib/cargo-format';
import {
  PHOTO_SIDES,
  allLines,
  cargoLook,
  cargoName,
  cargoPlace,
  cargoState,
  isPending,
  loadHref,
  loadingStop,
  progress,
  remaining,
  stopAt,
  unloadingStops,
  type TripCargoStop,
} from '@/lib/cargo-trip';
import { cargoApi } from '@/lib/panel-api';
import { shrinkPhoto } from '@/lib/photo';
import { when } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';

type Screen =
  | { kind: 'list' }
  | { kind: 'line'; id: string }
  /** Recién cargado o descargado: lo confirma y dice qué falta. */
  | { kind: 'done'; id: string; notes: boolean };
type Side = 'load' | 'unload';

/** Otras personas cargan a la vez: la lista se pone al día sola. */
const REFRESH_MS = 30_000;

/** Cargar y descargar en el muelle con el celular (Fase 10.5c, maqueta aprobada). */
export function LoadingView() {
  const params = useSearchParams();
  const id = params.get('viaje');
  if (!id) {
    return (
      <PhoneFrame title="Cargar y descargar" back="/panel/salidas" backLabel="Salidas">
        <main className="flex flex-1 flex-col gap-4 p-4">
          <Empty>Elige primero el viaje en «Salidas».</Empty>
          <Link href="/panel/salidas" className={BIG_PRIMARY}>
            Ir a Salidas
          </Link>
        </main>
      </PhoneFrame>
    );
  }
  return <Dock key={id} id={id} side={params.get('hacer') === 'descargar' ? 'unload' : 'load'} />;
}

function Dock({ id, side }: { id: string; side: Side }) {
  const router = useRouter();
  const { can } = usePanel();
  const [trip, setTrip] = useState<TripCargo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>({ kind: 'list' });
  const title = useRef<HTMLHeadingElement>(null);
  /** El renglón del que se vuelve: recibe el foco en la lista. */
  const from = useRef<string | null>(null);
  const turn = useRef(0);

  const load = useCallback(async () => {
    const mine = (turn.current += 1);
    const fresh = await cargoApi.onTrip(id);
    if (turn.current === mine) setTrip(fresh);
    return fresh;
  }, [id]);
  useEffect(() => {
    load().catch((e: unknown) => setError(errorMessage(e)));
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load().catch(() => undefined);
    }, REFRESH_MS);
    return () => {
      clearInterval(timer);
      turn.current += 1;
    };
  }, [load]);
  useEffect(() => {
    if (screen.kind !== 'list') {
      from.current = screen.id;
      title.current?.focus();
    } else if (from.current) {
      document.getElementById(`carga-${from.current}`)?.focus();
      from.current = null;
    }
  }, [screen]);

  const back = `/panel/salidas?viaje=${id}`;
  if (!trip) {
    return (
      <PhoneFrame title="Cargar y descargar" back={back} backLabel="Salidas">
        <main className="flex flex-1 flex-col gap-4 p-4">
          {error ? <Alert>{error}</Alert> : <Loading what="la carga del viaje" />}
        </main>
      </PhoneFrame>
    );
  }

  const up = loadingStop(trip);
  const down = unloadingStops(trip);
  const stops = side === 'load' ? (up ? [up] : []) : down;
  const lines = stops.flatMap((s) => s[side]);
  const done = lines.filter((l) => (side === 'load' ? l.loadedAt : l.unloadedAt)).length;
  const line = screen.kind === 'list' ? undefined : allLines(trip).find((l) => l.assignmentId === screen.id);
  const toList = () => setScreen({ kind: 'list' });
  const go = (next: Side) => {
    from.current = null;
    toList();
    router.replace(loadHref(id, next === 'load' ? 'cargar' : 'descargar'), { scroll: false });
  };
  const finish = async (l: TripCargoLine, notes: boolean) => {
    await load().catch(() => undefined);
    navigator.vibrate?.(80);
    setScreen({ kind: 'done', id: l.assignmentId, notes });
  };

  return (
    <PhoneFrame
      title={`${trip.trip.vehicleCode ?? trip.trip.code} · ${when(trip.trip.plannedDepartureAt)}`}
      subtitle={
        stops.length > 0
          ? `${side === 'load' ? 'Sube' : 'Baja'} en ${stops.map((s) => s.name).join(' y ')}`
          : trip.trip.code
      }
      status={
        lines.length > 0
          ? progress(done, lines.length, side === 'load' ? 'cargado' : 'descargado')
          : undefined
      }
      back={can('boarding.manage') ? back : '/panel'}
      backLabel={can('boarding.manage') ? 'Salidas' : 'Panel'}
    >
      <main className="flex flex-1 flex-col gap-4 p-4">
        {screen.kind === 'list' && (
          <List
            trip={trip}
            side={side}
            stops={stops}
            onPick={(l) => setScreen({ kind: 'line', id: l.assignmentId })}
          />
        )}
        {screen.kind === 'line' &&
          (line ? (
            <LineScreen
              key={`${line.assignmentId}-${side}`}
              trip={trip}
              line={line}
              side={side}
              title={title}
              reload={load}
              onDone={(notes) => finish(line, notes)}
              onBack={toList}
            />
          ) : (
            <Gone title={title} onBack={toList} />
          ))}
        {screen.kind === 'done' &&
          (line ? (
            <DoneScreen
              trip={trip}
              line={line}
              side={side}
              notes={screen.notes}
              title={title}
              onNext={toList}
              onUndo={() => setScreen({ kind: 'line', id: line.assignmentId })}
            />
          ) : (
            <Gone title={title} onBack={toList} />
          ))}
      </main>
      <nav aria-label="Qué hacer" className={`${PHONE_NAV} grid-cols-2`}>
        {(
          [
            ['load', 'Cargar'],
            ['unload', 'Descargar'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-current={side === value ? 'page' : undefined}
            className={phoneTab(side === value)}
            onClick={() => go(value)}
          >
            {label}
          </button>
        ))}
      </nav>
    </PhoneFrame>
  );
}

type Title = RefObject<HTMLHeadingElement | null>;

/** Mientras se miraba, otra persona lo rechazó, lo liberó o el viaje salió sin él. */
function Gone({ title, onBack }: { title: Title; onBack: () => void }) {
  return (
    <>
      <h2 ref={title} tabIndex={-1} className={PHONE_HEADING}>
        Este renglón ya no va en el viaje
      </h2>
      <p className="text-[0.9375rem]">Otra persona le quitó el lugar o el viaje salió sin cargarlo.</p>
      <button type="button" className={BIG_PRIMARY} onClick={onBack}>
        Volver a la lista
      </button>
    </>
  );
}

function List({
  trip,
  side,
  stops,
  onPick,
}: {
  trip: TripCargo;
  side: Side;
  stops: TripCargoStop[];
  onPick: (l: TripCargoLine) => void;
}) {
  if (stops.every((s) => s[side].length === 0)) {
    return (
      <Empty>
        {side === 'load'
          ? noLoad(trip, stops[0])
          : 'Todavía no hay nada que bajar. Se descarga cuando en «Salidas» se registra la llegada a su parada.'}
      </Empty>
    );
  }
  return (
    <>
      {stops.map((s) => (
        <section key={s.seq} aria-labelledby={`h-stop-${s.seq}`} className="flex flex-col gap-2.5">
          <h2 id={`h-stop-${s.seq}`} className={stops.length > 1 ? 'text-[0.9375rem] font-bold' : 'sr-only'}>
            {side === 'load' ? 'Sube' : 'Baja'} en {s.name}
          </h2>
          <ul className="flex flex-col gap-2.5">
            {s[side].map((l) => {
              const state = cargoState(trip, l);
              const name = cargoName(l);
              const body = (
                <>
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 text-base font-bold [overflow-wrap:anywhere]">{name}</span>
                    <Chip tone={state.tone}>{state.label}</Chip>
                  </span>
                  <span className="text-sm text-ink-muted">
                    {cargoLook(l)} · {kilos(l.totalWeightKg)}
                  </span>
                  <span className="text-sm">
                    {side === 'load'
                      ? `Va en ${cargoPlace(l)} · baja en ${stopAt(trip, l.toSeq)?.name ?? ''}`
                      : `${l.unloadedAt ? 'Estaba' : 'Está'} en ${cargoPlace(l)}`}
                  </span>
                </>
              );
              const box =
                'flex w-full flex-col gap-1 rounded-2xl border border-control bg-raised p-3.5 text-left';
              return (
                <li key={l.assignmentId}>
                  {l.unloadedAt ? (
                    <div className={box}>{body}</div>
                  ) : (
                    <button
                      id={`carga-${l.assignmentId}`}
                      type="button"
                      className={`${box} hover:bg-ink/5`}
                      onClick={() => onPick(l)}
                    >
                      {body}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
function noLoad(trip: TripCargo, stop: TripCargoStop | undefined): string {
  if (stop) return `No hay carga asignada que suba en ${stop.name}.`;
  return trip.trip.status === 'DEPARTED'
    ? 'El viaje va en camino. Se carga en la próxima parada, cuando en «Salidas» se registre la llegada.'
    : 'En este viaje ya no se carga.';
}

function LineScreen(props: {
  trip: TripCargo;
  line: TripCargoLine;
  side: Side;
  title: Title;
  reload: () => Promise<TripCargo>;
  onDone: (notes: boolean) => Promise<void>;
  onBack: () => void;
}) {
  const { line, side, title, onBack } = props;
  if (side === 'unload') return <UnloadForm {...props} />;
  if (line.loadedAt) return <UndoForm {...props} />;
  if (isPending(line)) {
    return (
      <>
        <h2 ref={title} tabIndex={-1} className={PHONE_HEADING}>
          {cargoName(line)}
        </h2>
        <Warning>Todavía no se puede cargar: espera que otra persona apruebe su lugar.</Warning>
        <p className="text-[0.9375rem]">Si el viaje sale antes, pierde su lugar.</p>
        <button type="button" className={BIG_SECONDARY} onClick={onBack}>
          Volver a la lista
        </button>
      </>
    );
  }
  return <LoadForm {...props} />;
}

/** Envía una vez, muestra el error y vuelve a leer el viaje: puede que otra persona se haya adelantado. */
function useStep(reload: () => Promise<TripCargo>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
      await reload().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

const NOTE_MIN = 'Escribe al menos 3 caracteres, o deja la nota vacía';
const note = (v: string) => v.trim() || null;

function LoadForm({ trip, line, title, reload, onDone, onBack }: Parameters<typeof LineScreen>[0]) {
  const [notes, setNotes] = useState('');
  const { busy, error, setError, run } = useStep(reload);
  const file = useRef<HTMLInputElement>(null);
  const taken = line.photoIds.length;
  const asked = line.vehicle ? trip.vehiclePhotos : 0;
  const missing = Math.max(0, asked - taken);
  const [uploading, setUploading] = useState(false);

  const shoot = (files: FileList | null) => {
    const [photo] = Array.from(files ?? []);
    if (!photo) return;
    setUploading(true);
    void run(async () => {
      const blob = await shrinkPhoto(photo).catch(() => {
        throw new Error('No se pudo leer esa foto: tómala otra vez.');
      });
      await cargoApi.loadPhoto(line.orderId, line.assignmentId, blob);
      await reload();
    }).finally(() => setUploading(false));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = note(notes);
    if (text && text.length < 3) return setError(NOTE_MIN);
    void run(async () => {
      await cargoApi.load(line.orderId, line.assignmentId, text);
      await onDone(text !== null);
    });
  };
  const several = line.quantity > 1;
  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <h2 ref={title} tabIndex={-1} className={PHONE_HEADING}>
        {cargoName(line)}
        {line.slotCodes.length > 0 && ` · ${line.slotCodes.join(', ')}`}
      </h2>
      <p className="text-[0.9375rem]">
        {line.vehicle
          ? asked > 0
            ? `${cargoLook(line)}. Compara la placa y toma las ${asked} fotos antes de subirlo.`
            : `${cargoLook(line)}. Compara la placa antes de subirlo.`
          : `Va en ${cargoPlace(line)} y baja en ${stopAt(trip, line.toSeq)?.name ?? ''}.${
              several ? ` Se cargan todas juntas: cuenta las ${line.quantity} antes de confirmar.` : ''
            }`}
      </p>
      {line.vehicle && (
        <>
          {asked > 0 && (
            <ul aria-label="Fotos del vehículo" className="grid grid-cols-2 gap-2.5">
              {PHOTO_SIDES.slice(0, asked).map((name, i) => {
                const ready = i < taken;
                const next = i === taken;
                const box =
                  'flex min-h-22 w-full flex-col items-center justify-center gap-0.5 rounded-xl text-sm font-bold';
                return (
                  <li key={name}>
                    {next ? (
                      <button
                        type="button"
                        disabled={busy}
                        aria-busy={uploading || undefined}
                        className={`${box} border-2 border-ink bg-raised hover:bg-ink/5`}
                        onClick={() => file.current?.click()}
                      >
                        <span>{name}</span>
                        <span className="font-semibold">{uploading ? 'Subiendo…' : 'Tomar foto'}</span>
                      </button>
                    ) : (
                      <div
                        className={`${box} ${
                          ready
                            ? 'border-2 border-success bg-success-surface text-success'
                            : 'border-2 border-dashed border-control-strong text-ink-muted'
                        }`}
                      >
                        <span>{name}</span>
                        <span className="font-semibold">{ready ? 'Lista' : 'Falta'}</span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {missing === 0 && taken < CARGO_EVIDENCE_PER_TARGET && (
            <button
              type="button"
              className={BIG_SECONDARY}
              disabled={busy}
              aria-busy={uploading || undefined}
              onClick={() => file.current?.click()}
            >
              {uploading
                ? 'Subiendo…'
                : `Agregar ${asked > 0 ? 'otra foto' : 'foto'} (${taken} de ${CARGO_EVIDENCE_PER_TARGET})`}
            </button>
          )}
          <input
            ref={file}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              shoot(e.target.files);
              e.target.value = '';
            }}
          />
        </>
      )}
      <Textarea
        label={line.vehicle ? 'Cómo llega (opcional)' : 'Notas (opcional)'}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        rows={3}
        maxLength={500}
      />
      {missing > 0 && (
        <p role="status" className="rounded-lg bg-warning-surface px-3 py-2.5 text-sm text-warning">
          {missing === 1 ? 'Falta 1 foto' : `Faltan ${missing} fotos`} para cargarlo.
        </p>
      )}
      {error && <Alert>{error}</Alert>}
      {missing === 0 && (
        <button type="submit" className={BIG_PRIMARY} disabled={busy} aria-busy={busy || undefined}>
          {several ? `Cargar las ${line.quantity} unidades` : `Cargado en ${cargoPlace(line)}`}
        </button>
      )}
      <button type="button" className={BIG_SECONDARY} disabled={busy} onClick={onBack}>
        Volver a la lista
      </button>
    </form>
  );
}

function UndoForm({ line, title, reload, onBack }: Parameters<typeof LineScreen>[0]) {
  const [reason, setReason] = useState('');
  const { busy, error, setError, run } = useStep(reload);
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim().length < 3) return setError('Escribe el motivo (3 caracteres o más)');
        void run(async () => {
          await cargoApi.revertLoad(line.orderId, line.assignmentId, reason.trim());
          await reload();
          onBack();
        });
      }}
    >
      <h2 ref={title} tabIndex={-1} className={PHONE_HEADING}>
        Deshacer la carga
      </h2>
      <p className="text-[0.9375rem]">
        {cargoName(line)} vuelve a «Por cargar» y conserva su lugar en {cargoPlace(line)}. Solo hasta que el
        viaje salga.
      </p>
      <Textarea
        label="Motivo (obligatorio)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        rows={3}
        maxLength={300}
      />
      {error && <Alert>{error}</Alert>}
      <button type="submit" className={BIG_DANGER} disabled={busy} aria-busy={busy || undefined}>
        Deshacer la carga
      </button>
      <button type="button" className={BIG_SECONDARY} disabled={busy} onClick={onBack}>
        Volver a la lista
      </button>
    </form>
  );
}

function UnloadForm({ line, title, reload, onDone, onBack }: Parameters<typeof LineScreen>[0]) {
  const [notes, setNotes] = useState('');
  const { busy, error, setError, run } = useStep(reload);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const text = note(notes);
        if (text && text.length < 3) return setError(NOTE_MIN);
        void run(async () => {
          await cargoApi.unload(line.orderId, line.assignmentId, text);
          await onDone(text !== null);
        });
      }}
    >
      <h2 ref={title} tabIndex={-1} className={PHONE_HEADING}>
        Bajar: {cargoName(line)}
      </h2>
      <p className="text-[0.9375rem]">
        {cargoLook(line)}. Está en {cargoPlace(line)}.
        {line.quantity > 1 && ` Cuenta las ${line.quantity} unidades antes de confirmar.`} Cuando baje todo el
        pedido {line.orderLabel}, se puede entregar.
      </p>
      <Textarea
        label="Cómo llegó (opcional)"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        rows={3}
        maxLength={500}
      />
      {error && <Alert>{error}</Alert>}
      <button type="submit" className={BIG_PRIMARY} disabled={busy} aria-busy={busy || undefined}>
        Descargado
      </button>
      <button type="button" className={BIG_SECONDARY} disabled={busy} onClick={onBack}>
        Volver a la lista
      </button>
    </form>
  );
}

function DoneScreen({
  trip,
  line,
  side,
  notes,
  title,
  onNext,
  onUndo,
}: {
  trip: TripCargo;
  line: TripCargoLine;
  side: Side;
  notes: boolean;
  title: Title;
  onNext: () => void;
  onUndo: () => void;
}) {
  const stop = stopAt(trip, side === 'load' ? line.fromSeq : line.toSeq);
  const photos = line.photoIds.length;
  const withWhat = [
    side === 'load' && photos > 0 && (photos === 1 ? '1 foto' : `${photos} fotos`),
    notes && 'una nota',
  ].filter(Boolean);
  const left = unloadingStops(trip).flatMap((s) => s.unload.filter((l) => !l.unloadedAt)).length;
  return (
    <>
      <div className="flex flex-col gap-1 rounded-2xl bg-success p-4 text-raised">
        <p className="text-[0.9375rem] font-semibold">{side === 'load' ? 'Cargado' : 'Descargado'}</p>
        <h2 ref={title} tabIndex={-1} className={PHONE_HEADING}>
          {cargoName(line)}
          {side === 'load' && ` en ${cargoPlace(line)}`}
        </h2>
      </div>
      <p className="text-[0.9375rem]">
        {withWhat.length > 0 && `Con ${withWhat.join(' y ')}. `}
        {side === 'load'
          ? stop && remaining(stop)
          : left === 0
            ? 'No queda nada por bajar aquí.'
            : left === 1
              ? 'Falta 1 renglón por bajar.'
              : `Faltan ${left} renglones por bajar.`}
      </p>
      <button type="button" className={BIG_PRIMARY} onClick={onNext}>
        Seguir con la lista
      </button>
      {side === 'load' && line.loadedAt && (
        <button type="button" className={BIG_SECONDARY} onClick={onUndo}>
          Deshacer esta carga
        </button>
      )}
    </>
  );
}
