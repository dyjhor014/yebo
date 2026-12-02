'use client';

import { EVIDENCE_PER_TARGET, type Transfer, type TransferItem, type TransferSummary } from '@yebo/contracts';
import { Alert, Input, Textarea } from '@yebo/ui/form';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { QrCamera } from '@/components/boarding/qr-camera';
import { Empty, Loading } from '@/components/panel/kit';
import { shipmentsApi, transfersApi } from '@/lib/panel-api';
import { shrinkPhoto } from '@/lib/photo';
import { errorMessage } from '@/lib/site-api';
import {
  arrived,
  faltantes,
  pendingOf,
  scanOutcome,
  shortName,
  siblingsText,
  vehicleText,
} from '@/lib/transfer-format';

type Screen =
  | { kind: 'scan'; typing?: boolean }
  | { kind: 'reading' }
  | { kind: 'ok'; item: TransferItem; again: boolean }
  | { kind: 'other'; label: string; destination: string | null }
  | { kind: 'damaged'; item: TransferItem }
  | { kind: 'problem'; message: string }
  | { kind: 'close' }
  | { kind: 'closed' };

const BIG =
  'inline-flex min-h-13 w-full items-center justify-center rounded-[var(--radius-control)] px-4 text-base font-bold disabled:opacity-60';
const BIG_PRIMARY = `${BIG} bg-action text-on-action hover:bg-action-hover`;
const BIG_SECONDARY = `${BIG} border border-control-strong bg-raised text-ink hover:bg-ink/5`;
const BIG_DANGER = `${BIG} bg-danger text-raised hover:bg-danger/90`;
const HEADING =
  'font-display text-[1.375rem] font-extrabold tracking-[-0.01em] outline-none [overflow-wrap:anywhere]';
/** Lo mismo leído otra vez enseguida es la cámara viendo la misma etiqueta: se ignora. */
const REPEAT_MS = 4000;

/** Recibir un traslado en el celular (9.6c, maqueta aprobada): escanear, dañado con fotos, de más y cerrar. */
export function TransferReceive() {
  const id = useSearchParams().get('traslado');
  return id ? <Receiving key={id} id={id} /> : <ChooseTransfer />;
}

function Frame({
  title,
  subtitle,
  status,
  back,
  children,
}: {
  title: string;
  subtitle?: string;
  status?: string;
  back: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[34rem] flex-col">
      <header className="yebo-rail flex flex-col gap-1.5 bg-rail px-4 pt-2 pb-4 text-on-rail">
        <Link
          href={back}
          className="inline-flex min-h-11 items-center self-start text-sm font-semibold underline"
        >
          ← Salir del traslado
        </Link>
        <h1 className="font-display text-xl font-extrabold [overflow-wrap:anywhere]">{title}</h1>
        {subtitle && <p className="text-[0.8125rem] text-on-rail-muted">{subtitle}</p>}
        {status && (
          <p role="status" className="text-[0.9375rem] font-semibold">
            {status}
          </p>
        )}
      </header>
      {children}
    </div>
  );
}

