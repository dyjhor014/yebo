'use client';

import type { CargoDeskBoard } from '@yebo/contracts';
import { ScrollRegion } from '@yebo/ui/form';
import type { PlaceDraft, SlotOffer, ZoneOffer } from '@/lib/cargo-draft';
import { meters } from '@/lib/cargo-format';

const NAME = { free: 'Libre', busy: 'Ocupado', small: 'No cabe', taken: 'Otro renglón' } as const;
const EDGES = { RIVER: ['Proa', 'Popa'], LAND: ['Frente', 'Atrás'] } as const;

/** Dónde va un renglón (Fase 10.5a, maqueta aprobada): los espacios en su sitio del plano, o la zona sin espacios. */
export function ZonePlan({
  offers,
  modality,
  picked,
  onPick,
}: {
  offers: ZoneOffer[];
  modality: CargoDeskBoard['modality'];
  picked: PlaceDraft | null;
  onPick: (place: PlaceDraft) => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      {offers.map((o) => {
        const here = picked?.zoneCode === o.zone.code;
        const chosen = here ? o.slots.find((s) => s.slot.code === picked.slotCode) : undefined;
        return (
          <section key={o.zone.code} aria-label={o.zone.name} className="flex flex-col gap-2">
            <h3 className="text-[0.9375rem] font-bold">{o.zone.name}</h3>
            {o.slots.length > 0 ? (
              <SlotPlan
                offer={o}
                modality={modality}
                picked={here && picked.slotCode ? [picked.slotCode] : []}
                onPick={(slotCode) => onPick({ zoneCode: o.zone.code, slotCode })}
              />
            ) : (
              o.reason === null && (
                <button
                  type="button"
                  aria-pressed={here}
                  onClick={() => onPick({ zoneCode: o.zone.code, slotCode: null })}
                  className={`min-h-11 self-start rounded-[var(--radius-control)] px-4 text-sm font-semibold ${
                    here
                      ? 'border-[3px] border-control-strong bg-action text-on-action'
                      : 'border border-control bg-raised text-ink hover:border-control-strong'
                  }`}
                >
                  {here ? 'Elegida' : 'Elegir esta zona'}, sin espacio numerado
                </button>
              )
            )}
            {o.reason && <p className="text-sm text-ink-muted">{o.reason}</p>}
            {chosen && (
              <p className="text-sm text-ink-muted">
                {chosen.slot.code} mide {meters(chosen.size.lengthCm)} × {meters(chosen.size.widthCm)} m: el
                vehículo cabe.
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** Columnas y filas del plano, por orden: la posición se reconoce sin dibujar la cubierta a escala. */
const order = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);

/** Los espacios de una zona, cada uno con su estado en palabras. */
export function SlotPlan({
  offer,
  modality,
  picked,
  onPick,
}: {
  offer: ZoneOffer;
  modality: CargoDeskBoard['modality'];
  picked: readonly string[];
  onPick: (slotCode: string) => void;
}) {
  const edges = EDGES[modality];
  const cols = order(offer.slots.map((s) => s.slot.x));
  const rows = order(offer.slots.map((s) => s.slot.y));
  const slots = [...offer.slots].sort((a, b) => a.slot.y - b.slot.y || a.slot.x - b.slot.x);
  const look = (s: SlotOffer, on: boolean) =>
    on
      ? 'border-[3px] border-control-strong bg-action text-on-action'
      : s.state === 'free' && offer.reason === null
        ? 'border border-control bg-raised text-ink hover:border-control-strong'
        : 'border border-control bg-ink/10 text-ink';
  return (
    <ScrollRegion label={`Espacios de ${offer.zone.name}`}>
      <div className="flex w-max min-w-full max-w-full flex-col items-stretch gap-2 rounded-xl border border-divider bg-canvas p-3 sm:w-fit sm:min-w-72">
        <span className="text-center text-sm text-ink-muted">{edges[0]}</span>
        <ul
          aria-label={`Espacios de ${offer.zone.name}`}
          className="grid gap-2"
          style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(5.5rem, 1fr))` }}
        >
          {slots.map((s) => {
            const on = picked.includes(s.slot.code);
            const state = on ? 'Elegido' : NAME[s.state];
            return (
              <li
                key={s.slot.code}
                style={{ gridColumn: cols.indexOf(s.slot.x) + 1, gridRow: rows.indexOf(s.slot.y) + 1 }}
              >
                <button
                  type="button"
                  aria-pressed={on}
                  disabled={!on && (s.state !== 'free' || offer.reason !== null)}
                  onClick={() => onPick(s.slot.code)}
                  className={`flex min-h-16 w-full flex-col items-center justify-center rounded-[var(--radius-control)] px-2 text-sm ${look(s, on)}`}
                >
                  <span className="sr-only">Espacio </span>
                  <strong
                    className={`text-base ${(s.state === 'busy' || s.state === 'taken') && !on ? 'line-through' : ''}`}
                  >
                    {s.slot.code}
                  </strong>{' '}
                  {state}
                </button>
              </li>
            );
          })}
        </ul>
        <span className="text-center text-sm text-ink-muted">{edges[1]}</span>
      </div>
    </ScrollRegion>
  );
}
