'use client';

import {
  CARGO_EVIDENCE_PER_TARGET,
  CargoDeliverRequestSchema,
  CargoOrdersQuerySchema,
  CollectRequestSchema,
  parseCargoCode,
  type CargoDesk,
  type CargoOrder,
  type CargoOrderSummary,
  type CargoOrdersQuery,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, ScrollRegion, Select, Success, Warning } from '@yebo/ui/form';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CARD,
  CARD_TITLE,
  Chip,
  Empty,
  Loading,
  PAGE_BODY,
  PageHeader,
  useLoad,
} from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import {
  Fieldset,
  NO_PERSON,
  PhotoButton,
  Who,
  busyLabel,
  useAction,
} from '@/components/parcels/deliver-kit';
import { DocFields, PaymentFields, type DocDraft } from '@/components/parcels/parcel-fields';
import { deliverLabel, orderLook, plateLabel, refusal, vehicleLines, waitText } from '@/lib/cargo-delivery';
import { CARGO_STATUS, contents, lineName, lower, money } from '@/lib/cargo-format';
import { cargoApi } from '@/lib/panel-api';
import { shrinkPhoto } from '@/lib/photo';
import { cents, paidCents, paymentInput, soles, type PaymentDraft } from '@/lib/sale-draft';
import { newPayment } from '@/lib/shipment-draft';
import { fullName, payText, when } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { useIdempotencyKey } from '@/lib/use-idempotency-key';
import { AuthorizePanel } from './order-actions';
import { OrderPhotos } from './order-photos';

const NO_DOC: DocDraft = { docType: 'DNI', docNumber: '' };

