'use client';

import {
  PublicTicketRequestSchema,
  PublicTicketResponseSchema,
  ticketLabel,
  type PublicTicketResponse,
} from '@yebo/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { AuthRequestError, apiFetch } from '@/lib/auth-client';
import { PrintSheets } from './ticket-print';
import { TicketDigital } from './ticket-digital';

type State =
  | { kind: 'loading' }
  | { kind: 'invalid' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: PublicTicketResponse };

const CLOSED_TEXT = {
  CANCELLED: 'Este boleto está anulado y ya no sirve para embarcar.',
  REFUNDED: 'Este boleto está reembolsado y ya no sirve para embarcar.',
  EXCHANGED: 'Este boleto se cambió por otro: pide a la empresa el enlace del boleto nuevo.',
} as const;

/**
 * Boleto del pasajero (8.6b; P27). El token llega en el fragmento (#), que no viaja al servidor ni al Referer; se
 * conserva en la dirección para poder guardar la página. Horizontal si hay espacio y, si no, el modo celular.
 */
export function PublicTicket({ company, logo }: { company: string; logo: string | null }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [round, setRound] = useState(0);

  useEffect(() => {
    const again = () => setRound((r) => r + 1);
    window.addEventListener('hashchange', again);
    return () => window.removeEventListener('hashchange', again);
  }, []);

  useEffect(() => {
    let active = true;
    const body = PublicTicketRequestSchema.safeParse({ token: window.location.hash.slice(1) });
    if (!body.success) {
      setState({ kind: 'invalid' });
      return;
    }
    setState({ kind: 'loading' });
    apiFetch('/api/v1/public/tickets', { method: 'POST', body: JSON.stringify(body.data) })
      .then(async (res) => PublicTicketResponseSchema.parse(await res.json()))
      .then((data) => active && setState({ kind: 'ready', data }))
      .catch((e: unknown) => {
        if (!active) return;
        if (e instanceof AuthRequestError && e.status === 404) setState({ kind: 'invalid' });
        else {
          setState({
            kind: 'error',
            message:
              e instanceof AuthRequestError && e.status === 429
                ? 'Se abrió demasiadas veces. Espera un minuto y vuelve a intentarlo.'
                : 'No pudimos cargar tu boleto. Revisa tu conexión y vuelve a intentarlo.',
          });
        }
      });
    return () => {
      active = false;
    };
  }, [round]);

  if (state.kind === 'ready' && state.data.state === 'VALID') {
    const t = state.data.ticket;
    const printable = t.qr !== null;
    return (
      <main className="min-h-dvh bg-[#f3f6f5] min-[900px]:bg-[#263747] print:bg-white">
        <div className="mx-auto flex max-w-[1160px] flex-col gap-6 min-[900px]:px-10 min-[900px]:py-12 print:hidden">
          <div className="hidden flex-wrap items-center justify-between gap-3 min-[900px]:flex">
            <h1 className="font-display text-[1.375rem] font-extrabold text-white">
              Tu boleto de {t.origin} a {t.destination}
            </h1>
            {printable && <PrintButton className="px-5" />}
          </div>
          <h1 className="sr-only min-[900px]:hidden">
            Tu boleto de {t.origin} a {t.destination}
          </h1>
          <TicketDigital t={t} logo={logo} />
          {printable && (
            <div className="mx-auto w-full max-w-[30rem] px-6 pb-8 min-[900px]:hidden">
              <PrintButton className="w-full" />
            </div>
          )}
        </div>
        {/* Al imprimir o guardar como PDF: la hoja A4. */}
        <div className="hidden print:block">
          <PrintSheets tickets={[t]} format="a4" logo={logo} />
        </div>
      </main>
    );
  }
  return (
    <Message company={company}>
      {state.kind === 'loading' && <p role="status">Cargando tu boleto…</p>}
      {state.kind === 'invalid' && (
        <>
          <h1 className="font-display text-2xl font-extrabold">Este enlace no es válido o ya venció</h1>
          <p>Copia el enlace completo, tal como te lo enviaron, o pide uno nuevo a {company}.</p>
        </>
      )}
      {state.kind === 'error' && (
        <>
          <h1 className="font-display text-2xl font-extrabold">No se pudo abrir tu boleto</h1>
          <p role="alert">{state.message}</p>
          <button
            type="button"
            onClick={() => setRound((r) => r + 1)}
            className="min-h-12 self-start rounded-[10px] bg-[#16c7b2] px-5 font-bold text-[#101d2b]"
          >
            Reintentar
          </button>
        </>
      )}
      {state.kind === 'ready' && state.data.state === 'CLOSED' && (
        <>
          <h1 className="font-display text-2xl font-extrabold">Boleto {ticketLabel(state.data.code)}</h1>
          <p>{CLOSED_TEXT[state.data.status]}</p>
          <p>Si tienes dudas, comunícate con {company}.</p>
        </>
      )}
    </Message>
  );
}

function PrintButton({ className }: { className: string }) {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className={`min-h-12 rounded-[10px] bg-[#16c7b2] font-bold text-[#101d2b] ${className}`}
    >
      Imprimir o guardar PDF
    </button>
  );
}

function Message({ company, children }: { company: string; children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#263747] p-5">
      <div className="flex w-full max-w-[32rem] flex-col gap-4 rounded-[18px] bg-[#f3f6f5] p-7 text-[#101d2b]">
        <p className="text-sm font-semibold text-[#4a5560]">{company}</p>
        {children}
      </div>
    </main>
  );
}
