'use client';

import {
  PARCEL_MAX_PACKAGES,
  type RateQuote,
  type Shipment,
  type ShipmentBranch,
  type ShipmentDesk,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Select } from '@yebo/ui/form';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  CARD,
  CARD_TITLE,
  Check,
  Chip,
  DANGER_BUTTON,
  Empty,
  LiveStatus,
  Loading,
  PAGE_BODY,
  PageHeader,
  useLoad,
} from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { AuthRequestError } from '@/lib/auth-client';
import { shipmentsApi } from '@/lib/panel-api';
import { cents } from '@/lib/sale-draft';
import {
  RECEIVE_STEPS,
  buildQuote,
  buildShipment,
  newDraft,
  newPackage,
  newPayment,
  originsFor,
  packageNote,
  packagesText,
  quoteRows,
  repeatPackage,
  stepProblem,
  withChannel,
  type PackageDraft,
  type PartyDraft,
  type ReceiveStep,
  type ShipmentDraft,
} from '@/lib/shipment-draft';
import { SHIPMENT_STATUS, bultos } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { useIdempotencyKey } from '@/lib/use-idempotency-key';
import { DocFields, NameFields, PaymentFields, PinFields } from './parcel-fields';
import { PrintLink } from './print-link';

const branchName = (b: ShipmentBranch) => `${b.name} · ${b.locationName}`;

