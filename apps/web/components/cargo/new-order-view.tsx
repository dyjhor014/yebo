'use client';

import {
  CARGO_ITEM_KIND_NAME,
  CARGO_MAX_ITEMS,
  isVehicleKind,
  type CargoDesk,
  type CargoOrder,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Textarea, Warning } from '@yebo/ui/form';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CARD,
  CARD_TITLE,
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
import { Steps, SummaryRow } from '@/components/panel/steps';
import { FIELDSET, LEGEND, PartyFields } from '@/components/parcels/parcel-fields';
import {
  ORDER_STEPS,
  buildOrder,
  classesFor,
  deskLack,
  dimensionsOf,
  faresFor,
  kindsFor,
  newItem,
  newOrder,
  newRoute,
  orderProblem,
  usualClass,
  type ItemDraft,
  type OrderDraft,
  type OrderStep,
} from '@/lib/cargo-draft';
import { CARGO_STATUS, contents, kilos, kindsText, meters, totalKilos } from '@/lib/cargo-format';
import { cargoApi } from '@/lib/panel-api';
import { plain } from '@/lib/rate-draft';
import { withChannel, type PartyDraft } from '@/lib/shipment-draft';
import { errorMessage } from '@/lib/site-api';
import { useIdempotencyKey } from '@/lib/use-idempotency-key';
import { ChannelSelect, ItemFields, RouteFields } from './cargo-fields';

/** Registrar un pedido de carga o de vehículos (Fase 10.5a, maqueta aprobada; API de la 10.1). */
export function NewOrderView() {
  const { data: desk, error } = useLoad(cargoApi.desk);
  /** Cada pedido empieza de cero, en el canal del anterior. */
  const [round, setRound] = useState<{ n: number; channelId?: string }>({ n: 0 });
  return (
    <>
      {error && (
        <>
          <PageHeader title="Nuevo pedido" subtitle="Trayecto, personas y qué se transporta" />
          <div className={PAGE_BODY}>
            <Alert>{error}</Alert>
          </div>
        </>
      )}
      {!desk && !error && <Loading what="el mostrador" />}
      {desk && (
        <NewOrder
          key={round.n}
          desk={desk}
          channelId={round.channelId}
          onRestart={(channelId) => setRound((r) => ({ n: r.n + 1, channelId }))}
        />
      )}
    </>
  );
}

const partyName = (p: PartyDraft) =>
  [p.givenNames, p.docType === 'RUC' ? '' : p.lastNames]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ');
const named = (i: ItemDraft) =>
  isVehicleKind(i.kind)
    ? [CARGO_ITEM_KIND_NAME[i.kind], i.plate.trim()].filter(Boolean).join(' ')
    : i.description.trim() || CARGO_ITEM_KIND_NAME[i.kind];
/** El peso escrito, si ya es un número. */
const weightOf = (i: ItemDraft) => {
  const kg = Number(plain(i.weight));
  return plain(i.weight) !== '' && Number.isFinite(kg) && kg > 0 ? kg : null;
};
const weighed = (items: readonly ItemDraft[]) =>
  totalKilos(
    items.map((i) => ({
      quantity: isVehicleKind(i.kind) ? 1 : Number(plain(i.quantity)) || 0,
      unitWeightKg: String(weightOf(i) ?? 0),
    })),
  );