/** Entregar carga (Fase 10.5d, maqueta aprobada): buscar, cobrar si falta, quién recoge y la placa a la vista. */
export function DeliverCargoView() {
  const asked = useSearchParams().get('pedido');
  const { data: desk, error: deskError } = useLoad(cargoApi.desk);
  const [branchId, setBranchId] = useState('');
  const [selected, setSelected] = useState<string | null>(asked);
  const [ready, setReady] = useState<CargoOrderSummary[] | null>(null);
  const [found, setFound] = useState<CargoOrderSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [doc, setDoc] = useState(NO_DOC);
  const turn = useRef(0);
  const branch = desk?.destinations.find((b) => b.id === branchId) ?? null;

  useEffect(() => {
    if (!desk || branchId) return;
    // Primero, donde la persona atiende un mostrador.
    const mine = desk.destinations.find((b) => desk.channels.some((c) => c.branchId === b.id));
    setBranchId((mine ?? desk.destinations[0])?.id ?? '');
  }, [desk, branchId]);
  const loadReady = useCallback(async () => {
    if (!branchId) return;
    const mine = (turn.current += 1);
    try {
      const { orders } = await cargoApi.list({ destinationBranchId: branchId, status: 'UNLOADED' });
      if (turn.current === mine) setReady(orders);
    } catch (e) {
      if (turn.current === mine) setError(errorMessage(e));
    }
  }, [branchId]);
  useEffect(() => {
    setReady(null);
    void loadReady();
  }, [loadReady]);

  const search = async (q: CargoOrdersQuery) => {
    setError(null);
    try {
      const { orders } = await cargoApi.list(q);
      setFound(orders);
      if (q.code && orders.length === 1 && orders[0]) setSelected(orders[0].id);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const byCode = code.trim() === '' ? undefined : parseCargoCode(code);
    if (byCode === null)
      return setError('Ese código no es válido: revisa que esté completo (YC-XXXXX-XXXXX)');
    if (byCode === undefined && doc.docNumber.trim() === '')
      return setError('Escribe el código o el documento');
    const parsed = CargoOrdersQuerySchema.safeParse(byCode ? { code: byCode } : doc);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Revisa la búsqueda');
    void search(parsed.data);
  };
  const next = () => {
    setSelected(null);
    setFound(null);
    setCode('');
    setDoc(NO_DOC);
    void loadReady();
    document.querySelector<HTMLInputElement>('[data-deliver-code]')?.focus();
  };

  return (
    <>
      <PageHeader
        title="Entregar carga"
        subtitle={branch ? `Mostrador · ${branch.name}, ${branch.locationName}` : 'Mostrador'}
        actions={
          desk && desk.destinations.length > 1 ? (
            <Select label="Sucursal" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {desk.destinations.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} · {b.locationName}
                </option>
              ))}
            </Select>
          ) : undefined
        }
      />
      <div className={`${PAGE_BODY} max-w-[90rem]`}>
        {deskError && <Alert>{deskError}</Alert>}
        {!desk && !deskError && <Loading what="el mostrador" />}
        {desk && desk.destinations.length === 0 && (
          <Empty>Ninguna sucursal está marcada como punto de recojo. Se configura en «Ubicaciones».</Empty>
        )}
        {desk && desk.destinations.length > 0 && (
          <div className="flex flex-wrap items-start gap-5">
            <section aria-labelledby="deliver-search" className={`${CARD} min-w-0 flex-[1_1_28rem]`}>
              <h2 id="deliver-search" className={CARD_TITLE}>
                Buscar el pedido
              </h2>
              {/* Se busca por código o por documento: ninguno es obligatorio por sí solo. */}
              <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
                <Input
                  data-deliver-code
                  label="Código"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="YC-XXXXX-XXXXX"
                  maxLength={30}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                />
                <DocFields value={doc} onChange={setDoc} />
                <div className="flex flex-wrap gap-3">
                  <button type="submit" className={PRIMARY}>
                    Buscar
                  </button>
                  {found && (
                    <button type="button" className={SECONDARY} onClick={() => setFound(null)}>
                      Ver los descargados
                    </button>
                  )}
                </div>
              </form>
              {error && <Alert>{error}</Alert>}
              {found ? (
                found.length === 0 ? (
                  <Empty>No se encontró ningún pedido con esa búsqueda.</Empty>
                ) : (
                  <Pickups caption="Encontrados" rows={found} current={selected} onOpen={setSelected} />
                )
              ) : !ready ? (
                !error && <Loading what="los pedidos descargados" />
              ) : ready.length === 0 ? (
                <Empty>No hay pedidos descargados por entregar en {branch?.name}.</Empty>
              ) : (
                <Pickups
                  caption={`Descargados en ${branch?.name ?? 'la sucursal'}`}
                  rows={ready}
                  current={selected}
                  onOpen={setSelected}
                />
              )}
            </section>
            {selected && (
              <DeliverCard
                key={selected}
                id={selected}
                desk={desk}
                branchId={branchId}
                onChanged={(o) => {
                  // Lo encontrado no se vuelve a buscar: se pone al día con lo que se acaba de hacer.
                  setFound(
                    (rows) =>
                      rows?.map((r) =>
                        r.id === o.id ? { ...r, status: o.status, toCollect: o.toCollect } : r,
                      ) ?? null,
                  );
                  void loadReady();
                }}
                onNext={next}
              />
            )}
          </div>
        )}
      </div>
    </>
  );
}

