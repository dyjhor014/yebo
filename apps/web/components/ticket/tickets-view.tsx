'use client';

import { siteAssetUrl, ticketLabel, type Booking, type TicketLink, type TicketView } from '@yebo/contracts';
import { Alert, PRIMARY, SECONDARY, ScrollRegion, Select, Success } from '@yebo/ui/form';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import {
  CARD,
  CARD_TITLE,
  DANGER_BUTTON,
  Empty,
  Loading,
  PAGE_BODY,
  PageHeader,
  fmtDate,
} from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { bookingsApi, ticketsApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';
import { ticketPassenger } from '@/lib/ticket-format';
import {
  TICKET_FORMATS,
  isTicketFormat,
  rememberRoll,
  rememberedRoll,
  type TicketFormat,
} from '@/lib/ticket-link';
import { TicketDigital } from './ticket-digital';
import { PrintSheets } from './ticket-print';

const OPEN = ['ISSUED', 'CHECKED_IN', 'BOARDED'];

/** Boletos de una reserva (8.6b): verlos, imprimirlos y compartir el enlace con cada pasajero. */
export function TicketsView() {
  const query = useSearchParams();
  const bookingId = query.get('reserva') ?? '';
  const only = query.get('boleto');
  const asked = query.get('formato');
  const { company } = usePanel();
  const asset = company.site.config.logoAssetId;
  const logo = asset && siteAssetUrl(asset);
  const [format, setFormat] = useState<TicketFormat>(isTicketFormat(asked) ? asked : 'digital');
  const [data, setData] = useState<{ booking: Booking; tickets: TicketView[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rollMm, setRollMm] = useState<number | undefined>(undefined);

  // El rollo de esta caja: «Térmica» abre el que se usó la última vez.
  useEffect(() => {
    if (asked === '80') setFormat(rememberedRoll() ?? '80');
  }, [asked]);

  useEffect(() => {
    let active = true;
    (async () => {
      const booking = await bookingsApi.get(bookingId);
      const ids = booking.items.flatMap((i) =>
        i.ticket && (only ? i.ticket.id === only : OPEN.includes(i.ticket.status)) ? [i.ticket.id] : [],
      );
      const tickets = await Promise.all(ids.map((id) => ticketsApi.get(id)));
      if (active) setData({ booking, tickets });
    })().catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [bookingId, only]);

  const faces = useMemo(() => (data ? data.tickets.map((t) => t.face) : []), [data]);
  const printable = format === 'digital' ? null : format;
  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="Boletos"
          subtitle={data ? `Reserva ${data.booking.code}` : 'Ver, imprimir y compartir'}
          actions={
            <Link href={`/panel/reservas?reserva=${bookingId}`} className={SECONDARY}>
              Ver la reserva
            </Link>
          }
        />
      </div>
      <div className={`${PAGE_BODY} max-w-[80rem] print:max-w-none print:gap-0 print:p-0`}>
        {error && <Alert>{error}</Alert>}
        {!data && !error && <Loading what="los boletos" />}
        {data && data.tickets.length === 0 && (
          <Empty>La reserva no tiene boletos vigentes: se anularon o se cambiaron por otros.</Empty>
        )}
        {data && data.tickets.length > 0 && (
          <>
            <div className="flex flex-wrap items-end gap-3 print:hidden">
              <div className="w-56">
                <Select
                  label="Formato"
                  value={format}
                  onChange={(e) => {
                    const next = e.target.value as TicketFormat;
                    setFormat(next);
                    rememberRoll(next);
                  }}
                >
                  {TICKET_FORMATS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              </div>
              {printable && (
                <button type="button" className={PRIMARY} onClick={() => window.print()}>
                  {printable === 'a4' ? 'Imprimir o guardar PDF' : 'Imprimir'}
                </button>
              )}
            </div>
            {printable && (
              <p className="text-sm text-ink-muted print:hidden">
                {printable === 'a4'
                  ? 'Para el PDF, elige «Guardar como PDF» en la ventana de impresión.'
                  : `En la ventana de impresión: rollo de ${printable} mm, sin márgenes y escala al 100 %.`}
              </p>
            )}
            {printable ? (
              <>
                <div className="print:hidden">
                  <ScrollRegion label="Vista previa de la impresión">
                    <div className="w-max min-w-full bg-ink/10 p-4">
                      <PrintSheets
                        tickets={faces}
                        format={printable}
                        logo={logo}
                        rollMm={rollMm}
                        onHeight={setRollMm}
                      />
                    </div>
                  </ScrollRegion>
                </div>
                <div className="hidden print:block">
                  <PrintSheets tickets={faces} format={printable} logo={logo} rollMm={rollMm} />
                </div>
              </>
            ) : (
              data.tickets.map((t) => (
                <section
                  key={t.id}
                  aria-label={`Boleto de ${ticketPassenger(t.face)}`}
                  className="flex flex-col gap-4 print:hidden"
                >
                  <TicketDigital t={t.face} logo={logo} />
                  <ShareCard t={t} />
                </section>
              ))
            )}
          </>
        )}
      </div>
    </>
  );
}

/** El enlace del pasajero: crear, copiar o compartir y, si se envió a quien no era, revocar. */
function ShareCard({ t }: { t: TicketView }) {
  const [link, setLink] = useState<TicketLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(typeof navigator.share === 'function'), []);
  const name = ticketPassenger(t.face);
  const open = OPEN.includes(t.status);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const url = link ? `${window.location.origin}${link.path}` : '';
  const copy = () =>
    run(async () => {
      try {
        await navigator.clipboard.writeText(url);
        setDone('Enlace copiado.');
      } catch {
        setError('El navegador no dejó copiar: selecciona el enlace y cópialo.');
      }
    });

  if (!open) return null;
  return (
    <section aria-labelledby={`share-${t.id}`} className={CARD}>
      <h2 id={`share-${t.id}`} className={CARD_TITLE}>
        Enlace para {name}
      </h2>
      {error && <Alert>{error}</Alert>}
      {done && <Success>{done}</Success>}
      {!link ? (
        <>
          <p className="text-sm text-ink-muted">
            Abre el boleto {ticketLabel(t.code)} en el celular o la PC, sin entrar a ninguna cuenta. Quien
            tenga el enlace puede verlo: envíalo solo al pasajero.
          </p>
          <button
            type="button"
            className={`${PRIMARY} self-start`}
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void run(async () => setLink(await ticketsApi.share(t.id)))}
          >
            {busy ? 'Preparando…' : 'Obtener el enlace'}
          </button>
        </>
      ) : (
        <>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Enlace
            <input
              readOnly
              value={url}
              onFocus={(e) => e.target.select()}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-control bg-canvas px-3.5 text-sm text-ink"
            />
          </label>
          <p className="text-sm text-ink-muted">Funciona hasta el {fmtDate(link.expiresAt)}.</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" className={PRIMARY} disabled={busy} onClick={() => void copy()}>
              Copiar enlace
            </button>
            {canShare && (
              <button
                type="button"
                className={SECONDARY}
                onClick={() => {
                  // Cerrar la ventana de compartir no es un error.
                  void navigator
                    .share({ title: `Boleto de ${t.face.origin} a ${t.face.destination}`, url })
                    .catch(() => undefined);
                }}
              >
                Compartir
              </button>
            )}
            {!asking && (
              <button type="button" className={SECONDARY} disabled={busy} onClick={() => setAsking(true)}>
                Revocar enlace
              </button>
            )}
          </div>
          {asking && (
            <div
              role="group"
              aria-label="Revocar el enlace"
              className="flex flex-col gap-3 border-t border-divider pt-3"
            >
              <p className="text-sm">
                El enlace enviado deja de abrirse. El boleto sigue valiendo y puedes obtener otro enlace.
              </p>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  className={DANGER_BUTTON}
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await ticketsApi.revoke(t.id);
                      setLink(null);
                      setAsking(false);
                      setDone('Enlace revocado.');
                    })
                  }
                >
                  Sí, revocar
                </button>
                <button type="button" className={SECONDARY} onClick={() => setAsking(false)}>
                  Volver
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
