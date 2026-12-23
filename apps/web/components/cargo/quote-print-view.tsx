'use client';

import {
  CARGO_ITEM_KIND_NAME,
  type CargoDesk,
  type CargoItem,
  type CargoOrder,
  type CargoQuote,
} from '@yebo/contracts';
import { Alert, PRIMARY, SECONDARY, ScrollRegion, Warning } from '@yebo/ui/form';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Loading, PAGE_BODY, PageHeader, fmtDate } from '@/components/panel/kit';
import { BrandLogo, EXACT, LINE, MUTED } from '@/components/ticket/ticket-parts';
import { kilos, money, quotePhase, sizeM } from '@/lib/cargo-format';
import { cargoApi } from '@/lib/panel-api';
import { fullName, onDay } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';

/** Una versión de la cotización en A4, con su vista previa (Fase 10.5a, maqueta aprobada). */
export function QuotePrintView() {
  const query = useSearchParams();
  const id = query.get('pedido') ?? '';
  const version = Number(query.get('version'));
  const [data, setData] = useState<{ o: CargoOrder; company: CargoDesk['company'] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    Promise.all([cargoApi.get(id), cargoApi.desk()])
      .then(([o, desk]) => active && setData({ o, company: desk.company }))
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [id]);
  const q = data?.o.quotes.find((x) => x.version === version);
  const sheet = data && q && <QuoteSheet o={data.o} q={q} company={data.company} />;
  const valid = q?.phase === 'SENT' || q?.phase === 'ACCEPTED';
  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="Cotización"
          subtitle={data ? `Pedido ${data.o.label}${q ? ` · versión ${q.version}` : ''}` : 'Pedido de carga'}
          actions={
            <Link href={`/panel/pedidos?pedido=${id}`} className={SECONDARY}>
              Ver el pedido
            </Link>
          }
        />
      </div>
      <div className={`${PAGE_BODY} max-w-[80rem] print:max-w-none print:gap-0 print:p-0`}>
        {error && <Alert>{error}</Alert>}
        {!data && !error && <Loading what="la cotización" />}
        {data && !q && <Alert>Ese pedido no tiene esa versión de la cotización.</Alert>}
        {sheet && q && (
          <>
            {!valid && (
              <div className="print:hidden">
                <Warning>{quotePhase(q, data.o.quotes[0], fmtDate)}. La hoja lo dice arriba.</Warning>
              </div>
            )}
            <div className="print:hidden">
              <button type="button" className={PRIMARY} onClick={() => window.print()}>
                Imprimir o guardar PDF
              </button>
            </div>
            <p className="text-sm text-ink-muted print:hidden">
              En la ventana de impresión: A4 y escala al 100 %. Para el PDF, elige «Guardar como PDF».
            </p>
            <div className="print:hidden">
              <ScrollRegion label="Vista previa de la impresión">
                <div className="w-max min-w-full bg-ink/10 p-4">{sheet}</div>
              </ScrollRegion>
            </div>
            <div className="hidden print:block">{sheet}</div>
          </>
        )}
      </div>
    </>
  );
}

function Datum({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className={`text-[13px] leading-tight font-semibold ${MUTED}`}>{label}</dt>
      <dd className="text-base leading-snug font-semibold break-words">{children}</dd>
    </div>
  );
}

/** «Camión Volvo FMX blanco, placa ABC-123» o la descripción, con su cantidad. */
const whole = (l: CargoItem) =>
  l.vehicle
    ? `${CARGO_ITEM_KIND_NAME[l.kind]} ${l.vehicle.brand} ${l.vehicle.model} ${l.vehicle.color.toLowerCase()}, placa ${l.vehicle.plate}`
    : `${l.description}${l.quantity > 1 ? `, ${l.quantity} unidades` : ''}`;

/**
 * Nunca lleva documentos ni teléfonos. El cliente ve solo el total final (F10-Q4). Con términos largos sigue en otra
 * hoja: los márgenes los pone `@page`, no la hoja.
 */
