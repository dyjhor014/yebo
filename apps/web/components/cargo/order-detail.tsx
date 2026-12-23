'use client';

import type { CargoDesk, CargoOrder, CargoTracking, ShipmentParty } from '@yebo/contracts';
import { Alert, DANGER_LINK, PRIMARY, SECONDARY, Success } from '@yebo/ui/form';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CARD, CARD_TITLE, Chip, DANGER_BUTTON, Empty, Loading } from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import {
  ASSIGNMENT_STATUS,
  CARGO_STATUS,
  VIA_NAME,
  beforeContract,
  canRefund,
  cargoEventName,
  isActive,
  lineDetail,
  lineName,
  lower,
  money,
  placements,
  quotePhase,
  quotePrintHref,
} from '@/lib/cargo-format';
import { cargoApi } from '@/lib/panel-api';
import { docName, fullName, payText, when } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { fmtDate } from '@/components/panel/kit';
import {
  AcceptPanel,
  AuthorizePanel,
  CancelPanel,
  ContractPanel,
  QuotePanel,
  RefundPanel,
  RejectQuotePanel,
  ReleasePanel,
  RevokePanel,
} from './order-actions';
import { OrderPhotos } from './order-photos';

type Action =
  | { kind: 'quote' | 'reject' | 'authorize' | 'cancel' | 'refund' }
  | { kind: 'revoke'; authorizationId: string }
  | { kind: 'release'; assignmentId: string }
  | null;
type Data = { order: CargoOrder; tracking: CargoTracking; desk: CargoDesk };

/** La ficha de un pedido de carga (10.5a): el paso que sigue, qué lleva, personas, pago, cotizaciones y seguimiento. */
export function OrderDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [action, setAction] = useState<Action>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let active = true;
    Promise.all([cargoApi.get(id), cargoApi.tracking(id), cargoApi.desk()])
      .then(([order, tracking, desk]) => active && setData({ order, tracking, desk }))
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [id]);
  const ready = data !== null;
  useEffect(() => {
    if (ready) heading.current?.focus();
  }, [ready, notice]);

  const finish = async (order: CargoOrder, message: string) => {
    setAction(null);
    setNotice(message);
    setData((prev) => prev && { ...prev, order });
    onChanged();
    try {
      const tracking = await cargoApi.tracking(id);
      setData((prev) => prev && { ...prev, tracking });
    } catch {
      // Lo hecho ya se ve; el seguimiento se actualiza al volver a abrir la ficha.
    }
  };
  const start = (a: Action) => {
    setNotice(null);
    setAction(a);
  };
  const back = () => {
    setAction(null);
    heading.current?.focus();
  };
  const panel = { onBack: back, onDone: finish };

  return (
    <section aria-labelledby="order-detail" className={`${CARD} min-w-0 flex-[1_1_26rem]`}>
      {error && <Alert>{error}</Alert>}
      {!data && (
        <>
          <h2 id="order-detail" className={error ? 'sr-only' : CARD_TITLE}>
            Pedido
          </h2>
          {!error && <Loading what="el pedido" />}
        </>
      )}
      {data && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="order-detail" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
              Pedido {data.order.label}
            </h2>
            <Chip tone={CARGO_STATUS[data.order.status].tone}>{CARGO_STATUS[data.order.status].label}</Chip>
          </div>
          <p className="text-sm text-ink-muted">
            {data.order.origin.name}, {data.order.origin.locationName} → {data.order.destination.name},{' '}
            {data.order.destination.locationName}
          </p>
          {notice && <Success>{notice}</Success>}
          {action === null ? (
            <Sheet {...data} onStart={start} onDone={finish} />
          ) : action.kind === 'quote' ? (
            <QuotePanel o={data.order} desk={data.desk} {...panel} />
          ) : action.kind === 'reject' ? (
            <RejectQuotePanel o={data.order} {...panel} />
          ) : action.kind === 'authorize' ? (
            <AuthorizePanel o={data.order} {...panel} />
          ) : action.kind === 'revoke' ? (
            <RevokePanel o={data.order} authorizationId={action.authorizationId} {...panel} />
          ) : action.kind === 'release' ? (
            <ReleasePanel o={data.order} assignmentId={action.assignmentId} {...panel} />
          ) : action.kind === 'cancel' ? (
            <CancelPanel o={data.order} {...panel} />
          ) : (
            <RefundPanel o={data.order} {...panel} />
          )}
        </>
      )}
    </section>
  );
}

