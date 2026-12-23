'use client';

import type { PublicCargoTracking, PublicTracking as ParcelTracking } from '@yebo/contracts';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { BrandLogo } from '@/components/ticket/ticket-parts';
import { AuthRequestError, apiFetch } from '@/lib/auth-client';
import {
  trackingView,
  whereToLook,
  type Found,
  type Stage,
  type StageIcon,
  type TrackingView,
} from '@/lib/public-tracking';
import css from './tracking.module.css';

type Problem = 'missing' | 'limited' | 'error';
type Result = { kind: 'found'; view: TrackingView } | { kind: Problem } | null;

const PROBLEM: Record<Problem, { title: string; text: string }> = {
  missing: {
    title: 'No encontramos ese código',
    text: 'Está en tu constancia o en tu cotización. Empieza con YE o YC, y siguen cinco caracteres y otros cinco.',
  },
  limited: {
    title: 'Espera un momento',
    text: 'Hiciste muchas consultas seguidas. Vuelve a intentar en unos minutos.',
  },
  error: { title: 'No pudimos consultar', text: 'Revisa tu conexión y vuelve a intentarlo.' },
};
const WIDE = 'mx-auto w-full max-w-[1080px] px-5';
const ON_DARK = 'focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#c5f36b]';
const H2 = 'font-display text-[1.375rem] leading-tight font-extrabold';

const PATH = { cargo: '/api/v1/public/cargo-tracking', parcel: '/api/v1/public/tracking' } as const;
async function ask(kind: Found['kind'], code: string): Promise<Found> {
  const res = await apiFetch(PATH[kind], { method: 'POST', body: JSON.stringify({ code }) });
  const t: unknown = await res.json();
  return kind === 'cargo' ? { kind, t: t as PublicCargoTracking } : { kind, t: t as ParcelTracking };
}
const notFound = (e: unknown) => e instanceof AuthRequestError && e.status === 404;

/**
 * Seguimiento público (9.6d; rediseñado en la 10.5d, maqueta aprobada): la misma página para encomiendas y carga. El
 * código va en el cuerpo de la consulta, nunca en la dirección. Muestra etapas, ciudades y fechas; la sucursal, solo
 * cuando se puede recoger.
 */