/** Recibir una encomienda en el mostrador (Fase 9.6b, maqueta aprobada; API de la 9.2). */
export function ReceiveView() {
  const { data: desk, error, setData } = useLoad(shipmentsApi.desk);
  /** Cada recepción empieza de cero, en el canal de la anterior. */
  const [round, setRound] = useState<{ n: number; channelId?: string }>({ n: 0 });
  return (
    <>
      {error && (
        <>
          <PageHeader title="Recibir encomienda" subtitle="Trayecto, personas, contenido y cobro" />
          <div className={PAGE_BODY}>
            <Alert>{error}</Alert>
          </div>
        </>
      )}
      {!desk && !error && <Loading what="el mostrador" />}
      {desk && (
        <Receive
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

/** Lo que le falta a la empresa para poder recibir. */
function missing(desk: ShipmentDesk): string | null {
  if (desk.channels.length === 0)
    return 'No tienes un mostrador donde recibir: pide que te asignen una sucursal o que se active su canal.';
  if (desk.origins.length === 0)
    return 'Ninguna sucursal recibe encomiendas: márcalo en la sucursal, en Ubicaciones.';
  if (desk.destinations.length === 0)
    return 'En ninguna sucursal se recogen encomiendas: márcalo en la sucursal, en Ubicaciones.';
  if (desk.rateTables.length === 0)
    return 'Ningún tarifario tiene precios vigentes: publícalos en Tarifario antes de recibir.';
  return null;
}

function Receive({
  desk,
  channelId,
  onDesk,
  onRestart,
}: {
  desk: ShipmentDesk;
  channelId?: string;
  onDesk: (d: ShipmentDesk) => void;
  onRestart: (channelId: string) => void;
}) {
  const [d, setD] = useState(() => newDraft(desk, channelId));
  const [step, setStep] = useState<ReceiveStep>(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Shipment | null>(null);
  const [status, setStatus] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const key = useIdempotencyKey();
  const { quote, quoteError, quoting, requote } = useQuote(d);
  const lack = missing(desk);

  const set = (patch: Partial<ShipmentDraft>) => {
    started.current = true;
    setError(null);
    setD((prev) => ({ ...prev, ...patch }));
  };
  // Con un solo pago, su monto sigue al total.
  const total = quote?.total;
  useEffect(() => {
    if (total === undefined) return;
    setD((prev) =>
      prev.payments.length === 1 && prev.payments[0]
        ? { ...prev, payments: [{ ...prev.payments[0], amount: total }] }
        : prev,
    );
  }, [total]);
  // Salir a medias pregunta antes (cerrar o recargar).
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (started.current && !done) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [done]);
  useEffect(() => {
    if (step > 0) heading.current?.focus();
  }, [step]);
  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  const go = (s: ReceiveStep) => {
    setError(null);
    setStep(s);
  };

  const receive = async (q: RateQuote) => {
    // Si al volver atrás algo dejó de valer, se dice en su paso.
    for (const s of [0, 1, 2, 3] as const) {
      const problem = stepProblem(s, d, desk, q);
      if (problem) {
        setStep(s);
        setError(problem);
        return;
      }
    }
    const built = buildShipment(d, desk, q);
    if (!built.ok) return setError(built.message);
    setBusy(true);
    setError(null);
    try {
      const shipment = await shipmentsApi.create(key(built.data), built.data);
      setDone(shipment);
      // La clave no queda ni en la memoria de la página.
      setD((prev) => ({ ...prev, pin: '', pinAgain: '' }));
      setStatus(`Encomienda recibida: ${shipment.label}`);
      setStep(4);
    } catch (e) {
      setError(errorMessage(e));
      // Cambió algo de la empresa (precio, clave, declaración…): se vuelve a leer para mostrarlo.
      if (e instanceof AuthRequestError && (e.status === 409 || e.status === 422)) {
        requote();
        const fresh = await shipmentsApi.desk().catch(() => null);
        if (fresh) onDesk(fresh);
      }
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = stepProblem(step, d, desk, quote);
    if (problem) return setError(step === 0 && quoteError ? quoteError : problem);
    if (step < 3) return go((step + 1) as ReceiveStep);
    if (quote) void receive(quote);
  };

  const channel = desk.channels.find((c) => c.id === d.channelId);
  const origin = desk.origins.find((b) => b.id === d.originId);
  const destination = desk.destinations.find((b) => b.id === d.destinationId);
  const category = (id: string) => desk.categories.find((c) => c.id === id)?.name;
  const next = [
    'Seguir con las personas',
    'Seguir con el contenido',
    'Seguir con la clave y el cobro',
    'Recibir encomienda',
  ][step];
  return (
    <>
      <PageHeader
        title="Recibir encomienda"
        subtitle={channel?.name ?? 'Trayecto, personas, contenido y cobro'}
        actions={
          desk.channels.length > 1 && step === 0 ? (
            <div className="w-72 max-w-full">
              <Select
                label="Canal"
                value={d.channelId}
                onChange={(e) => {
                  started.current = true;
                  setD((prev) => withChannel(prev, desk, e.target.value));
                }}
              >
                {desk.channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : undefined
        }
      />
      <div className={`${PAGE_BODY} max-w-[80rem]`}>
        <LiveStatus message={status} />
        {lack ? (
          <Empty>{lack}</Empty>
        ) : (
          <div className="flex flex-wrap items-start gap-5">
            <div className="flex min-w-0 flex-[999_1_32rem] flex-col gap-4">
              <Steps step={step} done={done !== null} onGo={go} />
              {error && (
                <div ref={alert}>
                  <Alert>{error}</Alert>
                </div>
              )}
              <section aria-labelledby="receive-step" className={CARD}>
                <h2 id="receive-step" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
                  {done
                    ? 'Encomienda recibida'
                    : step === 2
                      ? 'Contenido y declaración'
                      : RECEIVE_STEPS[step]}
                </h2>
                {done ? (
                  <Done shipment={done} onRestart={() => onRestart(d.channelId)} />
                ) : (
                  <form id="receive-form" className="flex flex-col gap-4" onSubmit={submit}>
                    {step === 0 && (
                      <RouteStep d={d} desk={desk} factor={quote?.volumetricFactor ?? null} onChange={set} />
                    )}
                    {step === 1 && <PeopleStep d={d} onChange={set} />}
                    {step === 2 && <ContentStep d={d} desk={desk} onChange={set} />}
                    {step === 3 && (
                      <PayStep d={d} desk={desk} total={cents(total ?? '') ?? 0} onChange={set} />
                    )}
                  </form>
                )}
              </section>
            </div>
            <aside aria-labelledby="receive-summary" className={`${CARD} min-w-0 flex-[1_1_17rem]`}>
              <h2 id="receive-summary" className={CARD_TITLE}>
                Resumen
              </h2>
              <dl className="flex flex-col gap-2 text-sm">
                <Row label="Trayecto">
                  {origin && destination
                    ? `${origin.locationName} → ${destination.locationName}`
                    : 'Por elegir'}
                </Row>
                <Row label="Bultos">{packagesText(d.packages)}</Row>
                {quote &&
                  quoteRows(quote, category).map((r, i) => (
                    <Row key={i} label={r.label}>
                      {r.value}
                    </Row>
                  ))}
              </dl>
              <p role="status" className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                <span className="text-base font-bold">Total</span>
                {quote ? (
                  <span className="font-display text-[1.75rem] font-extrabold tracking-[-0.02em]">
                    S/ {quote.total}
                  </span>
                ) : (
                  <span className="text-ink-muted">{quoting ? 'Calculando…' : 'Completa los bultos'}</span>
                )}
              </p>
              {quoteError && !quote && step !== 4 && error !== quoteError && <Alert>{quoteError}</Alert>}
              {quote && (
                <p className="text-sm text-ink-muted">
                  {desk.rateTables.find((t) => t.id === quote.rateTableId)?.name ?? 'Tarifario'}, versión{' '}
                  {quote.version}.
                  {!done &&
                    ' El total se calcula en el servidor; si la tarifa cambia antes de recibir, se avisa y no se registra nada.'}
                </p>
              )}
              {!done && (
                <>
                  <button
                    type="submit"
                    form="receive-form"
                    className={PRIMARY}
                    disabled={busy}
                    aria-busy={busy || undefined}
                  >
                    {busy ? 'Recibiendo…' : next}
                  </button>
                  {step > 0 && (
                    <button
                      type="button"
                      className={SECONDARY}
                      disabled={busy}
                      onClick={() => go((step - 1) as ReceiveStep)}
                    >
                      Volver
                    </button>
                  )}
                </>
              )}
            </aside>
          </div>
        )}
      </div>
    </>
  );
}

/** El precio de lo escrito, calculado por la API. Solo vale para lo que hay escrito ahora. */
function useQuote(d: ShipmentDraft) {
  const built = useMemo(
    () => buildQuote(d),
    // Solo lo que cambia el precio.
    [d.channelId, d.originId, d.destinationId, d.rateTableId, d.packages],
  );
  const body = built.ok ? JSON.stringify(built.data) : '';
  const [result, setResult] = useState<{ body: string; quote: RateQuote | null; error: string | null }>({
    body: '',
    quote: null,
    error: null,
  });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!body) return;
    let active = true;
    const timer = setTimeout(() => {
      shipmentsApi
        .quote(JSON.parse(body) as Parameters<typeof shipmentsApi.quote>[0])
        .then((quote) => active && setResult({ body, quote, error: null }))
        .catch((e: unknown) => active && setResult({ body, quote: null, error: errorMessage(e) }));
    }, 350);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [body, nonce]);
  const current = body !== '' && result.body === body ? result : null;
  return {
    quote: current?.quote ?? null,
    quoteError: current?.error ?? null,
    quoting: body !== '' && current === null,
    requote: () => setNonce((n) => n + 1),
  };
}

function Steps({ step, done, onGo }: { step: ReceiveStep; done: boolean; onGo: (s: ReceiveStep) => void }) {
  return (
    <ol aria-label="Pasos de la recepción" className="flex flex-wrap gap-2">
      {RECEIVE_STEPS.map((name, i) => {
        const current = i === step;
        const back = i < step && !done;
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
              <button type="button" className={look} onClick={() => onGo(i as ReceiveStep)}>
                {i + 1}. {name}
              </button>
            ) : (
              <span className={look}>
                {i + 1}. {name}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right break-words">{children}</dd>
    </div>
  );
}

type StepProps = { d: ShipmentDraft; desk: ShipmentDesk; onChange: (patch: Partial<ShipmentDraft>) => void };
const FIELDSET = 'flex min-w-0 flex-col gap-4 rounded-xl border border-divider p-4';
const LEGEND = 'px-2 font-bold';

function RouteStep({ d, desk, factor, onChange }: StepProps & { factor: number | null }) {
  const origins = originsFor(desk, d.channelId);
  const counter = Boolean(desk.channels.find((c) => c.id === d.channelId)?.branchId);
  const table = desk.rateTables.find((t) => t.id === d.rateTableId);
  const change = (i: number, patch: Partial<PackageDraft>) =>
    onChange({ packages: d.packages.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const full = d.packages.length >= PARCEL_MAX_PACKAGES;
  return (
    <>
      {counter && origins.length === 0 && (
        <Alert>La sucursal de este mostrador no recibe encomiendas: elige otro canal.</Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Select
          label="Sale de"
          value={d.originId}
          onChange={(e) =>
            onChange({
              originId: e.target.value,
              destinationId: d.destinationId === e.target.value ? '' : d.destinationId,
            })
          }
          required
        >
          {!d.originId && <option value="">Elige</option>}
          {origins.map((b) => (
            <option key={b.id} value={b.id}>
              {branchName(b)}
            </option>
          ))}
        </Select>
        <Select
          label="Llega a"
          value={d.destinationId}
          onChange={(e) => onChange({ destinationId: e.target.value })}
          required
        >
          {!d.destinationId && <option value="">Elige</option>}
          {desk.destinations
            .filter((b) => b.id !== d.originId)
            .map((b) => (
              <option key={b.id} value={b.id}>
                {branchName(b)}
              </option>
            ))}
        </Select>
        <Select
          label="Tarifario"
          value={d.rateTableId}
          onChange={(e) => onChange({ rateTableId: e.target.value })}
          required
        >
          {!d.rateTableId && <option value="">Elige</option>}
          {desk.rateTables.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </div>
      {d.packages.map((p, i) => (
        <PackageFields
          key={p.key}
          n={i + 1}
          p={p}
          desk={desk}
          needsSides={table?.needsDimensions ?? false}
          note={packageNote(p, factor)}
          onChange={(patch) => change(i, patch)}
          onRemove={
            d.packages.length > 1
              ? () => onChange({ packages: d.packages.filter((x) => x.key !== p.key) })
              : undefined
          }
        />
      ))}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          className={SECONDARY}
          disabled={full}
          onClick={() => onChange({ packages: [...d.packages, newPackage()] })}
        >
          Agregar bulto
        </button>
        <button
          type="button"
          className={SECONDARY}
          disabled={full}
          onClick={() => {
            const last = d.packages.at(-1);
            if (last) onChange({ packages: [...d.packages, repeatPackage(last)] });
          }}
        >
          Repetir el último
        </button>
      </div>
      {full && <p className="text-sm text-ink-muted">Hasta {PARCEL_MAX_PACKAGES} bultos por encomienda.</p>}
    </>
  );
}

function PackageFields({
  n,
  p,
  desk,
  needsSides,
  note,
  onChange,
  onRemove,
}: {
  n: number;
  p: PackageDraft;
  desk: ShipmentDesk;
  needsSides: boolean;
  note: string | null;
  onChange: (patch: Partial<PackageDraft>) => void;
  onRemove?: () => void;
}) {
  return (
    <fieldset className={FIELDSET}>
      <legend className={LEGEND}>Bulto {n}</legend>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Input
          label="Peso (kg)"
          inputMode="decimal"
          value={p.weight}
          onChange={(e) => onChange({ weight: e.target.value })}
          required
          autoComplete="off"
        />
        {(
          [
            ['length', 'Largo (cm)'],
            ['width', 'Ancho (cm)'],
            ['height', 'Alto (cm)'],
          ] as const
        ).map(([k, label]) => (
          <Input
            key={k}
            label={label}
            inputMode="numeric"
            value={p[k]}
            onChange={(e) => onChange({ [k]: e.target.value })}
            required={needsSides}
            autoComplete="off"
          />
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Select label="Categoría" value={p.category} onChange={(e) => onChange({ category: e.target.value })}>
          <option value="">Sin categoría</option>
          {desk.categories.map((c) => (
            <option key={c.id} value={c.id} disabled={!c.accepted}>
              {c.accepted ? c.name : `${c.name} (no se recibe)`}
            </option>
          ))}
        </Select>
        <Input
          label="Descripción (opcional)"
          value={p.description}
          onChange={(e) => onChange({ description: e.target.value })}
          maxLength={200}
          autoComplete="off"
        />
      </div>
      {(note || onRemove) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink-muted">{note}</p>
          {onRemove && (
            <button type="button" className={DANGER_BUTTON} onClick={onRemove}>
              Quitar bulto {n}
            </button>
          )}
        </div>
      )}
    </fieldset>
  );
}

function PeopleStep({ d, onChange }: Omit<StepProps, 'desk'>) {
  return (
    <>
      <PartyFields legend="Remitente" p={d.sender} onChange={(sender) => onChange({ sender })} />
      <PartyFields legend="Destinatario" p={d.recipient} onChange={(recipient) => onChange({ recipient })} />
      <p className="text-sm text-ink-muted">
        Con RUC se pide la razón social en lugar de nombres y apellidos. El documento y el teléfono se guardan
        cifrados; después se ven ocultos.
      </p>
    </>
  );
}

function PartyFields({
  legend,
  p,
  onChange,
}: {
  legend: string;
  p: PartyDraft;
  onChange: (p: PartyDraft) => void;
}) {
  return (
    <fieldset className={FIELDSET}>
      <legend className={LEGEND}>{legend}</legend>
      <DocFields value={p} onChange={(doc) => onChange({ ...p, ...doc })} />
      {p.docType === 'RUC' ? (
        <Input
          label="Razón social"
          value={p.givenNames}
          onChange={(e) => onChange({ ...p, givenNames: e.target.value })}
          required
          maxLength={80}
          autoComplete="off"
        />
      ) : (
        <NameFields
          givenNames={p.givenNames}
          lastNames={p.lastNames}
          onChange={(names) => onChange({ ...p, ...names })}
        />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Teléfono"
          type="tel"
          value={p.phone}
          onChange={(e) => onChange({ ...p, phone: e.target.value })}
          required
          maxLength={25}
          autoComplete="off"
        />
      </div>
    </fieldset>
  );
}

function ContentStep({ d, desk, onChange }: StepProps) {
  const refused = desk.categories.filter((c) => !c.accepted).map((c) => c.name);
  const { version, text } = desk.declaration;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Contenido"
          value={d.description}
          onChange={(e) => onChange({ description: e.target.value })}
          required
          minLength={3}
          maxLength={300}
          autoComplete="off"
        />
        <Input
          label="Valor declarado (S/), opcional"
          inputMode="decimal"
          value={d.declaredValue}
          onChange={(e) => onChange({ declaredValue: e.target.value })}
          autoComplete="off"
        />
      </div>
      <Input
        label="Observaciones (opcional)"
        value={d.observations}
        onChange={(e) => onChange({ observations: e.target.value })}
        maxLength={500}
        autoComplete="off"
      />
      <h3 className="font-bold">Declaración del remitente</h3>
      <p className="rounded-[var(--radius-control)] bg-canvas px-4 py-3.5 leading-6">{text}</p>
      <p className="text-sm text-ink-muted">
        {version.startsWith('provisional') ? `Texto provisional, versión ${version}.` : `Versión ${version}.`}
        {refused.length > 0 && ` No se recibe: ${refused.join(', ')}.`}
      </p>
      <Check
        label="El remitente leyó y acepta la declaración"
        checked={d.acceptedVersion === version}
        onChange={(v) => onChange({ acceptedVersion: v ? version : '' })}
      />
    </>
  );
}

function PayStep({ d, desk, total, onChange }: StepProps & { total: number }) {
  const { requireDeliveryPin, allowPayAtDestination } = desk.settings;
  const origin = d.paymentMode === 'ORIGIN';
  // El ajuste se apagó mientras se llenaba: se cobra aquí.
  useEffect(() => {
    if (!allowPayAtDestination && !origin) onChange({ paymentMode: 'ORIGIN' });
  }, [allowPayAtDestination, origin, onChange]);
  return (
    <>
      <h3 className="font-bold">Clave de entrega</h3>
      {requireDeliveryPin ? (
        <>
          <p className="text-sm leading-5 text-ink-muted">
            La elige y la escribe el remitente. Sin ella no se entrega. No se imprime, no se guarda a la vista
            y nadie puede leerla después.
          </p>
          <PinFields
            label="Clave (4 dígitos)"
            pin={d.pin}
            again={d.pinAgain}
            onChange={(v) =>
              onChange({
                ...(v.pin !== undefined && { pin: v.pin }),
                ...(v.again !== undefined && { pinAgain: v.again }),
              })
            }
          />
        </>
      ) : (
        <p className="text-sm text-ink-muted">
          La empresa no usa clave: se entrega con el documento del destinatario o de quien autorice el
          remitente.
        </p>
      )}
      <h3 className="font-bold">Cobro</h3>
      {allowPayAtDestination && (
        <fieldset className="flex flex-col">
          <legend className="text-sm font-medium">Quién paga</legend>
          {(
            [
              ['ORIGIN', 'El remitente, ahora', 'Pago completo'],
              ['DESTINATION', 'El destinatario, al recoger', 'No se entrega sin cobrar'],
            ] as const
          ).map(([value, label, hint]) => (
            <label key={value} className="flex min-h-11 cursor-pointer items-center gap-3 py-1.5">
              <input
                type="radio"
                name="payer"
                className="size-5 shrink-0"
                checked={d.paymentMode === value}
                onChange={() =>
                  onChange({
                    paymentMode: value,
                    payments: [newPayment(value === 'ORIGIN' ? (total / 100).toFixed(2) : '')],
                  })
                }
              />
              <span className="flex flex-col">
                <span className="text-[0.9375rem]">{label}</span>
                <span className="text-sm text-ink-muted">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {origin && (
        <PaymentFields payments={d.payments} total={total} onChange={(payments) => onChange({ payments })} />
      )}
    </>
  );
}

function Done({ shipment: s, onRestart }: { shipment: Shipment; onRestart: () => void }) {
  const { can } = usePanel();
  const n = s.packages.length;
  const print = can('shipments.read');
  const status = SHIPMENT_STATUS[s.status];
  return (
    <>
      <p className="flex flex-wrap items-center justify-between gap-3">
        <strong className="font-display text-[1.75rem] font-extrabold tracking-[-0.02em]">{s.label}</strong>
        <Chip tone={status.tone}>{status.label}</Chip>
      </p>
      <p>
        {bultos(n)} de {s.origin.locationName} a {s.destination.locationName}.{' '}
        {s.paid ? `Pagada: S/ ${s.total}.` : `Por cobrar al recoger: S/ ${s.total}.`}
        {s.requiresPin && ' Entrega protegida con clave.'}
      </p>
      <div className="flex flex-wrap gap-3">
        {print && (
          <>
            <PrintLink id={s.id} kind="etiquetas" className={PRIMARY}>
              Imprimir etiquetas ({n})
            </PrintLink>
            <PrintLink id={s.id} kind="constancia" className={SECONDARY}>
              Imprimir constancia
            </PrintLink>
          </>
        )}
        <button type="button" className={print ? SECONDARY : PRIMARY} onClick={onRestart}>
          Recibir otra
        </button>
      </div>
      <p className="text-sm text-ink-muted">
        {print
          ? 'Pega cada etiqueta en su bulto: el traslado y la entrega se hacen con ella. Se pueden reimprimir desde Encomiendas.'
          : 'Para imprimir las etiquetas y la constancia hace falta el permiso de ver las encomiendas.'}
      </p>
    </>
  );
}