function QuoteSheet({ o, q, company }: { o: CargoOrder; q: CargoQuote; company: CargoDesk['company'] }) {
  const valid = q.phase === 'SENT' || q.phase === 'ACCEPTED';
  const each = o.lines.some((l) => l.quantity > 1);
  return (
    <>
      <style>{`@page{size:A4;margin:15mm}@media print{html,body{background:#fff!important}}`}</style>
      <article
        aria-label={`Cotización ${o.label}, versión ${q.version}`}
        className={`mx-auto box-border flex min-h-[296mm] w-[210mm] flex-col gap-7 bg-white p-[15mm] text-base leading-6 text-[#101d2b] print:min-h-[265mm] print:w-auto print:p-0 ${EXACT}`}
      >
        <header className="flex items-center justify-between gap-6 border-b-2 border-[#101d2b] pb-5">
          <BrandLogo size={40} name="#101d2b" />
          <span className="min-w-0 text-right text-sm break-words">
            <strong className="block font-display text-lg font-extrabold">{company.legalName}</strong>
            RUC {company.taxId}
          </span>
        </header>
        <div className="flex items-end justify-between gap-6">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className="font-display text-[29px] leading-tight font-extrabold tracking-[-0.01em]">
              Cotización de carga
            </h2>
            <strong className="font-display text-[21px] leading-tight font-extrabold">
              {o.label} · versión {q.version}
            </strong>
          </div>
          <span className="shrink-0 text-right">
            Emitida el {onDay(q.issuedAt)}
            <strong className="block">Vale hasta el {fmtDate(q.validUntil)}</strong>
          </span>
        </div>
        {!valid && (
          <p className="border-2 border-[#101d2b] px-4 py-2.5 font-bold">
            Sin valor. {quotePhase(q, o.quotes[0], fmtDate)}.
          </p>
        )}
        <dl className="grid grid-cols-2 gap-x-8 gap-y-4">
          <Datum label="Sale de">
            {o.origin.name}, {o.origin.locationName}
          </Datum>
          <Datum label="Llega a">
            {o.destination.name}, {o.destination.locationName}
          </Datum>
          <Datum label="Remitente">{fullName(o.sender)}</Datum>
          <Datum label="Consignatario">{fullName(o.recipient)}</Datum>
        </dl>
        <table className="w-full border-collapse text-left text-[15px]">
          <thead>
            <tr className="border-b-2 border-[#101d2b]">
              <th scope="col" className="py-2 pr-2.5">
                N.º
              </th>
              <th scope="col" className="px-2.5 py-2">
                Qué se transporta
              </th>
              <th scope="col" className="px-2.5 py-2 text-right">
                Peso{each && ' por unidad'}
              </th>
              <th scope="col" className="py-2 pl-2.5">
                Medidas (largo × ancho × alto)
              </th>
            </tr>
          </thead>
          <tbody>
            {o.lines.map((l) => (
              <tr key={l.id} className={`break-inside-avoid border-b align-top ${LINE}`}>
                <td className="py-2 pr-2.5">{l.seq}</td>
                <td className="px-2.5 py-2 [overflow-wrap:anywhere]">{whole(l)}</td>
                <td className="px-2.5 py-2 text-right whitespace-nowrap">{kilos(l.unitWeightKg)}</td>
                <td className="py-2 pl-2.5 whitespace-nowrap">{sizeM(l.dimensions) ?? '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex break-inside-avoid items-center justify-between gap-6 border-b-2 border-[#101d2b] pb-4">
          <span className="text-lg font-bold">Total</span>
          <strong className="font-display text-[32px] leading-tight font-extrabold">{money(q.total)}</strong>
        </div>
        <div className="flex flex-col gap-4">
          {q.terms && (
            <div>
              <h3 className="font-display text-lg font-extrabold">Términos</h3>
              <p className="text-[15px] break-words whitespace-pre-line">{q.terms}</p>
            </div>
          )}
          <p className="text-[15px]">
            El peso y las medidas son los declarados por el remitente. Esta cotización no reserva espacio en
            un viaje: el espacio se asigna después de contratar.
          </p>
        </div>
        <footer className="mt-auto flex break-inside-avoid flex-col gap-8 pt-14 text-[15px]">
          <div className="grid grid-cols-2 gap-10">
            <span className="border-t border-[#101d2b] pt-2">Por la empresa</span>
            <span className="border-t border-[#101d2b] pt-2">
              Acepto la cotización
              <br />
              Nombre y documento
            </span>
          </div>
          <span className={`text-sm ${MUTED}`}>No es comprobante de pago.</span>
        </footer>
      </article>
    </>
  );
}