export function PublicTracking({ company, logo }: { company: string; logo: string | null }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // El foco va al resultado ya pintado (encontrado o el aviso), para que se lea y se siga desde ahí.
  useEffect(() => {
    if (result) heading.current?.focus();
  }, [result]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const places = whereToLook(code);
    if (places.length === 0) return setResult({ kind: 'missing' });
    setBusy(true);
    try {
      let found: Found | null = null;
      for (const place of places) {
        found ??= await ask(place, code.trim()).catch((err: unknown) => {
          if (notFound(err)) return null;
          throw err;
        });
      }
      setResult(found ? { kind: 'found', view: trackingView(found) } : { kind: 'missing' });
    } catch (err) {
      setResult({ kind: err instanceof AuthRequestError && err.status === 429 ? 'limited' : 'error' });
    } finally {
      setBusy(false);
    }
  };
  const view = result?.kind === 'found' ? result.view : null;
  const form = (
    <SearchForm
      code={code}
      busy={busy}
      big={view === null}
      onCode={setCode}
      onSubmit={(e) => void submit(e)}
    />
  );

  return (
    <div className="flex min-h-dvh flex-col bg-[#f3f6f5] text-[#101d2b]">
      <header className="bg-[#101d2b] py-6 text-white">
        <div className={`${WIDE} flex flex-wrap items-center justify-between gap-x-8 gap-y-4`}>
          <span className="inline-flex min-w-0 items-center gap-3">
            {logo && (
              // Logo ya recodificado por la API; sin optimización de imagen de Next.
              <img
                src={logo}
                alt=""
                className="h-11 w-auto max-w-[8rem] rounded-lg bg-white object-contain p-1"
              />
            )}
            <span className="font-display text-xl leading-tight font-extrabold [overflow-wrap:anywhere]">
              {company}
            </span>
          </span>
          {view && form}
        </div>
      </header>
      <main className="flex flex-1 flex-col">
        <section aria-label="Resultado" className="flex flex-col">
          <div className="bg-[#101d2b] pt-4 pb-11 text-white">
            <div className={`${WIDE} flex flex-col gap-10`}>
              {view ? (
                <>
                  <div className="flex flex-col gap-2.5">
                    <p className="font-semibold text-[#16c7b2]">
                      {view.leg} · <span className="whitespace-nowrap">{view.label}</span>
                    </p>
                    <Title heading={heading}>{view.title}</Title>
                    {view.text && (
                      <p className="max-w-[620px] text-lg leading-normal text-[#e3e7e8]">{view.text}</p>
                    )}
                    {view.pickup && (
                      <p className="text-lg leading-normal text-[#e3e7e8]">
                        Recógela en <strong className="text-white">{view.pickup.branchName}</strong>
                        <strong className="block font-display text-2xl leading-snug font-extrabold text-[#c5f36b]">
                          {view.pickup.address}
                        </strong>
                      </p>
                    )}
                    {view.pickup?.phones.map((p) => (
                      <a
                        key={p}
                        href={`tel:${p.replace(/[^\d+]/g, '')}`}
                        className={`${ON_DARK} flex min-h-11 items-center self-start text-lg font-semibold underline underline-offset-4`}
                      >
                        Llamar al {p}
                      </a>
                    ))}
                  </div>
                  {view.stages.length > 0 && <Stages stages={view.stages} />}
                </>
              ) : (
                <div className="flex flex-col gap-6">
                  <div role={result ? 'alert' : undefined} className="flex flex-col gap-2.5">
                    <Title heading={heading}>
                      {result && result.kind !== 'found' ? PROBLEM[result.kind].title : 'Sigue tu envío'}
                    </Title>
                    <p className="max-w-[620px] text-lg leading-normal text-[#e3e7e8]">
                      {result && result.kind !== 'found'
                        ? PROBLEM[result.kind].text
                        : 'Escribe el código de tu constancia o de tu cotización. Empieza con YE o YC.'}
                    </p>
                  </div>
                  {form}
                </div>
              )}
            </div>
          </div>
          {view && <Details v={view} />}
        </section>
      </main>
      <footer
        className={`${WIDE} flex flex-wrap items-center justify-between gap-3 pt-5 pb-6 text-[0.9375rem] leading-snug`}
      >
        <BrandLogo size={30} name="#101d2b" />
        <span>
          Muestra las etapas, no la posición exacta. Por tu privacidad, sin nombres, valor ni placas.
        </span>
      </footer>
    </div>
  );
}

