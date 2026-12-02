'use client';

import { TransferRequestSchema, type TransferDeskTrip, type Warehouse } from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Select } from '@yebo/ui/form';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CARD, CARD_TITLE, Empty, today } from '@/components/panel/kit';
import { transfersApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';
import { holdOption, loadStops, stopAt, tripOption, unloadStops } from '@/lib/transfer-format';

type Draft = {
  originId: string;
  destinationId: string;
  mode: 'trip' | 'vehicle';
  date: string;
  tripId: string;
  fromSeq: string;
  toSeq: string;
  zoneCode: string;
  carrier: string;
  observations: string;
};

const option = (w: Warehouse) => `${w.name} · ${w.locationName}`;

/** El viaje elegido con su tramo y bodega, ajustados a los almacenes (carga donde sale; descarga donde llega). */
export function fitTrip(
  draft: Draft,
  trips: TransferDeskTrip[],
  origin: Warehouse | undefined,
  destination: Warehouse | undefined,
): Draft {
  const trip = trips.find((t) => t.id === draft.tripId) ?? trips[0];
  if (!trip) return { ...draft, tripId: '', fromSeq: '', toSeq: '', zoneCode: '' };
  const from = loadStops(trip);
  const fromStop =
    from.find((s) => String(s.seq) === draft.fromSeq && draft.tripId === trip.id) ??
    (origin && stopAt(from, origin.locationName)) ??
    from[0];
  const to = fromStop ? unloadStops(trip, fromStop.seq) : [];
  const toStop =
    to.find((s) => String(s.seq) === draft.toSeq && draft.tripId === trip.id) ??
    (destination && stopAt(to, destination.locationName)) ??
    to.at(-1);
  const zone = trip.holds.find((h) => h.zoneCode === draft.zoneCode) ?? trip.holds[0];
  return {
    ...draft,
    tripId: trip.id,
    fromSeq: fromStop ? String(fromStop.seq) : '',
    toSeq: toStop ? String(toStop.seq) : '',
    zoneCode: zone?.zoneCode ?? '',
  };
}

/** Nuevo traslado (9.6c): de qué almacén a cuál, y en qué va. */
export function NewTransfer({
  warehouses,
  onBack,
  onCreated,
}: {
  warehouses: Warehouse[];
  onBack: () => void;
  onCreated: (id: string) => void;
}) {
  const [d, setD] = useState<Draft>(() => ({
    originId: warehouses[0]?.id ?? '',
    destinationId: warehouses[1]?.id ?? '',
    mode: 'trip',
    date: today(),
    tripId: '',
    fromSeq: '',
    toSeq: '',
    zoneCode: '',
    carrier: '',
    observations: '',
  }));
  const [trips, setTrips] = useState<TransferDeskTrip[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const origin = warehouses.find((w) => w.id === d.originId);
  const destination = warehouses.find((w) => w.id === d.destinationId);
  useEffect(() => heading.current?.focus(), []);

  // Los viajes del día que pasan por el lugar del almacén de origen y todavía no salieron de ahí.
  useEffect(() => {
    if (d.mode !== 'trip' || !d.date) return;
    let active = true;
    setTrips(null);
    transfersApi
      .deskTrips(d.date)
      .then(({ trips: all }) => active && setTrips(all))
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [d.mode, d.date]);
  const usable = (trips ?? []).filter(
    (t) => !origin || stopAt(loadStops(t), origin.locationName) !== undefined,
  );
  useEffect(() => {
    if (trips) setD((prev) => fitTrip(prev, usable, origin, destination));
    // `usable` se deriva de `trips` y del origen: basta con ellos.
  }, [trips, d.originId, d.destinationId]);
  const set = (patch: Partial<Draft>) =>
    setD((prev) => fitTrip({ ...prev, ...patch }, usable, origin, destination));
  const setPlain = (patch: Partial<Draft>) => setD((prev) => ({ ...prev, ...patch }));

  const trip = usable.find((t) => t.id === d.tripId);
  const from = trip ? loadStops(trip) : [];
  const to = trip && d.fromSeq !== '' ? unloadStops(trip, Number(d.fromSeq)) : [];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsed = TransferRequestSchema.safeParse({
      originWarehouseId: d.originId,
      destinationWarehouseId: d.destinationId,
      trip:
        d.mode === 'trip'
          ? trip
            ? { tripId: trip.id, fromSeq: Number(d.fromSeq), toSeq: Number(d.toSeq), zoneCode: d.zoneCode }
            : undefined
          : null,
      carrier: d.mode === 'vehicle' ? d.carrier.trim() || null : null,
      observations: d.observations.trim() || null,
    });
    if (d.mode === 'trip' && !trip) return setError('Elige un viaje que cargue en el almacén de origen');
    if (d.mode === 'vehicle' && d.carrier.trim() === '')
      return setError('Escribe en qué va: camión propio, placa…');
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Revisa los datos');
    setBusy(true);
    try {
      onCreated((await transfersApi.create(parsed.data)).id);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="new-transfer" className={`${CARD} min-w-0 flex-[1.3_1_32rem]`}>
      <h2 id="new-transfer" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
        Nuevo traslado
      </h2>
      {warehouses.length < 2 ? (
        <Empty>Para trasladar hacen falta dos almacenes activos. Créalos en Almacenes.</Empty>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
          <div className="grid gap-4">
            <Select
              label="Sale de"
              value={d.originId}
              onChange={(e) => {
                const originId = e.target.value;
                setPlain({
                  originId,
                  ...(originId === d.destinationId && {
                    destinationId: warehouses.find((w) => w.id !== originId)?.id ?? '',
                  }),
                });
              }}
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {option(w)}
                </option>
              ))}
            </Select>
            <Select
              label="Llega a"
              value={d.destinationId}
              onChange={(e) => setPlain({ destinationId: e.target.value })}
            >
              {warehouses
                .filter((w) => w.id !== d.originId)
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {option(w)}
                  </option>
                ))}
            </Select>
          </div>
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="pb-2 font-semibold">En qué va</legend>
            {(
              [
                ['trip', 'En un viaje de la empresa', 'Ocupa su bodega'],
                ['vehicle', 'En otro vehículo', 'Camión propio o de un tercero'],
              ] as const
            ).map(([mode, label, hint]) => (
              <label
                key={mode}
                className="flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--radius-control)] border border-control px-3.5 py-3 has-[:checked]:border-2 has-[:checked]:border-control-strong"
              >
                <input
                  type="radio"
                  name="transfer-mode"
                  className="mt-0.5 size-5 shrink-0"
                  checked={d.mode === mode}
                  onChange={() => setPlain({ mode })}
                />
                <span>
                  <span className="block font-semibold">{label}</span>
                  <span className="block text-sm text-ink-muted">{hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {d.mode === 'trip' ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Fecha"
                type="date"
                value={d.date}
                onChange={(e) => setPlain({ date: e.target.value, tripId: '' })}
                required
              />
              {trips === null ? (
                <p role="status" className="self-end py-3 text-sm text-ink-muted">
                  Buscando viajes…
                </p>
              ) : usable.length === 0 ? (
                <p role="status" className="self-end py-3 text-sm">
                  Ningún viaje carga ese día en {origin?.locationName ?? 'el origen'}. Elige otra fecha o «En
                  otro vehículo».
                </p>
              ) : (
                <>
                  <Select label="Viaje" value={d.tripId} onChange={(e) => set({ tripId: e.target.value })}>
                    {usable.map((t) => (
                      <option key={t.id} value={t.id}>
                        {tripOption(t, t.id === d.tripId && d.fromSeq !== '' ? Number(d.fromSeq) : undefined)}
                      </option>
                    ))}
                  </Select>
                  <Select
                    label="Carga en"
                    value={d.fromSeq}
                    onChange={(e) => set({ fromSeq: e.target.value })}
                  >
                    {from.map((s) => (
                      <option key={s.seq} value={s.seq}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                  <Select
                    label="Descarga en"
                    value={d.toSeq}
                    onChange={(e) => set({ toSeq: e.target.value })}
                  >
                    {to.map((s) => (
                      <option key={s.seq} value={s.seq}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                  <Select
                    label="Bodega"
                    value={d.zoneCode}
                    onChange={(e) => set({ zoneCode: e.target.value })}
                  >
                    {(trip?.holds ?? []).map((h) => (
                      <option key={h.zoneCode} value={h.zoneCode}>
                        {holdOption(h, Number(d.fromSeq), Number(d.toSeq))}
                      </option>
                    ))}
                  </Select>
                </>
              )}
            </div>
          ) : (
            <Input
              label="Vehículo"
              hint="Camión propio, de un tercero, su placa…"
              value={d.carrier}
              onChange={(e) => setPlain({ carrier: e.target.value })}
              maxLength={200}
              autoComplete="off"
            />
          )}
          <Input
            label="Observaciones (opcional)"
            value={d.observations}
            onChange={(e) => setPlain({ observations: e.target.value })}
            maxLength={500}
            autoComplete="off"
          />
          {error && <Alert>{error}</Alert>}
          <div className="flex flex-wrap gap-3">
            <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
              {busy ? 'Creando…' : 'Crear y empezar a cargar'}
            </button>
            <button type="button" className={SECONDARY} onClick={onBack}>
              Volver
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
