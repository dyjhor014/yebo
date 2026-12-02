'use client';

import {
  MeasurePackageRequestSchema,
  TransferReasonRequestSchema,
  type StoredPackage,
  type Transfer,
  type TransferItem,
} from '@yebo/contracts';
import { Dialog } from '@yebo/ui/dialog';
import { Alert, Input, PRIMARY, SECONDARY, ScrollRegion, Success, Warning } from '@yebo/ui/form';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CARD, CARD_TITLE, Chip, DANGER_BUTTON, Loading, ROW_ACTION } from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { transfersApi } from '@/lib/panel-api';
import { kg } from '@/lib/shipment-draft';
import { when } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import {
  ITEM_STATUS,
  TRANSFER_STATUS,
  holdBars,
  loadOf,
  loadText,
  receivedText,
  unmeasured,
} from '@/lib/transfer-format';
import { Panel, Reason, problem } from './shipment-actions';

type Action =
  | { kind: 'cancel' }
  | { kind: 'measure'; item: TransferItem }
  | { kind: 'lost'; item: TransferItem }
  | { kind: 'photos'; item: TransferItem }
  | { kind: 'stored' }
  | null;

/** El aviso de las medidas que faltan: ya está a la vista, así que el botón lleva el foco a él. */
const MEASURES_ID = 'transfer-measures';
const missingText = (n: number) =>
  n === 1
    ? 'La bodega cuenta m³: a 1 bulto le faltan las medidas. Mídelo para cerrar la carga.'
    : `La bodega cuenta m³: a ${n} bultos les faltan las medidas. Mídelos para cerrar la carga.`;

