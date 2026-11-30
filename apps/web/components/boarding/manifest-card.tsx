'use client';

import type { BoardingView, ManifestSummary } from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Select, Success } from '@yebo/ui/form';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CARD, CARD_TITLE, Chip, Empty, Loading, ROW_ACTION } from '@/components/panel/kit';
import { CREW_ROLE, boardingStops, parseCrew, type CrewDraft } from '@/lib/boarding-draft';
import { manifestsApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';
import { fmtInstant } from './boarding-kit';

const MAX_CREW = 20;

/** Manifiesto de pasajeros (8.5): tripulación, emisión por versiones y las ya emitidas. */
export function ManifestCard({ view }: { view: BoardingView }) {
  const { trip, stops } = view;
  const blank = useCallback(
    (): CrewDraft => ({ name: '', role: trip.modality === 'RIVER' ? 'CAPTAIN' : 'DRIVER', license: '' }),
    [trip.modality],
  );
  const [list, setList] = useState<ManifestSummary[] | null>(null);
  const [scope, setScope] = useState('');
  const [crew, setCrew] = useState<CrewDraft[]>(() => [blank()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<string | null>(null);

  const load = useCallback(async () => setList((await manifestsApi.list(trip.id)).manifests), [trip.id]);
  useEffect(() => {
    load().catch((e: unknown) => setError(errorMessage(e)));
  }, [load]);

  const stopSeq = scope === '' ? null : Number(scope);
  const next = Math.max(0, ...(list ?? []).filter((m) => m.stopSeq === stopSeq).map((m) => m.version)) + 1;
  const name = (seq: number | null) => (seq === null ? 'Todo el viaje' : `Suben en ${stops[seq]?.name}`);
  const set = (i: number, over: Partial<CrewDraft>) =>
    setCrew((rows) => rows.map((r, n) => (n === i ? { ...r, ...over } : r)));
  const issuable = trip.status === 'OPEN_FOR_SALE' || trip.status === 'DEPARTED' || trip.status === 'ARRIVED';

  const issue = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseCrew(crew);
    if ('error' in parsed) return setError(parsed.error);
    setBusy(true);
    setError(null);
    setIssued(null);
    try {
      const m = await manifestsApi.issue(trip.id, { stopSeq, crew: parsed });
      setIssued(`${name(m.stopSeq)}, versión ${m.version}: emitido.`);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="h-manifest" className={CARD}>
      <h2 id="h-manifest" className={CARD_TITLE}>
        Manifiesto de pasajeros
      </h2>
      {error && <Alert>{error}</Alert>}
      {issued && <Success>{issued}</Success>}
      {issuable && (
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => void issue(e)}>
          <Select label="Alcance" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="">Todo el viaje</option>
            {boardingStops(stops).map((s) => (
              <option key={s.seq} value={s.seq}>
                {name(s.seq)}
              </option>
            ))}
          </Select>
          <fieldset className="flex flex-col gap-4">
            <legend className="pb-2 text-[0.9375rem] font-bold">Tripulación</legend>
            {crew.map((row, i) => (
              <div
                key={i}
                role="group"
                aria-label={`Tripulante ${i + 1}`}
                className="flex flex-col gap-3 border-t border-divider pt-3 first:border-t-0 first:pt-0"
              >
                <Input
                  label="Nombre"
                  value={row.name}
                  maxLength={160}
                  autoComplete="off"
                  onChange={(e) => set(i, { name: e.target.value })}
                />
                <div className="grid grid-cols-[1.5fr_1fr] gap-3">
                  <Select
                    label="Cargo"
                    value={row.role}
                    onChange={(e) => set(i, { role: e.target.value as CrewDraft['role'] })}
                  >
                    {Object.entries(CREW_ROLE).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </Select>
                  <Input
                    label="Licencia"
                    value={row.license}
                    maxLength={40}
                    autoComplete="off"
                    onChange={(e) => set(i, { license: e.target.value })}
                  />
                </div>
                {crew.length > 1 && (
                  <button
                    type="button"
                    className={`${ROW_ACTION} self-start`}
                    aria-label={`Quitar al tripulante ${i + 1}`}
                    onClick={() => setCrew((rows) => rows.filter((_, n) => n !== i))}
                  >
                    Quitar
                  </button>
                )}
              </div>
            ))}
            {crew.length < MAX_CREW && (
              <button
                type="button"
                className={`${SECONDARY} self-start`}
                onClick={() => setCrew((rows) => [...rows, { ...blank(), role: 'CREW' }])}
              >
                Agregar tripulante
              </button>
            )}
          </fieldset>
          <button
            type="submit"
            className={PRIMARY}
            disabled={busy || list === null}
            aria-busy={busy || undefined}
          >
            {busy ? 'Emitiendo…' : `Emitir versión ${next}`}
          </button>
          <p className="text-sm text-ink-muted">
            Lleva los documentos completos. Emitirlo o verlo queda en el registro de accesos. No incluye la
            marca de gestante.
          </p>
        </form>
      )}
      {list === null ? (
        !error && <Loading what="los manifiestos" />
      ) : list.length === 0 ? (
        <Empty>Aún no se emitió ninguno.</Empty>
      ) : (
        <ul aria-label="Manifiestos emitidos" className="flex flex-col">
          {list.map((m) => (
            <li
              key={m.id}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-divider py-2.5"
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-bold">
                  {name(m.stopSeq)} · versión {m.version}
                </span>
                <span className="text-sm text-ink-muted">
                  {m.passengerCount} {m.passengerCount === 1 ? 'pasajero' : 'pasajeros'} ·{' '}
                  {fmtInstant(m.issuedAt)}
                  {m.issuedBy && `, ${m.issuedBy}`}
                </span>
              </span>
              <span className="flex flex-wrap items-center gap-2">
                <Chip tone={m.current ? 'ok' : 'none'}>{m.current ? 'Vigente' : 'Reemplazada'}</Chip>
                <Link
                  href={`/panel/manifiestos/${m.id}`}
                  className={ROW_ACTION}
                  aria-label={`Ver e imprimir: ${name(m.stopSeq)}, versión ${m.version}`}
                >
                  Ver e imprimir
                </Link>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
