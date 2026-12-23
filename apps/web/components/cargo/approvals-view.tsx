'use client';

import { CARGO_ITEM_KIND_NAME, type CargoApproval } from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Success } from '@yebo/ui/form';
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  CARD,
  CARD_TITLE,
  DANGER_BUTTON,
  Empty,
  Loading,
  PAGE_BODY,
  PageHeader,
  useLoad,
} from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { bar } from '@/lib/cargo-assign';
import { kilos, sizeM } from '@/lib/cargo-format';
import { cargoApi } from '@/lib/panel-api';
import { when } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { OccupancyBars } from './occupancy-bars';

const nameOf = ({ item }: CargoApproval) =>
  item.plate ? `${CARGO_ITEM_KIND_NAME[item.kind]} ${item.plate}` : item.description;
const placeOf = (a: CargoApproval) => [a.zoneName, ...a.slotCodes].join(', ');

/** Lo que otra persona asignó a una zona con aprobación (Fase 10.5b, maqueta aprobada; F10-Q11: cuatro ojos). */
export function ApprovalsView() {
  const { data, error, reload } = useLoad(cargoApi.approvals);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (notice || problem) heading.current?.focus();
  }, [notice, problem]);
  /** La decisión se tomó o ya no se puede tomar: la lista se vuelve a leer. */
  const settled = async (message: string, ok: boolean) => {
    setNotice(ok ? message : null);
    setProblem(ok ? null : message);
    await reload();
  };
  return (
    <>
      <PageHeader title="Por aprobar" subtitle="Lugares que se pidieron en zonas con aprobación" />
      <div className={`${PAGE_BODY} max-w-[60rem]`}>
        <section aria-labelledby="approvals" className={CARD}>
          <h2 id="approvals" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
            Espera una decisión
          </h2>
          {notice && <Success>{notice}</Success>}
          {problem && <Alert>{problem}</Alert>}
          {error && <Alert>{error}</Alert>}
          {!data && !error && <Loading what="lo que espera aprobación" />}
          {data?.approvals.length === 0 && (
            <Empty>
              No hay nada por aprobar. Aquí aparece lo que se asigna a una zona que pide aprobación.
            </Empty>
          )}
          {data && data.approvals.length > 0 && (
            <>
              <p className="text-sm text-ink-muted">
                Primero lo que sale antes. Sin aprobar, pierde su lugar cuando el viaje sale.
                {data.total > data.approvals.length &&
                  ` Se muestran ${data.approvals.length} de ${data.total}.`}
              </p>
              <ul aria-label="Por aprobar" className="flex flex-col">
                {data.approvals.map((a) => (
                  <Approval key={a.id} a={a} onSettled={settled} />
                ))}
              </ul>
            </>
          )}
        </section>
      </div>
    </>
  );
}

function Approval({
  a,
  onSettled,
}: {
  a: CargoApproval;
  onSettled: (message: string, ok: boolean) => Promise<void>;
}) {
  const { can } = usePanel();
  const id = useId();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const reject = useRef<HTMLButtonElement>(null);
  const run = async (action: () => Promise<unknown>, message: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      await onSettled(message, true);
    } catch (e) {
      await onSettled(`${nameOf(a)}: ${errorMessage(e)}`, false);
    } finally {
      setBusy(false);
    }
  };
  const back = () => {
    setRejecting(false);
    setReason('');
    requestAnimationFrame(() => reject.current?.focus());
  };
  const departure = a.trip.departureAt ? when(a.trip.departureAt) : a.trip.code;
  const total = kilos((Number(a.item.unitWeightKg) * a.item.quantity).toFixed(3));
  const size = sizeM(a.item.dimensions);
  const rows: [string, string][] = [
    ['Viaje', [departure, a.trip.vehicleCode, a.trip.code].filter(Boolean).join(' · ')],
    ['Trayecto', `${a.trip.originName} → ${a.trip.destinationName}`],
    ['Zona', placeOf(a)],
    ...(a.item.quantity > 1 ? [['Cantidad', `${a.item.quantity} unidades`] as [string, string]] : []),
    ['Medidas', size ? `${size} · caben` : 'Sin declarar'],
    ...(a.order.specialConditions ? [['Condiciones', a.order.specialConditions] as [string, string]] : []),
  ];
  return (
    <li className="flex flex-col gap-3 border-t border-divider py-4" aria-labelledby={id}>
      <h3 id={id} className="text-[0.9375rem] font-bold">
        {nameOf(a)} · {total}
      </h3>
      <p className="text-sm break-words text-ink-muted">
        {can('cargo.read') ? (
          <Link
            href={`/panel/pedidos?pedido=${a.order.id}`}
            className="font-semibold text-ink underline underline-offset-4"
          >
            {a.order.label}
          </Link>
        ) : (
          a.order.label
        )}{' '}
        · {a.order.senderName} ·{' '}
        {a.requestedBy.mine ? 'lo pediste tú' : `pidió ${a.requestedBy.name ?? 'alguien de la empresa'}`},{' '}
        {when(a.requestedAt)}
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        {rows.map(([label, text]) => (
          <div key={label} className="contents">
            <dt className="text-ink-muted">{label}</dt>
            <dd className="break-words sm:text-right">{text}</dd>
          </div>
        ))}
      </dl>
      <OccupancyBars
        label={`Ocupación de ${a.zoneName} con este renglón`}
        bars={a.pools.map((p) => bar({ ...p, used: p.used - p.own }))}
      />
      {a.requestedBy.mine ? (
        <Empty>Lo pediste tú: lo tiene que aprobar otra persona.</Empty>
      ) : rejecting ? (
        <form
          role="group"
          aria-labelledby={`${id}-r`}
          className="flex flex-col gap-3 rounded-xl border-2 border-danger bg-raised p-4"
          onKeyDown={(e) => {
            if (e.key === 'Escape') back();
          }}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void run(
              () => cargoApi.decline(a.order.id, a.id, reason),
              `${nameOf(a)}: rechazado. Su lugar quedó libre.`,
            );
          }}
        >
          <h4 id={`${id}-r`} className="font-bold">
            Rechazar {nameOf(a)}
          </h4>
          <p className="text-sm">
            Se libera su lugar en {placeOf(a)}. Quien lo pidió verá el motivo en el pedido.
          </p>
          <Input
            label="Motivo"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
            minLength={3}
            maxLength={300}
            autoComplete="off"
            autoFocus
          />
          <div className="flex flex-wrap gap-3">
            <button type="submit" className={DANGER_BUTTON} disabled={busy} aria-busy={busy || undefined}>
              {busy ? 'Rechazando…' : 'Rechazar'}
            </button>
            <button type="button" className={SECONDARY} onClick={back} disabled={busy}>
              Volver
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            className={PRIMARY}
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() =>
              void run(
                () => cargoApi.approve(a.order.id, a.id),
                `${nameOf(a)}: aprobado. Va en el viaje del ${departure}, en ${placeOf(a)}.`,
              )
            }
          >
            Aprobar<span className="sr-only"> {nameOf(a)}</span>
          </button>
          <button
            ref={reject}
            type="button"
            className={DANGER_BUTTON}
            disabled={busy}
            onClick={() => setRejecting(true)}
          >
            Rechazar<span className="sr-only"> {nameOf(a)}</span>
          </button>
        </div>
      )}
    </li>
  );
}
