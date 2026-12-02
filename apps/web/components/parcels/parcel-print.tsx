import type { Shipment, ShipmentOptions, ShipmentPackage } from '@yebo/contracts';
import { useEffect, useRef, type ReactNode } from 'react';
import { BrandLogo, EXACT, LINE, MUTED, Qr } from '@/components/ticket/ticket-parts';
import { countedKg, kg, quoteText } from '@/lib/shipment-draft';
import { dayTime, fullName, onDay, payText, paysText, sheets, sizeText } from '@/lib/shipment-format';

/**
 * Etiquetas y constancia de una encomienda (9.6b, maqueta aprobada), en térmica de 80 mm y en A4. Nunca llevan la clave, el
 * documento ni el teléfono; el QR lleva solo el código (F9-Q9). Colores fijos: es un impreso.
 */
type Company = ShipmentOptions['company'];
const PX_PER_MM = 96 / 25.4;
/** Alto de la etiqueta de 80 mm. */
const LABEL_MM = 84;
/** Alto del rollo de la constancia mientras no se mide. */
const ROLL_MM = 190;

/** La página de impresión: tamaño de hoja y fondo blanco. */
function Page({ size }: { size: string }) {
  return <style>{`@page{size:${size};margin:0}@media print{html,body{background:#fff!important}}`}</style>;
}

export function LabelSheets({
  s,
  packages,
  company,
  format,
}: {
  s: Shipment;
  packages: ShipmentPackage[];
  company: Company;
  format: '80' | 'a4';
}) {
  if (format === '80') {
    return (
      <>
        <Page size={`80mm ${LABEL_MM}mm`} />
        {packages.map((p) => (
          <div
            key={p.id}
            className="mx-auto mb-6 w-max break-after-page bg-white last:break-after-auto print:mb-0"
          >
            <ParcelLabel s={s} p={p} company={company} className="h-[84mm] w-[80mm] p-[4mm]" />
          </div>
        ))}
      </>
    );
  }
  return (
    <>
      <Page size="A4" />
      {sheets(packages).map((sheet, i) => (
        <div
          key={i}
          className="mx-auto mb-6 grid h-[296mm] w-[210mm] break-after-page grid-cols-2 grid-rows-3 gap-[2mm] bg-white p-[6mm] last:break-after-auto print:mb-0"
        >
          {sheet.map((p) => (
            <ParcelLabel
              key={p.id}
              s={s}
              p={p}
              company={company}
              className="border border-dashed border-black p-[5mm]"
            />
          ))}
        </div>
      ))}
    </>
  );
}

/** Los nombres largos bajan de tamaño antes que cortarse. */
const fit = (text: string, sizes: [string, string, string]) =>
  text.length <= 12 ? sizes[0] : text.length <= 22 ? sizes[1] : sizes[2];

