'use client';

import {
  PARTY_DOC_TYPES,
  ShipmentsQuerySchema,
  type PartyDocType,
  type ShipmentStatus,
  type ShipmentSummary,
  type ShipmentsQuery,
} from '@yebo/contracts';
import { Dialog } from '@yebo/ui/dialog';
import { Alert, Input, PRIMARY, SECONDARY, ScrollRegion, Select } from '@yebo/ui/form';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { QrCamera } from '@/components/boarding/qr-camera';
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
import { shipmentsApi } from '@/lib/panel-api';
import { SEARCH_STATUSES, SHIPMENT_STATUS, bultos, docName, searchCode } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { ShipmentDetail } from './shipment-detail';

type Filters = {
  code: string;
  docType: PartyDocType;
  docNumber: string;
  /** «de:<id>» o «a:<id>». */
  branch: string;
  status: ShipmentStatus | '';
};
const NONE: Filters = { code: '', docType: 'DNI', docNumber: '', branch: '', status: '' };

/** Lo escrito, como se busca. Con código no hace falta el documento. */
function queryOf(f: Filters): { query: ShipmentsQuery } | { problem: string } {
  const code = f.code.trim() === '' ? undefined : searchCode(f.code);
  if (code === null) return { problem: 'Ese código no es válido: revisa que esté completo (YE-XXXXX-XXXXX)' };
  const byDoc = code === undefined && f.docNumber.trim() !== '';
  const [side, id] = f.branch.split(':');
  const parsed = ShipmentsQuerySchema.safeParse({
    ...(code !== undefined && { code }),
    ...(byDoc && { docType: f.docType, docNumber: f.docNumber }),
    ...(side === 'de' && { originBranchId: id }),
    ...(side === 'a' && { destinationBranchId: id }),
    ...(f.status && { status: f.status }),
  });
  return parsed.success
    ? { query: parsed.data }
    : { problem: parsed.error.issues[0]?.message ?? 'Revisa la búsqueda' };
}