/** Sin traslado elegido: los que están en camino. */
function ChooseTransfer() {
  const [rows, setRows] = useState<TransferSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    transfersApi
      .list({ status: 'IN_TRANSIT' })
      .then(({ transfers }) => setRows(transfers))
      .catch((e: unknown) => setError(errorMessage(e)));
  }, []);
  return (
    <Frame title="Recibir un traslado" back="/panel/traslados">
      <main className="flex flex-1 flex-col gap-4 p-4">
        <h2 className={HEADING}>¿Qué traslado llega?</h2>
        {error && <Alert>{error}</Alert>}
        {!rows && !error && <Loading what="los traslados en camino" />}
        {rows && rows.length === 0 && <Empty>No hay traslados en camino.</Empty>}
        {rows && rows.length > 0 && (
          <ul aria-label="Traslados en camino" className="flex flex-col gap-2.5">
            {rows.map((t) => (
              <li key={t.id}>
                <Link
                  href={`/panel/traslados/escanear?traslado=${t.id}`}
                  className="flex flex-col gap-1 rounded-2xl border border-control bg-raised p-3.5 hover:bg-ink/5"
                >
                  <span className="font-bold">{t.label}</span>
                  <span className="text-sm text-ink-muted">
                    {shortName(t.origin.name)} → {shortName(t.destination.name)} · {vehicleText(t)}
                  </span>
                  <span className="text-sm">{t.packages === 1 ? '1 bulto' : `${t.packages} bultos`}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </main>
    </Frame>
  );
}

function Receiving({ id }: { id: string }) {
  const router = useRouter();
  const [t, setT] = useState<Transfer | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>({ kind: 'scan' });
  const [last, setLast] = useState<Screen | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const seen = useRef({ text: '', at: 0 });
  const busy = useRef(false);

  useEffect(() => {
    transfersApi
      .get(id)
      .then(setT)
      .catch((e: unknown) => setLoadError(errorMessage(e)));
  }, [id]);
  useEffect(() => {
    if (screen.kind !== 'reading' && !(screen.kind === 'scan' && !screen.typing)) title.current?.focus();
  }, [screen]);

  const go = useCallback((next: Screen) => {
    setScreen(next);
    if (next.kind === 'ok') setLast(next);
  }, []);

  const receive = useCallback(
    async (code: string, label: string) => {
      if (!t) return;
      const before = t.items.find((i) => i.label === label);
      const next = await transfersApi.receive(t.id, { code, condition: 'OK', notes: null });
      setT(next);
      const item =
        next.items.find((i) => i.label === label && i.status !== 'FOUND') ??
        next.items.find((i) => i.label.startsWith(label) && i.status === 'RECEIVED');
      navigator.vibrate?.(80);
      if (item) go({ kind: 'ok', item, again: before !== undefined && before.status !== 'PENDING' });
      else go({ kind: 'scan' });
    },
    [t, go],
  );

  const read = useCallback(
    async (text: string, typed = false) => {
      if (!t || busy.current) return;
      const now = Date.now();
      if (!typed && text === seen.current.text && now - seen.current.at < REPEAT_MS) return;
      seen.current = { text, at: now };
      const outcome = scanOutcome(t, text);
      if (outcome.kind === 'invalid') {
        navigator.vibrate?.([80, 60, 80]);
        return go({ kind: 'problem', message: 'Ese código no es de una encomienda: vuelve a escanearlo.' });
      }
      if (outcome.kind === 'whole') {
        navigator.vibrate?.([80, 60, 80]);
        return go({
          kind: 'problem',
          message: 'Ese envío no viene en la carga: escanea la etiqueta del bulto.',
        });
      }
      busy.current = true;
      go({ kind: 'reading' });
      try {
        if (outcome.kind === 'mine') {
          const first = outcome.items.find((i) => i.status === 'PENDING') ?? outcome.items[0];
          await receive(text, first?.label ?? text);
        } else {
          // No viene en la carga: se pregunta antes de registrarlo de más.
          const { shipments } = await shipmentsApi.list({ code: outcome.code });
          navigator.vibrate?.([80, 60, 80]);
          go({
            kind: 'other',
            label: outcome.label,
            destination: shipments[0]?.destination.locationName ?? null,
          });
        }
      } catch (e) {
        navigator.vibrate?.([80, 60, 80]);
        go({ kind: 'problem', message: errorMessage(e) });
      } finally {
        busy.current = false;
      }
    },
    [t, go, receive],
  );

  if (!t) {
    return (
      <Frame title="Recibir un traslado" back="/panel/traslados">
        <main className="flex flex-1 flex-col gap-4 p-4">
          {loadError ? <Alert>{loadError}</Alert> : <Loading what="el traslado" />}
        </main>
      </Frame>
    );
  }
  const count = arrived(t);
  const open = t.status === 'IN_TRANSIT' || t.status === 'PARTIALLY_RECEIVED';
  const back = `/panel/traslados?traslado=${t.id}`;
  const from = t.trip?.fromName ?? t.origin.locationName;
  const pending = pendingOf(t);
  const camera = screen.kind === 'scan' || screen.kind === 'ok' || screen.kind === 'problem';

  return (
    <Frame
      title={`Recibir ${t.label}`}
      subtitle={`De ${from} a ${t.destination.name} · ${t.trip?.vehicleCode ?? t.carrier ?? ''}`}
      status={`${count.done} de ${count.total} bultos`}
      back={back}
    >
      <main className="flex flex-1 flex-col gap-4 p-4">
        {!open && screen.kind !== 'closed' ? (
          <>
            <Empty>
              {t.status === 'DRAFT' || t.status === 'READY'
                ? 'Este traslado todavía no salió: no se puede recibir.'
                : 'Este traslado ya se cerró.'}
            </Empty>
            <Link href={back} className={BIG_SECONDARY}>
              Ver el traslado
            </Link>
          </>
        ) : (
          <>
            {screen.kind === 'ok' && (
              <>
                <div role="status" className="flex flex-col gap-1 rounded-2xl bg-success p-4 text-raised">
                  <p className="text-[0.9375rem] font-semibold">
                    {screen.again
                      ? 'Ya estaba recibido'
                      : screen.item.status === 'EXTRA'
                        ? 'Registrado de más'
                        : 'Recibido'}
                  </p>
                  <h2 ref={title} tabIndex={-1} className={HEADING}>
                    {screen.item.label}
                  </h2>
                </div>
                <p className="text-[0.9375rem]">
                  {screen.item.weightKg} kg · va a {screen.item.destination.locationName}.
                  {siblingsText(t, screen.item)}
                  {screen.item.damaged && ' Registrado como dañado.'}
                </p>
              </>
            )}
            {screen.kind === 'problem' && (
              <div role="alert" className="flex flex-col gap-1.5 rounded-2xl bg-danger p-4 text-raised">
                <p className="text-[0.9375rem] font-semibold">No se recibió</p>
                <h2 ref={title} tabIndex={-1} className={HEADING}>
                  {screen.message}
                </h2>
              </div>
            )}
            {open && (
              <QrCamera
                paused={!camera}
                what="a la etiqueta del bulto"
                frame="la etiqueta"
                prompt="Apunta a la etiqueta del bulto. Se lee sola."
                fallback="escribe la etiqueta"
                onText={(text) => void read(text)}
              />
            )}
            {screen.kind === 'scan' && (
              <TypeLabel autoFocus={screen.typing === true} onCode={(c) => void read(c, true)} />
            )}
            {screen.kind === 'ok' && (
              <>
                {!screen.item.damaged && (
                  <button
                    type="button"
                    className={BIG_SECONDARY}
                    onClick={() => go({ kind: 'damaged', item: screen.item })}
                  >
                    Este bulto llegó dañado
                  </button>
                )}
                <button
                  type="button"
                  className={BIG_SECONDARY}
                  onClick={() => go({ kind: 'scan', typing: true })}
                >
                  Escribir la etiqueta
                </button>
              </>
            )}
            {screen.kind === 'problem' && (
              <button
                type="button"
                className={BIG_SECONDARY}
                onClick={() => go({ kind: 'scan', typing: true })}
              >
                Escribir la etiqueta
              </button>
            )}
            {screen.kind === 'reading' && (
              <p role="status" className="py-10 text-center text-ink-muted">
                Comprobando el bulto…
              </p>
            )}
            {screen.kind === 'other' && (
              <OtherPackage
                screen={screen}
                title={title}
                onRegister={async () => {
                  seen.current = { text: '', at: 0 };
                  await receive(screen.label, screen.label);
                }}
                onSkip={() => go({ kind: 'scan' })}
              />
            )}
            {screen.kind === 'damaged' && (
              <DamagedForm
                t={t}
                item={screen.item}
                title={title}
                onDone={(next, item) => {
                  setT(next);
                  go({ kind: 'ok', item, again: false });
                }}
                onBack={() => go(last ?? { kind: 'scan' })}
              />
            )}
            {screen.kind === 'close' && (
              <CloseReception
                t={t}
                pending={pending}
                title={title}
                onClosed={(next) => {
                  setT(next);
                  go({ kind: 'closed' });
                }}
                onBack={() => go({ kind: 'scan' })}
              />
            )}
            {screen.kind === 'closed' && (
              <>
                <div role="status" className="flex flex-col gap-1 rounded-2xl bg-success p-4 text-raised">
                  <h2 ref={title} tabIndex={-1} className={HEADING}>
                    Recepción cerrada
                  </h2>
                  <p className="text-[0.9375rem]">
                    {t.status === 'RECEIVED'
                      ? 'Llegaron todos los bultos.'
                      : `${faltantes(t.items.filter((i) => i.status === 'MISSING').length)}: puede llegar después.`}
                  </p>
                </div>
                <button type="button" className={BIG_PRIMARY} onClick={() => router.push(back)}>
                  Ver el traslado
                </button>
              </>
            )}
          </>
        )}
      </main>
      {open && screen.kind !== 'closed' && (
        <nav
          aria-label="Traslado"
          className="sticky bottom-0 grid grid-cols-3 border-t border-divider bg-raised pb-[env(safe-area-inset-bottom)]"
        >
          {(
            [
              ['scan', 'Escanear'],
              ['ok', 'Último'],
              ['close', 'Cerrar'],
            ] as const
          ).map(([kind, label]) => {
            const current = screen.kind === kind || (kind === 'scan' && screen.kind === 'problem');
            return (
              <button
                key={kind}
                type="button"
                aria-current={current ? 'page' : undefined}
                disabled={(kind === 'ok' && !last) || (kind === 'close' && t.status !== 'IN_TRANSIT')}
                className={`min-h-14 border-t-3 text-sm font-bold focus-visible:outline-offset-[-4px] disabled:text-ink-muted ${
                  current ? 'border-action' : 'border-transparent'
                }`}
                onClick={() => {
                  if (kind === 'ok' && last) go(last);
                  else if (kind !== 'ok') go({ kind });
                }}
              >
                {label}
              </button>
            );
          })}
        </nav>
      )}
    </Frame>
  );
}

function TypeLabel({ autoFocus, onCode }: { autoFocus: boolean; onCode: (code: string) => void }) {
  const [code, setCode] = useState('');
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (autoFocus) form.current?.querySelector('input')?.focus();
  }, [autoFocus]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (code.trim() === '') return;
    onCode(code.trim());
    setCode('');
  };
  return (
    <form ref={form} className="flex flex-col gap-3" onSubmit={submit}>
      <Input
        label="O escribe la etiqueta"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        placeholder="YE-XXXXX-XXXXX-01"
        maxLength={30}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
      />
      <button type="submit" className={BIG_PRIMARY}>
        Recibir
      </button>
    </form>
  );
}

function OtherPackage({
  screen,
  title,
  onRegister,
  onSkip,
}: {
  screen: { label: string; destination: string | null };
  title: React.RefObject<HTMLHeadingElement | null>;
  onRegister: () => Promise<void>;
  onSkip: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <div role="status" className="flex flex-col gap-1.5 rounded-2xl bg-warning-surface p-4 text-warning">
        <p className="text-[0.9375rem] font-semibold">No está en este traslado</p>
        <h2 ref={title} tabIndex={-1} className={HEADING}>
          {screen.label}
        </h2>
      </div>
      <p className="text-[0.9375rem]">
        {screen.destination ? `Su destino es ${screen.destination}. ` : ''}Si está aquí, se registra como «de
        más» y queda en este almacén.
      </p>
      {error && <Alert>{error}</Alert>}
      <button
        type="button"
        className={BIG_PRIMARY}
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await onRegister();
          } catch (e) {
            setError(errorMessage(e));
            setBusy(false);
          }
        }}
      >
        Registrar de más
      </button>
      <button type="button" className={BIG_SECONDARY} disabled={busy} onClick={onSkip}>
        No registrar
      </button>
    </>
  );
}