function ParcelLabel({
  s,
  p,
  company,
  className,
}: {
  s: Shipment;
  p: ShipmentPackage;
  company: Company;
  className: string;
}) {
  const { destination: to, origin: from } = s;
  return (
    <article
      aria-label={`Etiqueta ${p.label}`}
      className={`box-border flex min-w-0 flex-col gap-1.5 overflow-hidden bg-white text-black ${EXACT} ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <BrandLogo size={23} name="#000" mono />
        <strong className="line-clamp-2 min-w-0 text-right font-display text-[13px] leading-tight font-extrabold break-words">
          {company.tradeName}
        </strong>
      </div>
      <div className="border-t-2 border-black" />
      <div className="flex items-center gap-3">
        <Qr value={p.label} label={`QR del bulto ${p.label}`} className="size-[128px] shrink-0" />
        <div className="flex min-w-0 flex-col gap-1">
          <strong
            className={`line-clamp-3 font-display leading-[1.1] font-extrabold break-words ${fit(to.locationName, ['text-[28px]', 'text-xl', 'text-base'])}`}
          >
            {to.locationName}
          </strong>
          <span className="line-clamp-2 text-[13px] leading-tight font-bold break-words">
            {to.name} · {to.code}
          </span>
          <strong className="font-display text-xl leading-tight font-extrabold">
            {p.seq} de {s.packages.length}
          </strong>
        </div>
      </div>
      <strong className="font-display text-[17px] leading-tight font-extrabold whitespace-nowrap">
        {p.label}
      </strong>
      <dl className="grid grid-cols-[1.3fr_1fr] gap-x-3 gap-y-1.5">
        <LabelField label="Para">{fullName(s.recipient)}</LabelField>
        <LabelField label="Peso">{`${kg(p.weightKg)} kg`}</LabelField>
        <LabelField label="De">{`${from.locationName} · ${from.code}`}</LabelField>
        <LabelField label="Recibida">{onDay(s.receivedAt)}</LabelField>
      </dl>
    </article>
  );
}

function LabelField({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs leading-tight font-semibold">{label}</dt>
      <dd
        className={`line-clamp-2 leading-tight font-bold break-words ${children.length > 26 ? 'text-xs' : 'text-sm'}`}
      >
        {children}
      </dd>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Constancia
// ---------------------------------------------------------------------------------------------------------------

const place = (b: Shipment['origin']) => `${b.name}, ${b.locationName}`;
const deliveryNote = (s: Shipment) =>
  s.requiresPin
    ? 'Se entrega con la clave y el documento.'
    : 'Se entrega con el documento del destinatario o de quien autorice el remitente.';
const KEY_NOTE = 'No compartas la clave con la empresa ni por teléfono: dásela solo a quien recoge.';
/** Dónde seguirla: el sitio de la empresa (la página llega con la 9.6d). */
const trackingUrl = () => `${window.location.host}/seguimiento`;

function totalKg(s: Shipment): string {
  const grams = s.packages.reduce((n, p) => n + Math.round(Number(p.weightKg) * 1000), 0);
  return kg((grams / 1000).toFixed(3));
}
function billed(s: Shipment): string | null {
  const grams = s.quote.lines.reduce((n, l) => n + Math.round(Number(l.billedKg ?? 0) * 1000), 0);
  return grams > 0 ? `${kg((grams / 1000).toFixed(3))} kg` : null;
}
const payLabel = (s: Shipment) =>
  s.cancellation
    ? 'Anulada'
    : s.sale
      ? 'Total pagado'
      : s.paymentMode === 'DESTINATION'
        ? 'Por cobrar al recoger'
        : 'Total';

export function ReceiptSheet({
  s,
  company,
  format,
  rollMm = ROLL_MM,
  onHeight,
}: {
  s: Shipment;
  company: Company;
  format: '80' | 'a4';
  rollMm?: number;
  onHeight?: (mm: number) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  // El rollo mide lo que pida la constancia: la vista previa lo mide y la impresión lo usa.
  useEffect(() => {
    const el = root.current;
    if (!el || !onHeight || format !== '80') return;
    const measure = () => onHeight(Math.ceil(el.offsetHeight / PX_PER_MM) + 4);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [format, onHeight]);
  return (
    <>
      <Page size={format === 'a4' ? 'A4' : `80mm ${rollMm}mm`} />
      <div ref={root} className="mx-auto w-max bg-white">
        {format === 'a4' ? <ReceiptA4 s={s} company={company} /> : <Receipt80 s={s} company={company} />}
      </div>
    </>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 text-[13px] leading-[1.35]">
      <dt className="shrink-0">{label}</dt>
      <dd className="min-w-0 text-right font-bold break-words">{children}</dd>
    </div>
  );
}
const DASH = <div className="border-t border-dashed border-black" />;

function Receipt80({ s, company }: { s: Shipment; company: Company }) {
  const b = billed(s);
  return (
    <article
      aria-label={`Constancia ${s.label}`}
      className={`box-border flex w-[80mm] flex-col gap-2.5 bg-white p-[4mm] text-black ${EXACT}`}
    >
      <div className="flex items-center justify-between gap-2">
        <BrandLogo size={23} name="#000" mono />
        <span className="min-w-0 text-right text-xs leading-tight font-semibold break-words">
          {company.legalName}
          <br />
          RUC {company.taxId}
        </span>
      </div>
      {DASH}
      <h2 className="font-display text-[17px] font-extrabold">Constancia de recepción</h2>
      <Qr value={s.label} label={`QR de la encomienda ${s.label}`} className="mx-auto size-[128px]" />
      <strong className="text-center font-display text-[21px] leading-tight font-extrabold">{s.label}</strong>
      {DASH}
      <dl className="flex flex-col gap-1.5">
        <Line label="Recibida">{dayTime(s.receivedAt)}</Line>
        <Line label="De">{place(s.origin)}</Line>
        <Line label="A">{place(s.destination)}</Line>
        <Line label="Remitente">{fullName(s.sender)}</Line>
        <Line label="Destinatario">{fullName(s.recipient)}</Line>
        <Line label="Contenido">{s.description}</Line>
        <Line label="Valor declarado">{s.declaredValue ? `S/ ${s.declaredValue}` : 'Sin declarar'}</Line>
        <Line label="Bultos">
          {s.packages.length} · {totalKg(s)} kg{b && ` · se cobran ${b}`}
        </Line>
      </dl>
      {DASH}
      <dl className="flex flex-col gap-1.5">
        <Line label={payLabel(s)}>S/ {s.total}</Line>
        {s.sale && (
          <Line label="Medios">
            {s.sale.payments.map((p, i) => (
              <span key={i} className="whitespace-nowrap">
                {i > 0 && ', '}
                {payText(p)}
              </span>
            ))}
          </Line>
        )}
      </dl>
      {DASH}
      <p className="text-[13px] leading-[1.4] font-bold">
        {deliveryNote(s)}
        {s.requiresPin && ` ${KEY_NOTE}`}
      </p>
      <p className="text-xs leading-[1.4]">
        Sigue tu envío en <span className="break-all">{trackingUrl()}</span>. No es comprobante de pago.
      </p>
    </article>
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

function ReceiptA4({ s, company }: { s: Shipment; company: Company }) {
  const { volumetricFactor: factor } = s.quote;
  const heads = ['Bulto', 'Descripción', 'Peso', 'Medidas', ...(factor === null ? [] : ['Cuenta'])];
  return (
    <article
      aria-label={`Constancia ${s.label}`}
      className={`box-border flex min-h-[296mm] w-[210mm] flex-col gap-7 bg-white p-[15mm] text-base leading-6 text-[#101d2b] ${EXACT}`}
    >
      <header className="flex items-center justify-between gap-6 border-b-2 border-[#101d2b] pb-5">
        <BrandLogo size={40} name="#101d2b" />
        <span className="min-w-0 text-right text-sm break-words">
          <strong className="block font-display text-lg font-extrabold">{company.legalName}</strong>
          RUC {company.taxId}
        </span>
      </header>
      <div className="flex items-start justify-between gap-6">
        <div className="flex flex-col gap-1.5">
          <h2 className="font-display text-[26px] leading-tight font-extrabold tracking-[-0.01em]">
            Constancia de recepción
          </h2>
          <strong className="font-display text-[35px] leading-tight font-extrabold tracking-[-0.02em]">
            {s.label}
          </strong>
          <span>Recibida el {dayTime(s.receivedAt)}</span>
        </div>
        <Qr value={s.label} label={`QR de la encomienda ${s.label}`} className="size-[150px] shrink-0" />
      </div>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-4">
        <Datum label="Sale de">{place(s.origin)}</Datum>
        <Datum label="Llega a">{place(s.destination)}</Datum>
        <Datum label="Remitente">{fullName(s.sender)}</Datum>
        <Datum label="Destinatario">{fullName(s.recipient)}</Datum>
        <Datum label="Contenido">{s.description}</Datum>
        <Datum label="Valor declarado">{s.declaredValue ? `S/ ${s.declaredValue}` : 'Sin declarar'}</Datum>
        {s.observations && <Datum label="Observaciones">{s.observations}</Datum>}
      </dl>
      <table className="w-full border-collapse text-left text-[15px]">
        <thead>
          <tr className="border-b-2 border-[#101d2b]">
            {heads.map((h) => (
              <th key={h} scope="col" className="px-2.5 py-2">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {s.packages.map((p) => (
            <tr key={p.id} className={`break-inside-avoid border-b ${LINE}`}>
              <td className="px-2.5 py-2">{String(p.seq).padStart(2, '0')}</td>
              <td className="px-2.5 py-2 break-words">
                {[p.description, p.goodsCategory?.name].filter(Boolean).join(' · ') || '–'}
              </td>
              <td className="px-2.5 py-2 whitespace-nowrap">{kg(p.weightKg)} kg</td>
              <td className="px-2.5 py-2 whitespace-nowrap">{sizeText(p.dimensions) ?? '–'}</td>
              {factor !== null && (
                <td className="px-2.5 py-2 whitespace-nowrap">
                  {countedKg(p.weightKg, p.dimensions, factor) ?? kg(p.weightKg)} kg
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-end justify-between gap-6">
        <span className="min-w-0 break-words">
          {quoteText(s.quote)}
          {s.sale && <span className="block">{paysText(s.sale.payments)}</span>}
        </span>
        <span className="shrink-0 text-right">
          <span className={`block text-[13px] font-semibold ${MUTED}`}>{payLabel(s)}</span>
          <strong className="font-display text-[30px] leading-tight font-extrabold">S/ {s.total}</strong>
        </span>
      </div>
      <div className="flex flex-col gap-3">
        <p>
          <strong>{deliveryNote(s)}</strong>
          {s.requiresPin && ` ${KEY_NOTE}`}
        </p>
        <p>
          El remitente declaró que el contenido es el descrito y que no incluye mercancía prohibida (texto{' '}
          {s.declarationVersion}).
        </p>
      </div>
      <footer className="mt-auto flex break-inside-avoid items-end justify-between gap-6 pt-10 text-sm">
        <span className="w-64 border-t border-[#101d2b] pt-2">Firma del remitente</span>
        <span className="text-right">
          Sigue tu envío en
          <br />
          {trackingUrl()}
          <br />
          No es comprobante de pago.
        </span>
      </footer>
    </article>
  );
}
