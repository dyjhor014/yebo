'use client';

import type { Shipment, ShipmentParty, TrackingResponse } from '@yebo/contracts';
import { Alert, DANGER_LINK, PRIMARY, SECONDARY, Success } from '@yebo/ui/form';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CARD, CARD_TITLE, Chip, DANGER_BUTTON, Loading, ROW_ACTION } from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { shipmentsApi } from '@/lib/panel-api';
import { kg } from '@/lib/shipment-draft';
import {
  INCIDENT_NAME,
  KEY_STATUS,
  PACKAGE_STATUS,
  SHIPMENT_STATUS,
  TRANSFER_STATUS,
  bultos,
  closing,
  docName,
  eventName,
  fullName,
  isOpen,
  paysText,
  sizeText,
  when,
} from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { PrintLink } from './print-link';
import {
  AuthorizePanel,
  CancelPanel,
  KeyPanel,
  PickupPanel,
  ReturnPanel,
  RevealPanel,
  RevokePanel,
} from './shipment-actions';

type Action =
  | { kind: 'reveal' | 'authorize' | 'key' | 'pickup' | 'return' | 'cancel' }
  | { kind: 'revoke'; authorizationId: string }
  | null;

/** La ficha de una encomienda (9.6b): bultos, personas, pago, seguimiento y lo que se puede hacer. */
export function ShipmentDetail({
  id,
  fourEyes,
  returning = false,
  onChanged,
}: {
  id: string;
  /** Se abre en «Devolver al remitente» (desde No recogidas). */
  returning?: boolean;
  /** El cambio de clave lo aprueba otra persona. */
  fourEyes: boolean;
  onChanged: () => void;
}) {
  const [data, setData] = useState<{ shipment: Shipment; tracking: TrackingResponse } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [action, setAction] = useState<Action>(returning ? { kind: 'return' } : null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let active = true;
    Promise.all([shipmentsApi.get(id), shipmentsApi.tracking(id)])
      .then(([shipment, tracking]) => active && setData({ shipment, tracking }))
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [id]);
  const ready = data !== null;
  useEffect(() => {
    // Si se abrió en una acción, el foco queda en ella.
    if (ready && (!returning || notice !== null)) heading.current?.focus();
  }, [ready, notice]);

  const finish = async (shipment: Shipment, message: string) => {
    setAction(null);
    setNotice(message);
    setData((prev) => prev && { ...prev, shipment });
    onChanged();
    try {
      const tracking = await shipmentsApi.tracking(id);
      setData({ shipment, tracking });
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

  return (
    <section aria-labelledby="shipment-detail" className={`${CARD} min-w-0 flex-[1_1_26rem]`}>
      {error && <Alert>{error}</Alert>}
      {!data && !error && (
        <>
          <h2 id="shipment-detail" className={CARD_TITLE}>
            Encomienda
          </h2>
          <Loading what="la encomienda" />
        </>
      )}
      {error && !data && (
        <h2 id="shipment-detail" className="sr-only">
          Encomienda
        </h2>
      )}
      {data && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="shipment-detail" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
              Encomienda {data.shipment.label}
            </h2>
            <Chip tone={SHIPMENT_STATUS[data.shipment.status].tone}>
              {SHIPMENT_STATUS[data.shipment.status].label}
            </Chip>
          </div>
          <p className="text-sm text-ink-muted">
            {data.shipment.origin.name}, {data.shipment.origin.locationName} →{' '}
            {data.shipment.destination.name}, {data.shipment.destination.locationName}
          </p>
          {notice && <Success>{notice}</Success>}
          {action === null ? (
            <Sheet s={data.shipment} tracking={data.tracking} onStart={start} />
          ) : action.kind === 'reveal' ? (
            <RevealPanel s={data.shipment} onBack={back} />
          ) : action.kind === 'authorize' ? (
            <AuthorizePanel s={data.shipment} onBack={back} onDone={finish} />
          ) : action.kind === 'revoke' ? (
            <RevokePanel
              s={data.shipment}
              authorizationId={action.authorizationId}
              onBack={back}
              onDone={finish}
            />
          ) : action.kind === 'key' ? (
            <KeyPanel s={data.shipment} fourEyes={fourEyes} onBack={back} onDone={finish} />
          ) : action.kind === 'pickup' ? (
            <PickupPanel s={data.shipment} onBack={back} onDone={finish} />
          ) : action.kind === 'return' ? (
            <ReturnPanel s={data.shipment} onBack={back} onDone={finish} />
          ) : (
            <CancelPanel s={data.shipment} onBack={back} onDone={finish} />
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
  s,
  tracking,
  onStart,
}: {
  s: Shipment;
  tracking: TrackingResponse;
  onStart: (a: Action) => void;
}) {
  const { can } = usePanel();
  const open = isOpen(s);
  const authorized = s.pickupAuthorizations.filter((p) => !p.revoked);
  const { canReturn, canCancel, why } = closing(s);
  const mayReturn = can('shipments.return');
  const mayCancel = can('shipments.cancel');
  const key = s.keyStatus;
  return (
    <>
      <h3 className={H3}>Bultos</h3>
      <ul aria-label="Bultos" className="flex flex-col">
        {s.packages.map((p) => (
          <li key={p.id} className="flex justify-between gap-4 border-t border-divider py-2.5 text-sm">
            <span className="flex min-w-0 flex-col">
              <strong className="text-[0.9375rem]">{p.label}</strong>
              <span className="break-words text-ink-muted">
                {[p.description, p.goodsCategory?.name, `${kg(p.weightKg)} kg`, sizeText(p.dimensions)]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            <span
              className={`max-w-[45%] shrink-0 text-right ${p.status === 'MISSING' || p.status === 'LOST' ? 'font-semibold text-danger' : ''}`}
            >
              {p.status === 'STORED' && p.warehouse ? p.warehouse.name : PACKAGE_STATUS[p.status]}
            </span>
          </li>
        ))}
      </ul>
      <h3 className={H3}>Personas y pago</h3>
      <dl className="flex flex-col gap-2.5 text-sm">
        <Row label="Remitente">
          <Party p={s.sender} />
        </Row>
        <Row label="Destinatario">
          <Party p={s.recipient} />
        </Row>
        <Row label="También puede recoger">
          {authorized.length === 0
            ? 'Nadie más'
            : authorized.map((p) => (
                <span key={p.id} className="flex flex-wrap items-center gap-x-2 sm:justify-end">
                  {fullName(p)}, {docName(p.docType)} {p.docNumberMasked}
                  {open && can('shipments.deliver') && (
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
        <Row label="Clave">
          {key
            ? `${KEY_STATUS[key.status]} · ${key.failedAttempts === 1 ? '1 intento' : `${key.failedAttempts} intentos`}`
            : 'No lleva'}
        </Row>
        <Row label="Contenido">{s.description}</Row>
        {s.observations && <Row label="Observaciones">{s.observations}</Row>}
        <Row label="Valor declarado">{s.declaredValue ? `S/ ${s.declaredValue}` : 'Sin declarar'}</Row>
        <Row label="Recibida">{when(s.receivedAt)}</Row>
        <Row label="Pago">
          {s.sale ? (
            <>
              Pagada: S/ {s.total}, {when(s.sale.createdAt)}
              <span className="block text-ink-muted">{paysText(s.sale.payments)}</span>
            </>
          ) : s.cancellation ? (
            s.cancellation.saleCode ? (
              `Venta ${s.cancellation.saleCode} anulada: S/ ${s.total}, sin devolución registrada`
            ) : (
              'No se cobró'
            )
          ) : open ? (
            `Por cobrar al recoger: S/ ${s.total}`
          ) : (
            `No se cobró: S/ ${s.total}`
          )}
        </Row>
      </dl>
      {s.cancellation && (
        <p className="text-sm">
          Recepción anulada el {when(s.cancellation.cancelledAt)}. Motivo: {s.cancellation.reason}
        </p>
      )}
      {s.deliveries.map((d) => (
        <p key={d.id} className="text-sm">
          {d.method === 'RETURN' ? 'Devuelta' : 'Entregada'} a {fullName(d.receiver)},{' '}
          {docName(d.receiver.docType)} {d.receiver.docNumberMasked}, en {d.branchName}, {when(d.deliveredAt)}
          {d.packages < s.packages.length && ` (${bultos(d.packages)})`}.
          {d.deliveredBy && ` La ${d.method === 'RETURN' ? 'devolvió' : 'entregó'} ${d.deliveredBy}.`}
          {d.notes && ` ${d.notes}`}
        </p>
      ))}
      {s.incidents.length > 0 && (
        <>
          <h3 className={H3}>Incidencias</h3>
          <ul aria-label="Incidencias" className="flex flex-col gap-1.5 text-sm">
            {s.incidents.map((i) => (
              <li key={i.id}>
                <strong>{INCIDENT_NAME[i.kind]}</strong>: {i.packageLabel}, {i.transferLabel},{' '}
                {when(i.occurredAt)}
                {i.notes && <span className="block text-ink-muted">{i.notes}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="flex flex-wrap gap-2.5">
        {s.status === 'READY_FOR_PICKUP' && can('shipments.deliver') && (
          <Link href={`/panel/entregar?encomienda=${s.id}`} className={PRIMARY}>
            Entregar
          </Link>
        )}
        {can('customers.pii.read') && (
          <button type="button" className={SECONDARY} onClick={() => onStart({ kind: 'reveal' })}>
            Ver documento o teléfono
          </button>
        )}
        {open && can('shipments.deliver') && (
          <button type="button" className={SECONDARY} onClick={() => onStart({ kind: 'authorize' })}>
            Autorizar a otra persona
          </button>
        )}
        {open && key && (key.status === 'ACTIVE' || key.status === 'LOCKED') && can('shipments.deliver') && (
          <button type="button" className={SECONDARY} onClick={() => onStart({ kind: 'key' })}>
            Cambiar la clave
          </button>
        )}
        {open && can('shipments.pickup.change') && (
          <button type="button" className={SECONDARY} onClick={() => onStart({ kind: 'pickup' })}>
            Cambiar sucursal de recojo
          </button>
        )}
      </div>
      {s.pickupChanges.length > 0 && (
        <>
          <h3 className={H3}>Cambios de la sucursal de recojo</h3>
          <ul aria-label="Cambios de la sucursal de recojo" className="flex flex-col gap-1.5 text-sm">
            {s.pickupChanges.map((c) => (
              <li key={c.changedAt}>
                <strong>
                  {c.from} → {c.to}
                </strong>
                , {when(c.changedAt)}
                <span className="block text-ink-muted">«{c.reason}»</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <Tracking t={tracking} />
      <div className="flex flex-wrap gap-2.5">
        <PrintLink id={s.id} kind="etiquetas" className={SECONDARY}>
          Reimprimir etiquetas
        </PrintLink>
        <PrintLink id={s.id} kind="constancia" className={SECONDARY}>
          Reimprimir constancia
        </PrintLink>
      </div>
      {(mayReturn || mayCancel) && open && (
        <div className="flex flex-wrap gap-2.5 border-t border-divider pt-3">
          {mayReturn && canReturn && (
            <button type="button" className={SECONDARY} onClick={() => onStart({ kind: 'return' })}>
              Devolver al remitente
            </button>
          )}
          {mayCancel && canCancel && (
            <button type="button" className={DANGER_BUTTON} onClick={() => onStart({ kind: 'cancel' })}>
              Anular la recepción
            </button>
          )}
          {why && <p className="text-sm text-ink-muted">Devolver o anular no está disponible: {why}.</p>}
        </div>
      )}
    </>
  );
}

function Tracking({ t }: { t: TrackingResponse }) {
  const own = t.events.filter((e) => e.packageLabel === null).reverse();
  const moves = t.events.filter((e) => e.packageLabel !== null).reverse();
  const place = (e: { warehouseName: string | null; city: string | null }) =>
    [e.warehouseName, e.city].filter(Boolean).join(', ');
  return (
    <>
      <h3 className={H3}>Seguimiento</h3>
      <ol aria-label="Seguimiento" className="flex flex-col gap-3">
        {own.map((e, i) => (
          <li key={e.seq} className="flex gap-3.5">
            <span
              aria-hidden="true"
              className={`mt-1.5 size-3 shrink-0 rounded-full border-2 border-ink ${i === 0 ? 'bg-action' : ''}`}
            />
            <span className="flex flex-col text-sm">
              <strong className="text-[0.9375rem]">{eventName(e)}</strong>
              <span className="text-ink-muted">
                {[place(e), when(e.occurredAt)].filter(Boolean).join(' · ')}
              </span>
            </span>
          </li>
        ))}
      </ol>
      {t.transfers.length > 0 && (
        <>
          <h3 className={H3}>Traslados</h3>
          <ul aria-label="Traslados" className="flex flex-col gap-1.5 text-sm">
            {t.transfers.map((x) => (
              <li key={x.id}>
                <strong>{x.label}</strong>, {TRANSFER_STATUS[x.status]}:{' '}
                {x.tripCode ? `viaje ${x.tripCode}` : x.carrier}
                <span className="block text-ink-muted">
                  {x.originName} → {x.destinationName} · {bultos(x.packages)}
                  {x.dispatchedAt && ` · salió ${when(x.dispatchedAt)}`}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {moves.length > 0 && (
        <details className="text-sm">
          <summary className={`${ROW_ACTION} cursor-pointer`}>
            Movimientos de cada bulto ({moves.length})
          </summary>
          <ul className="flex flex-col gap-1.5 pt-1">
            {moves.map((e) => (
              <li key={e.seq}>
                {e.packageLabel}: {eventName(e).toLowerCase()}
                <span className="block text-ink-muted">
                  {[place(e), when(e.occurredAt)].filter(Boolean).join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
