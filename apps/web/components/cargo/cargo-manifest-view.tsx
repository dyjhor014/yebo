'use client';

import { CARGO_ITEM_KIND_NAME, type CargoManifest, type CargoManifestLine } from '@yebo/contracts';
import { Alert, PRIMARY, SECONDARY, ScrollRegion, Warning } from '@yebo/ui/form';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { isoToLocal } from '@/components/equipment/equipment-kit';
import { Loading, PAGE_BODY, PageHeader } from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { BrandLogo, EXACT } from '@/components/ticket/ticket-parts';
import { groups, kilos, renglones, sizeM, vehiculos } from '@/lib/cargo-format';
import { cargoApi } from '@/lib/panel-api';
import { docName, fullName } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { ticketDay, ticketTime } from '@/lib/ticket-format';

const at = (iso: string): string => {
  const local = isoToLocal(iso);
  return `${ticketDay(local, { weekday: false })}, ${ticketTime(local)}`;
};
/** Solo lo que es seguro dentro de una cadena CSS (va en el pie de cada página). */
const css = (text: string): string => text.replace(/[^\p{L}\p{N} .,·–-]/gu, '');

/** Manifiesto de carga y vehículos emitido (Fase 10.5c): vista previa e impresión en A4 horizontal. */
export function CargoManifestView({ id }: { id: string }) {
  const { can } = usePanel();
  const [m, setM] = useState<CargoManifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Cada consulta queda en el registro de accesos: se pide una sola vez. */
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (asked.current === id) return;
    asked.current = id;
    cargoApi
      .manifest(id)
      .then(setM)
      .catch((e: unknown) => setError(errorMessage(e)));
  }, [id]);
  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="Manifiesto de carga y vehículos"
          subtitle={
            m
              ? `${m.content.trip.code} · ${m.content.trip.stop?.name ?? 'todo el viaje'}, versión ${m.version}`
              : 'Con los documentos completos de remitentes y consignatarios'
          }
          actions={
            m && (
              <>
                {can('boarding.manage') && (
                  <Link href={`/panel/salidas?viaje=${m.tripId}`} className={SECONDARY}>
                    Volver a la carga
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

const CELL = 'px-1.5 py-2 align-top [overflow-wrap:anywhere]';
const number = (kg: string) => kilos(kg).replace(/\s*kg$/, '');

function Sheet({ m }: { m: CargoManifest }) {
  const { company, trip, vehicle, lines, totals } = m.content;
  return (
    <article
      aria-label={`Manifiesto de carga, versión ${m.version}`}
      className={`flex flex-col gap-4 bg-white text-[13px] leading-[19px] text-[#101d2b] ${EXACT}`}
    >
      <header className="flex items-start justify-between gap-6 border-b-2 border-[#101d2b] pb-3">
        <div className="min-w-0">
          <h2 className="font-display text-2xl leading-[30px] font-extrabold">
            Manifiesto de carga y vehículos
          </h2>
          <p className="mt-1 text-[15px] leading-5 font-semibold">
            {trip.stop?.name ?? 'Todo el viaje'} · versión {m.version}
            {!m.current && ' (reemplazada)'} · emitido el {at(m.issuedAt)}
            {m.issuedBy && `, por ${m.issuedBy}`}
          </p>
        </div>
        <p className="max-w-[40%] shrink-0 text-right text-sm leading-5">
          <strong className="text-base">{company.legalName}</strong>
          <br />
          RUC {company.taxId}
        </p>
      </header>
      <dl className="grid grid-cols-4 gap-x-5 text-sm">
        {(
          [
            ['Viaje', trip.code],
            ['Unidad y matrícula', vehicle ? `${vehicle.name} · ${vehicle.registration}` : 'Sin unidad'],
            ['Salida programada', at(trip.plannedDepartureAt)],
            ['Ruta', trip.route],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt>{label}</dt>
            <dd className="text-[15px] leading-5 font-bold [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      <table className="w-full table-fixed border-collapse text-left">
        <thead>
          <tr className="border-b-2 border-[#101d2b]">
            {(
              [
                ['Pedido', 'w-[12.5%]'],
                ['Qué lleva', 'w-[17%]'],
                ['Cant.', 'w-[5%] text-right'],
                ['Peso (kg)', 'w-[8%] text-right'],
                ['Medidas (m)', 'w-[12.5%]'],
                ['Remitente', 'w-[14%]'],
                ['Consignatario', 'w-[14%]'],
                ['Baja en', 'w-[8.5%]'],
                ['Lugar', 'w-[8.5%]'],
              ] as const
            ).map(([label, width]) => (
              <th key={label} scope="col" className={`${CELL} font-bold ${width}`}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <Row key={`${l.orderLabel}-${l.itemSeq}`} l={l} />
          ))}
        </tbody>
      </table>
      <div className="flex break-inside-avoid flex-col">
        <p className="flex flex-wrap gap-x-8 text-[15px] font-bold">
          <span>{renglones(totals.lines)}</span>
          <span>{totals.units === 1 ? '1 unidad' : `${groups(String(totals.units))} unidades`}</span>
          <span>{vehiculos(totals.vehicles)}</span>
          <span>{kilos(totals.weightKg)}</span>
        </p>
        <div className="mt-16 grid grid-cols-[1fr_1fr_auto] items-end gap-10 text-sm">
          <span className="border-t border-[#101d2b] pt-1.5">Responsable de la carga</span>
          <span className="border-t border-[#101d2b] pt-1.5">
            Responsable de {trip.modality === 'RIVER' ? 'la embarcación' : 'la unidad'}
          </span>
          <BrandLogo size={30} name="#101d2b" />
        </div>
        <p className="mt-3 text-xs">
          Contiene datos personales: úsalo solo para este viaje. Formato provisional, por confirmar con la
          autoridad.
        </p>
      </div>
    </article>
  );
}

function Row({ l }: { l: CargoManifestLine }) {
  const { lengthCm, widthCm, heightCm } = l;
  const size =
    lengthCm !== null && widthCm !== null && heightCm !== null
      ? sizeM({ lengthCm, widthCm, heightCm })?.replace(/\s*m$/, '')
      : null;
  const person = (p: CargoManifestLine['sender']) => (
    <>
      {fullName(p)}
      <br />
      {docName(p.docType)} {p.docNumber}
    </>
  );
  return (
    <tr className="break-inside-avoid border-b border-[#101d2b]/30">
      <td className={CELL}>
        <span className="whitespace-nowrap">{l.orderLabel}</span>
        <br />
        renglón {l.itemSeq}
      </td>
      <td className={CELL}>
        <strong>{l.vehicle ? `${CARGO_ITEM_KIND_NAME[l.kind]} ${l.vehicle.plate}` : l.description}</strong>
        <br />
        {l.vehicle
          ? [l.vehicle.brand, l.vehicle.model, l.vehicle.color.toLowerCase()].join(' ')
          : CARGO_ITEM_KIND_NAME[l.kind]}
        {l.vehicle?.vin && (
          <>
            <br />
            Chasis {l.vehicle.vin}
          </>
        )}
      </td>
      <td className={`${CELL} text-right`}>{groups(String(l.quantity))}</td>
      <td className={`${CELL} text-right whitespace-nowrap`}>{number(l.totalWeightKg)}</td>
      <td className={CELL}>{size ?? '—'}</td>
      <td className={CELL}>{person(l.sender)}</td>
      <td className={CELL}>{person(l.recipient)}</td>
      <td className={CELL}>{l.destination}</td>
      <td className={CELL}>{l.slots.join(', ') || l.zone}</td>
    </tr>
  );
}