const H3 = 'font-bold';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-0.5">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 break-words sm:text-right">{children}</dd>
    </div>
  );
}

function Party({ p }: { p: ShipmentParty }) {
  return (
    <>
      {fullName(p)}
      <span className="block text-ink-muted">
        {docName(p.docType)} {p.docNumberMasked} · {p.phoneMasked}
      </span>
    </>
  );
}

function Sheet({
  order: o,
  tracking,
  desk,
  onStart,
  onDone,
}: Data & {
  onStart: (a: Action) => void;
  onDone: (o: CargoOrder, message: string) => Promise<void>;
}) {
  const { can } = usePanel();
  const open = o.status !== 'DELIVERED' && o.status !== 'CANCELLED';
  const contracted = !beforeContract(o.status);
  const authorized = o.pickupAuthorizations.filter((p) => p.revokedAt === null);
  const mayAuthorize = open && can('cargo.deliver');
  const mayCancel = beforeContract(o.status) && can('cargo.quote');
  const mayRefund = canRefund(o) && can('cargo.refund');
  return (
    <>
      {o.cancellation && (
        <p className="text-sm">
          Anulado el {when(o.cancellation.at)}.
          {o.cancellation.refundAmount !== null &&
            o.cancellation.paidAmount !== null &&
            (Number(o.cancellation.paidAmount) > 0
              ? ` Devolución registrada: ${money(o.cancellation.refundAmount)} de ${money(o.cancellation.paidAmount)}.`
              : ' No se había cobrado nada.')}{' '}
          Motivo: {o.cancellation.reason}
        </p>
      )}
      <NextStep o={o} desk={desk} onStart={onStart} onDone={onDone} />
      {contracted && open && <Placements o={o} onStart={onStart} />}
      {o.status === 'UNLOADED' && can('cargo.deliver') && (
        <Link href={`/panel/entregar-carga?pedido=${o.id}`} className={`${PRIMARY} self-start`}>
          Entregar
        </Link>
      )}
      <h3 className={H3}>Renglones</h3>
      <ul aria-label="Renglones" className="flex flex-col">
        {o.lines.map((l) => (
          <li key={l.id} className="flex flex-col border-t border-divider py-2.5 text-sm">
            <strong className="text-[0.9375rem]">
              {l.seq} · {lineName(l)}
            </strong>
            <span className="break-words text-ink-muted">{lineDetail(l)}</span>
          </li>
        ))}
      </ul>
      <h3 className={H3}>Personas y pago</h3>
      <dl className="flex flex-col gap-2.5 text-sm">
        <Row label="Remitente">
          <Party p={o.sender} />
        </Row>
        <Row label="Consignatario">
          <Party p={o.recipient} />
        </Row>
        <Row label="También puede recoger">
          {authorized.length === 0
            ? 'Nadie más'
            : authorized.map((p) => (
                <span key={p.id} className="flex flex-wrap items-center gap-x-2 sm:justify-end">
                  {fullName(p)}, {docName(p.docType)} {p.docNumberMasked}
                  {mayAuthorize && (
                    <button
                      type="button"
                      className={DANGER_LINK}
                      onClick={() => onStart({ kind: 'revoke', authorizationId: p.id })}
                    >
                      Quitar<span className="sr-only"> a {fullName(p)}</span>
                    </button>
                  )}
                </span>
              ))}
        </Row>
        <Row label="Descripción">{o.description}</Row>
        {o.specialConditions && <Row label="Condiciones especiales">{o.specialConditions}</Row>}
        <Row label="Valor declarado">{o.declaredValue ? money(o.declaredValue) : 'Sin declarar'}</Row>
        {o.contract && !o.cancellation && (
          <Row label="Pago">
            {o.sale ? (
              <>
                Pagado el {when(o.sale.createdAt)}
                {o.sale.payments.map((p, i) => (
                  <span key={i} className="block text-ink-muted">
                    {payText({ ...p, amount: '' }).replace(/ S\/ $/, '')} {money(p.amount)}
                  </span>
                ))}
              </>
            ) : (
              `Por cobrar al entregar: ${money(accepted(o)?.total ?? '0')}`
            )}
          </Row>
        )}
      </dl>
      {o.delivery && (
        <p className="text-sm">
          Entregado a {fullName(o.delivery)}, {docName(o.delivery.docType)} {o.delivery.docNumberMasked},{' '}
          {when(o.delivery.at)}.{o.delivery.deliveredBy && ` Lo entregó ${o.delivery.deliveredBy}.`}
          {o.delivery.notes && ` ${o.delivery.notes}`}
        </p>
      )}
      {o.evidence.length > 0 && (
        <>
          <h3 className={H3}>Fotos</h3>
          <OrderPhotos o={o} />
        </>
      )}
      {(mayAuthorize || mayCancel || mayRefund) && (
        <div className="flex flex-wrap gap-2.5">
          {mayAuthorize && (
            <button type="button" className={SECONDARY} onClick={() => onStart({ kind: 'authorize' })}>
              Autorizar a otra persona
            </button>
          )}
          {mayCancel && (
            <button type="button" className={DANGER_BUTTON} onClick={() => onStart({ kind: 'cancel' })}>
              Anular el pedido
            </button>
          )}
          {mayRefund && (
            <button type="button" className={DANGER_BUTTON} onClick={() => onStart({ kind: 'refund' })}>
              Anular con devolución
            </button>
          )}
        </div>
      )}
      {o.quotes.length > 0 && <Quotes o={o} />}
      <Tracking t={tracking} />
    </>
  );
}

