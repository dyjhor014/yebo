'use client';

import type { CargoManifestSummary, TripCargo } from '@yebo/contracts';
import { Alert, PRIMARY, SECONDARY, ScrollRegion, Select, Success } from '@yebo/ui/form';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Chip, Empty, Loading, ROW_ACTION, useLoad } from '@/components/panel/kit';
import { kilos, renglones } from '@/lib/cargo-format';
import {
  allLines,
  cargoName,
  cargoPlace,
  cargoState,
  cargoTables,
  leaving,
  linesKilos,
  namesOf,
  stopAt,
  weightBars,
} from '@/lib/cargo-trip';
import { cargoApi } from '@/lib/panel-api';
import { when } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { OccupancyBars } from './occupancy-bars';

/** Los pedidos de carga del viaje (Fase 10.5c): lo que sube en las paradas por salir y lo que va a bordo. */
export function TripCargoTables({ cargo }: { cargo: TripCargo }) {
  const tables = cargoTables(cargo);
  if (tables.length === 0)
    return <p className="text-sm text-ink-muted">Este viaje no lleva pedidos de carga.</p>;
  return (
    <>
      {tables.map((t) => {
        const title = `${t.side === 'load' ? 'Suben' : 'Bajan'} en ${t.stop}`;
        return (
          <ScrollRegion key={t.key} label={title}>
            <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
              <caption className="pb-2 text-left text-sm text-ink-muted">{title}</caption>
              <thead>
                <tr className="bg-canvas">
                  <th scope="col" className="px-3 py-2.5">
                    Carga
                  </th>
                  {t.side === 'load' && (
                    <th scope="col" className="px-3 py-2.5">
                      Baja en
                    </th>
                  )}
                  <th scope="col" className="px-3 py-2.5 text-right">
                    Peso
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    Lugar
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    Estado
                  </th>
                </tr>
              </thead>
              <tbody>
                {t.lines.map((l) => {
                  const state = cargoState(cargo, l);
                  return (
                    <tr key={l.assignmentId} className="border-t border-divider">
                      <th scope="row" className="px-3 py-1.5 font-normal">
                        <Link
                          href={`/panel/pedidos?pedido=${l.orderId}`}
                          className="inline-flex min-h-11 items-center font-bold whitespace-nowrap underline underline-offset-4"
                        >
                          {l.orderLabel}
                        </Link>
                        <span className="block text-ink-muted [overflow-wrap:anywhere]">{cargoName(l)}</span>
                      </th>
                      {t.side === 'load' && <td className="px-3 py-2.5">{stopAt(cargo, l.toSeq)?.name}</td>}
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">{kilos(l.totalWeightKg)}</td>
                      <td className="px-3 py-2.5">{cargoPlace(l)}</td>
                      <td className="px-3 py-2.5">
                        <Chip tone={state.tone}>{state.label}</Chip>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ScrollRegion>
        );
      })}
      <OccupancyBars bars={weightBars(cargo)} label="Ocupación de las zonas de carga" />
    </>
  );
}

/** Lo que pierde su lugar al registrar la salida, dicho antes de confirmarla. */
export function LeftBehind({ out }: { out: ReturnType<typeof leaving> }) {
  if (out.left.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-warning-surface px-3 py-2.5 text-sm text-warning">
      {out.unloaded.length > 0 && <p>Sin cargar: {namesOf(out.unloaded)}.</p>}
      {out.pending.length > 0 && <p>Sin aprobar: {namesOf(out.pending)}.</p>}
      <p>
        {out.left.length === 1
          ? 'Pierde su lugar y su pedido vuelve a esperar viaje.'
          : 'Pierden su lugar y sus pedidos vuelven a esperar viaje.'}{' '}
        Deshacer la salida no se lo devuelve.
      </p>
    </div>
  );
}

/** La carga que sale con los pasajeros, en la confirmación de «Embarque» (10.5d). Se lee al abrirla. */
export function CargoOnDeparture({ tripId, seq }: { tripId: string; seq: number }) {
  const { data, error } = useLoad(useCallback(() => cargoApi.onTrip(tripId), [tripId]));
  if (error)
    return <Alert>No se pudo revisar la carga de este viaje. Mírala en «Salidas» antes de confirmar.</Alert>;
  if (!data) return <Loading what="la carga" />;
  const out = leaving(data, seq);
  if (out.going.length + out.left.length === 0) return null;
  return (
    <>
      <p className="text-[0.9375rem]">
        {out.going.length === 0
          ? 'No sale ningún pedido de carga desde aquí.'
          : `${out.going.length === 1 ? 'Sale' : 'Salen'} ${renglones(out.going.length)} de carga: ${linesKilos(out.going)}.`}
      </p>
      <LeftBehind out={out} />
      {out.left.length > 0 && (
        <Link href={`/panel/salidas?viaje=${tripId}`} className={`${SECONDARY} self-start`}>
          Ver la carga en Salidas
        </Link>
      )}
    </>
  );
}

/** El manifiesto de carga y vehículos del viaje: emitir una versión y ver las ya emitidas. */
export function CargoManifests({ cargo }: { cargo: TripCargo }) {
  const { id } = cargo.trip;
  const [list, setList] = useState<CargoManifestSummary[] | null>(null);
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<CargoManifestSummary | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => setList((await cargoApi.manifests(id)).manifests), [id]);
  useEffect(() => {
    load().catch((e: unknown) => setError(errorMessage(e)));
  }, [load]);
  useEffect(() => {
    if (open) title.current?.focus();
  }, [open]);

  const name = (seq: number | null) => (seq === null ? 'Todo el viaje' : (stopAt(cargo, seq)?.name ?? ''));
  const ready = allLines(cargo).filter((l) => l.status === 'CONFIRMED');
  const boarding = cargo.stops.filter((s) => ready.some((l) => l.fromSeq === s.seq));
  const stopSeq = scope === '' ? null : Number(scope);
  const listed = ready.filter((l) => stopSeq === null || l.fromSeq === stopSeq).length;
  const next = Math.max(0, ...(list ?? []).filter((m) => m.stopSeq === stopSeq).map((m) => m.version)) + 1;
  const close = () => {
    setOpen(false);
    setError(null);
    requestAnimationFrame(() => opener.current?.focus());
  };

  const issue = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const m = await cargoApi.issueManifest(id, stopSeq);
      setIssued(m);
      await load().catch(() => undefined);
      close();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="h-cargo-manifest" className="flex flex-col gap-3">
      <h3 id="h-cargo-manifest" className="pt-2 text-[0.9375rem] font-bold">
        Manifiesto de carga y vehículos
      </h3>
      {issued && (
        <Success>
          {name(issued.stopSeq)}, versión {issued.version}: emitido.
        </Success>
      )}
      {!open && error && <Alert>{error}</Alert>}
      {!open && (
        <button
          ref={opener}
          type="button"
          className={`${SECONDARY} self-start`}
          disabled={ready.length === 0 || list === null}
          onClick={() => {
            // Primero, lo que sube donde está el viaje: es lo que pide la autoridad al salir.
            const here = boarding.find((s) => !s.departedAt);
            setScope(here ? String(here.seq) : '');
            setIssued(null);
            setOpen(true);
          }}
        >
          Emitir manifiesto
        </button>
      )}
      {open && (
        <form
          aria-labelledby="h-issue"
          onSubmit={(e) => void issue(e)}
          onKeyDown={(e) => e.key === 'Escape' && !busy && close()}
          className="flex flex-col gap-3 rounded-[0.625rem] border-2 border-ink bg-raised p-4"
        >
          <h4 ref={title} id="h-issue" tabIndex={-1} className="text-base font-bold outline-none">
            Emitir el manifiesto de carga
          </h4>
          <Select label="De qué parada" value={scope} onChange={(e) => setScope(e.target.value)}>
            {boarding.map((s) => (
              <option key={s.seq} value={s.seq}>
                {s.name} · lo que sube ahí
              </option>
            ))}
            <option value="">Todo el viaje</option>
          </Select>
          <p className="text-[0.9375rem]">
            Lista <strong>{renglones(listed)}</strong> {listed === 1 ? 'confirmado' : 'confirmados'}. Trae los
            documentos completos de remitentes y consignatarios.
          </p>
          <p className="text-sm text-ink-muted">
            Cada vez que alguien lo emite o lo abre queda registrado. Uno nuevo reemplaza al anterior, que se
            conserva.
          </p>
          {error && <Alert>{error}</Alert>}
          <div className="flex flex-wrap gap-3">
            <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
              {busy ? 'Emitiendo…' : `Emitir versión ${next}`}
            </button>
            <button type="button" className={SECONDARY} disabled={busy} onClick={close}>
              Volver
            </button>
          </div>
        </form>
      )}
      {list === null ? (
        !error && <Loading what="los manifiestos" />
      ) : list.length === 0 ? (
        <Empty>
          {ready.length === 0
            ? 'Se puede emitir cuando el viaje lleve carga confirmada.'
            : 'Aún no se emitió ninguno.'}
        </Empty>
      ) : (
        <ul aria-label="Manifiestos de carga emitidos" className="flex flex-col">
          {list.map((m) => {
            const what = `${name(m.stopSeq)}, versión ${m.version}`;
            return (
              <li
                key={m.id}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-divider py-2.5"
              >
                <span className="flex min-w-0 flex-col gap-0.5 text-sm">
                  <span className="text-[0.9375rem] font-bold">{what}</span>
                  <span className="text-ink-muted">
                    {[when(m.issuedAt), m.issuedBy, renglones(m.lineCount)].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <Chip tone={m.current ? 'ok' : 'none'}>{m.current ? 'Vigente' : 'Reemplazada'}</Chip>
                  <Link
                    href={`/panel/salidas/manifiesto/${m.id}`}
                    className={ROW_ACTION}
                    aria-label={`Ver e imprimir: ${what}`}
                  >
                    Ver e imprimir
                  </Link>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
