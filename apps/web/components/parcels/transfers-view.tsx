'use client';

import type { TransferStatus, TransferSummary, TransfersQuery, Warehouse } from '@yebo/contracts';
import { Alert, PRIMARY, SECONDARY, Select } from '@yebo/ui/form';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CARD, CARD_TITLE, Chip, Empty, Loading, PAGE_BODY, PageHeader } from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { transfersApi, warehousesApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';
import {
  STATE_FILTERS,
  TRANSFER_STATUS,
  shortName,
  vehicleText,
  type StateFilter,
} from '@/lib/transfer-format';
import { NewTransfer } from './transfer-new';
import { TransferDetail } from './transfer-detail';

/** La búsqueda de la lista: abiertos o cerrados, o un estado; y un almacén (sale o llega). */
export function queryOf(state: StateFilter, warehouseId: string): TransfersQuery {
  const byState: TransfersQuery =
    state === 'OPEN' || state === 'CLOSED' ? { state } : { status: state as TransferStatus };
  return warehouseId ? { ...byState, warehouseId } : byState;
}

/** Traslados (Fase 9.6c, maqueta aprobada): la lista, cada traslado según su estado y uno nuevo. */
export function TransfersView() {
  const params = useSearchParams();
  const router = useRouter();
  const { can } = usePanel();
  const [state, setState] = useState<StateFilter>('OPEN');
  const [warehouseId, setWarehouseId] = useState('');
  const [warehouses, setWarehouses] = useState<Warehouse[] | null>(null);
  const [rows, setRows] = useState<TransferSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const selected = params.get('traslado');
  const turn = useRef(0);

  const select = useCallback(
    (id: string | null) => {
      setCreating(false);
      router.replace(id ? `/panel/traslados?traslado=${id}` : '/panel/traslados', { scroll: false });
    },
    [router],
  );
  const load = useCallback(async (s: StateFilter, w: string) => {
    const mine = (turn.current += 1);
    setError(null);
    try {
      const { transfers } = await transfersApi.list(queryOf(s, w));
      if (turn.current === mine) setRows(transfers);
    } catch (e) {
      if (turn.current === mine) setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void load(state, warehouseId);
  }, [load, state, warehouseId]);
  useEffect(() => {
    warehousesApi
      .list()
      .then(({ warehouses: all }) => setWarehouses(all.filter((w) => !w.archived)))
      .catch((e: unknown) => setError(errorMessage(e)));
  }, []);

  const receiveHref = selected
    ? `/panel/traslados/escanear?traslado=${selected}`
    : '/panel/traslados/escanear';
  return (
    <>
      <PageHeader
        title="Traslados"
        subtitle="Entre almacenes, bulto por bulto"
        actions={
          can('transfers.receive') ? (
            <Link href={receiveHref} className={SECONDARY}>
              Escanear con el celular
            </Link>
          ) : undefined
        }
      />
      <div className={`${PAGE_BODY} max-w-[90rem]`}>
        <div className="flex flex-wrap items-start gap-5">
          <section aria-labelledby="transfers-list" className={`${CARD} min-w-0 flex-[1_1_26rem]`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="transfers-list" className={CARD_TITLE}>
                Traslados
              </h2>
              {can('transfers.manage') && (
                <button type="button" className={PRIMARY} onClick={() => setCreating(true)}>
                  Nuevo traslado
                </button>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Select label="Estado" value={state} onChange={(e) => setState(e.target.value as StateFilter)}>
                {STATE_FILTERS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </Select>
              <Select label="Almacén" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                <option value="">Todos</option>
                {(warehouses ?? []).map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </div>
            {error && <Alert>{error}</Alert>}
            {!rows && !error && <Loading what="los traslados" />}
            {rows && rows.length === 0 && (
              <Empty>
                {state === 'OPEN' && !warehouseId
                  ? 'No hay traslados abiertos. Crea uno para mover bultos entre almacenes.'
                  : 'No hay traslados con ese estado y almacén.'}
              </Empty>
            )}
            {rows && rows.length > 0 && <TransfersTable rows={rows} current={selected} onOpen={select} />}
          </section>
          {creating ? (
            <NewTransfer
              warehouses={warehouses ?? []}
              onBack={() => setCreating(false)}
              onCreated={(id) => {
                void load(state, warehouseId);
                select(id);
              }}
            />
          ) : (
            selected && (
              <TransferDetail key={selected} id={selected} onChanged={() => void load(state, warehouseId)} />
            )
          )}
        </div>
      </div>
    </>
  );
}

function TransfersTable({
  rows,
  current,
  onOpen,
}: {
  rows: TransferSummary[];
  current: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <table className="w-full border-collapse text-left text-sm">
      <caption className="pb-2 text-left text-sm text-ink-muted">Los más recientes primero</caption>
      <thead>
        <tr className="bg-canvas">
          <th scope="col" className="px-3 py-2.5">
            Traslado
          </th>
          <th scope="col" className="px-3 py-2.5">
            De → a, y en qué va
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((t) => {
          const status = TRANSFER_STATUS[t.status];
          return (
            <tr key={t.id} className={`border-t border-divider ${t.id === current ? 'bg-canvas' : ''}`}>
              <th scope="row" className="px-3 py-1 align-top font-normal">
                <button
                  type="button"
                  aria-current={t.id === current ? 'true' : undefined}
                  onClick={() => onOpen(t.id)}
                  className="min-h-11 text-[0.9375rem] font-bold whitespace-nowrap underline underline-offset-4"
                >
                  {t.label}
                </button>
                <span className="block pb-2">
                  <Chip tone={status.tone}>{status.label}</Chip>
                </span>
              </th>
              <td className="px-3 py-3 align-top break-words">
                {shortName(t.origin.name)} → {shortName(t.destination.name)}
                <span className="block">{vehicleText(t)}</span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