export const accepted = (o: CargoOrder) => o.quotes.find((q) => q.phase === 'ACCEPTED');

/** Lo que falta para que el pedido avance, si la persona puede hacerlo. */
function NextStep({
  o,
  desk,
  onStart,
  onDone,
}: {
  o: CargoOrder;
  desk: CargoDesk;
  onStart: (a: Action) => void;
  onDone: (o: CargoOrder, message: string) => Promise<void>;
}) {
  const { can } = usePanel();
  if (o.status === 'REQUESTED')
    return can('cargo.quote') ? (
      <QuotePanel o={o} desk={desk} onDone={onDone} />
    ) : (
      <Empty>Falta cotizarlo: lo hace quien tiene el permiso de cotizar.</Empty>
    );
  if (o.status === 'QUOTED') {
    const [q] = o.quotes;
    if (!q) return null;
    return (
      <>
        <h3 className={H3}>
          Cotización {q.version} · {money(q.total)}
        </h3>
        <p className="text-sm text-ink-muted">
          {quotePhase(q, undefined, fmtDate)}.
          {q.overrideReason &&
            ` Calculado: ${money(q.computedTotal)}. Motivo del cambio: ${q.overrideReason}`}
        </p>
        <div className="flex flex-wrap gap-2.5">
          <PrintQuote o={o} version={q.version} />
          {can('cargo.quote') && (
            <>
              <button type="button" className={SECONDARY} onClick={() => onStart({ kind: 'quote' })}>
                Emitir otra versión
              </button>
              <button type="button" className={SECONDARY} onClick={() => onStart({ kind: 'reject' })}>
                No la aceptó
              </button>
            </>
          )}
        </div>
        {can('cargo.quote') && q.phase === 'SENT' && <AcceptPanel key={q.id} o={o} q={q} onDone={onDone} />}
      </>
    );
  }
  if (o.status === 'APPROVED') {
    const q = accepted(o);
    if (!q?.accepted) return null;
    return (
      <>
        <p className="text-sm">
          Aceptada {lower(VIA_NAME[q.accepted.via])} el {when(q.accepted.at)}, por {fullName(q.accepted)}.
        </p>
        {can('cargo.contract') ? (
          <ContractPanel o={o} total={q.total} desk={desk} onDone={onDone} />
        ) : (
          <Empty>Falta contratarlo: lo hace quien tiene el permiso de contratar.</Empty>
        )}
      </>
    );
  }
  return null;
}

function PrintQuote({ o, version }: { o: CargoOrder; version: number }) {
  return (
    <a
      href={quotePrintHref(o.id, version)}
      target="_blank"
      rel="noopener"
      className={`${SECONDARY} shrink-0`}
    >
      Imprimir<span className="sr-only"> la versión {version} (en otra pestaña)</span>
    </a>
  );
}

