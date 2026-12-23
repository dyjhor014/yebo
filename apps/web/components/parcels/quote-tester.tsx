'use client';

import {
  RateQuoteRequestSchema,
  type GoodsCategory,
  type Place,
  type RateQuote,
  type RateService,
} from '@yebo/contracts';
import { Alert, Input, SECONDARY, Select } from '@yebo/ui/form';
import { useState, type FormEvent } from 'react';
import { CARD, CARD_TITLE } from '@/components/panel/kit';
import { ratesApi } from '@/lib/panel-api';
import { plain, trimZeros } from '@/lib/rate-draft';
import { errorMessage } from '@/lib/site-api';

/** Calcula un bulto con la API (el mismo cálculo de la recepción): con el borrador guardado o con lo vigente. */
export function QuoteTester({
  tableId,
  service,
  draft,
  hasLive,
  places,
  categories,
}: {
  tableId: string;
  service: RateService;
  draft: boolean;
  hasLive: boolean;
  places: Place[];
  categories: GoodsCategory[];
}) {
  const [f, setF] = useState({ from: '', to: '', category: '', kg: '', l: '', w: '', h: '' });
  const [quote, setQuote] = useState<(RateQuote & { draft: boolean }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => {
    setQuote(null);
    setF((prev) => ({ ...prev, ...patch }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setQuote(null);
    setError(null);
    const sides = [f.l, f.w, f.h].map(plain);
    const parsed = RateQuoteRequestSchema.safeParse({
      originLocationId: f.from,
      destinationLocationId: f.to,
      draft,
      packages: [
        {
          weightKg: plain(f.kg),
          dimensions: sides.every((s) => s === '')
            ? null
            : { lengthCm: Number(sides[0]), widthCm: Number(sides[1]), heightCm: Number(sides[2]) },
          goodsCategoryId: f.category || null,
        },
      ],
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(
        issue?.path.includes('dimensions')
          ? 'Medidas en cm enteros, de 1 a 1000'
          : (issue?.message ?? 'Revisa los datos'),
      );
      return;
    }
    setBusy(true);
    try {
      setQuote({ ...(await ratesApi.quote(tableId, parsed.data)), draft });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const line = quote?.lines[0];
  return (
    <section aria-labelledby="qt" className={CARD}>
      <h2 id="qt" className={CARD_TITLE}>
        {draft ? 'Probar el borrador antes de publicar' : 'Probar los precios vigentes'}
      </h2>
      {!draft && !hasLive ? (
        <p className="text-sm text-ink-muted">Guarda el borrador para probarlo.</p>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {(
              [
                ['from', 'De'],
                ['to', 'A'],
              ] as const
            ).map(([k, label]) => (
              <Select
                key={k}
                label={label}
                value={f[k]}
                onChange={(e) => set({ [k]: e.target.value })}
                required
              >
                <option value="">Elige</option>
                {places.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            ))}
            <Select label="Categoría" value={f.category} onChange={(e) => set({ category: e.target.value })}>
              <option value="">Sin categoría</option>
              {categories
                .filter((c) => !c.archived)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </Select>
            <Input
              label="Peso (kg)"
              inputMode="decimal"
              value={f.kg}
              onChange={(e) => set({ kg: e.target.value })}
              required
            />
            {(
              [
                ['l', 'Largo (cm)'],
                ['w', 'Ancho (cm)'],
                ['h', 'Alto (cm)'],
              ] as const
            ).map(([k, label]) => (
              <Input
                key={k}
                label={label}
                inputMode="numeric"
                value={f[k]}
                onChange={(e) => set({ [k]: e.target.value })}
              />
            ))}
          </div>
          {error && <Alert>{error}</Alert>}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <button type="submit" className={SECONDARY} disabled={busy} aria-busy={busy || undefined}>
              {busy ? 'Calculando…' : 'Calcular'}
            </button>
            <p role="status" className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
              {quote && line && (
                <>
                  <span className="font-display text-xl font-extrabold">S/ {quote.total}</span>
                  <span className="text-ink-muted">
                    {quote.draft ? 'Borrador' : `Versión ${quote.version}`} ·{' '}
                    {[
                      line.billedKg && `se cobran ${trimZeros(line.billedKg)} kg`,
                      line.billedM3 && `${trimZeros(line.billedM3)} m³`,
                      line.billedLinearM && `se cobran ${trimZeros(line.billedLinearM)} m lineales`,
                      line.minApplied
                        ? `mínimo de la regla (calculado: S/ ${line.computed})`
                        : `S/ ${line.amount}`,
                      quote.minApplied && `mínimo por ${service === 'CARGO' ? 'pedido' : 'envío'}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </>
              )}
            </p>
          </div>
          <p className="text-[0.8125rem] text-ink-muted">
            Las medidas son obligatorias si se cobra el volumen (por volumen, el mayor o la suma)
            {service === 'CARGO' && ' o el metro lineal'}.
            {service === 'CARGO' && ' Aquí se prueba una unidad, de hasta 10 m de largo.'}
          </p>
        </form>
      )}
    </section>
  );
}