/** Encomiendas (Fase 9.6b, maqueta aprobada): buscar, la ficha y lo que pide el remitente. */
export function ShipmentsView() {
  const params = useSearchParams();
  const asked = params.get('encomienda');
  const returning = params.get('accion') === 'devolver';
  const { can } = usePanel();
  const { data: options, error: optionsError } = useLoad(shipmentsApi.options);
  const [f, setF] = useState(NONE);
  const [rows, setRows] = useState<ShipmentSummary[] | null>(null);
  const [filtered, setFiltered] = useState(false);
  const [selected, setSelected] = useState<string | null>(asked);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  /** La última búsqueda, para repetirla tras un cambio; y su turno, para descartar respuestas atrasadas. */
  const last = useRef<ShipmentsQuery>({});
  const turn = useRef(0);

  const search = useCallback(async (q: ShipmentsQuery) => {
    last.current = q;
    const mine = (turn.current += 1);
    setBusy(true);
    setError(null);
    try {
      const { shipments } = await shipmentsApi.list(q);
      if (turn.current !== mine) return;
      setRows(shipments);
      setFiltered(Object.keys(q).length > 0);
      // Con el código de una sola, se abre su ficha.
      if (q.code && shipments.length === 1 && shipments[0]) setSelected(shipments[0].id);
    } catch (e) {
      if (turn.current === mine) setError(errorMessage(e));
    } finally {
      if (turn.current === mine) setBusy(false);
    }
  }, []);
  useEffect(() => {
    void search({});
  }, [search]);

  const run = (filters: Filters) => {
    const q = queryOf(filters);
    if ('problem' in q) return setError(q.problem);
    void search(q.query);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(f);
  };
  const clear = () => {
    setF(NONE);
    setSelected(null);
    void search({});
  };
  const set = (patch: Partial<Filters>) => setF((prev) => ({ ...prev, ...patch }));

  return (
    <>
      <PageHeader
        title="Encomiendas"
        subtitle="Todas las que la empresa recibió"
        actions={
          can('shipments.receive') ? (
            <Link href="/panel/recibir" className={PRIMARY}>
              Recibir encomienda
            </Link>
          ) : undefined
        }
      />
      <div className={`${PAGE_BODY} max-w-[90rem]`}>
        {optionsError && <Alert>{optionsError}</Alert>}
        <div className="flex flex-wrap items-start gap-5">
          <section aria-labelledby="shipments-search" className={`${CARD} min-w-0 flex-[2_1_34rem]`}>
            <h2 id="shipments-search" className={CARD_TITLE}>
              Buscar
            </h2>
            <form className="flex flex-col gap-4" onSubmit={submit}>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                <Input
                  label="Código"
                  value={f.code}
                  onChange={(e) => set({ code: e.target.value })}
                  placeholder="YE-XXXXX-XXXXX"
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
                <Select label="Sucursal" value={f.branch} onChange={(e) => set({ branch: e.target.value })}>
                  <option value="">Todas</option>
                  {(['de', 'a'] as const).map((side) =>
                    (options?.branches ?? []).map((b) => (
                      <option key={`${side}${b.id}`} value={`${side}:${b.id}`}>
                        {side === 'de' ? 'Sale de' : 'Llega a'} {b.name}
                      </option>
                    )),
                  )}
                </Select>
                <Select
                  label="Estado"
                  value={f.status}
                  onChange={(e) => set({ status: e.target.value as ShipmentStatus | '' })}
                >
                  <option value="">Todos</option>
                  {SEARCH_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {SHIPMENT_STATUS[s].label}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex flex-wrap gap-3">
                <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
                  Buscar
                </button>
                <button type="button" className={SECONDARY} onClick={() => setScanning(true)}>
                  Escanear etiqueta
                </button>
                <button type="button" className={SECONDARY} onClick={clear}>
                  Limpiar
                </button>
              </div>
            </form>
            {error && <Alert>{error}</Alert>}
            {!rows && busy && <Loading what="las encomiendas" />}
            {rows && rows.length === 0 && (
              <Empty>
                {filtered
                  ? 'No se encontró ninguna encomienda con esa búsqueda.'
                  : 'Todavía no se recibió ninguna encomienda.'}
              </Empty>
            )}
            {rows && rows.length > 0 && (
              <>
                <ShipmentsTable rows={rows} current={selected} onOpen={setSelected} />
                <p className="text-sm text-ink-muted">Se muestran hasta 50.</p>
              </>
            )}
          </section>
          {selected && (
            <ShipmentDetail
              key={selected}
              id={selected}
              returning={returning && selected === asked}
              fourEyes={options?.pinResetFourEyes ?? false}
              onChanged={() => void search(last.current)}
            />
          )}
        </div>
      </div>
      {scanning && (
        <ScanDialog
          onClose={() => setScanning(false)}
          onCode={(code) => {
            setScanning(false);
            const next = { ...NONE, code };
            setF(next);
            run(next);
          }}
        />
      )}
    </>
  );
}

export function ScanDialog({ onClose, onCode }: { onClose: () => void; onCode: (code: string) => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Dialog
      title="Escanear etiqueta"
      description="El QR de un bulto o de la constancia. La imagen no sale de este equipo."
      onRequestClose={onClose}
    >
      <QrCamera
        paused={false}
        what="al QR de la etiqueta"
        fallback="escribe el código que está debajo del QR"
        onText={(text) => {
          const code = searchCode(text);
          if (code) onCode(text);
          else setProblem('Ese QR no es de una encomienda.');
        }}
      />
      {problem && <Alert>{problem}</Alert>}
    </Dialog>
  );
}

function ShipmentsTable({
  rows,
  current,
  onOpen,
}: {
  rows: ShipmentSummary[];
  current: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <ScrollRegion label="Encomiendas encontradas">
      <table className="w-full min-w-[38rem] border-collapse text-left text-sm">
        <caption className="pb-2 text-left text-sm text-ink-muted">Las más recientes primero</caption>
        <thead>
          <tr className="bg-canvas">
            {['Encomienda', 'Estado', 'De → a', 'Remitente y destinatario'].map((h) => (
              <th key={h} scope="col" className="px-3 py-2.5">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const status = SHIPMENT_STATUS[s.status];
            return (
              <tr key={s.id} className={`border-t border-divider ${s.id === current ? 'bg-canvas' : ''}`}>
                <th scope="row" className="px-3 py-1 align-top font-normal">
                  <button
                    type="button"
                    aria-current={s.id === current ? 'true' : undefined}
                    onClick={() => onOpen(s.id)}
                    className="min-h-11 text-[0.9375rem] font-bold whitespace-nowrap underline underline-offset-4"
                  >
                    {s.label}
                  </button>
                  <span className="block pb-2 text-ink-muted">
                    {bultos(s.packages)} · S/ {s.total}
                    {!s.paid && s.status !== 'CANCELLED' && ' por cobrar'}
                  </span>
                </th>
                <td className="px-3 py-3 align-top">
                  <Chip tone={status.tone}>{status.label}</Chip>
                </td>
                <td className="px-3 py-3 align-top">
                  {s.origin.locationName} → {s.destination.locationName}
                </td>
                <td className="px-3 py-3 align-top break-words">
                  {s.senderName}
                  <span className="block">para {s.recipientName}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}