/** El viaje de cada renglón, con su paso: asignarlo o liberarlo (10.5b). */
function Placements({ o, onStart }: { o: CargoOrder; onStart: (a: Action) => void }) {
  const { can } = usePanel();
  const rows = placements(o);
  return (
    <>
      <h3 className={H3}>Viaje</h3>
      {rows.every((r) => r.assignment === null) && (
        <p className="text-sm">Contratado. Todavía no tiene viaje.</p>
      )}
      <ul aria-label="Viaje de cada renglón" className="flex flex-col">
        {rows.map(({ line, assignment: a }) => {
          const status = a ? ASSIGNMENT_STATUS[a.status] : null;
          return (
            <li
              key={line.id}
              className="flex items-center justify-between gap-4 border-t border-divider py-2.5 text-sm"
            >
              <span className="flex min-w-0 flex-col">
                <strong className="text-[0.9375rem]">
                  {line.seq} · {lineName(line)}
                </strong>
                <span className="break-words text-ink-muted">
                  {a
                    ? `${when(a.trip.plannedDepartureAt)} · ${a.trip.code} · ${[a.fit.zone.name, ...a.slotCodes].join(', ')}`
                    : 'Sin viaje'}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                {a?.unloadedAt ? (
                  <Chip tone="ok">Descargado</Chip>
                ) : a?.loadedAt ? (
                  <Chip tone="ok">Cargado</Chip>
                ) : (
                  <Chip tone={status?.tone ?? 'warn'}>{status?.label ?? 'Falta'}</Chip>
                )}
                {a && !a.loadedAt && can('cargo.assign') && (
                  <button
                    type="button"
                    className={DANGER_LINK}
                    onClick={() => onStart({ kind: 'release', assignmentId: a.id })}
                  >
                    Liberar<span className="sr-only"> {lineName(line)}</span>
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {can('cargo.assign') &&
        (o.status === 'CONTRACTED' || o.status === 'SCHEDULED') &&
        rows.some((r) => r.assignment === null) && (
          <Link href={`/panel/pedidos/asignar?pedido=${o.id}`} className={`${PRIMARY} self-start`}>
            Asignar a un viaje
          </Link>
        )}
      {o.assignments.some((a) => !isActive(a)) && (
        <p className="text-sm text-ink-muted">
          Antes:{' '}
          {o.assignments
            .filter((a) => !isActive(a))
            .map(
              (a) =>
                `renglón ${a.itemSeq} en ${a.trip.code}, ${lower(ASSIGNMENT_STATUS[a.status].label)}${reasonOf(a)}`,
            )
            .join('; ')}
          .
        </p>
      )}
    </>
  );
}
const reasonOf = (a: CargoOrder['assignments'][number]) => {
  const reason = a.status === 'REJECTED' ? a.decision?.reason : a.release?.reason;
  return reason ? ` (${reason})` : '';
};

function Quotes({ o }: { o: CargoOrder }) {
  return (
    <>
      <h3 className={H3}>Cotizaciones</h3>
      <ul aria-label="Cotizaciones" className="flex flex-col">
        {o.quotes.map((q) => (
          <li
            key={q.id}
            className="flex items-center justify-between gap-4 border-t border-divider py-2.5 text-sm"
          >
            <span className="flex min-w-0 flex-col">
              <strong className="text-[0.9375rem]">
                Versión {q.version} · {money(q.total)}
              </strong>
              <span className="break-words text-ink-muted">
                {q.accepted
                  ? `Aceptada por ${fullName(q.accepted)}, ${lower(VIA_NAME[q.accepted.via])}, ${when(q.accepted.at)}`
                  : quotePhase(q, o.quotes[0], fmtDate)}
              </span>
              {q.overrideReason && (
                <span className="break-words text-ink-muted">
                  Calculado: {money(q.computedTotal)}. Motivo: {q.overrideReason}
                </span>
              )}
            </span>
            <PrintQuote o={o} version={q.version} />
          </li>
        ))}
      </ul>
    </>
  );
}

function Tracking({ t }: { t: CargoTracking }) {
  const events = [...t.events].reverse();
  return (
    <>
      <h3 className={H3}>Seguimiento</h3>
      <ol aria-label="Seguimiento" className="flex flex-col gap-3">
        {events.map((e, i) => (
          <li key={e.seq} className="flex gap-3.5">
            <span
              aria-hidden="true"
              className={`mt-1.5 size-3 shrink-0 rounded-full border-2 border-ink ${i === 0 ? 'bg-action' : ''}`}
            />
            <span className="flex flex-col text-sm">
              <strong className="text-[0.9375rem]">{cargoEventName(e)}</strong>
              <span className="text-ink-muted">
                {[when(e.at), e.city, e.tripCode].filter(Boolean).join(' · ')}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}
