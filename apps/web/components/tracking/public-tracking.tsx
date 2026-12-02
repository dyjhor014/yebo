'use client';

import {
  TrackRequestSchema,
  type PublicTracking as Tracking,
  type PublicTrackingStatus,
} from '@yebo/contracts';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { BrandLogo } from '@/components/ticket/ticket-parts';
import { AuthRequestError, apiFetch } from '@/lib/auth-client';

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'found'; data: Tracking }
  | { kind: 'missing' }
  | { kind: 'limited' }
  | { kind: 'error' };

const TITLE: Record<PublicTrackingStatus, string> = {
  RECEIVED: 'Recibida',
  IN_WAREHOUSE: 'En almacén',
  IN_TRANSIT: 'En camino',
  READY_FOR_PICKUP: 'Lista para recoger',
  DELIVERED: 'Entregada',
  RETURNED: 'Devuelta',
  CANCELLED: 'Anulada',
  IN_REVIEW: 'En revisión',
};

/** Lo que significa para quien consulta, sin nombres ni contenido. */
function explain(t: Tracking): string {
  const key = t.requiresPin ? 'Lleva clave de entrega. ' : '';
  switch (t.status) {
    case 'READY_FOR_PICKUP':
      return t.requiresPin
        ? 'Lleva clave de entrega: la tiene quien la envió. Trae también tu documento.'
        : 'Trae tu documento: se entrega al destinatario o a quien autorizó quien la envió.';
    case 'RECEIVED':
    case 'IN_WAREHOUSE':
    case 'IN_TRANSIT':
      return `${key}La sucursal para recoger aparece aquí cuando esté lista.`;
    case 'DELIVERED':
      return 'Ya se entregó.';
    case 'RETURNED':
      return 'Se devolvió a quien la envió.';
    case 'CANCELLED':
      return 'Se anuló su recepción. Comunícate con la agencia donde se envió.';
    case 'IN_REVIEW':
      return 'La empresa está revisando tu envío. Comunícate con la agencia donde se envió.';
  }
}

const WHEN = new Intl.DateTimeFormat('es-PE', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'America/Lima',
});

/**
 * Seguimiento público (9.6d, maqueta aprobada): el código va en el cuerpo de la consulta, nunca en la dirección. Muestra
 * estado, ciudades y fechas; la sucursal, solo cuando está lista para recoger.
 */
export function PublicTracking({ company, logo }: { company: string; logo: string | null }) {
  const id = useId();
  const [code, setCode] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });
  const result = useRef<HTMLHeadingElement>(null);
  // El foco va al resultado ya pintado (encontrada o el aviso), para que se lea y se siga desde ahí.
  useEffect(() => {
    if (state.kind !== 'idle' && state.kind !== 'loading') result.current?.focus();
  }, [state]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = TrackRequestSchema.safeParse({ code });
    if (!body.success) return setState({ kind: 'missing' });
    setState({ kind: 'loading' });
    try {
      const res = await apiFetch('/api/v1/public/tracking', {
        method: 'POST',
        body: JSON.stringify(body.data),
      });
      setState({ kind: 'found', data: (await res.json()) as Tracking });
    } catch (err) {
      setState(
        err instanceof AuthRequestError && err.status === 404
          ? { kind: 'missing' }
          : err instanceof AuthRequestError && err.status === 429
            ? { kind: 'limited' }
            : { kind: 'error' },
      );
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[#f3f6f5] text-[#101d2b]">
      <header className="bg-[#101d2b] px-[clamp(16px,5vw,64px)] py-5 text-[#f3f6f5]">
        <span className="inline-flex items-center gap-3">
          {logo && (
            // Logo ya recodificado por la API; sin optimización de imagen de Next.
            <img
              src={logo}
              alt=""
              className="h-10 w-auto max-w-[8rem] rounded-lg bg-white object-contain p-1"
            />
          )}
          <span className="font-display text-[1.1875rem] leading-tight font-extrabold">{company}</span>
        </span>
      </header>
      <main className="mx-auto flex w-full max-w-[760px] flex-1 flex-col gap-6 px-4 py-7 sm:px-8 sm:py-12">
        <h1 className="font-display text-[2.125rem] leading-[1.1] font-extrabold tracking-[-0.03em] sm:text-[2.75rem]">
          Sigue tu encomienda
        </h1>
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void submit(e)}>
          <label
            htmlFor={id}
            className="flex flex-[1_1_16rem] flex-col gap-1.5 text-[0.9375rem] font-semibold"
          >
            Código de la encomienda
            <input
              id={id}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="YE-XXXXX-XXXXX"
              required
              maxLength={40}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              className="min-h-[52px] w-full rounded-[10px] border border-[#6b7680] bg-white px-3.5 text-lg font-semibold text-[#101d2b] placeholder:font-normal placeholder:text-[#59626c] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#101d2b]"
            />
          </label>
          <button
            type="submit"
            disabled={state.kind === 'loading'}
            aria-busy={state.kind === 'loading' || undefined}
            className="min-h-[52px] rounded-[10px] bg-[#16c7b2] px-6 font-bold text-[#101d2b] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#101d2b] disabled:opacity-70"
          >
            {state.kind === 'loading' ? 'Buscando…' : 'Buscar'}
          </button>
        </form>
        <section
          aria-label="Resultado"
          aria-live="polite"
          className="flex flex-col gap-5 rounded-2xl border border-[#d8dcdd] bg-white p-6"
        >
          {state.kind === 'idle' || state.kind === 'loading' ? (
            <p className="text-base leading-normal text-[#4a5560]">
              {state.kind === 'loading'
                ? 'Buscando tu encomienda…'
                : 'Escribe el código de tu constancia: YE, cinco caracteres y otros cinco.'}
            </p>
          ) : state.kind === 'found' ? (
            <Found t={state.data} heading={result} />
          ) : (
            <Problem heading={result} title={PROBLEM[state.kind].title}>
              {PROBLEM[state.kind].text}
            </Problem>
          )}
        </section>
      </main>
      <footer className="flex flex-wrap items-center justify-between gap-3 px-[clamp(16px,5vw,64px)] py-5 text-sm">
        <BrandLogo size={22} name="#101d2b" />
        <span>Por tu privacidad, aquí no se muestran nombres ni el contenido.</span>
      </footer>
    </div>
  );
}

