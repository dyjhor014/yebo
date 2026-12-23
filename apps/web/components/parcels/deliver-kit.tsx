'use client';

import { SECONDARY } from '@yebo/ui/form';
import { useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '@/lib/site-api';
import { DocFields, NameFields, PERSON_DOC_TYPES, type DocDraft } from './parcel-fields';

/** Lo que comparten entregar encomiendas (9.6d) y entregar carga (10.5d). */
export type Person = DocDraft & { givenNames: string; lastNames: string };
export const NO_PERSON: Person = { docType: 'DNI', docNumber: '', givenNames: '', lastNames: '' };

/** Una acción con su espera y su error, dentro del recuadro de la encomienda. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setError(await fn());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

export function Fieldset({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-4 rounded-xl border border-divider p-4">
      <legend className="px-2 font-bold">{legend}</legend>
      {children}
    </fieldset>
  );
}

export function Who({
  value,
  onChange,
  hint,
}: {
  value: Person;
  onChange: (p: Person) => void;
  hint: string;
}) {
  return (
    <Fieldset legend="Quién recoge">
      <DocFields value={value} types={PERSON_DOC_TYPES} onChange={(d) => onChange({ ...value, ...d })} />
      <NameFields
        givenNames={value.givenNames}
        lastNames={value.lastNames}
        onChange={(v) => onChange({ ...value, ...v })}
      />
      <p className="text-sm text-ink-muted">{hint}</p>
    </Fieldset>
  );
}

export const busyLabel = (busy: boolean, label: string) => (busy ? 'Un momento…' : label);
/** Abre la cámara del celular, o el selector de archivos en una computadora. */
export function PhotoButton({ label, onFile }: { label: string; onFile: (f: File | undefined) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={SECONDARY} onClick={() => input.current?.click()}>
        {label}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </>
  );
}
