'use client';

import {
  EVIDENCE_LABELS,
  EXCEPTIONS_MAX_DAYS,
  ExceptionsQuerySchema,
  type ExceptionalDelivery,
  type PendingAuthorization,
  type UncollectedShipment,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, ScrollRegion, Select, Success } from '@yebo/ui/form';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CARD,
  CARD_TITLE,
  Chip,
  Empty,
  Loading,
  PAGE_BODY,
  PageHeader,
  ROW_ACTION,
  today,
  useLoad,
} from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { deliveriesApi, shipmentsApi } from '@/lib/panel-api';
import { EXCEPTIONAL_REASON, docName, onDay, when } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';

type View = 'pending' | 'uncollected' | 'report';

/** Excepciones (Fase 9.6d, maqueta aprobada): lo que necesita una decisión. */
export function ExceptionsView() {
  const { can } = usePanel();
  const [view, setView] = useState<View>('pending');
  const pending = useLoad(shipmentsApi.authorizations);
  const uncollected = useLoad(deliveriesApi.uncollected);
  const count = (n: number | undefined) => (n === undefined ? '' : ` (${n})`);
  const tabs: { id: View; label: string }[] = [
    { id: 'pending', label: `Por aprobar${count(pending.data?.authorizations.length)}` },
    { id: 'uncollected', label: `No recogidas${count(uncollected.data?.shipments.length)}` },
    { id: 'report', label: 'Entregas excepcionales' },
  ];
  const list = useRef<HTMLDivElement>(null);
  const go = (i: number) => {
    const next = tabs[(i + tabs.length) % tabs.length];
    if (!next) return;
    setView(next.id);
    list.current?.querySelector<HTMLElement>(`#tab-${next.id}`)?.focus();
  };
  return (
    <>
      <PageHeader
        title="Excepciones"
        subtitle="Lo que necesita una decisión"
        actions={
          can('shipments.deliver') ? (
            <Link href="/panel/entregar" className={PRIMARY}>
              Entregar
            </Link>
          ) : undefined
        }
      />
      <div className={`${PAGE_BODY} max-w-[90rem]`}>
        <div
          ref={list}
          role="tablist"
          aria-label="Vistas"
          className="flex overflow-x-auto border-b border-divider"
          onKeyDown={(e) => {
            // Desde la pestaña con el foco (la elegida, si el foco no está en una).
            const focused = tabs.findIndex((t) => `tab-${t.id}` === (e.target as HTMLElement).id);
            const i = focused >= 0 ? focused : tabs.findIndex((t) => t.id === view);
            const key = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
            if (key === undefined) return;
            e.preventDefault();
            go(key);
          }}
        >
          {tabs.map((t) => {
            const on = t.id === view;
            return (
              <button
                key={t.id}
                id={`tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={on}
                aria-controls={`tab-${t.id}-panel`}
                tabIndex={on ? 0 : -1}
                onClick={() => setView(t.id)}
                className={`-mb-px inline-flex min-h-11 shrink-0 items-center border-b-[3px] px-3 text-sm font-semibold whitespace-nowrap ${
                  on ? 'border-action text-ink' : 'border-transparent text-ink-muted hover:text-ink'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
        <div role="tabpanel" id={`tab-${view}-panel`} aria-labelledby={`tab-${view}`}>
          {view === 'pending' ? (
            <Pending
              rows={pending.data?.authorizations ?? null}
              error={pending.error}
              onChanged={() => void pending.reload()}
            />
          ) : view === 'uncollected' ? (
            <Uncollected data={uncollected.data} error={uncollected.error} />
          ) : (
            <Report />
          )}
        </div>
      </div>
    </>
  );
}

const validLevels = (a: PendingAuthorization) =>
  new Set(a.approvals.filter((p) => Date.parse(p.expiresAt) > Date.now()).map((p) => p.level)).size;
const timeOf = (iso: string) => when(iso);
const EVIDENCE_LINK = { DOCUMENT: 'Ver documento', SIGNATURE: 'Ver firma', PHOTO: 'Ver foto' } as const;

function Pending({
  rows,
  error,
  onChanged,
}: {
  rows: PendingAuthorization[] | null;
  error: string | null;
  onChanged: () => void;
}) {
  const { can } = usePanel();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const approve = async (a: PendingAuthorization) => {
    if (busy) return;
    setBusy(a.id);
    setProblem(null);
    setNotice(null);
    try {
      await (a.kind === 'PIN_RESET'
        ? deliveriesApi.approvePinReset(a.id)
        : deliveriesApi.approveExceptional(a.id));
      setNotice(
        `Aprobaste ${a.kind === 'PIN_RESET' ? 'el cambio de clave' : 'la entrega sin clave'} de ${a.shipmentLabel}.`,
      );
      onChanged();
    } catch (e) {
      setProblem({ id: a.id, message: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <section aria-labelledby="pending-title" className={`${CARD} mt-4`}>
      <h2 id="pending-title" className={CARD_TITLE}>
        Pedidos por aprobar
      </h2>
      {error && <Alert>{error}</Alert>}
      {notice && <Success>{notice}</Success>}
      {!rows && !error && <Loading what="los pedidos" />}
      {rows && rows.length === 0 && <Empty>No hay pedidos por aprobar de las últimas 24 horas.</Empty>}
      {rows && rows.length > 0 && (
        <ul className="flex flex-col">
          {rows.map((a) => {
            const valid = validLevels(a);
            const done = valid >= a.requiredApprovals;
            const exceptional = a.kind === 'EXCEPTIONAL_DELIVERY';
            const allowed = can(
              exceptional ? 'shipments.deliver.exceptional.approve' : 'shipments.pin.reset',
            );
            const ownValid = a.approvedByMe && a.approvals.some((p) => Date.parse(p.expiresAt) > Date.now());
            const who = a.mine
              ? `Lo pediste ${timeOf(a.requestedAt)}`
              : `Lo pidió ${a.requestedBy ?? 'alguien de la empresa'} ${timeOf(a.requestedAt)}`;
            return (
              <li key={a.id} className="flex flex-col gap-2.5 border-t border-divider py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="font-bold">
                    {exceptional ? 'Entrega sin clave' : 'Cambio de clave'} ·{' '}
                    <Link
                      href={`/panel/encomiendas?encomienda=${a.shipmentId}`}
                      className="underline underline-offset-4"
                    >
                      {a.shipmentLabel}
                    </Link>
                  </h3>
                  <Chip tone={done ? 'ok' : 'warn'}>
                    {done
                      ? 'Aprobado'
                      : valid > 0
                        ? `${valid} de ${a.requiredApprovals} aprobaciones`
                        : 'Sin aprobar'}
                  </Chip>
                </div>
                <p className="text-[0.9375rem]">
                  {exceptional && a.reasonCode
                    ? `${EXCEPTIONAL_REASON[a.reasonCode]}: «${a.reason}»`
                    : a.reason}
                  {a.recipient &&
                    ` Recoge ${a.recipient.name}, ${docName(a.recipient.docType)} ${a.recipient.docNumberMasked}.`}
                </p>
                <p className="text-sm text-ink-muted">
                  {[
                    who,
                    a.branchName,
                    exceptional && a.declaredValue && `valor declarado S/ ${a.declaredValue}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {problem?.id === a.id && <Alert>{problem.message}</Alert>}
                <div className="flex flex-wrap items-center gap-3">
                  {can('customers.pii.read') || a.evidence.every((e) => e.kind === 'PHOTO')
                    ? a.evidence.map((e) => (
                        <a
                          key={e.id}
                          href={deliveriesApi.evidenceUrl(a.shipmentId, e.id, e.kind !== 'PHOTO')}
                          target="_blank"
                          rel="noopener"
                          className={ROW_ACTION}
                        >
                          {EVIDENCE_LINK[e.kind]}
                          <span className="sr-only"> de {a.shipmentLabel} (en otra pestaña)</span>
                        </a>
                      ))
                    : a.evidence.length > 0 && (
                        <span className="text-sm text-ink-muted">
                          Lleva {a.evidence.map((e) => EVIDENCE_LABELS[e.kind]).join(', ')}: lo ve quien tiene
                          permiso para datos personales.
                        </span>
                      )}
                  {done ? (
                    <span className="text-sm font-semibold">Ya se puede usar: vale 15 minutos.</span>
                  ) : a.mine ? (
                    <span className="text-sm font-semibold">Lo tiene que aprobar otra persona.</span>
                  ) : ownValid ? (
                    <span className="text-sm font-semibold">Ya lo aprobaste: falta otra persona.</span>
                  ) : allowed ? (
                    <button
                      type="button"
                      className={PRIMARY}
                      disabled={busy !== null}
                      aria-busy={busy === a.id || undefined}
                      onClick={() => void approve(a)}
                    >
                      {busy === a.id
                        ? 'Un momento…'
                        : a.requiredApprovals === 2
                          ? `Aprobar (${valid + 1}.ª de 2)`
                          : 'Aprobar'}
                      <span className="sr-only"> {a.shipmentLabel}</span>
                    </button>
                  ) : (
                    <span className="text-sm text-ink-muted">Tu acceso no permite aprobarlo.</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-sm text-ink-muted">
        Una aprobación vale 15 minutos y se usa una vez. Nadie aprueba lo que pidió.
      </p>
    </section>
  );
}

function Uncollected({
  data,
  error,
}: {
  data: { days: number | null; shipments: UncollectedShipment[] } | null;
  error: string | null;
}) {
  const { can } = usePanel();
  return (
    <section aria-labelledby="uncollected-title" className={`${CARD} mt-4`}>
      <h2 id="uncollected-title" className={CARD_TITLE}>
        No recogidas
      </h2>
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Loading what="las encomiendas no recogidas" />}
      {data && data.days === null && (
        <Empty>
          La empresa no fijó a los cuántos días avisar de una encomienda no recogida: se elige en Ajustes de
          encomiendas.
        </Empty>
      )}
      {data && data.days !== null && data.shipments.length === 0 && (
        <Empty>Ninguna espera más de {daysText(data.days)}.</Empty>
      )}
      {data && data.days !== null && data.shipments.length > 0 && (
        <ScrollRegion label="No recogidas">
          <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
            <caption className="pb-2 text-left text-sm text-ink-muted">
              Con más de {daysText(data.days)} de espera, de la que más espera a la que menos
            </caption>
            <thead>
              <tr className="bg-canvas">
                {['Encomienda', 'Sucursal', 'Llegó', 'Días', 'Acciones'].map((h) => (
                  <th key={h} scope="col" className={`px-3 py-2.5 ${h === 'Días' ? 'text-right' : ''}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.shipments.map((s) => (
                <tr key={s.shipmentId} className="border-t border-divider">
                  <th scope="row" className="px-3 py-3 align-top font-bold whitespace-nowrap">
                    {s.label}
                  </th>
                  <td className="px-3 py-3 align-top">{s.branchName}</td>
                  <td className="px-3 py-3 align-top">{onDay(s.arrivedAt)}</td>
                  <td className="px-3 py-3 text-right align-top tabular-nums">{s.daysWaiting}</td>
                  <td className="px-3 py-1 align-top">
                    <span className="flex flex-wrap gap-x-2">
                      <Link href={`/panel/encomiendas?encomienda=${s.shipmentId}`} className={ROW_ACTION}>
                        Ver<span className="sr-only"> {s.label}</span>
                      </Link>
                      {can('shipments.return') && (
                        <Link
                          href={`/panel/encomiendas?encomienda=${s.shipmentId}&accion=devolver`}
                          className={`${ROW_ACTION} text-danger`}
                        >
                          Devolver al remitente<span className="sr-only"> {s.label}</span>
                        </Link>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      )}
      {data && data.days !== null && (
        <p className="text-sm text-ink-muted">
          Aviso desde {data.days === 1 ? 'el primer día' : `los ${data.days} días`}, según los ajustes. Sin
          cargos ni remates automáticos.
        </p>
      )}
    </section>
  );
}

const daysText = (n: number) => (n === 1 ? '1 día' : `${n} días`);
const daysBefore = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

function Report() {
  const { data: options } = useLoad(shipmentsApi.options);
  const [from, setFrom] = useState(() => daysBefore(today(), 30));
  const [to, setTo] = useState(() => today());
  const [branchId, setBranchId] = useState('');
  const [rows, setRows] = useState<ExceptionalDelivery[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async (e?: FormEvent) => {
    e?.preventDefault();
    const parsed = ExceptionsQuerySchema.safeParse({ from, to, ...(branchId && { branchId }) });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Revisa las fechas');
    setBusy(true);
    setError(null);
    try {
      setRows((await deliveriesApi.report(parsed.data)).deliveries);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  // El último mes, al abrir.
  useEffect(() => {
    void load();
    // Solo al abrir: después, con «Ver».
  }, []);
  return (
    <section aria-labelledby="report-title" className={`${CARD} mt-4`}>
      <h2 id="report-title" className={CARD_TITLE}>
        Entregas excepcionales
      </h2>
      <form className="flex flex-wrap items-end gap-4" onSubmit={(e) => void load(e)}>
        <div className="grid flex-1 gap-4 sm:grid-cols-3">
          <Input label="Desde" type="date" value={from} onChange={(e) => setFrom(e.target.value)} required />
          <Input label="Hasta" type="date" value={to} onChange={(e) => setTo(e.target.value)} required />
          <Select label="Sucursal" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">Todas</option>
            {(options?.branches ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
        <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
          Ver
        </button>
      </form>
      {error && <Alert>{error}</Alert>}
      {!rows && !error && <Loading what="las entregas excepcionales" />}
      {rows && rows.length === 0 && <Empty>No hubo entregas excepcionales en ese periodo.</Empty>}
      {rows && rows.length > 0 && (
        <ScrollRegion label="Entregas excepcionales">
          <table className="w-full min-w-[46rem] border-collapse text-left text-sm">
            <caption className="pb-2 text-left text-sm text-ink-muted">
              {rows.length === 1 ? '1 en el periodo' : `${rows.length} en el periodo`} (hasta{' '}
              {EXCEPTIONS_MAX_DAYS} días)
            </caption>
            <thead>
              <tr className="bg-canvas">
                {['Encomienda', 'Entregada', 'Motivo', 'Pidió y entregó', 'Aprobaron'].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2.5">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.deliveryId} className="border-t border-divider">
                  <th scope="row" className="px-3 py-1 align-top font-normal">
                    <Link
                      href={`/panel/encomiendas?encomienda=${r.shipmentId}`}
                      className={`${ROW_ACTION} px-0 font-bold whitespace-nowrap`}
                    >
                      {r.shipmentLabel}
                    </Link>
                    {r.declaredValue && (
                      <span className="block pb-2 text-ink-muted">S/ {r.declaredValue}</span>
                    )}
                  </th>
                  <td className="px-3 py-3 align-top">
                    {when(r.deliveredAt)}
                    <span className="block text-ink-muted">{r.branchName}</span>
                  </td>
                  <td className="px-3 py-3 align-top break-words">
                    {EXCEPTIONAL_REASON[r.reasonCode]}
                    <span className="block text-ink-muted">«{r.reason}»</span>
                  </td>
                  <td className="px-3 py-3 align-top">{r.operatorName ?? 'Sin nombre'}</td>
                  <td className="px-3 py-3 align-top">
                    {r.approvers.map((p) => (
                      <span key={p.level} className="block">
                        {p.name ?? 'Sin nombre'}, {when(p.approvedAt)}
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      )}
    </section>
  );
}
