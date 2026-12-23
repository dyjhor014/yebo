'use client';

import {
  CARGO_ORDERS_LIMIT,
  CARGO_ORDER_STATUSES,
  CargoOrdersQuerySchema,
  PARTY_DOC_TYPES,
  parseCargoCode,
  type CargoOrderStatus,
  type CargoOrderSummary,
  type CargoOrdersQuery,
  type PartyDocType,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, ScrollRegion, Select } from '@yebo/ui/form';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CARD, CARD_TITLE, Chip, Empty, Loading, PAGE_BODY, PageHeader } from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { CARGO_STATUS, contents } from '@/lib/cargo-format';
import { cargoApi } from '@/lib/panel-api';
import { docName } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { OrderDetail } from './order-detail';

type Filters = { code: string; docType: PartyDocType; docNumber: string; status: CargoOrderStatus | '' };
const NONE: Filters = { code: '', docType: 'DNI', docNumber: '', status: '' };

/** Lo escrito, como se busca. Con código no hace falta el documento. */
function queryOf(f: Filters): { query: CargoOrdersQuery } | { problem: string } {
  const code = f.code.trim() === '' ? undefined : parseCargoCode(f.code);
  if (code === null) return { problem: 'Ese código no es válido: revisa que esté completo (YC-XXXXX-XXXXX)' };
  const byDoc = code === undefined && f.docNumber.trim() !== '';
  const parsed = CargoOrdersQuerySchema.safeParse({
    ...(code !== undefined && { code }),
    ...(byDoc && { docType: f.docType, docNumber: f.docNumber }),
    ...(f.status && { status: f.status }),
  });
  return parsed.success
    ? { query: parsed.data }
    : { problem: parsed.error.issues[0]?.message ?? 'Revisa la búsqueda' };
}

/** Pedidos de carga y de vehículos (Fase 10.5a, maqueta aprobada): buscar y la ficha. */
export function OrdersView() {
  const asked = useSearchParams().get('pedido');
  const { can } = usePanel();
  const [f, setF] = useState(NONE);
  const [rows, setRows] = useState<CargoOrderSummary[] | null>(null);
  const [filtered, setFiltered] = useState(false);
  const [selected, setSelected] = useState<string | null>(asked);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** La última búsqueda, para repetirla tras un cambio; y su turno, para descartar respuestas atrasadas. */
  const last = useRef<CargoOrdersQuery>({});
  const turn = useRef(0);

  const search = useCallback(async (q: CargoOrdersQuery) => {
    last.current = q;
    const mine = (turn.current += 1);
    setBusy(true);
    setError(null);
    try {
      const { orders } = await cargoApi.list(q);
      if (turn.current !== mine) return;
      setRows(orders);
      setFiltered(Object.keys(q).length > 0);
      // Con el código de uno solo, se abre su ficha.
      if (q.code && orders.length === 1 && orders[0]) setSelected(orders[0].id);
    } catch (e) {
      if (turn.current === mine) setError(errorMessage(e));
    } finally {
      if (turn.current === mine) setBusy(false);
    }
  }, []);
  useEffect(() => {
    void search({});
  }, [search]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = queryOf(f);
    if ('problem' in q) return setError(q.problem);
    void search(q.query);
  };
  const set = (patch: Partial<Filters>) => setF((prev) => ({ ...prev, ...patch }));
  return (
    <>
      <PageHeader
        title="Pedidos"
        subtitle="Carga y vehículos de toda la empresa"
        actions={
          can('cargo.quote') ? (
            <Link href="/panel/nuevo-pedido" className={PRIMARY}>
              Nuevo pedido
            </Link>
          ) : undefined
        }
      />
      <div className={`${PAGE_BODY} max-w-[90rem]`}>
        <div className="flex flex-wrap items-start gap-5">
          <section aria-labelledby="orders-search" className={`${CARD} min-w-0 flex-[2_1_34rem]`}>
            <h2 id="orders-search" className={CARD_TITLE}>
              Buscar
            </h2>
            <form className="flex flex-col gap-4" onSubmit={submit}>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <Input
                  label="Código"
                  value={f.code}
                  onChange={(e) => set({ code: e.target.value })}
                  placeholder="YC-XXXXX-XXXXX"
                  maxLength={30}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                />
                <Select
                  label="Documento"
                  value={f.docType}
                  onChange={(e) => set({ docType: e.target.value as PartyDocType })}
                >
                  {PARTY_DOC_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {docName(t)}
                    </option>
                  ))}
                </Select>
                <Input
                  label="Número"
                  value={f.docNumber}
                  onChange={(e) => set({ docNumber: e.target.value })}
                  maxLength={40}
                  autoComplete="off"
                  spellCheck={false}
                />
                <Select
                  label="Estado"
                  value={f.status}
                  onChange={(e) => set({ status: e.target.value as CargoOrderStatus | '' })}
                >
                  <option value="">Todos</option>
                  {CARGO_ORDER_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {CARGO_STATUS[s].label}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex flex-wrap gap-3">
                <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
                  Buscar
                </button>
                <button
                  type="button"
                  className={SECONDARY}
                  onClick={() => {
                    setF(NONE);
                    setSelected(null);
                    void search({});
                  }}
                >
                  Limpiar
                </button>
              </div>
            </form>
            {error && <Alert>{error}</Alert>}
            {!rows && busy && <Loading what="los pedidos" />}
            {rows && rows.length === 0 && (
              <Empty>
                {filtered
                  ? 'No se encontró ningún pedido con esa búsqueda.'
                  : 'Todavía no se registró ningún pedido.'}
              </Empty>
            )}
            {rows && rows.length > 0 && (
              <>
                <OrdersTable rows={rows} current={selected} onOpen={setSelected} />
                <p className="text-sm text-ink-muted">Se muestran hasta {CARGO_ORDERS_LIMIT}.</p>
              </>
            )}
          </section>
          {selected && (
            <OrderDetail key={selected} id={selected} onChanged={() => void search(last.current)} />
          )}
        </div>
      </div>
    </>
  );
}

function OrdersTable({
  rows,
  current,
  onOpen,
}: {
  rows: CargoOrderSummary[];
  current: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <ScrollRegion label="Pedidos encontrados">
      <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
        <caption className="pb-2 text-left text-sm text-ink-muted">Los más recientes primero</caption>
        <thead>
          <tr className="bg-canvas">
            {['Pedido', 'De → a', 'Remitente y consignatario', 'Estado'].map((h) => (
              <th key={h} scope="col" className="px-3 py-2.5">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((o) => {
            const status = CARGO_STATUS[o.status];
            return (
              <tr key={o.id} className={`border-t border-divider ${o.id === current ? 'bg-canvas' : ''}`}>
                <th scope="row" className="px-3 py-1 align-top font-normal">
                  <button
                    type="button"
                    aria-current={o.id === current ? 'true' : undefined}
                    onClick={() => onOpen(o.id)}
                    className="min-h-11 text-[0.9375rem] font-bold whitespace-nowrap underline underline-offset-4"
                  >
                    {o.label}
                  </button>
                  <span className="block pb-2 text-ink-muted">{contents(o.items, o.vehicles)}</span>
                </th>
                <td className="px-3 py-3 align-top">
                  {o.origin.locationName} → {o.destination.locationName}
                </td>
                <td className="px-3 py-3 align-top break-words">
                  {o.senderName}
                  <span className="block">para {o.recipientName}</span>
                </td>
                <td className="px-3 py-3 align-top">
                  <Chip tone={status.tone}>{status.label}</Chip>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}