type Photo = { blob: Blob; url: string };

function DamagedForm({
  t,
  item,
  title,
  onDone,
  onBack,
}: {
  t: Transfer;
  item: TransferItem;
  title: React.RefObject<HTMLHeadingElement | null>;
  onDone: (t: Transfer, item: TransferItem) => void;
  onBack: () => void;
}) {
  const [notes, setNotes] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Ya registrado: si falló alguna foto, se reintentan solo ellas. */
  const [saved, setSaved] = useState<{ t: Transfer; item: TransferItem } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  // Las vistas previas se sueltan al salir (no en cada cambio: las que quedan se siguen viendo).
  const shown = useRef<Photo[]>([]);
  shown.current = photos;
  useEffect(() => () => shown.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const add = async (files: FileList | null) => {
    setError(null);
    for (const f of Array.from(files ?? []).slice(0, EVIDENCE_PER_TARGET - photos.length)) {
      try {
        const blob = await shrinkPhoto(f);
        setPhotos((prev) => [...prev, { blob, url: URL.createObjectURL(blob) }]);
      } catch {
        setError('No se pudo leer esa foto: tómala otra vez.');
      }
    }
  };
  const upload = async (incidentId: string, pending: Photo[]) => {
    for (const [n, p] of pending.entries()) {
      try {
        await transfersApi.incidentPhoto(incidentId, p.blob);
      } catch (e) {
        setPhotos(pending.slice(n));
        throw e;
      }
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (notes.trim().length < 2) return setError('Describe el daño');
    setBusy(true);
    setError(null);
    try {
      let done = saved;
      if (!done) {
        const next = await transfersApi.receive(t.id, {
          code: item.label,
          condition: 'DAMAGED',
          notes: notes.trim(),
        });
        const marked = next.items.find((i) => i.packageId === item.packageId && i.damaged);
        if (!marked) throw new Error('No se registró el daño: vuelve a intentarlo.');
        done = { t: next, item: marked };
        setSaved(done);
      }
      if (done.item.incident && photos.length > 0) await upload(done.item.incident.id, photos);
      const fresh = photos.length > 0 ? await transfersApi.get(t.id) : done.t;
      onDone(fresh, fresh.items.find((i) => i.packageId === item.packageId && i.damaged) ?? done.item);
    } catch (err) {
      setError(
        saved || photos.length === 0
          ? errorMessage(err)
          : `El daño quedó registrado, pero faltan fotos: ${errorMessage(err)}`,
      );
      setBusy(false);
    }
  };
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
      <h2 ref={title} tabIndex={-1} className={HEADING}>
        {item.label} llegó dañado
      </h2>
      {!saved && (
        <Textarea
          label="Describe el daño"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          maxLength={300}
          required
        />
      )}
      {saved && (
        <p className="text-[0.9375rem]">
          El daño quedó registrado. Falta subir {photos.length === 1 ? '1 foto' : `${photos.length} fotos`}.
        </p>
      )}
      {photos.length > 0 && (
        <ul aria-label="Fotos del daño" className="grid grid-cols-3 gap-2">
          {photos.map((p, n) => (
            <li key={p.url} className="relative">
              <img
                src={p.url}
                alt={`Foto ${n + 1} del daño`}
                className="aspect-square w-full rounded-lg object-cover"
              />
              {!saved && (
                <button
                  type="button"
                  className="mt-1 min-h-11 w-full text-sm font-semibold underline underline-offset-4"
                  aria-label={`Quitar la foto ${n + 1}`}
                  onClick={() => setPhotos((prev) => prev.filter((x) => x !== p))}
                >
                  Quitar
                </button>
              )}
            </li>
          ))}
        </ul>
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
          void add(e.target.files);
          e.target.value = '';
        }}
      />
      {!saved && (
        <button
          type="button"
          className={BIG_SECONDARY}
          disabled={photos.length >= EVIDENCE_PER_TARGET}
          onClick={() => file.current?.click()}
        >
          Tomar foto ({photos.length} de {EVIDENCE_PER_TARGET})
        </button>
      )}
      {error && <Alert>{error}</Alert>}
      <button type="submit" className={BIG_PRIMARY} disabled={busy} aria-busy={busy || undefined}>
        {busy ? 'Registrando…' : saved ? 'Reintentar las fotos' : 'Registrar como dañado'}
      </button>
      {!saved && (
        <button type="button" className={BIG_SECONDARY} disabled={busy} onClick={onBack}>
          Volver
        </button>
      )}
    </form>
  );
}

function CloseReception({
  t,
  pending,
  title,
  onClosed,
  onBack,
}: {
  t: Transfer;
  pending: TransferItem[];
  title: React.RefObject<HTMLHeadingElement | null>;
  onClosed: (t: Transfer) => void;
  onBack: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = pending.length;
  return (
    <>
      <h2 ref={title} tabIndex={-1} className={HEADING}>
        Cerrar la recepción
      </h2>
      <p role="status" className="text-[0.9375rem]">
        {n === 0
          ? 'Llegaron todos los bultos de la carga.'
          : n === 1
            ? 'Falta 1 bulto: quedará como faltante. Puede llegar después.'
            : `Faltan ${n} bultos: quedarán como faltantes. Pueden llegar después.`}
      </p>
      {n > 0 && (
        <ul aria-label="Bultos que faltan" className="flex flex-col gap-2">
          {pending.map((i) => (
            <li key={i.packageId} className="flex flex-col rounded-xl border border-control bg-raised p-3">
              <strong>{i.label}</strong>
              <span className="text-sm text-ink-muted">
                {i.weightKg} kg · va a {i.destination.locationName}
              </span>
            </li>
          ))}
        </ul>
      )}
      {error && <Alert>{error}</Alert>}
      <button
        type="button"
        className={n > 0 ? BIG_DANGER : BIG_PRIMARY}
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            onClosed(await transfersApi.close(t.id));
          } catch (e) {
            setError(errorMessage(e));
            setBusy(false);
          }
        }}
      >
        {n === 0 ? 'Cerrar la recepción' : `Cerrar con ${faltantes(n)}`}
      </button>
      <button type="button" className={BIG_SECONDARY} disabled={busy} onClick={onBack}>
        Seguir escaneando
      </button>
    </>
  );
}
