'use client';

import type { DeskBoard, DeskPlace, DeskZone } from '@yebo/contracts';
import { SECONDARY, ScrollRegion } from '@yebo/ui/form';
import type { ReactNode } from 'react';
import { placeLabel, togglePlace, type Picked } from '@/lib/sale-draft';

/** «2A» antes que «10A». */
const NATURAL = new Intl.Collator('es', { numeric: true });

const price = (p: string | null) => (p === null ? 'sin tarifa' : `S/ ${p}`);

/** Lugares del tramo (maqueta 8.6): asientos en su posición del plano, camarotes con sus camas y cupos por zona. */
export function SeatPlan({
  board,
  picked,
  max,
  onChange,
}: {
  board: DeskBoard;
  picked: Picked;
  /** Cuántos pasajeros caben todavía en la reserva. */
  max: number;
  onChange: (p: Picked) => void;
}) {
  const toggle = (p: DeskPlace) => onChange({ ...picked, codes: togglePlace(board, picked.codes, p) });
  return (
    <div className="flex flex-col gap-6">
      {board.zones.map((z) => (
        <section key={z.code} aria-label={z.name} className="flex flex-col gap-2">
          <h3 className="text-[0.9375rem] font-bold">
            {z.name}
            {z.deck > 0 ? ` · piso ${z.deck + 1}` : ''}
            <ZonePrice zone={z} />
          </h3>
          <Places zone={z} picked={picked} max={max} onToggle={toggle} />
          {z.pooled && (
            <Pooled
              zone={z}
              count={picked.zones[z.code] ?? 0}
              max={max}
              onChange={(n) => onChange({ ...picked, zones: { ...picked.zones, [z.code]: n } })}
            />
          )}
        </section>
      ))}
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] text-ink-muted">
        <span>Borde fino: libre</span>
        <span>Relleno con borde grueso: elegido</span>
        <span>Tachado: ocupado en el tramo o sin tarifa</span>
      </p>
    </div>
  );
}

/** Un solo precio en la zona: se dice una vez. */
function ZonePrice({ zone }: { zone: DeskZone }) {
  const prices = [
    ...new Set([...zone.places.map((p) => p.price), ...(zone.pooled ? [zone.pooled.price] : [])]),
  ];
  if (prices.length !== 1) return null;
  return <span className="font-normal text-ink-muted"> · {price(prices[0] ?? null)}</span>;
}

function PlaceButton({
  place,
  on,
  full,
  onToggle,
  wide = false,
}: {
  place: DeskPlace;
  on: boolean;
  full: boolean;
  onToggle: (p: DeskPlace) => void;
  wide?: boolean;
}) {
  const available = place.free && place.price !== null;
  const name = placeLabel(place);
  const state = on ? 'elegido' : !place.free ? 'ocupado' : place.price === null ? 'no se vende' : 'libre';
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={!available || (full && !on)}
      onClick={() => onToggle(place)}
      aria-label={`${name.charAt(0).toUpperCase()}${name.slice(1)} · ${price(place.price)}, ${state}`}
      className={`min-h-11 rounded-[var(--radius-control)] text-sm font-bold ${wide ? 'px-3 text-left' : 'w-11'} ${
        on
          ? 'border-[3px] border-control-strong bg-action text-on-action'
          : available
            ? 'border border-control bg-raised text-ink hover:border-control-strong disabled:opacity-60'
            : 'border border-control bg-ink/10 text-ink line-through'
      }`}
    >
      {wide ? (
        <>
          {name.charAt(0).toUpperCase() + name.slice(1)}
          <span className="font-normal"> · {price(place.price)}</span>
        </>
      ) : (
        place.code
      )}
    </button>
  );
}

