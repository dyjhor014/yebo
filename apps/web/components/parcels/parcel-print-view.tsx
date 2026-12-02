'use client';

import type { Shipment, ShipmentOptions } from '@yebo/contracts';
import { Alert, PRIMARY, SECONDARY, ScrollRegion, Select } from '@yebo/ui/form';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Loading, PAGE_BODY, PageHeader } from '@/components/panel/kit';
import { shipmentsApi } from '@/lib/panel-api';
import {
  PRINT_FORMATS,
  bultos,
  isPrintKind,
  rememberFormat,
  rememberedFormat,
  type ParcelPrintFormat,
} from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { LabelSheets, ReceiptSheet } from './parcel-print';

/** Imprimir las etiquetas o la constancia de una encomienda (9.6b), con su vista previa. */
export function ParcelPrintView() {
  const query = useSearchParams();
  const id = query.get('encomienda') ?? '';
  const asked = query.get('que');
  const kind = isPrintKind(asked) ? asked : 'etiquetas';
  const labels = kind === 'etiquetas';
  const [format, setFormat] = useState<ParcelPrintFormat>('80');
  const [only, setOnly] = useState('');
  const [data, setData] = useState<{ s: Shipment; company: ShipmentOptions['company'] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rollMm, setRollMm] = useState<number | undefined>(undefined);

  useEffect(() => setFormat(rememberedFormat(kind)), [kind]);
  useEffect(() => {
    let active = true;
    Promise.all([shipmentsApi.get(id), shipmentsApi.options()])
      .then(([s, options]) => active && setData({ s, company: options.company }))
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [id]);

  const packages = data ? data.s.packages.filter((p) => only === '' || p.id === only) : [];
  const sheet = (preview: boolean) =>
    data &&
    (labels ? (
      <LabelSheets s={data.s} packages={packages} company={data.company} format={format} />
    ) : (
      <ReceiptSheet
        s={data.s}
        company={data.company}
        format={format}
        rollMm={rollMm}
        onHeight={preview ? setRollMm : undefined}
      />
    ));
  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title={labels ? 'Etiquetas' : 'Constancia de recepción'}
          subtitle={data ? `Encomienda ${data.s.label} · ${bultos(data.s.packages.length)}` : 'Encomienda'}
          actions={
            <Link href={`/panel/encomiendas?encomienda=${id}`} className={SECONDARY}>
              Ver la encomienda
            </Link>
          }
        />
      </div>
      <div className={`${PAGE_BODY} max-w-[80rem] print:max-w-none print:gap-0 print:p-0`}>
        {error && <Alert>{error}</Alert>}
        {!data && !error && <Loading what={labels ? 'las etiquetas' : 'la constancia'} />}
        {data && (
          <>
            <div className="flex flex-wrap items-end gap-3 print:hidden">
              <div className="w-56">
                <Select
                  label="Formato"
                  value={format}
                  onChange={(e) => {
                    const next = e.target.value as ParcelPrintFormat;
                    setFormat(next);
                    rememberFormat(kind, next);
                  }}
                >
                  {PRINT_FORMATS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              </div>
              {labels && data.s.packages.length > 1 && (
                <div className="w-56">
                  <Select label="Bultos" value={only} onChange={(e) => setOnly(e.target.value)}>
                    <option value="">Todos ({data.s.packages.length})</option>
                    {data.s.packages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              <button type="button" className={PRIMARY} onClick={() => window.print()}>
                {format === 'a4' ? 'Imprimir o guardar PDF' : 'Imprimir'}
              </button>
            </div>
            <p className="text-sm text-ink-muted print:hidden">
              {format === 'a4'
                ? labels
                  ? 'En la ventana de impresión: A4, sin márgenes y escala al 100 %. Salen 6 por hoja.'
                  : 'En la ventana de impresión: A4, sin márgenes y escala al 100 %. Para el PDF, elige «Guardar como PDF».'
                : 'En la ventana de impresión: rollo de 80 mm, sin márgenes y escala al 100 %.'}
            </p>
            <div className="print:hidden">
              <ScrollRegion label="Vista previa de la impresión">
                <div className="w-max min-w-full bg-ink/10 p-4">{sheet(true)}</div>
              </ScrollRegion>
            </div>
            <div className="hidden print:block">{sheet(false)}</div>
          </>
        )}
      </div>
    </>
  );
}
