'use client';

import { WarehouseCodeSchema, type Warehouse, type WarehouseKind } from '@yebo/contracts';
import { Dialog } from '@yebo/ui/dialog';
import { Alert, Input, PRIMARY, ScrollRegion, Select } from '@yebo/ui/form';
import { useEffect, useRef, useState } from 'react';
import {
  CARD,
  CARD_TITLE,
  Chip,
  DialogActions,
  Empty,
  LiveStatus,
  Loading,
  PAGE_BODY,
  PageHeader,
  ROW_ACTION,
  useLoad,
  useSubmit,
} from '@/components/panel/kit';
import { warehousesApi } from '@/lib/panel-api';
import { trimZeros } from '@/lib/rate-draft';
import { errorMessage } from '@/lib/site-api';

const TH = 'px-4 py-3 text-left text-[0.8125rem] font-semibold text-ink-muted';
const TD = 'px-4 py-3.5 align-top text-sm';
const KIND: Record<WarehouseKind, string> = {
  AGENCY: 'De sucursal',
  SORTING_CENTER: 'Centro de clasificación',
  DEPOT: 'Depósito',
};

const load = async () => (await warehousesApi.list()).warehouses;

/** Almacenes (Fase 9.6a, maqueta aprobada; API de la 9.3): el de cada sucursal y los que agrega la empresa. */
export function WarehousesView({ canManage }: { canManage: boolean }) {
  const { data, error, reload } = useLoad(load);
  const [editing, setEditing] = useState<{ item: Warehouse | null } | null>(null);
  const [open, setOpen] = useState<Warehouse | null>(null);
  const [status, setStatus] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const toggleArchive = async (w: Warehouse) => {
    setBusy(w.id);
    setActionError(null);
    try {
      await (w.archived ? warehousesApi.restore(w.id) : warehousesApi.archive(w.id));
      await reload();
      setStatus(`${w.name} ${w.archived ? 'restaurado' : 'archivado'}`);
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHeader
        title="Almacenes"
        subtitle="Dónde está cada bulto"
        actions={
          canManage && (
            <button
              type="button"
              className={PRIMARY}
              disabled={!data}
              onClick={() => setEditing({ item: null })}
            >
              Agregar almacén
            </button>
          )
        }
      />
      <div className={PAGE_BODY}>
        <LiveStatus message={status} />
        {actionError && <Alert>{actionError}</Alert>}
        {error && <Alert>{error}</Alert>}
        {!data ? (
          !error && <Loading what="los almacenes" />
        ) : data.length === 0 ? (
          <Empty>Aún no hay almacenes. Cada sucursal que crees en Ubicaciones nace con el suyo.</Empty>
        ) : (
          <ScrollRegion label="Almacenes">
            <table className="w-full min-w-[46rem] border-collapse rounded-xl border border-divider bg-raised">
              <thead>
                <tr>
                  {['Almacén', 'Dónde', 'Tipo'].map((h) => (
                    <th key={h} scope="col" className={TH}>
                      {h}
                    </th>
                  ))}
                  <th scope="col" className={`${TH} text-right`}>
                    Bultos
                  </th>
                  <th scope="col" className={TH}>
                    <span className="sr-only">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.map((w) => (
                  <tr key={w.id} className="border-t border-divider">
                    <th scope="row" className={`${TD} text-left font-normal`}>
                      <span className="flex flex-col items-start gap-1">
                        <span className="text-[0.9375rem] font-semibold">{w.name}</span>
                        <span className="text-[0.8125rem] text-ink-muted">{w.code}</span>
                        {w.archived && <Chip tone="none">Archivado</Chip>}
                      </span>
                    </th>
                    <td className={TD}>{w.locationName}</td>
                    <td className={TD}>{KIND[w.kind]}</td>
                    <td className={`${TD} text-right tabular-nums`}>{w.packages}</td>
                    <td className={`${TD} text-right whitespace-nowrap`}>
                      {w.packages > 0 && (
                        <button
                          type="button"
                          className={ROW_ACTION}
                          aria-label={`Ver bultos de ${w.name}`}
                          onClick={() => setOpen(w)}
                        >
                          Ver bultos
                        </button>
                      )}
                      {canManage && !w.archived && (
                        <button
                          type="button"
                          className={ROW_ACTION}
                          aria-label={`Renombrar ${w.name}`}
                          onClick={() => setEditing({ item: w })}
                        >
                          Renombrar
                        </button>
                      )}
                      {canManage && w.kind !== 'AGENCY' && (
                        <button
                          type="button"
                          className={ROW_ACTION}
                          disabled={busy === w.id}
                          aria-label={`${w.archived ? 'Restaurar' : 'Archivar'} ${w.name}`}
                          onClick={() => void toggleArchive(w)}
                        >
                          {w.archived ? 'Restaurar' : 'Archivar'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollRegion>
        )}
        <p className="text-sm leading-5 text-ink-muted">
          El almacén de una sucursal nace y se archiva con ella. No se archiva un almacén con bultos o con
          traslados abiertos.
        </p>
        {open && <Packages key={open.id} warehouse={open} />}
      </div>
      {editing && (
        <WarehouseDialog
          item={editing.item}
          onClose={() => setEditing(null)}
          onSaved={async (name) => {
            setEditing(null);
            await reload();
            setStatus(`Almacén ${name} guardado`);
          }}
        />
      )}
    </>
  );
}

/** Los que se pueden cargar: los que ya van en un traslado abierto no aparecen. */
function Packages({ warehouse }: { warehouse: Warehouse }) {
  const { data, error } = useLoad(async () => (await warehousesApi.packages(warehouse.id)).packages);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <section aria-labelledby="w-pk" className={CARD}>
      <h2 id="w-pk" ref={title} tabIndex={-1} className={CARD_TITLE}>
        Bultos en {warehouse.name}
      </h2>
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Loading what="los bultos" />}
      {data?.length === 0 && <Empty>Todos sus bultos están en la carga de un traslado.</Empty>}
      {data && data.length > 0 && (
        <>
          <p className="text-sm text-ink-muted">
            {data.length === 1 ? '1 bulto' : `${data.length} bultos`} sin traslado, los más antiguos primero.
          </p>
          <ScrollRegion label={`Bultos en ${warehouse.name}`}>
            <table className="w-full min-w-[34rem] border-collapse text-sm">
              <thead>
                <tr className="bg-canvas">
                  <th scope="col" className={TH}>
                    Bulto
                  </th>
                  <th scope="col" className={TH}>
                    Va a
                  </th>
                  <th scope="col" className={`${TH} text-right`}>
                    Peso
                  </th>
                  <th scope="col" className={TH}>
                    Medidas
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.map((p) => (
                  <tr key={p.packageId} className="border-t border-divider">
                    <th scope="row" className={`${TD} text-left font-semibold whitespace-nowrap`}>
                      {p.label}
                    </th>
                    <td className={TD}>
                      {p.destination.name}, {p.destination.locationName}
                    </td>
                    <td className={`${TD} text-right whitespace-nowrap tabular-nums`}>
                      {trimZeros(p.weightKg)} kg
                    </td>
                    <td className={TD}>
                      <Chip tone={p.measured ? 'ok' : 'warn'}>{p.measured ? 'Sí' : 'Faltan'}</Chip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollRegion>
        </>
      )}
    </section>
  );
}

function WarehouseDialog({
  item,
  onClose,
  onSaved,
}: {
  item: Warehouse | null;
  onClose: () => void;
  onSaved: (name: string) => Promise<void>;
}) {
  const places = useLoad(async () => (item ? null : warehousesApi.places()));
  const [name, setName] = useState(item?.name ?? '');
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [kind, setKind] = useState<'DEPOT' | 'SORTING_CENTER'>('DEPOT');
  const [where, setWhere] = useState<'LOCATION' | 'BRANCH'>('LOCATION');
  const [place, setPlace] = useState('');
  const { busy, error, submit } = useSubmit(onSaved);
  const save = submit(() =>
    item
      ? warehousesApi.rename(item.id, name)
      : warehousesApi.create({
          code,
          name,
          kind,
          branchId: where === 'BRANCH' ? place : null,
          locationId: where === 'LOCATION' ? place : null,
        }),
  );
  return (
    <Dialog
      title={item ? `Renombrar ${item.name}` : 'Agregar almacén'}
      description={item ? `${item.code} (no cambia).` : 'El código no cambia después.'}
      onRequestClose={onClose}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          const parsed = item ? null : WarehouseCodeSchema.safeParse(code);
          const bad =
            parsed && !parsed.success
              ? (parsed.error.issues[0]?.message ?? 'Revisa el código')
              : parsed && parsed.data.startsWith('ALM-')
                ? 'ALM- es de los almacenes de sucursal'
                : null;
          setCodeError(bad);
          if (bad) {
            e.preventDefault();
            return;
          }
          void save(e);
        }}
      >
        {error && <Alert>{error}</Alert>}
        {places.error && <Alert>{places.error}</Alert>}
        <Input
          label="Nombre"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          minLength={2}
          maxLength={100}
        />
        {!item && (
          <>
            <Input
              label="Código"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 16))}
              required
              autoComplete="off"
              error={codeError}
              hint="Hasta 16 letras, números o guiones."
            />
            <Select label="Tipo" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="DEPOT">Depósito</option>
              <option value="SORTING_CENTER">Centro de clasificación</option>
            </Select>
            <Select
              label="Está en"
              value={where}
              onChange={(e) => {
                setWhere(e.target.value as typeof where);
                setPlace('');
              }}
            >
              <option value="LOCATION">Una ubicación</option>
              <option value="BRANCH">Una sucursal</option>
            </Select>
            <Select
              label={where === 'BRANCH' ? 'Sucursal' : 'Ubicación'}
              value={place}
              onChange={(e) => setPlace(e.target.value)}
              required
            >
              <option value="">Elige</option>
              {where === 'BRANCH'
                ? places.data?.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}, {b.locationName}
                    </option>
                  ))
                : places.data?.locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
            </Select>
          </>
        )}
        <DialogActions busy={busy} label={item ? 'Guardar nombre' : 'Agregar'} onCancel={onClose} />
      </form>
    </Dialog>
  );
}
