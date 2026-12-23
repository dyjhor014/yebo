import type { Bar } from '@/lib/cargo-assign';

/** Cuánto queda de cada cupo de una zona (Fase 10.5b). Los números van escritos: la barra solo acompaña. */
export function OccupancyBars({ bars, label }: { bars: readonly Bar[]; label: string }) {
  if (bars.length === 0) return null;
  return (
    <ul aria-label={label} className="flex flex-col gap-2.5">
      {bars.map((b) => (
        <li key={b.key} className="flex flex-col gap-1.5 text-sm">
          <span className="flex flex-wrap justify-between gap-x-3">
            <span className="font-semibold">{b.label}</span>
            <span>{b.text}</span>
          </span>
          <span
            aria-hidden="true"
            className="flex h-2.5 overflow-hidden rounded-full border border-control bg-canvas"
          >
            <span className="bg-ink-muted" style={{ width: `${b.usedPct}%` }} />
            <span className="bg-action" style={{ width: `${b.ownPct}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}
