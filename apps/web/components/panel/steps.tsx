'use client';

import type { ReactNode } from 'react';

/** Los pasos de un registro (recibir encomiendas, pedido de carga): se vuelve a los anteriores, no se salta adelante. */
export function Steps({
  label,
  names,
  step,
  done,
  onGo,
}: {
  label: string;
  names: readonly string[];
  step: number;
  done: boolean;
  onGo: (step: number) => void;
}) {
  return (
    <ol aria-label={label} className="flex flex-wrap gap-2">
      {names.map((name, i) => {
        const current = i === step;
        const back = i < step && !done;
        const look = `inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 text-sm font-semibold ${
          current
            ? 'border-control-strong bg-ink text-canvas'
            : back
              ? 'border-control bg-raised text-ink hover:border-control-strong'
              : 'border-divider text-ink-muted'
        }`;
        return (
          <li key={name} aria-current={current ? 'step' : undefined}>
            {back ? (
              <button type="button" className={look} onClick={() => onGo(i)}>
                {i + 1}. {name}
              </button>
            ) : (
              <span className={look}>
                {i + 1}. {name}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Una fila del resumen: qué es y su valor. */
export function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right break-words">{children}</dd>
    </div>
  );
}