function Places({
  zone,
  picked,
  max,
  onToggle,
}: {
  zone: DeskZone;
  picked: Picked;
  max: number;
  onToggle: (p: DeskPlace) => void;
}) {
  if (zone.places.length === 0) return null;
  const seats = zone.places.filter((p) => p.kind === 'SEAT' && p.parentCode === null);
  const others = zone.places
    .filter((p) => !seats.includes(p))
    .sort((a, b) => NATURAL.compare(a.code, b.code));
  // Cada camarote con sus camas (lo demás, por su código).
  const cabins = [...new Set(others.map((p) => p.parentCode ?? p.code))];
  const groups = cabins.map((c) => [c, others.filter((p) => (p.parentCode ?? p.code) === c)] as const);
  const button = (p: DeskPlace, wide: boolean) => (
    <PlaceButton
      place={p}
      on={picked.codes.includes(p.code)}
      full={max <= 0}
      onToggle={onToggle}
      wide={wide}
    />
  );
  return (
    <>
      {seats.length > 0 && <SeatGrid zone={zone} seats={seats} render={(p) => button(p, false)} />}
      {others.length > 0 && (
        <ul aria-label={`Camarotes y camas de ${zone.name}`} className="flex flex-col gap-3">
          {groups.map(([cabin, items]) => (
            <li key={cabin}>
              <ul aria-label={`Camarote ${cabin}`} className="flex flex-wrap gap-2">
                {items.map((p) => (
                  <li key={p.code}>{button(p, true)}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Las filas y columnas del plano, sin los espacios vacíos: un hueco de una o más celdas queda como un pasillo. */
function tracks(starts: number[]): { template: string; index: Map<number, number> } {
  const unique = [...new Set(starts)].sort((a, b) => a - b);
  const step = Math.min(...unique.slice(1).map((v, i) => v - (unique[i] as number)), Infinity);
  const index = new Map<number, number>();
  const parts: string[] = [];
  unique.forEach((v, i) => {
    if (i > 0 && v - (unique[i - 1] as number) > step) parts.push('1rem');
    parts.push('2.75rem');
    index.set(v, parts.length);
  });
  return { template: parts.join(' '), index };
}

function SeatGrid({
  zone,
  seats,
  render,
}: {
  zone: DeskZone;
  seats: DeskPlace[];
  render: (p: DeskPlace) => ReactNode;
}) {
  const cols = tracks(seats.map((s) => s.x));
  const rows = tracks(seats.map((s) => s.y));
  const ordered = [...seats].sort((a, b) => a.y - b.y || a.x - b.x);
  return (
    <ScrollRegion label={`Asientos de ${zone.name}`}>
      <ul
        aria-label={`Asientos de ${zone.name}`}
        className="grid w-max gap-1.5 p-1"
        style={{ gridTemplateColumns: cols.template, gridTemplateRows: rows.template }}
      >
        {ordered.map((p) => (
          <li key={p.code} style={{ gridColumn: cols.index.get(p.x), gridRow: rows.index.get(p.y) }}>
            {render(p)}
          </li>
        ))}
      </ul>
    </ScrollRegion>
  );
}

function Pooled({
  zone,
  count,
  max,
  onChange,
}: {
  zone: DeskZone;
  count: number;
  max: number;
  onChange: (n: number) => void;
}) {
  const pooled = zone.pooled as NonNullable<DeskZone['pooled']>;
  const available = pooled.price !== null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm">
        {available
          ? `Quedan ${pooled.free} cupos en todo el tramo`
          : 'Sin tarifa en este tramo: no se puede vender'}
      </p>
      <div className="flex items-center gap-3" role="group" aria-label={`Cupos de ${zone.name}`}>
        <button
          type="button"
          className={`${SECONDARY} w-11 px-0`}
          disabled={count === 0}
          aria-label={`Quitar un cupo de ${zone.name}`}
          onClick={() => onChange(count - 1)}
        >
          −
        </button>
        <span aria-live="polite" className="min-w-6 text-center font-bold">
          {count}
        </span>
        <button
          type="button"
          className={`${SECONDARY} w-11 px-0`}
          disabled={!available || count >= pooled.free || max <= 0}
          aria-label={`Agregar un cupo de ${zone.name}`}
          onClick={() => onChange(count + 1)}
        >
          +
        </button>
      </div>
    </div>
  );
}
