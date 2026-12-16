'use client';

import {
  AcceptCargoQuoteRequestSchema,
  AuthorizePickupRequestSchema,
  CargoAmountSchema,
  ContractCargoOrderRequestSchema,
  IssueCargoQuoteRequestSchema,
  PICKUP_MAX_PEOPLE,
  PartyDocumentSchema,
  QUOTE_ACCEPTANCE_VIAS,
  ReasonRequestSchema,
  RefundCargoOrderRequestSchema,
  isVehicleKind,
  type CargoDesk,
  type CargoOrder,
  type CargoPricing,
  type CargoQuote,
  type PaymentMode,
  type QuoteAcceptanceVia,
} from '@yebo/contracts';
import { Alert, Input, SECONDARY, ScrollRegion, Select, Warning } from '@yebo/ui/form';
import { useEffect, useMemo, useState } from 'react';
import { Empty, fmtDate, today } from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import {
  DocFields,
  NameFields,
  PERSON_DOC_TYPES,
  PayerFields,
  PaymentFields,
  type DocDraft,
} from '@/components/parcels/parcel-fields';
import { Group, Panel, Reason, problem } from '@/components/parcels/shipment-actions';
import { faresFor } from '@/lib/cargo-draft';
import { VIA_NAME, isActive, lineName, money, pricingRows, signed } from '@/lib/cargo-format';
import { cargoApi } from '@/lib/panel-api';
import { plain } from '@/lib/rate-draft';
import { cents, paymentInput, type PaymentDraft } from '@/lib/sale-draft';
import { newPayment, payProblem } from '@/lib/shipment-draft';
import { fullName } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { useIdempotencyKey } from '@/lib/use-idempotency-key';

type Done = (o: CargoOrder, message: string) => Promise<void>;
type Props = { o: CargoOrder; onBack?: () => void; onDone: Done };

