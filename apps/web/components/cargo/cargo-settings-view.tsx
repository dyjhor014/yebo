'use client';

import { CARGO_VEHICLE_LOAD_PHOTOS, CargoSettingsSchema, type CargoSettings } from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Success, Textarea } from '@yebo/ui/form';
import { useState, type FormEvent } from 'react';
import { CARD, CARD_TITLE, Check, Loading, PAGE_BODY, PageHeader, useLoad } from '@/components/panel/kit';
import { cargoApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';

/** Ajustes de carga (Fase 10.5a, maqueta aprobada; API de la 10.1 a la 10.3). */
export function CargoSettingsView() {
  const { data, error, setData } = useLoad(cargoApi.settings);
  return (
    <>
      <PageHeader
        title="Ajustes de carga"
        subtitle="Valen para lo que se cotice, cargue o entregue desde ahora"
      />
      <div className={PAGE_BODY}>
        {error && <Alert>{error}</Alert>}
        {!data && !error && <Loading what="los ajustes" />}
        {data && <Form settings={data} onSaved={setData} />}
      </div>
    </>
  );
}

const initial = (s: CargoSettings) => ({
  ...s,
  days: s.quoteValidDays === null ? '' : String(s.quoteValidDays),
  terms: s.quoteTerms ?? '',
});

function Form({ settings, onSaved }: { settings: CargoSettings; onSaved: (s: CargoSettings) => void }) {
  const [f, setF] = useState(() => initial(settings));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const set = (patch: Partial<typeof f>) => {
    setSaved(false);
    setF((prev) => ({ ...prev, ...patch }));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const parsed = CargoSettingsSchema.safeParse({
      quoteValidDays: f.days.trim() === '' ? null : Number(f.days),
      quoteTerms: f.terms,
      allowPayAtDestination: f.allowPayAtDestination,
      vehiclePhotosOnLoad: f.vehiclePhotosOnLoad,
    });
    if (!parsed.success) return setError('Los días van de 1 a 90, en número entero, o vacío');
    setBusy(true);
    setError(null);
    try {
      const next = await cargoApi.saveSettings(parsed.data);
      setF(initial(next));
      onSaved(next);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="flex max-w-[48rem] flex-col gap-4" onSubmit={(e) => void submit(e)}>
      <section aria-labelledby="c-quotes" className={CARD}>
        <h2 id="c-quotes" className={CARD_TITLE}>
          Cotizaciones
        </h2>
        <Input
          label="Días que vale una cotización (1 a 90)"
          type="number"
          min={1}
          max={90}
          value={f.days}
          onChange={(e) => set({ days: e.target.value })}
          hint="Vacío: no se pueden emitir cotizaciones. La venta rápida sí funciona."
        />
        <Textarea
          label="Términos que se imprimen"
          rows={6}
          value={f.terms}
          onChange={(e) => set({ terms: e.target.value })}
          maxLength={4000}
          hint="Cada cotización guarda una copia de los términos del día en que se emitió."
        />
      </section>
      <section aria-labelledby="c-pay" className={CARD}>
        <h2 id="c-pay" className={CARD_TITLE}>
          Pago
        </h2>
        <Check
          label="Permitir el pago en destino"
          checked={f.allowPayAtDestination}
          onChange={(allowPayAtDestination) => set({ allowPayAtDestination })}
        />
        <p className="text-sm text-ink-muted">Se cobra antes de entregar. Sin el cobro no se entrega.</p>
      </section>
      <section aria-labelledby="c-load" className={CARD}>
        <h2 id="c-load" className={CARD_TITLE}>
          Al cargar
        </h2>
        <Check
          label={`Pedir ${CARGO_VEHICLE_LOAD_PHOTOS} fotos de cada vehículo antes de cargarlo`}
          checked={f.vehiclePhotosOnLoad}
          onChange={(vehiclePhotosOnLoad) => set({ vehiclePhotosOnLoad })}
        />
        <p className="text-sm text-ink-muted">
          Adelante, atrás y los dos lados. Sin las {CARGO_VEHICLE_LOAD_PHOTOS} fotos, no se carga.
        </p>
      </section>
      {error && <Alert>{error}</Alert>}
      {saved && <Success>Ajustes guardados.</Success>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
          {busy ? 'Guardando…' : 'Guardar ajustes'}
        </button>
        <button
          type="button"
          className={SECONDARY}
          disabled={busy}
          onClick={() => {
            setF(initial(settings));
            setError(null);
            setSaved(false);
          }}
        >
          Descartar cambios
        </button>
      </div>
    </form>
  );
}