const PROBLEM = {
  missing: {
    title: 'No encontramos ese código',
    text: 'Revisa que esté completo, como en tu constancia: YE, cinco caracteres y otros cinco.',
  },
  limited: {
    title: 'Espera un momento',
    text: 'Hiciste muchas consultas seguidas. Vuelve a intentar en unos minutos.',
  },
  error: {
    title: 'No pudimos consultar',
    text: 'Revisa tu conexión y vuelve a intentarlo.',
  },
} as const;

function Problem({
  heading,
  title,
  children,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  title: string;
  children: ReactNode;
}) {
  return (
    <div role="alert" className="flex flex-col gap-2">
      <h2
        ref={heading}
        tabIndex={-1}
        className="font-display text-[1.625rem] leading-tight font-extrabold outline-none"
      >
        {title}
      </h2>
      <p className="text-base leading-normal">{children}</p>
    </div>
  );
}

function Found({ t, heading }: { t: Tracking; heading: RefObject<HTMLHeadingElement | null> }) {
  const events = [...t.events].reverse();
  return (
    <>
      <div className="flex flex-col gap-2">
        <p className="text-[0.9375rem] text-[#4a5560]">
          {t.label} · {t.originCity} → {t.destinationCity}
        </p>
        <h2
          ref={heading}
          tabIndex={-1}
          className="font-display text-[1.875rem] leading-[1.15] font-extrabold tracking-[-0.02em] outline-none"
        >
          {TITLE[t.status]}
        </h2>
        <p className="text-base leading-normal">{explain(t)}</p>
      </div>
      {t.pickup && (
        <div className="rounded-xl bg-[#f3f6f5] p-4 text-base leading-normal">
          <strong>{t.pickup.branchName}</strong>
          <br />
          {t.pickup.address}
          {t.pickup.phones.map((p) => (
            <a
              key={p}
              href={`tel:${p.replace(/[^\d+]/g, '')}`}
              className="flex min-h-11 items-center font-semibold underline underline-offset-4"
            >
              {p}
            </a>
          ))}
        </div>
      )}
      <ol aria-label="Historial" className="flex flex-col">
        {events.map((e, i) => (
          <li key={`${e.at}${e.status}`} className="grid grid-cols-[16px_1fr] gap-3.5 py-2.5">
            <span
              aria-hidden="true"
              className={`mt-1.5 size-3.5 rounded-full border-2 border-[#101d2b] ${i === 0 ? 'bg-[#16c7b2]' : 'bg-white'}`}
            />
            <span className="text-base leading-snug">
              <strong>{TITLE[e.status]}</strong>
              <span className="block text-[0.9375rem] text-[#4a5560]">
                {[e.city, WHEN.format(new Date(e.at))].filter(Boolean).join(' · ')}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}