function NewOrder({
  desk,
  channelId,
  onRestart,
}: {
  desk: CargoDesk;
  channelId?: string;
  onRestart: (channelId: string) => void;
}) {
  const { can, hasModule } = usePanel();
  const kinds = kindsFor(hasModule);
  const vehicleKinds = kinds.filter(isVehicleKind);
  const goodsKinds = kinds.filter((k) => !isVehicleKind(k));
  const firstVehicle = vehicleKinds.includes('CAR') ? 'CAR' : vehicleKinds[0];
  const [d, setD] = useState(() => {
    const kind = goodsKinds[0] ?? firstVehicle ?? 'GENERAL';
    return newOrder(
      desk,
      [newItem(kind, usualClass(kind, classesFor(desk, newRoute(desk, channelId))))],
      channelId,
    );
  });
  const [step, setStep] = useState<OrderStep>(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<CargoOrder | null>(null);
  const [status, setStatus] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const key = useIdempotencyKey();
  const lack = deskLack(desk);
  const classes = classesFor(desk, d);

  const set = (patch: Partial<OrderDraft>) => {
    started.current = true;
    setError(null);
    setD((prev) => ({ ...prev, ...patch }));
  };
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

  const go = (s: OrderStep) => {
    setError(null);
    setStep(s);
  };
  const register = async () => {
    for (const s of [0, 1, 2] as const) {
      const problem = orderProblem(s, d);
      if (problem) {
        setStep(s);
        return setError(problem);
      }
    }
    const built = buildOrder(d);
    if (!built.ok) return setError(built.message);
    setBusy(true);
    setError(null);
    try {
      const order = await cargoApi.create(key(built.data), built.data);
      setDone(order);
      setStatus(`Pedido registrado: ${order.label}`);
      setStep(3);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = orderProblem(step, d);
    if (problem) return setError(problem);
    if (step < 2) return go((step + 1) as OrderStep);
    void register();
  };

  const origin = desk.origins.find((b) => b.id === d.originId);
  const destination = desk.destinations.find((b) => b.id === d.destinationId);
  const quick = hasModule('VEHICLE_TRANSPORT') && ['cargo.contract', 'cargo.assign'].every((p) => can(p));
  return (
    <>
      <PageHeader
        title="Nuevo pedido"
        subtitle={desk.channels.find((c) => c.id === d.channelId)?.name ?? 'Carga y vehículos'}
        actions={
          <>
            {step === 0 && (
              <ChannelSelect
                desk={desk}
                value={d.channelId}
                onChange={(id) => {
                  started.current = true;
                  setD((prev) => withChannel(prev, desk, id));
                }}
              />
            )}
            {quick && (
              <Link href="/panel/nuevo-pedido/venta-rapida" className={`${SECONDARY} self-end`}>
                Venta rápida de vehículo
              </Link>
            )}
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
              <Steps
                label="Pasos del pedido"
                names={ORDER_STEPS}
                step={step}
                done={done !== null}
                onGo={(s) => go(s as OrderStep)}
              />
              {error && (
                <div ref={alert}>
                  <Alert>{error}</Alert>
                </div>
              )}
              <section aria-labelledby="order-step" className={CARD}>
                <h2 id="order-step" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
                  {
                    ['Trayecto y personas', 'Qué se transporta', 'Revisar el pedido', 'Pedido registrado'][
                      step
                    ]
                  }
                </h2>
                {done ? (
                  <Done order={done} onRestart={() => onRestart(d.channelId)} />
                ) : (
                  <form id="order-form" className="flex flex-col gap-4" onSubmit={submit}>
                    {step === 0 && (
                      <>
                        <RouteFields desk={desk} r={d} onChange={set} />
                        <PartyFields legend="Remitente" p={d.sender} onChange={(sender) => set({ sender })} />
                        <PartyFields
                          legend="Consignatario, quien recibe"
                          p={d.recipient}
                          onChange={(recipient) => set({ recipient })}
                        />
                        <p className="text-sm text-ink-muted">
                          El documento y el teléfono se guardan cifrados; después se ven ocultos.
                        </p>
                      </>
                    )}
                    {step === 1 && (
                      <Items
                        d={d}
                        desk={desk}
                        classes={classes}
                        kinds={kinds}
                        onChange={(items) => set({ items })}
                        adders={[
                          ...(firstVehicle
                            ? [
                                {
                                  label: 'Agregar vehículo',
                                  make: () => newItem(firstVehicle, usualClass(firstVehicle, classes)),
                                },
                              ]
                            : []),
                          ...(goodsKinds[0]
                            ? [{ label: 'Agregar carga', make: () => newItem(goodsKinds[0] ?? 'GENERAL') }]
                            : []),
                        ]}
                      />
                    )}
                    {step === 2 && (
                      <>
                        <Input
                          label="Descripción del pedido"
                          value={d.description}
                          onChange={(e) => set({ description: e.target.value })}
                          required
                          minLength={3}
                          maxLength={300}
                          autoComplete="off"
                        />
                        <div className="grid gap-4 sm:grid-cols-2">
                          <Input
                            label="Valor declarado (S/), opcional"
                            inputMode="decimal"
                            value={d.declaredValue}
                            onChange={(e) => set({ declaredValue: e.target.value })}
                            autoComplete="off"
                          />
                        </div>
                        <Textarea
                          label="Condiciones especiales (opcional)"
                          value={d.specialConditions}
                          onChange={(e) => set({ specialConditions: e.target.value })}
                          maxLength={500}
                        />
                        <dl className="flex flex-col gap-2 text-sm">
                          <SummaryRow label="Trayecto">
                            {origin?.name}, {origin?.locationName} → {destination?.name},{' '}
                            {destination?.locationName}
                          </SummaryRow>
                          <SummaryRow label="Remitente">{partyName(d.sender)}</SummaryRow>
                          <SummaryRow label="Consignatario">{partyName(d.recipient)}</SummaryRow>
                          <SummaryRow label="Renglones">{kindsText(d.items)}</SummaryRow>
                          <SummaryRow label="Peso total">{weighed(d.items)}</SummaryRow>
                        </dl>
                        <Warning>Lo registrado no cambia después. Si algo está mal, corrígelo ahora.</Warning>
                      </>
                    )}
                  </form>
                )}
              </section>
            </div>
            <aside aria-labelledby="order-summary" className={`${CARD} min-w-0 flex-[1_1_17rem]`}>
              <h2 id="order-summary" className={CARD_TITLE}>
                Resumen
              </h2>
              <dl className="flex flex-col gap-2 text-sm">
                <SummaryRow label="Trayecto">
                  {origin && destination
                    ? `${origin.locationName} → ${destination.locationName}`
                    : 'Por elegir'}
                </SummaryRow>
                {d.items
                  .filter((i) => weightOf(i) !== null)
                  .map((i) => {
                    const size = dimensionsOf(i);
                    return (
                      <SummaryRow key={i.key} label={named(i)}>
                        {[
                          !isVehicleKind(i.kind) && Number(i.quantity) > 1 && `${i.quantity} ×`,
                          kilos(String(weightOf(i))),
                          size && `· ${meters(size.lengthCm)}\u00a0m`,
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      </SummaryRow>
                    );
                  })}
                {d.items.some((i) => weightOf(i) !== null) && (
                  <SummaryRow label="Peso total">{weighed(d.items)}</SummaryRow>
                )}
              </dl>
              <p className="text-sm text-ink-muted">
                El precio sale al cotizar
                {goodsKinds.length > 0 && ', con el tarifario de carga'}
                {goodsKinds.length > 0 && vehicleKinds.length > 0 && ' y'}
                {vehicleKinds.length > 0 && ' la tarifa de vehículos de la ruta'}.
              </p>
              {!done && (
                <>
                  <button
                    type="submit"
                    form="order-form"
                    className={PRIMARY}
                    disabled={busy}
                    aria-busy={busy || undefined}
                  >
                    {busy
                      ? 'Registrando…'
                      : ['Seguir con la carga', 'Revisar el pedido', 'Registrar pedido'][step]}
                  </button>
                  {step > 0 && (
                    <button
                      type="button"
                      className={SECONDARY}
                      disabled={busy}
                      onClick={() => go((step - 1) as OrderStep)}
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

function Items({
  d,
  desk,
  kinds,
  classes,
  adders,
  onChange,
}: {
  d: OrderDraft;
  desk: CargoDesk;
  kinds: ReturnType<typeof kindsFor>;
  classes: readonly string[];
  adders: { label: string; make: () => ItemDraft }[];
  onChange: (items: ItemDraft[]) => void;
}) {
  const full = d.items.length >= CARGO_MAX_ITEMS;
  const vehicles = d.items.some((i) => isVehicleKind(i.kind));
  return (
    <>
      {vehicles && faresFor(desk, d).length === 0 && (
        <Warning>
          Hoy no hay tarifa de vehículos en este trayecto. Puedes registrar el pedido, pero no cotizarlo hasta
          que se publique.
        </Warning>
      )}
      {d.items.map((item, i) => (
        <fieldset key={item.key} className={FIELDSET}>
          <legend className={LEGEND}>
            Renglón {i + 1} · {CARGO_ITEM_KIND_NAME[item.kind]}
          </legend>
          <ItemFields
            item={item}
            kinds={kinds}
            classes={classes}
            categories={desk.categories}
            onChange={(patch) => onChange(d.items.map((x) => (x.key === item.key ? { ...x, ...patch } : x)))}
          >
            {d.items.length > 1 && (
              <button
                type="button"
                className={`${DANGER_BUTTON} self-start`}
                onClick={() => onChange(d.items.filter((x) => x.key !== item.key))}
              >
                Quitar renglón {i + 1}
              </button>
            )}
          </ItemFields>
        </fieldset>
      ))}
      <div className="flex flex-wrap gap-3">
        {adders.map((a) => (
          <button
            key={a.label}
            type="button"
            className={SECONDARY}
            disabled={full}
            onClick={() => onChange([...d.items, a.make()])}
          >
            {a.label}
          </button>
        ))}
      </div>
      <p className="text-sm text-ink-muted">
        {full
          ? `Hasta ${CARGO_MAX_ITEMS} renglones por pedido.`
          : 'Cada vehículo va en su propio renglón. El peso y las medidas son los que declara el remitente, por unidad.'}
      </p>
    </>
  );
}

function Done({ order: o, onRestart }: { order: CargoOrder; onRestart: () => void }) {
  const status = CARGO_STATUS[o.status];
  return (
    <>
      <p className="flex flex-wrap items-center justify-between gap-3">
        <strong className="font-display text-[1.75rem] font-extrabold tracking-[-0.02em]">{o.label}</strong>
        <Chip tone={status.tone}>{status.label}</Chip>
      </p>
      <p>
        {o.senderName} · {contents(o.items, o.vehicles)} · {totalKilos(o.lines)}
      </p>
      <div className="flex flex-wrap gap-3">
        <Link href={`/panel/pedidos?pedido=${o.id}`} className={PRIMARY}>
          Cotizar
        </Link>
        <button type="button" className={SECONDARY} onClick={onRestart}>
          Registrar otro
        </button>
      </div>
      <p className="text-sm text-ink-muted">El pedido todavía no ocupa espacio en ningún viaje.</p>
    </>
  );
}
