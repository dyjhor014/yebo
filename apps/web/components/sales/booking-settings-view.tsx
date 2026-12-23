'use client';

import {
  BOOKING_HOLD_MINUTES,
  UpdateBookingSettingsSchema,
  COUNTER_GRACE_MINUTES,
  PASSENGER_OPTIONAL_FIELDS,
  type BookingSettings,
  type PassengerOptionalField,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Success } from '@yebo/ui/form';
import { useState, type FormEvent } from 'react';
import { CARD, CARD_TITLE, Check, Loading, PAGE_BODY, PageHeader, useLoad } from '@/components/panel/kit';
import { bookingsApi } from '@/lib/panel-api';
import { plain, trimZeros } from '@/lib/rate-draft';
import { errorMessage } from '@/lib/site-api';

const FIELD: Record<PassengerOptionalField, string> = {
  birthDate: 'Fecha de nacimiento',
  phone: 'Teléfono',
  emergencyPhone: 'Teléfono de emergencia',
  email: 'Correo',
};

/** «80.000» → «80». */
const kg = (v: string | null) => (v === null ? '' : trimZeros(v));
/** Cuántas personas de ese peso caben en una tolva de 500 kg sin carga; null si no es un peso válido. */
function example(weight: string): number | null {
  const v = Number(plain(weight));
  return plain(weight) !== '' && v >= 1 && v <= 300 ? Math.floor(500_000 / Math.round(v * 1000)) : null;
}

/** Ajustes de venta de la empresa (Fase 8.6a, maqueta aprobada): valen para las ventas nuevas de todos los canales. */
export function BookingSettingsView() {
  const { data, error, setData } = useLoad(() => bookingsApi.settings());
  return (
    <>
      <PageHeader title="Ajustes de venta" subtitle="Valen para las ventas nuevas de todos los canales" />
      <div className={PAGE_BODY}>
        {error && <Alert>{error}</Alert>}
        {!data && !error && <Loading what="los ajustes" />}
        {data && <Form settings={data} onSaved={setData} />}
      </div>
    </>
  );
}

function Form({ settings, onSaved }: { settings: BookingSettings; onSaved: (s: BookingSettings) => void }) {
  const [hold, setHold] = useState(String(settings.holdMinutes));
  const [grace, setGrace] = useState(String(settings.counterGraceMinutes));
  const [fields, setFields] = useState(settings.requiredPassengerFields);
  const [infant, setInfant] = useState(settings.infantFareAmount);
  const [weight, setWeight] = useState(kg(settings.passengerWeightKg));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const persons = example(weight);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = UpdateBookingSettingsSchema.safeParse({
      holdMinutes: Number(hold),
      counterGraceMinutes: Number(grace),
      requiredPassengerFields: fields,
      infantFareAmount: infant.replace(',', '.'),
      // Vacío: sin el peso por persona no se venden pasajes en la tolva.
      passengerWeightKg: plain(weight) || null,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Revisa los ajustes');
      return;
    }
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const next = await bookingsApi.saveSettings(parsed.data);
      setSaved(true);
      setBusy(false);
      // Lo guardado es el nuevo punto de partida de «Descartar cambios».
      setInfant(next.infantFareAmount);
      setWeight(kg(next.passengerWeightKg));
      onSaved(next);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form
      className="flex max-w-[48rem] flex-col gap-4"
      onSubmit={(e) => void submit(e)}
      // Al corregir, lo dicho del intento anterior ya no vale.
      onChange={() => {
        setError(null);
        setSaved(false);
      }}
    >
      <section aria-labelledby="s-hold" className={CARD}>
        <h2 id="s-hold" className={CARD_TITLE}>
          Retención
        </h2>
        <Input
          label={`Minutos para pagar antes de liberar los lugares (${BOOKING_HOLD_MINUTES.min} a ${BOOKING_HOLD_MINUTES.max})`}
          type="number"
          min={BOOKING_HOLD_MINUTES.min}
          max={BOOKING_HOLD_MINUTES.max}
          value={hold}
          onChange={(e) => setHold(e.target.value)}
          required
        />
      </section>
      <section aria-labelledby="s-grace" className={CARD}>
        <h2 id="s-grace" className={CARD_TITLE}>
          Cierre de la venta
        </h2>
        <p className="text-sm text-ink-muted">
          En línea y en agencias, la venta cierra a la hora programada de la parada donde sube el pasajero.
        </p>
        <Input
          label={`Margen del mostrador después de la salida programada, en minutos (${COUNTER_GRACE_MINUTES.min} a ${COUNTER_GRACE_MINUTES.max})`}
          type="number"
          min={COUNTER_GRACE_MINUTES.min}
          max={COUNTER_GRACE_MINUTES.max}
          value={grace}
          onChange={(e) => setGrace(e.target.value)}
          hint="Sirve para los retrasos. La salida real de la parada siempre cierra la venta."
          required
        />
      </section>
      <section aria-labelledby="s-fields" className={CARD}>
        <h2 id="s-fields" className={CARD_TITLE}>
          Datos que se exigen a cada pasajero
        </h2>
        <p className="text-sm text-ink-muted">
          Nombres, documento, nacionalidad, sexo y edad son siempre obligatorios.
        </p>
        <div role="group" aria-labelledby="s-fields" className="flex flex-col">
          {PASSENGER_OPTIONAL_FIELDS.map((f) => (
            <Check
              key={f}
              label={FIELD[f]}
              checked={fields.includes(f)}
              onChange={(v) => setFields((prev) => (v ? [...prev, f] : prev.filter((x) => x !== f)))}
            />
          ))}
        </div>
      </section>
      <section aria-labelledby="s-infant" className={CARD}>
        <h2 id="s-infant" className={CARD_TITLE}>
          Infante en brazos
        </h2>
        <Input
          label="Cobro por registrar un infante (S/)"
          inputMode="decimal"
          value={infant}
          onChange={(e) => setInfant(e.target.value)}
          required
        />
      </section>
      <section aria-labelledby="s-bed" className={CARD}>
        <h2 id="s-bed" className={CARD_TITLE}>
          Tolva compartida
        </h2>
        <p className="text-sm text-ink-muted">
          Solo para camionetas con una tolva que lleva personas y carga. Cada pasajero ocupa estos kilos, con
          su equipaje de mano.
        </p>
        <Input
          label="Peso por persona (kg, de 1 a 300; opcional)"
          inputMode="decimal"
          value={weight}
          onChange={(e) => setWeight(e.target.value)}
          hint="YEBO no propone ningún valor: decídelo con la ficha del vehículo. Vacío, no se venden pasajes en la tolva; la carga sí."
        />
        {persons !== null && (
          <p className="text-sm">
            Por ejemplo, con {plain(weight)} kg, en una tolva de 500 kg{' '}
            {persons === 1 ? 'cabe 1 persona' : `caben hasta ${persons} personas`} si no lleva carga.
          </p>
        )}
        <p className="text-sm text-ink-muted">
          Cambiarlo no toca lo vendido. Un bebé en brazos no suma persona ni peso en la tolva, pero sí cuenta
          en el aforo del vehículo.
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
            setHold(String(settings.holdMinutes));
            setGrace(String(settings.counterGraceMinutes));
            setFields(settings.requiredPassengerFields);
            setInfant(settings.infantFareAmount);
            setWeight(kg(settings.passengerWeightKg));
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