/** Un traslado (9.6c): cargar, cerrar la carga, salir, y lo que llegó. */
export function TransferDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { can } = usePanel();
  const [t, setT] = useState<Transfer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [stored, setStored] = useState<StoredPackage[] | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const loadStored = useCallback(async (transfer: Transfer) => {
    if (transfer.status !== 'DRAFT') return setStored(null);
    try {
      setStored((await transfersApi.stored(transfer.origin.id)).packages);
    } catch {
      setStored(null);
    }
  }, []);
  useEffect(() => {
    let active = true;
    transfersApi
      .get(id)
      .then((transfer) => {
        if (!active) return;
        setT(transfer);
        void loadStored(transfer);
      })
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [id, loadStored]);
  const ready = t !== null;
  useEffect(() => {
    if (ready) heading.current?.focus();
  }, [ready]);

  /** Tras un cambio: el traslado nuevo, un aviso y la lista al día. */
  const done = async (next: Transfer, message: string | null, keep = false) => {
    if (!keep) setAction(null);
    setT(next);
    setError(null);
    setNotice(message);
    onChanged();
    await loadStored(next);
  };
  const run = async (work: () => Promise<Transfer>, message: string | null, keep = false) => {
    setError(null);
    setNotice(null);
    try {
      await done(await work(), message, keep);
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  };

  if (!t) {
    return (
      <section aria-label="Traslado" className={`${CARD} min-w-0 flex-[1.3_1_32rem]`}>
        {error ? <Alert>{error}</Alert> : <Loading what="el traslado" />}
      </section>
    );
  }
  const status = TRANSFER_STATUS[t.status];
  const manage = can('transfers.manage');
  const loading = t.status === 'DRAFT';
  const arrivedAt = t.items
    .map((i) => i.receivedAt)
    .filter((d): d is string => d !== null)
    .sort()[0];
  const received = ['RECEIVED', 'PARTIALLY_RECEIVED', 'INCIDENT'].includes(t.status);
  return (
    <section aria-labelledby="transfer-title" className={`${CARD} min-w-0 flex-[1.3_1_32rem]`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="transfer-title" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
          {t.label}
        </h2>
        <Chip tone={status.tone}>{status.label}</Chip>
      </div>
      <dl className="flex flex-col gap-1.5 text-sm">
        <Row label="Sale de">
          {t.origin.name}, {t.origin.locationName}
        </Row>
        <Row label="Llega a">
          {t.destination.name}, {t.destination.locationName}
        </Row>
        {t.trip ? (
          <>
            <Row label="Viaje">
              {[t.trip.code, t.trip.vehicleCode].filter(Boolean).join(' · ')}
              {received && arrivedAt && ` · llegó ${when(arrivedAt)}`}
            </Row>
            {!received && (
              <>
                <Row label="Tramo">
                  {t.trip.fromName} → {t.trip.toName}
                </Row>
                {t.hold && <Row label="Bodega">{t.hold.name}</Row>}
              </>
            )}
          </>
        ) : (
          <Row label="En qué va">
            {t.carrier}
            {received && arrivedAt && ` · llegó ${when(arrivedAt)}`}
          </Row>
        )}
        {t.status === 'IN_TRANSIT' && t.dispatchedAt && <Row label="Salió">{when(t.dispatchedAt)}</Row>}
        {t.observations && <Row label="Observaciones">{t.observations}</Row>}
        {t.cancelReason && <Row label="Motivo de la anulación">{t.cancelReason}</Row>}
      </dl>
      {loading && t.hold && <HoldBars t={t} />}
      {notice && <Success>{notice}</Success>}
      {error && <Alert>{error}</Alert>}
      {loading && manage && (
        <LoadForm
          onLoad={(code) => run(() => transfersApi.load(t.id, code), null)}
          stored={stored}
          onShowStored={() => setAction({ kind: 'stored' })}
        />
      )}
      {t.status === 'READY' && <ReadyText t={t} />}
      {(loading || t.status === 'READY' || t.status === 'CANCELLED') && (
        <LoadTable
          t={t}
          manage={manage}
          onAction={setAction}
          onUnload={(item) => {
            void run(() => transfersApi.unload(t.id, item.packageId), `${item.label} quitado de la carga.`);
          }}
        />
      )}
      {t.status === 'IN_TRANSIT' && <TransitTable t={t} />}
      {received && <ReceivedTable t={t} canLose={can('transfers.incidents')} onAction={setAction} />}
      {loading && unmeasured(t).length > 0 && (
        <p
          id={MEASURES_ID}
          role="status"
          tabIndex={-1}
          className="rounded-[var(--radius-control)] bg-warning-surface px-3.5 py-3 text-sm text-warning"
        >
          {missingText(unmeasured(t).length)}
        </p>
      )}
      {action?.kind === 'measure' && (
        <MeasurePanel
          item={action.item}
          onBack={() => setAction(null)}
          onDone={async () => done(await transfersApi.get(t.id), `Medidas de ${action.item.label} anotadas.`)}
        />
      )}
      {action?.kind === 'cancel' && (
        <CancelPanel
          t={t}
          onBack={() => setAction(null)}
          onDone={(next) => done(next, 'Traslado anulado.')}
        />
      )}
      {action?.kind === 'lost' && (
        <LostPanel
          t={t}
          item={action.item}
          onBack={() => setAction(null)}
          onDone={(next) => done(next, `${action.item.label} confirmado perdido.`)}
        />
      )}
      {action === null && manage && (
        <Actions t={t} run={run} onCancel={() => setAction({ kind: 'cancel' })} />
      )}
      {t.status === 'IN_TRANSIT' && can('transfers.receive') && (
        <Link href={`/panel/traslados/escanear?traslado=${t.id}`} className={`${PRIMARY} self-start`}>
          Recibir con el celular
        </Link>
      )}
      {received && t.items.some((i) => i.status === 'MISSING') && (
        <p className="text-sm text-ink-muted">
          Un faltante puede llegar después o aparecer en otro traslado. Confirmarlo perdido no se deshace.
        </p>
      )}
      {action?.kind === 'photos' && <PhotosDialog item={action.item} onClose={() => setAction(null)} />}
      {action?.kind === 'stored' && stored && (
        <StoredDialog
          packages={stored}
          notice={notice}
          onClose={() => setAction(null)}
          onLoad={async (p) => {
            // El diálogo queda abierto para cargar otro; si falla, se cierra y el error se ve en el traslado.
            const ok = await run(() => transfersApi.load(t.id, p.label), `${p.label} cargado.`, true);
            if (!ok) setAction(null);
          }}
        />
      )}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-0.5">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 break-words sm:text-right">{children}</dd>
    </div>
  );
}

/** Lo libre de la bodega en el tramo más lleno; en turquesa, este traslado. */
function HoldBars({ t }: { t: Transfer }) {
  const bars = holdBars(t);
  if (bars.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {bars.map((b) => (
        <div key={b.label} className="flex flex-col gap-1.5">
          <p className="flex flex-wrap justify-between gap-x-3 text-sm">
            <span className="font-semibold">{b.label}</span>
            <span className={b.over ? 'font-semibold text-danger' : ''}>{b.text}</span>
          </p>
          <div aria-hidden="true" className="flex h-2 overflow-hidden rounded-full bg-ink/10">
            <span className="bg-rail" style={{ width: `${b.others * 100}%` }} />
            <span className={b.over ? 'bg-danger' : 'bg-action'} style={{ width: `${b.mine * 100}%` }} />
          </div>
        </div>
      ))}
      <p className="text-sm text-ink-muted">En turquesa, lo que ocupa este traslado en el tramo más lleno.</p>
    </div>
  );
}

function LoadForm({
  onLoad,
  stored,
  onShowStored,
}: {
  onLoad: (code: string) => Promise<boolean>;
  stored: StoredPackage[] | null;
  onShowStored: () => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || code.trim() === '') return;
    setBusy(true);
    if (await onLoad(code)) setCode('');
    setBusy(false);
    form.current?.querySelector('input')?.focus();
  };
  return (
    <form ref={form} className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
      <Input
        label="Escanea o escribe la etiqueta"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        placeholder="YE-XXXXX-XXXXX-01"
        maxLength={30}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
      />
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
          Cargar
        </button>
        {stored && (
          <button type="button" className={SECONDARY} onClick={onShowStored} disabled={stored.length === 0}>
            Ver bultos del almacén ({stored.length})
          </button>
        )}
      </div>
    </form>
  );
}

function ReadyText({ t }: { t: Transfer }) {
  if (!t.trip) {
    return (
      <p role="status" className="rounded-[var(--radius-control)] bg-canvas px-3.5 py-3 text-sm">
        Carga cerrada. Despáchalo cuando salga en {t.carrier}.
      </p>
    );
  }
  const mine = (dimension: string) => t.hold?.pools.find((p) => p.dimension === dimension)?.mine;
  const weight = mine('WEIGHT_KG');
  const volume = mine('VOLUME_M3');
  const parts = [weight !== undefined && `${weight} kg`, volume !== undefined && `${volume} m³`].filter(
    Boolean,
  );
  return (
    <p role="status" className="rounded-[var(--radius-control)] bg-canvas px-3.5 py-3 text-sm">
      Carga cerrada{parts.length > 0 && `: ocupa ${parts.join(' y ')} de la bodega en todo el tramo`}. Sale
      solo al registrar la salida de {t.trip.fromName}.
    </p>
  );
}

const TH = 'px-3 py-2.5';
const TD = 'px-3 py-2 align-middle';

function Measured({ item }: { item: TransferItem }) {
  return item.measured ? <Chip tone="ok">Sí</Chip> : <Chip tone="warn">Faltan</Chip>;
}

function LoadTable({
  t,
  manage,
  onAction,
  onUnload,
}: {
  t: Transfer;
  manage: boolean;
  onAction: (a: Action) => void;
  onUnload: (item: TransferItem) => void;
}) {
  const items = loadOf(t);
  if (items.length === 0) {
    return (
      <p className="rounded-[var(--radius-control)] bg-canvas px-4 py-3.5 text-sm">
        Todavía no hay bultos en la carga. Escanea sus etiquetas para cargarlos.
      </p>
    );
  }
  const editable = manage && (t.status === 'DRAFT' || t.status === 'READY');
  return (
    <ScrollRegion label="Bultos de la carga">
      <table className="w-full min-w-[30rem] border-collapse text-left text-sm">
        <caption className="pb-2 text-left text-sm text-ink-muted">{loadText(t)}</caption>
        <thead>
          <tr className="bg-canvas">
            <th scope="col" className={TH}>
              Bulto
            </th>
            <th scope="col" className={TH}>
              Va a
            </th>
            <th scope="col" className={`${TH} text-right`}>
              Peso
            </th>
            <th scope="col" className={TH}>
              Medidas
            </th>
            {editable && (
              <th scope="col" className={TH}>
                <span className="sr-only">Acciones</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.packageId} className="border-t border-divider">
              <th scope="row" className={`${TD} font-bold whitespace-nowrap`}>
                {i.label}
              </th>
              <td className={TD}>{i.destination.locationName}</td>
              <td className={`${TD} text-right whitespace-nowrap`}>{i.weightKg} kg</td>
              <td className={TD}>
                <Measured item={i} />
              </td>
              {editable && (
                <td className={`${TD} whitespace-nowrap`}>
                  <div className="flex justify-end gap-1">
                    {!i.measured && (
                      <button
                        type="button"
                        className={ROW_ACTION}
                        aria-label={`Medir ${i.label}`}
                        onClick={() => onAction({ kind: 'measure', item: i })}
                      >
                        Medir
                      </button>
                    )}
                    {t.status === 'DRAFT' && (
                      <button
                        type="button"
                        className={ROW_ACTION}
                        aria-label={`Quitar ${i.label}`}
                        onClick={() => onUnload(i)}
                      >
                        Quitar
                      </button>
                    )}
                  </div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function TransitTable({ t }: { t: Transfer }) {
  return (
    <ScrollRegion label="Bultos en camino">
      <table className="w-full min-w-[26rem] border-collapse text-left text-sm">
        <caption className="pb-2 text-left text-sm text-ink-muted">{loadText(t)}</caption>
        <thead>
          <tr className="bg-canvas">
            <th scope="col" className={TH}>
              Bulto
            </th>
            <th scope="col" className={TH}>
              Va a
            </th>
            <th scope="col" className={`${TH} text-right`}>
              Peso
            </th>
            <th scope="col" className={TH}>
              Llegó
            </th>
          </tr>
        </thead>
        <tbody>
          {t.items.map((i) => (
            <tr key={i.packageId} className="border-t border-divider">
              <th scope="row" className={`${TD} font-bold whitespace-nowrap`}>
                {i.label}
              </th>
              <td className={TD}>{i.destination.locationName}</td>
              <td className={`${TD} text-right whitespace-nowrap`}>{i.weightKg} kg</td>
              <td className={TD}>
                <Chip tone={ITEM_STATUS[i.status].tone}>{ITEM_STATUS[i.status].label}</Chip>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function ReceivedTable({
  t,
  canLose,
  onAction,
}: {
  t: Transfer;
  canLose: boolean;
  onAction: (a: Action) => void;
}) {
  return (
    <ScrollRegion label="Lo que llegó">
      <table className="w-full min-w-[30rem] border-collapse text-left text-sm">
        <caption className="pb-2 text-left text-sm text-ink-muted">{receivedText(t)}</caption>
        <thead>
          <tr className="bg-canvas">
            <th scope="col" className={TH}>
              Bulto
            </th>
            <th scope="col" className={TH}>
              Llegó
            </th>
            <th scope="col" className={TH}>
              Notas
            </th>
            <th scope="col" className={TH}>
              <span className="sr-only">Acciones</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {t.items.map((i) => {
            const photos = i.incident?.photos.length ?? 0;
            const notes =
              i.notes ?? (i.status === 'EXTRA' ? `Su destino es ${i.destination.locationName}` : null);
            return (
              <tr key={`${i.packageId}${i.status}`} className="border-t border-divider">
                <th scope="row" className={`${TD} font-bold whitespace-nowrap`}>
                  {i.label}
                </th>
                <td className={TD}>
                  <Chip tone={ITEM_STATUS[i.status].tone}>
                    {i.status === 'EXTRA' && i.damaged ? 'De más, dañado' : ITEM_STATUS[i.status].label}
                  </Chip>
                </td>
                <td className={`${TD} break-words`}>{notes}</td>
                <td className={`${TD} whitespace-nowrap`}>
                  {photos > 0 && (
                    <button
                      type="button"
                      className={ROW_ACTION}
                      aria-label={`Ver fotos de ${i.label} (${photos})`}
                      onClick={() => onAction({ kind: 'photos', item: i })}
                    >
                      Ver fotos ({photos})
                    </button>
                  )}
                  {i.status === 'MISSING' && canLose && (
                    <button
                      type="button"
                      className={ROW_ACTION}
                      aria-label={`Confirmar perdido ${i.label}`}
                      onClick={() => onAction({ kind: 'lost', item: i })}
                    >
                      Confirmar perdido
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

/** Lo que se puede hacer según el estado: cerrar o abrir la carga, despachar y anular. */
function Actions({
  t,
  run,
  onCancel,
}: {
  t: Transfer;
  run: (work: () => Promise<Transfer>, message: string | null) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  if (t.status !== 'DRAFT' && t.status !== 'READY') return null;
  const go = async (work: () => Promise<Transfer>, message: string) => {
    setBusy(true);
    setWhy(null);
    await run(work, message);
    setBusy(false);
  };
  const measures = unmeasured(t).length > 0;
  const blocked =
    loadOf(t).length === 0
      ? 'Carga al menos un bulto para cerrar la carga.'
      : measures
        ? missingText(unmeasured(t).length)
        : holdBars(t).some((b) => b.over)
          ? 'La carga no cabe en la bodega: quita bultos o elige otro viaje.'
          : null;
  return (
    <div className="flex flex-col gap-3">
      {why && <Warning>{why}</Warning>}
      <div className="flex flex-wrap gap-3">
        {t.status === 'DRAFT' && (
          <button
            type="button"
            className={`${PRIMARY} aria-disabled:border aria-disabled:border-control aria-disabled:bg-canvas aria-disabled:text-ink-muted aria-disabled:hover:bg-canvas`}
            aria-disabled={blocked !== null || undefined}
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() =>
              blocked
                ? measures
                  ? document.getElementById(MEASURES_ID)?.focus()
                  : setWhy(blocked)
                : void go(
                    () => transfersApi.ready(t.id),
                    t.trip ? 'Carga cerrada: ya ocupa la bodega.' : 'Carga cerrada.',
                  )
            }
          >
            Cerrar la carga
          </button>
        )}
        {t.status === 'READY' && !t.trip && (
          <button
            type="button"
            className={PRIMARY}
            disabled={busy}
            onClick={() => void go(() => transfersApi.dispatch(t.id), 'Traslado despachado: va en camino.')}
          >
            Despachar
          </button>
        )}
        {t.status === 'READY' && (
          <button
            type="button"
            className={SECONDARY}
            disabled={busy}
            onClick={() =>
              void go(
                () => transfersApi.reopen(t.id),
                t.trip ? 'Carga abierta: dejó de ocupar la bodega.' : 'Carga abierta.',
              )
            }
          >
            Abrir la carga
          </button>
        )}
        <button type="button" className={DANGER_BUTTON} disabled={busy} onClick={onCancel}>
          Anular el traslado
        </button>
      </div>
    </div>
  );
}

function MeasurePanel({
  item,
  onBack,
  onDone,
}: {
  item: TransferItem;
  onBack: () => void;
  onDone: () => Promise<void>;
}) {
  const [size, setSize] = useState({ lengthCm: '', widthCm: '', heightCm: '' });
  const fields = [
    ['lengthCm', 'Largo (cm)'],
    ['widthCm', 'Ancho (cm)'],
    ['heightCm', 'Alto (cm)'],
  ] as const;
  return (
    <Panel
      title={`Medir ${item.label}`}
      onBack={onBack}
      submitLabel="Guardar medidas"
      onSubmit={async () => {
        const parsed = MeasurePackageRequestSchema.safeParse({
          lengthCm: Number(size.lengthCm),
          widthCm: Number(size.widthCm),
          heightCm: Number(size.heightCm),
        });
        if (!parsed.success || Object.values(size).some((v) => v.trim() === '')) {
          return 'Escribe el largo, el ancho y el alto en centímetros enteros (de 1 a 1000)';
        }
        await transfersApi.measure(item.packageId, parsed.data);
        await onDone();
        return null;
      }}
    >
      <p className="text-sm">Se anotan una sola vez: la bodega cuenta su volumen.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {fields.map(([key, label]) => (
          <Input
            key={key}
            label={label}
            value={size[key]}
            onChange={(e) => setSize((prev) => ({ ...prev, [key]: e.target.value.replace(/\D/g, '') }))}
            inputMode="numeric"
            autoComplete="off"
            required
          />
        ))}
      </div>
    </Panel>
  );
}

function CancelPanel({
  t,
  onBack,
  onDone,
}: {
  t: Transfer;
  onBack: () => void;
  onDone: (t: Transfer) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  return (
    <Panel
      title="Anular el traslado"
      onBack={onBack}
      submitLabel="Anular traslado"
      danger
      onSubmit={async () => {
        const parsed = TransferReasonRequestSchema.safeParse({ reason });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(await transfersApi.cancel(t.id, parsed.data.reason));
        return null;
      }}
    >
      <p className="text-sm">
        Los bultos vuelven a quedar libres en {t.origin.name}
        {t.status === 'READY' && t.trip ? ' y la bodega del viaje se suelta' : ''}.
      </p>
      <Reason value={reason} onChange={setReason} />
    </Panel>
  );
}

function LostPanel({
  t,
  item,
  onBack,
  onDone,
}: {
  t: Transfer;
  item: TransferItem;
  onBack: () => void;
  onDone: (t: Transfer) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  return (
    <Panel
      title={`Confirmar perdido ${item.label}`}
      onBack={onBack}
      submitLabel="Confirmar perdido"
      danger
      onSubmit={async () => {
        const parsed = TransferReasonRequestSchema.safeParse({ reason });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(await transfersApi.confirmLoss(t.id, item.packageId, parsed.data.reason));
        return null;
      }}
    >
      <Warning>No se deshace. Si aparece después, se recibe igual y queda registrado.</Warning>
      <Reason value={reason} onChange={setReason} />
    </Panel>
  );
}

function PhotosDialog({ item, onClose }: { item: TransferItem; onClose: () => void }) {
  const photos = item.incident?.photos ?? [];
  return (
    <Dialog title={`Fotos de ${item.label}`} description={item.notes ?? undefined} onRequestClose={onClose}>
      <ul className="grid gap-3 sm:grid-cols-2">
        {photos.map((p, n) => (
          <li key={p}>
            <img
              src={transfersApi.photoUrl(item.shipmentId, p)}
              alt={`Foto ${n + 1} de ${photos.length} del daño de ${item.label}`}
              className="w-full rounded-[var(--radius-control)] border border-divider"
            />
          </li>
        ))}
      </ul>
      <div className="flex justify-end">
        <button type="button" className={SECONDARY} onClick={onClose}>
          Cerrar
        </button>
      </div>
    </Dialog>
  );
}

function StoredDialog({
  packages,
  notice,
  onClose,
  onLoad,
}: {
  packages: StoredPackage[];
  notice: string | null;
  onClose: () => void;
  onLoad: (p: StoredPackage) => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <Dialog
      title="Bultos del almacén"
      description="Los que están aquí y no van en otro traslado."
      onRequestClose={onClose}
    >
      <p role="status" className="text-sm font-semibold empty:hidden">
        {notice}
      </p>
      {packages.length === 0 ? (
        <p className="text-sm">Ya no quedan bultos libres en el almacén.</p>
      ) : (
        <ul aria-label="Bultos del almacén" className="flex max-h-[60dvh] flex-col overflow-y-auto">
          {packages.map((p) => (
            <li
              key={p.packageId}
              className="flex items-center justify-between gap-3 border-t border-divider py-1.5"
            >
              <span className="text-sm">
                <span className="block font-bold">{p.label}</span>
                {kg(p.weightKg)} kg · va a {p.destination.locationName}
                {!p.measured && ' · sin medidas'}
              </span>
              <button
                type="button"
                className={ROW_ACTION}
                aria-label={`Cargar ${p.label}`}
                disabled={busy !== null}
                onClick={async () => {
                  setBusy(p.packageId);
                  await onLoad(p);
                  setBusy(null);
                }}
              >
                Cargar
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end">
        <button type="button" className={SECONDARY} onClick={onClose}>
          Listo
        </button>
      </div>
    </Dialog>
  );
}
