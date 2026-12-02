'use client';

import {
  DeliverySettingsSchema,
  EVIDENCE_KINDS,
  EVIDENCE_LABELS,
  OPERATOR_FAILURES,
  PIN_ATTEMPTS,
  ShipmentSettingsSchema,
  type DeliverySettings,
  type ShipmentSettings,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Success } from '@yebo/ui/form';
import { useState, type FormEvent } from 'react';
import { CARD, CARD_TITLE, Check, Loading, PAGE_BODY, PageHeader, useLoad } from '@/components/panel/kit';
import { parcelSettingsApi } from '@/lib/panel-api';
import { plain } from '@/lib/rate-draft';
import { errorMessage } from '@/lib/site-api';

type Settings = { shipment: ShipmentSettings; delivery: DeliverySettings };

async function load(): Promise<Settings> {
  const [shipment, delivery] = await Promise.all([
    parcelSettingsApi.shipment(),
    parcelSettingsApi.delivery(),
  ]);
  return { shipment, delivery };
}

/** Ajustes de encomiendas (Fase 9.6a, maqueta aprobada; API de la 9.2 y la 9.4). */
export function ParcelSettingsView() {
  const { data, error, setData } = useLoad(load);
  return (
    <>
      <PageHeader
        title="Ajustes de encomiendas"
        subtitle="Valen para lo que se reciba o entregue desde ahora"
      />
      <div className={PAGE_BODY}>
        {error && <Alert>{error}</Alert>}
        {!data && !error && <Loading what="los ajustes" />}
        {data && <Form settings={data} onSaved={setData} />}
      </div>
    </>
  );
}

const initial = ({ shipment, delivery }: Settings) => ({
  ...shipment,
  ...delivery,
  deliveryPinMaxAttempts: String(shipment.deliveryPinMaxAttempts),
  deliveryPinOperatorLimit: String(delivery.deliveryPinOperatorLimit),
  threshold: delivery.exceptionalDeliverySecondApprovalThreshold ?? '',
  uncollected: delivery.uncollectedDays === null ? '' : String(delivery.uncollectedDays),
});