const addDays = (day: string, days: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

// ---------------------------------------------------------------------------------------------------------------
// Cotizar
// ---------------------------------------------------------------------------------------------------------------

/** Con qué se cobra, el cálculo del servidor a la vista y, con permiso, otro total con su motivo. */
export function QuotePanel({ o, desk, onBack, onDone }: Props & { desk: CargoDesk }) {
  const { can } = usePanel();
  const goods = o.lines.some((l) => !isVehicleKind(l.kind));
  const vehicles = o.lines.some((l) => isVehicleKind(l.kind));
  const routes = useMemo(() => {
    const own = faresFor(desk, { originId: o.origin.id, destinationId: o.destination.id });
    return [...new Map(own.map((f) => [f.routeId, f])).values()];
  }, [desk, o]);
  const previous = o.quotes[0];
  const [table, setTable] = useState(
    () =>
      desk.rateTables.find((t) => t.id === previous?.rate?.rateTableId)?.id ??
      (desk.rateTables.length === 1 ? (desk.rateTables[0]?.id ?? '') : ''),
  );
  const [route, setRoute] = useState(
    () =>
      routes.find((r) => r.routeId === previous?.routeId)?.routeId ??
      (routes.length === 1 ? (routes[0]?.routeId ?? '') : ''),
  );
  const [other, setOther] = useState<{ total: string; reason: string } | null>(null);
  const [nonce, setNonce] = useState(0);
  const { pricing, pricingError, loading } = usePricing(
    o.id,
    goods ? table : null,
    vehicles ? route : null,
    nonce,
  );
  const days = desk.settings.quoteValidDays;
  const lack =
    days === null
      ? 'La empresa aún no fija cuántos días vale una cotización: se hace en Ajustes de carga.'
      : goods && desk.rateTables.length === 0
        ? 'Ningún tarifario de carga tiene precios vigentes: publícalos antes de cotizar.'
        : vehicles && routes.length === 0
          ? 'Hoy no hay tarifa de vehículos en este trayecto: publícala antes de cotizar.'
          : null;
  const final = other ? CargoAmountSchema.safeParse(plain(other.total)) : null;
  const total = other ? (final?.success ? final.data : null) : (pricing?.computedTotal ?? null);
  return (
    <Panel
      title={other ? 'Cotizar con otro total' : 'Cotizar'}
      onBack={onBack}
      submitLabel={total ? `Emitir cotización por ${money(total)}` : 'Emitir cotización'}
      canSubmit={lack === null && pricing !== null}
      onSubmit={async () => {
        if (!pricing) return 'Espera el cálculo antes de emitir';
        if (other && !final?.success) return 'Escribe el total para el cliente (p. ej., 2500.00)';
        const parsed = IssueCargoQuoteRequestSchema.safeParse({
          rateTableId: goods ? table : null,
          routeId: vehicles ? route : null,
          expectedComputedTotal: pricing.computedTotal,
          finalTotal: final?.success ? final.data : null,
          overrideReason: other ? other.reason : null,
        });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        try {
          const next = await cargoApi.issue(o.id, parsed.data);
          await onDone(next, `Cotización ${next.quotes[0]?.version ?? ''} emitida.`);
          return null;
        } catch (e) {
          // El precio pudo cambiar: se vuelve a calcular para verlo.
          setNonce((n) => n + 1);
          return errorMessage(e);
        }
      }}
    >
      {lack ? (
        <Empty>{lack}</Empty>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            {goods && (
              <Select
                label="Tarifario de la carga"
                value={table}
                onChange={(e) => setTable(e.target.value)}
                required
              >
                {!table && <option value="">Elige</option>}
                {desk.rateTables.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            )}
            {vehicles && (
              <Select
                label="Ruta de la tarifa"
                value={route}
                onChange={(e) => setRoute(e.target.value)}
                required
              >
                {!route && <option value="">Elige</option>}
                {routes.map((r) => (
                  <option key={r.routeId} value={r.routeId}>
                    {r.routeName} ({r.routeCode})
                  </option>
                ))}
              </Select>
            )}
          </div>
          {pricingError && <Alert>{pricingError}</Alert>}
          {loading && (
            <p role="status" className="text-sm text-ink-muted">
              Calculando…
            </p>
          )}
          {pricing && (
            <Breakdown
              p={pricing}
              o={o}
              routeName={(id) => routes.find((r) => r.routeId === id)?.routeName}
            />
          )}
          {pricing && other && (
            <>
              <Input
                label="Total para el cliente (S/)"
                inputMode="decimal"
                value={other.total}
                onChange={(e) => setOther({ ...other, total: e.target.value })}
                required
                autoComplete="off"
              />
              <Reason value={other.reason} onChange={(reason) => setOther({ ...other, reason })} />
              <p className="text-sm text-ink-muted">
                Quedan registrados los dos totales, el motivo y tu nombre. El cliente solo ve el final.
              </p>
            </>
          )}
          {pricing && can('cargo.quote.override') && (
            <button
              type="button"
              className={`${SECONDARY} self-start`}
              onClick={() => setOther(other ? null : { total: pricing.computedTotal, reason: '' })}
            >
              {other ? 'Usar el calculado' : 'Cambiar el total'}
            </button>
          )}
          {days !== null && (
            <p className="text-sm text-ink-muted">
              Vale {days === 1 ? '1 día' : `${days} días`}: hasta el {fmtDate(addDays(today(), days))}. Se
              cambia en Ajustes de carga.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

/** El cálculo de la API para lo elegido ahora. */
function usePricing(id: string, table: string | null, route: string | null, nonce: number) {
  const body = table === '' || route === '' ? '' : `${table ?? ''}|${route ?? ''}|${nonce}`;
  const [state, setState] = useState<{ body: string; pricing: CargoPricing | null; error: string | null }>({
    body: '',
    pricing: null,
    error: null,
  });
  useEffect(() => {
    if (!body) return;
    let active = true;
    cargoApi
      .preview(id, { rateTableId: table, routeId: route })
      .then((pricing) => active && setState({ body, pricing, error: null }))
      .catch((e: unknown) => active && setState({ body, pricing: null, error: errorMessage(e) }));
    return () => {
      active = false;
    };
  }, [id, body]);
  const current = body !== '' && state.body === body ? state : null;
  return {
    pricing: current?.pricing ?? null,
    pricingError: current?.error ?? null,
    loading: body !== '' && current === null,
  };
}

function Breakdown({
  p,
  o,
  routeName,
}: {
  p: CargoPricing;
  o: CargoOrder;
  routeName: (id: string) => string | undefined;
}) {
  return (
    <ScrollRegion label="Cómo se calcula">
      <table className="w-full min-w-[24rem] border-collapse text-left text-sm">
        <caption className="pb-2 text-left font-semibold">Cómo se calcula</caption>
        <thead>
          <tr className="bg-canvas">
            <th scope="col" className="px-2.5 py-2">
              Renglón
            </th>
            <th scope="col" className="px-2.5 py-2">
              Base
            </th>
            <th scope="col" className="px-2.5 py-2 text-right">
              Importe
            </th>
          </tr>
        </thead>
        <tbody>
          {pricingRows(p, o.lines, routeName).map((r) => (
            <tr key={r.label} className="border-t border-divider align-top">
              <th scope="row" className="px-2.5 py-2 font-semibold break-words">
                {r.label}
              </th>
              <td className="px-2.5 py-2 break-words">{r.base}</td>
              <td className="px-2.5 py-2 text-right whitespace-nowrap">{signed(r.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-control-strong">
            <th scope="row" colSpan={2} className="px-2.5 py-2.5 text-base">
              Total calculado
            </th>
            <td className="px-2.5 py-2.5 text-right text-base font-bold whitespace-nowrap">
              {money(p.computedTotal)}
            </td>
          </tr>
        </tfoot>
      </table>
    </ScrollRegion>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Aceptar o no
// ---------------------------------------------------------------------------------------------------------------

/** Quien acepta suele ser el remitente: se propone su nombre (su documento se pide, no se muestra). */
export function AcceptPanel({ o, q, onBack, onDone }: Props & { q: CargoQuote }) {
  const company = o.sender.docType === 'RUC';
  const [via, setVia] = useState<QuoteAcceptanceVia>('IN_PERSON');
  const [doc, setDoc] = useState<DocDraft>({ docType: company ? 'DNI' : o.sender.docType, docNumber: '' });
  const [name, setName] = useState({
    givenNames: company ? '' : o.sender.givenNames,
    lastNames: company ? '' : (o.sender.lastNames ?? ''),
  });
  return (
    <Panel
      title="Anotar la aceptación"
      onBack={onBack}
      submitLabel={`Aceptó ${money(q.total)}`}
      onSubmit={async () => {
        const parsed = AcceptCargoQuoteRequestSchema.safeParse({
          via,
          acceptedBy: {
            ...doc,
            givenNames: name.givenNames,
            lastNames: doc.docType === 'RUC' ? null : name.lastNames,
          },
          expectedTotal: q.total,
        });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(
          await cargoApi.accept(o.id, q.version, parsed.data),
          'Aceptación anotada. Ya se puede contratar.',
        );
        return null;
      }}
    >
      <Select label="Cómo aceptó" value={via} onChange={(e) => setVia(e.target.value as QuoteAcceptanceVia)}>
        {QUOTE_ACCEPTANCE_VIAS.map((v) => (
          <option key={v} value={v}>
            {VIA_NAME[v]}
          </option>
        ))}
      </Select>
      <DocFields value={doc} onChange={setDoc} />
      {doc.docType === 'RUC' ? (
        <Input
          label="Razón social"
          value={name.givenNames}
          onChange={(e) => setName({ ...name, givenNames: e.target.value })}
          required
          maxLength={80}
          autoComplete="off"
        />
      ) : (
        <NameFields {...name} onChange={(v) => setName((prev) => ({ ...prev, ...v }))} />
      )}
      <p className="text-sm text-ink-muted">Después de aceptarla, el pedido ya no se cotiza.</p>
    </Panel>
  );
}

export function RejectQuotePanel({ o, onBack, onDone }: Props) {
  const [reason, setReason] = useState('');
  const version = o.quotes[0]?.version ?? 1;
  return (
    <Panel
      title={`No aceptó la cotización ${version}`}
      onBack={onBack}
      submitLabel="Anotar que no la aceptó"
      onSubmit={async () => {
        const parsed = ReasonRequestSchema.safeParse({ reason });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(
          await cargoApi.reject(o.id, version, parsed.data.reason),
          'Anotado. El pedido vuelve a estar por cotizar.',
        );
        return null;
      }}
    >
      <p className="text-sm">El pedido sigue abierto: puedes cotizarlo otra vez o anularlo.</p>
      <Reason value={reason} onChange={setReason} />
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Contratar
// ---------------------------------------------------------------------------------------------------------------

export function ContractPanel({
  o,
  total,
  desk,
  onBack,
  onDone,
}: Props & { total: string; desk: CargoDesk }) {
  // El mostrador contrata lo que sale de su sucursal; una agencia, cualquiera.
  const channels = desk.channels.filter((c) => c.kind !== 'COUNTER' || c.branchId === o.origin.id);
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '');
  const [mode, setMode] = useState<PaymentMode>('ORIGIN');
  const [payments, setPayments] = useState<PaymentDraft[]>(() => [newPayment(total)]);
  const key = useIdempotencyKey();
  const here = mode === 'ORIGIN';
  return (
    <Panel
      title="Contratar"
      onBack={onBack}
      submitLabel={here ? `Contratar y cobrar ${money(total)}` : 'Contratar con el pago en destino'}
      canSubmit={channels.length > 0}
      onSubmit={async () => {
        const wrong = payProblem({ paymentMode: mode, payments }, cents(total) ?? 0);
        if (wrong) return wrong;
        const parsed = ContractCargoOrderRequestSchema.safeParse({
          channelId,
          expectedTotal: total,
          paymentMode: mode,
          payments: here ? payments.map(paymentInput) : [],
        });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        const next = await cargoApi.contract(o.id, key(parsed.data), parsed.data);
        await onDone(
          next,
          here
            ? `Contratado y pagado: ${money(total)}. Falta darle un viaje.`
            : `Contratado: ${money(total)} por cobrar al entregar. Falta darle un viaje.`,
        );
        return null;
      }}
    >
      {channels.length === 0 ? (
        <Empty>Se contrata en un mostrador de {o.origin.name}, donde sale, o en una agencia.</Empty>
      ) : (
        <>
          {channels.length > 1 && (
            <Select label="Canal" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
          {desk.settings.allowPayAtDestination && (
            <PayerFields mode={mode} recipient="consignatario" onChange={setMode} />
          )}
          {here && <PaymentFields payments={payments} total={cents(total) ?? 0} onChange={setPayments} />}
          <p className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="font-bold">Total</span>
            <span className="font-display text-[1.625rem] font-extrabold tracking-[-0.02em]">
              {money(total)}
            </span>
          </p>
          <p className="text-sm text-ink-muted">El precio aceptado se mantiene aunque la cotización venza.</p>
        </>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Quién recoge
// ---------------------------------------------------------------------------------------------------------------

const senderDoc = (o: CargoOrder): DocDraft => ({ docType: o.sender.docType, docNumber: '' });
const NOBODY = { docType: 'DNI' as DocDraft['docType'], docNumber: '', givenNames: '', lastNames: '' };

export function AuthorizePanel({ o, onBack, onDone }: Props) {
  const [sender, setSender] = useState(() => senderDoc(o));
  const [person, setPerson] = useState(NOBODY);
  const full = o.pickupAuthorizations.filter((p) => p.revokedAt === null).length >= PICKUP_MAX_PEOPLE;
  return (
    <Panel
      title="Autorizar a otra persona a recoger"
      onBack={onBack}
      submitLabel="Autorizar"
      canSubmit={!full}
      onSubmit={async () => {
        const parsed = AuthorizePickupRequestSchema.safeParse({ sender, person });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(
          await cargoApi.authorizePickup(o.id, parsed.data),
          `${fullName(parsed.data.person)} ya puede recoger.`,
        );
        return null;
      }}
    >
      <p className="text-sm text-ink-muted">
        Lo decide el remitente, con su documento. Hasta {PICKUP_MAX_PEOPLE} personas; se pueden quitar.
      </p>
      {full ? (
        <Warning>Ya hay {PICKUP_MAX_PEOPLE} personas autorizadas: quita una antes.</Warning>
      ) : (
        <>
          <Group legend="Remitente">
            <DocFields value={sender} onChange={setSender} />
          </Group>
          <Group legend="Quién podrá recoger">
            <DocFields
              value={person}
              types={PERSON_DOC_TYPES}
              onChange={(doc) => setPerson((p) => ({ ...p, ...doc }))}
            />
            <NameFields
              givenNames={person.givenNames}
              lastNames={person.lastNames}
              onChange={(v) => setPerson((p) => ({ ...p, ...v }))}
            />
          </Group>
        </>
      )}
    </Panel>
  );
}

export function RevokePanel({ o, authorizationId, onBack, onDone }: Props & { authorizationId: string }) {
  const [sender, setSender] = useState(() => senderDoc(o));
  const person = o.pickupAuthorizations.find((p) => p.id === authorizationId);
  const name = person ? fullName(person) : '';
  return (
    <Panel
      title={`¿Quitar a ${name}?`}
      onBack={onBack}
      submitLabel="Quitar"
      danger
      onSubmit={async () => {
        const parsed = PartyDocumentSchema.safeParse(sender);
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(
          await cargoApi.revokePickup(o.id, authorizationId, parsed.data),
          `${name} ya no puede recoger.`,
        );
        return null;
      }}
    >
      <p className="text-sm text-ink-muted">Solo el remitente, con su documento.</p>
      <Group legend="Remitente">
        <DocFields value={sender} onChange={setSender} />
      </Group>
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Anular
// ---------------------------------------------------------------------------------------------------------------

/** Antes de contratar: no hay nada que devolver. */
export function CancelPanel({ o, onBack, onDone }: Props) {
  const [reason, setReason] = useState('');
  return (
    <Panel
      title="Anular el pedido"
      onBack={onBack}
      submitLabel="Anular el pedido"
      danger
      onSubmit={async () => {
        const parsed = ReasonRequestSchema.safeParse({ reason });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(await cargoApi.cancel(o.id, parsed.data.reason), 'Pedido anulado.');
        return null;
      }}
    >
      <p className="text-sm">
        No se cobró nada.{o.quotes.length > 0 && ' Su cotización queda sin efecto.'} Un pedido anulado no se
        recupera.
      </p>
      <Reason value={reason} onChange={setReason} />
    </Panel>
  );
}

/** Contratado y sin cargar: libera sus lugares del viaje y registra cuánto se devuelve. */
export function RefundPanel({ o, onBack, onDone }: Props) {
  const paid = o.sale?.paidTotal ?? '0.00';
  const nothing = (cents(paid) ?? 0) === 0;
  const [refund, setRefund] = useState('');
  const [reason, setReason] = useState('');
  const trips = [...new Set(o.assignments.filter(isActive).map((a) => a.trip.code))];
  const typed = cents(plain(refund));
  return (
    <Panel
      title={nothing ? 'Anular el pedido' : 'Anular el pedido y devolver'}
      onBack={onBack}
      submitLabel={
        nothing
          ? 'Anular el pedido'
          : typed === null
            ? 'Anular y devolver'
            : typed === 0
              ? 'Anular sin devolver'
              : `Anular y devolver ${money(plain(refund))}`
      }
      danger
      onSubmit={async () => {
        if (!nothing && (typed === null || typed > (cents(paid) ?? 0)))
          return `Escribe cuánto se devuelve, de 0 a ${money(paid)}`;
        const parsed = RefundCargoOrderRequestSchema.safeParse({
          reason,
          refundAmount: nothing ? '0' : plain(refund),
        });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(
          await cargoApi.refund(o.id, parsed.data),
          nothing
            ? 'Pedido anulado.'
            : `Pedido anulado. Devolución registrada: ${money(parsed.data.refundAmount)}.`,
        );
        return null;
      }}
    >
      <p className="text-sm">
        {nothing ? 'Todavía no se cobró nada.' : `Se cobraron ${money(paid)}.`}
        {trips.length > 0 && ` Se liberan sus lugares en ${trips.join(' y ')}.`}
      </p>
      {!nothing && (
        <Input
          label={`Cuánto se devuelve (S/), de 0 a ${money(paid).slice(3)}`}
          inputMode="decimal"
          value={refund}
          onChange={(e) => setRefund(e.target.value)}
          required
          autoComplete="off"
        />
      )}
      <Reason value={reason} onChange={setReason} />
      {!nothing && (
        <p className="text-sm text-ink-muted">
          YEBO no calcula penalidades: decide según los términos de la empresa. El monto queda registrado; el
          dinero se entrega por fuera hasta que exista la caja.
        </p>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Liberar el lugar de un renglón (10.5b)
// ---------------------------------------------------------------------------------------------------------------

export function ReleasePanel({ o, assignmentId, onBack, onDone }: Props & { assignmentId: string }) {
  const [reason, setReason] = useState('');
  const a = o.assignments.find((x) => x.id === assignmentId);
  const line = o.lines.find((l) => l.seq === a?.itemSeq);
  if (!a || !line) return null;
  const name = lineName(line);
  const place = a.slotCodes.length > 0 ? a.slotCodes.join(', ') : a.fit.zone.name;
  return (
    <Panel
      title={`Liberar ${name}`}
      onBack={onBack}
      submitLabel={`Liberar ${place}`}
      danger
      onSubmit={async () => {
        const parsed = ReasonRequestSchema.safeParse({ reason });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(
          await cargoApi.release(o.id, a.id, parsed.data.reason),
          `${name} quedó sin viaje. Su lugar en ${a.trip.code} está libre.`,
        );
        return null;
      }}
    >
      <p className="text-sm">
        Deja {a.slotCodes.length > 0 ? `${a.fit.zone.name}, ${place},` : `su lugar en ${place}`} para otro
        pedido. El pedido vuelve a «Contratado» y hay que darle otro viaje.
      </p>
      <Reason value={reason} onChange={setReason} />
    </Panel>
  );
}