function Pickups({
  caption,
  rows,
  current,
  onOpen,
}: {
  caption: string;
  rows: CargoOrderSummary[];
  current: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <ScrollRegion label={caption}>
      <table className="w-full min-w-[20rem] border-collapse text-left text-sm">
        <caption className="pb-2 text-left text-sm text-ink-muted">{caption}</caption>
        <thead>
          <tr className="bg-canvas">
            {['Pedido', 'Consignatario', 'Espera'].map((h) => (
              <th key={h} scope="col" className="px-2.5 py-2.5">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((o) => (
            <tr key={o.id} className={`border-t border-divider ${o.id === current ? 'bg-canvas' : ''}`}>
              <th scope="row" className="px-2.5 py-1 align-top font-normal">
                <button
                  type="button"
                  aria-current={o.id === current ? 'true' : undefined}
                  onClick={() => onOpen(o.id)}
                  className="min-h-11 text-[0.9375rem] font-bold whitespace-nowrap underline underline-offset-4"
                >
                  {o.label}
                </button>
                <span className="block pb-2">
                  {o.status !== 'UNLOADED' ? (
                    <Chip tone={CARGO_STATUS[o.status].tone}>{CARGO_STATUS[o.status].label}</Chip>
                  ) : o.toCollect ? (
                    <Chip tone="warn">Cobrar {money(o.toCollect)}</Chip>
                  ) : (
                    <Chip tone="ok">Pagado</Chip>
                  )}
                </span>
              </th>
              <td className="px-2.5 py-3 align-top [overflow-wrap:anywhere]">
                {o.recipientName}
                <span className="block text-ink-muted">{contents(o.items, o.vehicles)}</span>
              </td>
              <td className="px-2.5 py-3 align-top whitespace-nowrap">{waitText(o.unloadedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function DeliverCard({
  id,
  desk,
  branchId,
  onChanged,
  onNext,
}: {
  id: string;
  desk: CargoDesk;
  branchId: string;
  onChanged: (o: CargoOrder) => void;
  onNext: () => void;
}) {
  const [o, setO] = useState<CargoOrder | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [authorizing, setAuthorizing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let active = true;
    cargoApi
      .get(id)
      .then((x) => active && setO(x))
      .catch((e: unknown) => active && setLoadError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [id]);
  // Al abrirlo y en cada paso (cobrado, autorizado, entregado), la lectura sigue desde el título.
  const step = o && `${o.status}${o.toCollect ?? ''}${authorizing ? 'a' : ''}`;
  useEffect(() => {
    if (step && !authorizing) heading.current?.focus();
  }, [step, authorizing]);
  const update = (next: CargoOrder, message: string | null = null) => {
    setO(next);
    setNotice(message);
    onChanged(next);
  };

  if (!o) {
    return (
      <section aria-labelledby="deliver-card" className={`${CARD} min-w-0 flex-[999_1_32rem]`}>
        <h2 id="deliver-card" className={CARD_TITLE}>
          Pedido
        </h2>
        {loadError ? <Alert>{loadError}</Alert> : <Loading what="el pedido" />}
      </section>
    );
  }
  const status = CARGO_STATUS[o.status];
  return (
    <section aria-labelledby="deliver-card" className={`${CARD} min-w-0 flex-[999_1_32rem] gap-4`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="deliver-card" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
          {o.label}
        </h2>
        <Chip tone={status.tone}>{status.label}</Chip>
      </div>
      <p className="text-sm text-ink-muted">
        De {fullName(o.sender)}, {o.origin.locationName} · {orderLook(o)}
      </p>
      {notice && <Success>{notice}</Success>}
      {o.status === 'DELIVERED' && o.delivery ? (
        <Delivered o={o} onChanged={setO} onNext={onNext} />
      ) : o.status !== 'UNLOADED' || o.destination.id !== branchId ? (
        <NotHere o={o} />
      ) : o.toCollect !== null ? (
        <Collect
          o={o}
          total={o.toCollect}
          desk={desk}
          onPaid={(x) => update(x, `Cobrado: ${money(o.toCollect ?? '0')}.`)}
        />
      ) : authorizing ? (
        <AuthorizePanel
          o={o}
          onBack={() => setAuthorizing(false)}
          onDone={async (x, message) => {
            setAuthorizing(false);
            update(x, message);
          }}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p>
              <strong>Pago</strong>
              {o.sale &&
                ` · ${o.sale.payments.map((p) => `${payText({ ...p, amount: '' }).replace(/ S\/ $/, '')} ${money(p.amount)}`).join(', ')}`}
            </p>
            <Chip tone="ok">Pagado</Chip>
          </div>
          <Deliver o={o} onDelivered={(x) => update(x)} onAuthorize={() => setAuthorizing(true)} />
        </>
      )}
    </section>
  );
}

function NotHere({ o }: { o: CargoOrder }) {
  const closed = o.status === 'DELIVERED' || o.status === 'CANCELLED';
  return (
    <>
      <p className="text-[0.9375rem]">
        {closed
          ? `Está ${lower(CARGO_STATUS[o.status].label)}: ya no se entrega.`
          : o.status === 'UNLOADED'
            ? `Se recoge en ${o.destination.name}, ${o.destination.locationName}. Si atiendes ahí, elige esa sucursal arriba.`
            : `Todavía no se puede entregar: está ${lower(CARGO_STATUS[o.status].label)}. Se entrega cuando todo esté descargado en ${o.destination.name}.`}
      </p>
      <Link href={`/panel/pedidos?pedido=${o.id}`} className={`${SECONDARY} self-start`}>
        Ver la ficha
      </Link>
    </>
  );
}

/** Pago en destino: se cobra en un mostrador de la sucursal de destino antes de entregar (F10-Q7). */
function Collect({
  o,
  total: amount,
  desk,
  onPaid,
}: {
  o: CargoOrder;
  total: string;
  desk: CargoDesk;
  onPaid: (o: CargoOrder) => void;
}) {
  const channels = desk.channels.filter((c) => c.kind === 'COUNTER' && c.branchId === o.destination.id);
  const total = cents(amount) ?? 0;
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '');
  const [payments, setPayments] = useState<PaymentDraft[]>([newPayment(amount)]);
  const key = useIdempotencyKey();
  const { busy, error, run } = useAction();
  if (channels.length === 0) {
    return (
      <Warning>
        Pago en destino: falta cobrar {money(amount)}, y no atiendes un mostrador en {o.destination.name}. Que
        lo cobre quien sí atiende ahí.
      </Warning>
    );
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const paid = paidCents(payments);
          if (paid === null) return 'Escribe el monto de cada pago (p. ej., 50.00)';
          if (payments.some((p) => p.option !== 'CASH' && p.reference.trim() === ''))
            return 'Escribe el número de operación de cada pago que no es en efectivo';
          if (paid !== total) return `Los pagos suman ${soles(paid)} y el total es ${soles(total)}`;
          const parsed = CollectRequestSchema.safeParse({ channelId, payments: payments.map(paymentInput) });
          if (!parsed.success) return parsed.error.issues[0]?.message ?? 'Revisa el cobro';
          onPaid(await cargoApi.collect(key(parsed.data), o.id, parsed.data));
          return null;
        });
      }}
    >
      <Warning>Pago en destino: cobra {money(amount)} antes de entregar.</Warning>
      {channels.length > 1 && (
        <Select label="Mostrador" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
          {channels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      )}
      <PaymentFields payments={payments} total={total} onChange={setPayments} />
      {error && <Alert>{error}</Alert>}
      <button type="submit" className={`${PRIMARY} self-start`} disabled={busy} aria-busy={busy || undefined}>
        {busyLabel(busy, `Cobrar ${money(amount)}`)}
      </button>
    </form>
  );
}

function Deliver({
  o,
  onDelivered,
  onAuthorize,
}: {
  o: CargoOrder;
  onDelivered: (o: CargoOrder) => void;
  onAuthorize: () => void;
}) {
  const vehicles = vehicleLines(o);
  const [person, setPerson] = useState(NO_PERSON);
  const [plates, setPlates] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [bySender, setBySender] = useState(false);
  const { busy, error, run } = useAction();
  const deliver = () =>
    run(async () => {
      setBySender(false);
      if (vehicles.some((l) => !plates[l.id]?.trim()))
        return vehicles.length === 1
          ? 'Escribe la placa que ves en el vehículo'
          : 'Escribe la placa de cada vehículo';
      const parsed = CargoDeliverRequestSchema.safeParse({
        receiver: person,
        plates: vehicles.map((l) => plates[l.id]),
        notes,
      });
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        if (issue?.path[0] === 'notes' || issue?.path[0] === 'plates') return issue.message;
        return issue?.code === 'custom'
          ? issue.message
          : 'Escribe el documento, los nombres y los apellidos de quien recoge';
      }
      try {
        onDelivered(await cargoApi.deliver(o.id, parsed.data));
        return null;
      } catch (e) {
        const why = refusal(errorMessage(e));
        setBySender(why.sender);
        return why.text;
      }
    });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void deliver();
      }}
    >
      <Who
        value={person}
        onChange={setPerson}
        hint="Pide el documento y escribe lo que dice. Debe ser el consignatario o alguien que el remitente autorizó."
      />
      {vehicles.length > 0 && (
        <Fieldset legend={vehicles.length === 1 ? 'Placa' : 'Placas'}>
          <p className="text-sm">
            {vehicles.length === 1
              ? 'Escribe la placa que ves en el vehículo, no la del pedido.'
              : 'Escribe la placa que ves en cada vehículo, no la del pedido.'}
          </p>
          {vehicles.map((l) => (
            <div key={l.id} className="max-w-72">
              <Input
                label={plateLabel(l, vehicles.length > 1)}
                value={plates[l.id] ?? ''}
                onChange={(e) => setPlates((p) => ({ ...p, [l.id]: e.target.value.toUpperCase() }))}
                required
                maxLength={12}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
              />
            </div>
          ))}
        </Fieldset>
      )}
      <Input
        label="Notas (opcional)"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        maxLength={500}
        autoComplete="off"
      />
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
          {busyLabel(busy, deliverLabel(o))}
        </button>
        {bySender && (
          <button type="button" className={SECONDARY} disabled={busy} onClick={onAuthorize}>
            Autorizar con el remitente
          </button>
        )}
      </div>
    </form>
  );
}

function Delivered({
  o,
  onChanged,
  onNext,
}: {
  o: CargoOrder;
  onChanged: (o: CargoOrder) => void;
  onNext: () => void;
}) {
  const { can } = usePanel();
  const { busy, error, run } = useAction();
  const d = o.delivery;
  if (!d) return null;
  const photos = o.evidence.filter((e) => e.deliveryId !== null).length;
  const facts: [string, string][] = [
    ['Qué', o.lines.map(lineName).join(', ')],
    ['Con', vehicleLines(o).length > 0 ? 'Documento y placa' : 'Documento'],
    ...(d.relationship === 'AUTHORIZED'
      ? [['Recogió', 'Alguien autorizado por el remitente'] as [string, string]]
      : []),
    ['Entregó', [d.deliveredBy, d.branchName].filter(Boolean).join(' · ')],
    ...(d.notes ? [['Notas', d.notes] as [string, string]] : []),
  ];
  return (
    <>
      <Success>
        Entregado a {fullName(d)}, {when(d.at)}.
      </Success>
      <dl className="flex flex-col gap-2.5 text-sm">
        {facts.map(([k, v]) => (
          <div key={k} className="flex flex-wrap justify-between gap-x-4">
            <dt className="text-ink-muted">{k}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]">{v}</dd>
          </div>
        ))}
      </dl>
      <h3 className="font-bold">Fotos de la entrega (opcional)</h3>
      <OrderPhotos o={o} only="delivery" />
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-3">
        {can('cargo.deliver') && photos < CARGO_EVIDENCE_PER_TARGET && (
          <PhotoButton
            label={busy ? 'Subiendo…' : `Tomar foto (${photos} de ${CARGO_EVIDENCE_PER_TARGET})`}
            onFile={(f) => {
              if (!f) return;
              void run(async () => {
                const blob = await shrinkPhoto(f).catch(() => null);
                if (!blob) return 'No se pudo leer esa foto: tómala otra vez.';
                onChanged(await cargoApi.deliveryPhoto(o.id, blob));
                return null;
              });
            }}
          />
        )}
        <button type="button" className={PRIMARY} onClick={onNext}>
          Entregar otro pedido
        </button>
      </div>
    </>
  );
}
