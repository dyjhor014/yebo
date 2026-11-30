'use client';

import type { Manifest } from '@yebo/contracts';
import { Alert, PRIMARY, SECONDARY, ScrollRegion, Warning } from '@yebo/ui/form';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { isoToLocal } from '@/components/equipment/equipment-kit';
import { Loading, PAGE_BODY, PageHeader } from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { BrandLogo, EXACT } from '@/components/ticket/ticket-parts';
import { CREW_ROLE, manifestRows, manifestTotal } from '@/lib/boarding-draft';
import { manifestsApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';
import { docShort, ticketDay, ticketTime } from '@/lib/ticket-format';

const when = (iso: string): string => {
  const local = isoToLocal(iso);
  return `${ticketDay(local, { weekday: false })}, ${ticketTime(local)}`;
};
/** Solo lo que es seguro dentro de una cadena CSS (va en el pie de cada página). */
const css = (text: string): string => text.replace(/[^\p{L}\p{N} .,·–-]/gu, '');

/** Manifiesto emitido (8.6c): vista previa e impresión en A4 horizontal, con las páginas que haga falta. */
export function ManifestView({ id }: { id: string }) {
  const { can } = usePanel();
  const [m, setM] = useState<Manifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Cada consulta queda en el registro de accesos: se pide una sola vez. */
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (asked.current === id) return;
    asked.current = id;
    manifestsApi
      .get(id)
      .then(setM)
      .catch((e: unknown) => setError(errorMessage(e)));
  }, [id]);
  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="Manifiesto de pasajeros"
          subtitle={
            m
              ? `${m.content.trip.code} · versión ${m.version}`
              : 'Con los documentos completos de los pasajeros'
          }
          actions={
            m && (
              <>
                {can('boarding.manage') && (
                  <Link href={`/panel/embarque/${m.tripId}`} className={SECONDARY}>
                    Ver el embarque
                  </Link>
                )}
                <button type="button" className={PRIMARY} onClick={() => window.print()}>
                  Imprimir o guardar PDF
                </button>
              </>
            )
          }
        />
      </div>
      <div className={`${PAGE_BODY} max-w-none print:gap-0 print:p-0`}>
        {error && <Alert>{error}</Alert>}
        {!m && !error && <Loading what="el manifiesto" />}
        {m && (
          <>
            {!m.current && (
              <div className="print:hidden">
                <Warning>Esta versión quedó reemplazada por otra más nueva.</Warning>
              </div>
            )}
            <div className="print:hidden">
              <ScrollRegion label="Vista previa de la impresión">
                <div className="w-max min-w-full bg-ink/10 p-4">
                  <div className="mx-auto w-[297mm] bg-white p-[12mm]">
                    <Sheet m={m} />
                  </div>
                </div>
              </ScrollRegion>
            </div>
            <div className="hidden print:block">
              <style>{`@page{size:A4 landscape;margin:12mm 12mm 14mm;@bottom-left{content:"${css(
                m.content.trip.code,
              )} · versión ${m.version}${m.current ? '' : ' · reemplazada'}";font:11px sans-serif}@bottom-right{content:"Página " counter(page) " de " counter(pages);font:11px sans-serif}}@media print{html,body{background:#fff!important}}`}</style>
              <Sheet m={m} />
            </div>
          </>
        )}
      </div>
    </>
  );
}

const CELL = 'border border-[#101d2b] px-2 py-1.5 align-top break-words';

function Sheet({ m }: { m: Manifest }) {
  const { company, trip, vehicle, crew, passengers } = m.content;
  const signer = trip.modality === 'RIVER' ? 'capitán o patrón' : 'conductor';
  return (
    <article
      aria-label={`Manifiesto, versión ${m.version}`}
      className={`flex flex-col gap-4 bg-white text-[13px] leading-[19px] text-[#101d2b] ${EXACT}`}
    >
      <header className="flex items-center justify-between gap-6">
        <div className="min-w-0">
          <h2 className="font-display text-2xl leading-[30px] font-extrabold">Manifiesto de pasajeros</h2>
          <p className="mt-1 text-[15px] leading-5">
            <strong>{company.legalName}</strong> · RUC {company.taxId}
          </p>
        </div>
        <p className="shrink-0 text-right text-[15px] leading-5">
          <strong>
            Versión {m.version}
            {!m.current && ' · reemplazada'}
          </strong>
          <br />
          Emitido el {when(m.issuedAt)}
          {m.issuedBy && (
            <>
              <br />
              por {m.issuedBy}
            </>
          )}
        </p>
      </header>
      <dl className="grid grid-cols-4 gap-x-5 gap-y-2 border-t-2 border-b border-[#101d2b] py-2.5 text-sm">
        {(
          [
            ['Viaje', trip.code],
            ['Ruta', trip.route],
            [
              trip.stop ? `Suben en ${trip.stop.name}, salida programada` : 'Salida programada',
              when(trip.plannedDepartureAt),
            ],
            ['Unidad y matrícula', vehicle ? `${vehicle.name} · ${vehicle.registration}` : 'Sin unidad'],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt>{label}</dt>
            <dd className="font-bold [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
        <div className="col-span-4">
          <dt>Tripulación</dt>
          <dd className="font-bold">
            {crew.length === 0
              ? 'Sin registrar'
              : crew
                  .map((c) =>
                    [c.name, CREW_ROLE[c.role].toLowerCase(), c.license && `licencia ${c.license}`]
                      .filter(Boolean)
                      .join(', '),
                  )
                  .join('; ')}
          </dd>
        </div>
      </dl>
      <table className="w-full table-fixed border-collapse text-left text-[13px]">
        <thead>
          <tr>
            {[
              ['N.º', 'w-[4.5%]'],
              ['Apellidos y nombres', 'w-[21%]'],
              ['Documento', 'w-[12%]'],
              ['Nac.', 'w-[5.5%]'],
              ['Sexo', 'w-[5%]'],
              ['Edad', 'w-[5%]'],
              ['Origen', 'w-[10.5%]'],
              ['Destino', 'w-[10.5%]'],
              ['Lugar', 'w-[8%]'],
              ['Menor: acompañante y autorización', 'w-[18%]'],
            ].map(([label, width]) => (
              <th key={label} scope="col" className={`${CELL} font-bold ${width}`}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {manifestRows(passengers).map((r) => (
            <tr key={r.n} className="break-inside-avoid">
              <td className={`${CELL} whitespace-nowrap`}>{r.n}</td>
              <td className={CELL}>{r.name}</td>
              <td className={CELL}>
                {docShort(r.docType)} {r.docNumber}
              </td>
              <td className={CELL}>{r.nationality}</td>
              <td className={CELL}>{r.sex}</td>
              <td className={CELL}>{r.age}</td>
              <td className={CELL}>{r.origin}</td>
              <td className={CELL}>{r.destination}</td>
              <td className={CELL}>{r.place}</td>
              <td className={CELL}>{r.minor}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex break-inside-avoid flex-col gap-4">
        <p className="text-sm">Total: {manifestTotal(passengers)}.</p>
        <div className="mt-14 flex items-end justify-between gap-6 text-sm">
          <span className="w-72 border-t border-[#101d2b] pt-1.5">Firma del {signer}</span>
          <BrandLogo size={30} name="#101d2b" />
        </div>
      </div>
    </article>
  );
}
