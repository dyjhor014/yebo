import type { ReactNode } from 'react';
import { printHref, type PrintKind } from '@/lib/shipment-format';

/** Etiquetas o constancia, en otra pestaña: lo que se está haciendo sigue a la vista. */
export function PrintLink({
  id,
  kind,
  className,
  children,
}: {
  id: string;
  kind: PrintKind;
  className: string;
  children: ReactNode;
}) {
  return (
    <a href={printHref(id, kind)} target="_blank" rel="noopener" className={className}>
      {children}
      <span className="sr-only"> (en otra pestaña)</span>
    </a>
  );
}