function Title({
  heading,
  children,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  return (
    <h1
      ref={heading}
      tabIndex={-1}
      className="font-display text-[clamp(2.375rem,6vw,4rem)] leading-[1.05] font-extrabold tracking-[-0.035em] text-balance outline-none"
    >
      {children}
    </h1>
  );
}

function SearchForm({
  code,
  busy,
  big,
  onCode,
  onSubmit,
}: {
  code: string;
  busy: boolean;
  big: boolean;
  onCode: (v: string) => void;
  onSubmit: (e: FormEvent) => void;
}) {
  const id = useId();
  const height = big ? 'min-h-[60px] text-xl' : 'min-h-12 text-[1.0625rem]';
  return (
    <form
      aria-label="Buscar un envío"
      className={`flex flex-wrap items-end gap-2.5 ${big ? 'max-w-[620px]' : 'max-w-[460px] flex-[1_1_340px]'}`}
      onSubmit={onSubmit}
    >
      <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-1.5">
        <label htmlFor={id} className="text-[0.9375rem] font-semibold whitespace-nowrap text-[#f3f6f5]">
          Código de la encomienda o de la carga
        </label>
        <input
          id={id}
          value={code}
          onChange={(e) => onCode(e.target.value)}
          placeholder="YE- o YC-XXXXX-XXXXX"
          required
          maxLength={40}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          className={`${height} ${ON_DARK} w-full rounded-xl border-2 border-[#c9cfd2] bg-white px-4 font-bold text-[#101d2b] placeholder:font-normal placeholder:text-[#59626c]`}
        />
      </div>
      <button
        type="submit"
        disabled={busy}
        aria-busy={busy || undefined}
        className={`${height} ${ON_DARK} rounded-xl bg-[#16c7b2] px-6 font-bold text-[#101d2b] disabled:opacity-70`}
      >
        {busy ? 'Buscando…' : 'Buscar'}
      </button>
    </form>
  );
}

const ICON: Record<StageIcon, string[]> = {
  box: ['M3 8l9-5 9 5v9l-9 5-9-5z', 'M3 8l9 5 9-5M12 13v9'],
  place: ['M3 21V8l9-5 9 5v13', 'M8 21v-4h4v4M12 21v-8h4v8M8 17v-4h4'],
  go: ['M3 12h17M13 5l7 7-7 7'],
  arrive: ['M3 21V9l9-6 9 6v12', 'M8 21v-8h8v8'],
  done: ['M4 12.5l5.5 5.5L20 6.5'],
};

/** Las etapas: las hechas, la de ahora y las que faltan. Lo que el dibujo dice con color, va también en texto. */
function Stages({ stages }: { stages: Stage[] }) {
  const width = 1000 / stages.length;
  const x = (i: number) => width * (i + 0.5);
  const y = (i: number) => (i % 2 === 0 ? 52 : 108);
  return (
    <div className={css.box}>
      <div className="relative">
        <svg className={css.route} viewBox="0 0 1000 160" preserveAspectRatio="none" aria-hidden="true">
          {stages.slice(1).map((s, i) => {
            const from = stages[i];
            const middle = (x(i) + x(i + 1)) / 2;
            const walked = from?.state === 'done';
            return (
              <path
                key={s.key}
                d={`M${x(i)} ${y(i)} C${middle} ${y(i)} ${middle} ${y(i + 1)} ${x(i + 1)} ${y(i + 1)}`}
                fill="none"
                stroke={walked ? '#16c7b2' : from?.moving ? '#c5f36b' : '#5b6b7a'}
                strokeWidth={walked || from?.moving ? 5 : 3}
                strokeDasharray={walked ? undefined : from?.moving ? '12 12' : '2 10'}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                className={from?.moving ? css.flow : undefined}
              />
            );
          })}
        </svg>
        <ol
          aria-label="Etapas del envío"
          className={css.stages}
          style={{ '--n': stages.length } as CSSProperties}
        >
          {stages.map((s) => (
            <li
              key={s.key}
              className={css.stage}
              data-state={s.state}
              data-moving={s.moving || undefined}
              aria-current={s.state === 'now' ? 'step' : undefined}
            >
              <span className={css.node}>
                <svg
                  width="30"
                  height="30"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  {ICON[s.icon].map((d) => (
                    <path key={d} d={d} />
                  ))}
                </svg>
              </span>
              <span className="flex min-w-0 flex-col gap-0.5 pt-1">
                <strong
                  className={`font-display text-xl leading-tight font-extrabold ${s.state === 'next' ? 'text-[#c9cfd2]' : ''}`}
                >
                  {s.label}
                  {s.state === 'next' && <span className="sr-only"> (falta)</span>}
                </strong>
                {s.place && <span className="leading-snug text-[#f3f6f5]">{s.place}</span>}
                {s.when && <span className="text-[0.9375rem] leading-snug text-[#c9cfd2]">{s.when}</span>}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function Details({ v }: { v: TrackingView }) {
  if (v.units.length === 0 && !v.toCollect && v.history.length === 0) return null;
  return (
    <div className={`${WIDE} pt-8 pb-4`}>
      <div className={css.box}>
        <div className={css.two}>
          {v.units.length > 0 && (
            <div className="flex flex-col gap-3">
              <h2 className={H2}>Qué lleva</h2>
              <ul className="text-[1.0625rem] leading-relaxed">
                {v.units.map((u) => (
                  <li key={u}>{u}</li>
                ))}
              </ul>
            </div>
          )}
          {v.toCollect && (
            <div className="flex flex-col gap-3">
              <h2 className={H2}>Para recogerla</h2>
              <p className="text-[1.0625rem] leading-normal">{v.toCollect}</p>
            </div>
          )}
          {v.history.length > 0 && (
            <div className="flex flex-col gap-3">
              <h2 className={H2}>Historial</h2>
              <ol aria-label="Historial" className="flex flex-col gap-2.5">
                {v.history.map((e, i) => (
                  <li key={i} className="text-[1.0625rem] leading-snug">
                    <strong>{e.label}</strong>
                    <span className="block text-[0.9375rem] text-[#4a5560]">{e.detail}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
