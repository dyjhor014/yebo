import Link from 'next/link';
import type { ReactNode } from 'react';

/** Pantallas del celular, a pantalla completa y sin carril: recibir un traslado (9.6c) y cargar en el muelle (10.5c). */
const BIG =
  'inline-flex min-h-13 w-full items-center justify-center rounded-[var(--radius-control)] px-4 text-base font-bold disabled:opacity-60';
export const BIG_PRIMARY = `${BIG} bg-action text-on-action hover:bg-action-hover`;
export const BIG_SECONDARY = `${BIG} border border-control-strong bg-raised text-ink hover:bg-ink/5`;
export const BIG_DANGER = `${BIG} bg-danger text-raised hover:bg-danger/90`;
export const PHONE_HEADING =
  'font-display text-[1.375rem] font-extrabold tracking-[-0.01em] outline-none [overflow-wrap:anywhere]';
/** Una pestaña de la barra de abajo. */
export const phoneTab = (current: boolean) =>
  `min-h-14 border-t-3 text-sm font-bold focus-visible:outline-offset-[-4px] disabled:text-ink-muted ${
    current ? 'border-action' : 'border-transparent'
  }`;
export const PHONE_NAV =
  'sticky bottom-0 grid border-t border-divider bg-raised pb-[env(safe-area-inset-bottom)]';

export function PhoneFrame({
  title,
  subtitle,
  status,
  back,
  backLabel,
  children,
}: {
  title: string;
  subtitle?: string;
  status?: string;
  back: string;
  backLabel: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[34rem] flex-col">
      <header className="yebo-rail flex flex-col gap-1.5 bg-rail px-4 pt-2 pb-4 text-on-rail">
        <Link
          href={back}
          className="inline-flex min-h-11 items-center self-start text-sm font-semibold underline"
        >
          ← {backLabel}
        </Link>
        <h1 className="font-display text-xl font-extrabold [overflow-wrap:anywhere]">{title}</h1>
        {subtitle && <p className="text-[0.8125rem] text-on-rail-muted">{subtitle}</p>}
        {status && (
          <p role="status" className="text-[0.9375rem] font-semibold">
            {status}
          </p>
        )}
      </header>
      {children}
    </div>
  );
}