function Form({ settings, onSaved }: { settings: Settings; onSaved: (s: Settings) => void }) {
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
    const shipment = ShipmentSettingsSchema.safeParse({
      requireDeliveryPin: f.requireDeliveryPin,
      deliveryPinMaxAttempts: Number(f.deliveryPinMaxAttempts),
      allowPayAtDestination: f.allowPayAtDestination,
    });
    const delivery = DeliverySettingsSchema.safeParse({
      requireRecipientIdOnDelivery: f.requireRecipientIdOnDelivery,
      deliveryPinOperatorLimit: Number(f.deliveryPinOperatorLimit),
      pinResetFourEyes: f.pinResetFourEyes,
      exceptionalDeliveryEnabled: f.exceptionalDeliveryEnabled,
      exceptionalDeliverySecondApprovalThreshold: plain(f.threshold) || null,
      exceptionalDeliveryRequiredEvidence: f.exceptionalDeliveryRequiredEvidence,
      uncollectedDays: f.uncollected.trim() === '' ? null : Number(f.uncollected),
    });
    if (!shipment.success || !delivery.success) {
      const issue = (shipment.error ?? delivery.error)?.issues[0];
      setError(issue?.message ?? 'Revisa los ajustes');
      return;
    }
    setBusy(true);
    setError(null);
    // Son dos ajustes de la API: si el segundo falla, lo primero ya quedó guardado y se vuelve a intentar lo que falta.
    const next = { ...settings };
    try {
      next.shipment = await parcelSettingsApi.saveShipment(shipment.data);
      next.delivery = await parcelSettingsApi.saveDelivery(delivery.data);
      setF(initial(next));
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      onSaved(next);
      setBusy(false);
    }
  };

  return (
    <form className="flex max-w-[48rem] flex-col gap-4" onSubmit={(e) => void submit(e)}>
      <section aria-labelledby="p-key" className={CARD}>
        <h2 id="p-key" className={CARD_TITLE}>
          Clave de entrega
        </h2>
        <Check
          label="Exigir una clave en todas las encomiendas nuevas"
          checked={f.requireDeliveryPin}
          onChange={(requireDeliveryPin) => set({ requireDeliveryPin })}
        />
        <p className="text-sm text-ink-muted">
          La elige el remitente al enviar. Las encomiendas ya recibidas conservan su regla.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label={`Intentos antes de bloquear (${PIN_ATTEMPTS.min} a ${PIN_ATTEMPTS.max})`}
            type="number"
            min={PIN_ATTEMPTS.min}
            max={PIN_ATTEMPTS.max}
            value={f.deliveryPinMaxAttempts}
            onChange={(e) => set({ deliveryPinMaxAttempts: e.target.value })}
            required
          />
          <Input
            label={`Claves erróneas por hora de una persona (${OPERATOR_FAILURES.min} a ${OPERATOR_FAILURES.max})`}
            type="number"
            min={OPERATOR_FAILURES.min}
            max={OPERATOR_FAILURES.max}
            value={f.deliveryPinOperatorLimit}
            onChange={(e) => set({ deliveryPinOperatorLimit: e.target.value })}
            required
          />
        </div>
        <Check
          label="Además de la clave, pedir el documento del destinatario o de un autorizado"
          checked={f.requireRecipientIdOnDelivery}
          onChange={(requireRecipientIdOnDelivery) => set({ requireRecipientIdOnDelivery })}
        />
        <Check
          label="Cambiar la clave necesita la aprobación de otra persona"
          checked={f.pinResetFourEyes}
          onChange={(pinResetFourEyes) => set({ pinResetFourEyes })}
        />
      </section>
      <section aria-labelledby="p-pay" className={CARD}>
        <h2 id="p-pay" className={CARD_TITLE}>
          Pago
        </h2>
        <Check
          label="Permitir el pago en destino"
          checked={f.allowPayAtDestination}
          onChange={(allowPayAtDestination) => set({ allowPayAtDestination })}
        />
        <p className="text-sm text-ink-muted">Con pago en destino, no se entrega sin cobrar.</p>
      </section>
      <section aria-labelledby="p-exc" className={CARD}>
        <h2 id="p-exc" className={CARD_TITLE}>
          Entrega sin clave
        </h2>
        <Check
          label="Permitir la entrega excepcional"
          checked={f.exceptionalDeliveryEnabled}
          onChange={(exceptionalDeliveryEnabled) => set({ exceptionalDeliveryEnabled })}
        />
        <p className="text-sm text-ink-muted">
          Solo al destinatario, con la aprobación de un supervisor. Al apagarla, lo ya aprobado tampoco se
          entrega.
        </p>
        <Input
          label="Dos aprobaciones desde este valor declarado (S/)"
          inputMode="decimal"
          value={f.threshold}
          onChange={(e) => set({ threshold: e.target.value })}
          hint="Vacío: siempre basta una."
        />
        <fieldset className="flex flex-col">
          <legend className="text-sm font-medium">Evidencia obligatoria</legend>
          {EVIDENCE_KINDS.map((k) => (
            <Check
              key={k}
              label={EVIDENCE_LABELS[k].charAt(0).toUpperCase() + EVIDENCE_LABELS[k].slice(1)}
              checked={f.exceptionalDeliveryRequiredEvidence.includes(k)}
              onChange={(v) =>
                set({
                  exceptionalDeliveryRequiredEvidence: EVIDENCE_KINDS.filter((x) =>
                    x === k ? v : f.exceptionalDeliveryRequiredEvidence.includes(x),
                  ),
                })
              }
            />
          ))}
        </fieldset>
      </section>
      <section aria-labelledby="p-unc" className={CARD}>
        <h2 id="p-unc" className={CARD_TITLE}>
          No recogidas
        </h2>
        <Input
          label="Avisar a los cuántos días (1 a 365)"
          type="number"
          min={1}
          max={365}
          value={f.uncollected}
          onChange={(e) => set({ uncollected: e.target.value })}
          hint="Vacío: sin aviso. Nunca hay cargos ni remates automáticos."
        />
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
