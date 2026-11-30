'use client';

import {
  DOC_TYPES,
  DOC_TYPE_NAME,
  type Booking,
  type BookingStatus,
  type DeskChannelsResponse,
  type DeskTrip,
  type DocType,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, ScrollRegion, Select } from '@yebo/ui/form';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CARD,
  CARD_TITLE,
  Chip,
  Empty,
  Loading,
  PAGE_BODY,
  PageHeader,
  fmtDate,
  today,
} from '@/components/panel/kit';
import { bookingPeople, holdMinutesLeft } from '@/lib/exchange-draft';
import { bookingsApi, deskApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';
import { BOOKING_STATUS, BookingDetail } from './booking-detail';

type Mode = 'trip' | 'code' | 'document';
const MODES: readonly { value: Mode; label: string }[] = [
  { value: 'trip', label: 'Por viaje' },
  { value: 'code', label: 'Por código' },
  { value: 'document', label: 'Por documento' },
];

/** Reservas y boletos (8.6b, maqueta aprobada): por viaje, código o documento; detalle con reimprimir, cambiar y anular. */
export function BookingsView() {
  const asked = useSearchParams().get('reserva');
  const [mode, setMode] = useState<Mode>('trip');
  const [channels, setChannels] = useState<DeskChannelsResponse['channels'] | null>(null);
  const [rows, setRows] = useState<Booking[] | null>(null);
  const [status, setStatus] = useState<BookingStatus | ''>('');
  const [selected, setSelected] = useState<Booking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const detail = useRef<HTMLHeadingElement>(null);
  /** La última búsqueda, para repetirla tras un cambio; y su turno, para descartar respuestas atrasadas. */
  const last = useRef<(() => Promise<Booking[]>) | null>(null);
  const turn = useRef(0);

  useEffect(() => {
    deskApi
      .channels()
      .then((r) => {
        setChannels(r.channels);
        // Sin un canal propio no se listan viajes: se busca por código o documento.
        if (r.channels.length === 0) setMode('code');
      })
      .catch((e: unknown) => setError(errorMessage(e)));
  }, []);

  const search = useCallback(async (load: () => Promise<Booking[]>) => {
    last.current = load;
    const mine = (turn.current += 1);
    setBusy(true);
    setError(null);
    try {
      const found = await load();
      if (turn.current === mine) setRows(found);
    } catch (e) {
      if (turn.current === mine) {
        setRows(null);
        setError(errorMessage(e));
      }
    } finally {
      if (turn.current === mine) setBusy(false);
    }
  }, []);
  const clear = useCallback(() => {
    turn.current += 1;
    last.current = null;
    setBusy(false);
    setRows(null);
    setError(null);
  }, []);
  const open = useCallback(async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      setSelected(await bookingsApi.get(id));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    if (asked) void open(asked);
  }, [asked, open]);
  // Con el detalle ya dibujado (y tras cada operación, que lo reemplaza), el foco va a su título.
  useEffect(() => {
    if (selected) detail.current?.focus();
  }, [selected]);
  // Lo que cambió en el detalle también cambia en la lista.
  const changed = (b: Booking) => {
    setSelected(b);
    if (last.current) void search(last.current);
  };

  const shown = (rows ?? []).filter((b) => !status || b.status === status);
  return (
    <>
      <PageHeader
        title="Reservas y boletos"
        subtitle="Busca una reserva para reimprimir, cambiar o anular sus boletos."
        actions={
          <Link href="/panel/vender" className={PRIMARY}>
            Vender pasaje
          </Link>
        }
      />
      <div className={`${PAGE_BODY} max-w-[90rem]`}>
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap items-start gap-5">
          <section aria-labelledby="bookings-list" className={`${CARD} min-w-0 flex-[2_1_34rem]`}>
            <h2 id="bookings-list" className={CARD_TITLE}>
              Buscar
            </h2>
            <fieldset className="flex flex-wrap gap-x-5">
              <legend className="sr-only">Cómo buscar</legend>
              {MODES.map((m) => (
                <label
                  key={m.value}
                  className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[0.9375rem]"
                >
                  <input
                    type="radio"
                    name="search-mode"
                    className="size-5 shrink-0"
                    checked={mode === m.value}
                    disabled={m.value === 'trip' && channels?.length === 0}
                    onChange={() => {
                      clear();
                      setMode(m.value);
                    }}
                  />
                  {m.label}
                </label>
              ))}
            </fieldset>
            {mode === 'trip' &&
              (channels === null ? (
                !error && <Loading what="los viajes" />
              ) : (
                <ByTrip channelId={channels[0]?.id ?? ''} onSearch={search} onClear={clear} />
              ))}
            {mode === 'code' && <ByCode busy={busy} onSearch={search} />}
            {mode === 'document' && <ByDocument busy={busy} onSearch={search} />}
            {busy && !rows && <Loading what="las reservas" />}
            {rows && (
              <>
                {rows.length > 0 && (
                  <div className="max-w-56">
                    <Select
                      label="Estado"
                      value={status}
                      onChange={(e) => setStatus(e.target.value as BookingStatus | '')}
                    >
                      <option value="">Todas</option>
                      {(Object.keys(BOOKING_STATUS) as BookingStatus[]).map((s) => (
                        <option key={s} value={s}>
                          {BOOKING_STATUS[s].label}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
                {shown.length === 0 ? (
                  <Empty>
                    {rows.length > 0
                      ? 'Ninguna reserva en ese estado.'
                      : mode === 'trip'
                        ? 'Ese viaje todavía no tiene reservas.'
                        : 'No se encontró ninguna reserva.'}
                  </Empty>
                ) : (
                  <BookingsTable
                    rows={shown}
                    current={selected?.id}
                    withTrip={mode !== 'trip'}
                    onOpen={open}
                  />
                )}
              </>
            )}
          </section>
          {selected && (
            <BookingDetail
              key={selected.id}
              booking={selected}
              notice={notice}
              onNotice={setNotice}
              headingRef={detail}
              channels={channels ?? []}
              onChanged={changed}
              onOpen={(id) => void open(id)}
            />
          )}
        </div>
      </div>
    </>
  );
}

type OnSearch = (load: () => Promise<Booking[]>) => Promise<void>;

function ByTrip({
  channelId,
  onSearch,
  onClear,
}: {
  channelId: string;
  onSearch: OnSearch;
  onClear: () => void;
}) {
  const [date, setDate] = useState(today());
  const [trips, setTrips] = useState<DeskTrip[] | null>(null);
  const [tripId, setTripId] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setTrips(null);
    setTripId('');
    setError(null);
    onClear();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    deskApi
      .trips(channelId, date)
      .then((r) => {
        if (!active) return;
        setTrips(r.trips);
        setTripId(r.trips[0]?.id ?? '');
      })
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [channelId, date, onClear]);
  useEffect(() => {
    if (tripId) void onSearch(async () => (await bookingsApi.list(tripId)).bookings);
  }, [tripId, onSearch]);
  const label = (t: DeskTrip) => {
    const first = t.stops.find((s) => s.departureLocal?.startsWith(date));
    return [first?.departureLocal?.slice(11, 16), t.routeName, t.vehicle?.name].filter(Boolean).join(' · ');
  };
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="Fecha" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        <Select
          label="Viaje"
          value={tripId}
          onChange={(e) => setTripId(e.target.value)}
          disabled={!trips || trips.length === 0}
        >
          {(trips ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {label(t)}
            </option>
          ))}
        </Select>
      </div>
      {error && <Alert>{error}</Alert>}
      {trips?.length === 0 && (
        <Empty>
          No hay viajes a la venta o en curso ese día. Si el viaje ya terminó, busca por código o documento.
        </Empty>
      )}
    </>
  );
}

function ByCode({ busy, onSearch }: { busy: boolean; onSearch: OnSearch }) {
  const [code, setCode] = useState('');
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void onSearch(async () => (await deskApi.search({ code })).bookings);
      }}
    >
      <div className="min-w-60 flex-1">
        <Input
          label="Código del boleto o de la reserva"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
          maxLength={40}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
        />
      </div>
      <button type="submit" className={SECONDARY} disabled={busy} aria-busy={busy || undefined}>
        Buscar
      </button>
    </form>
  );
}

function ByDocument({ busy, onSearch }: { busy: boolean; onSearch: OnSearch }) {
  const [docType, setDocType] = useState<DocType>('DNI');
  const [docNumber, setDocNumber] = useState('');
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void onSearch(async () => (await deskApi.search({ docType, docNumber })).bookings);
      }}
    >
      <div className="min-w-44 flex-1">
        <Select label="Documento" value={docType} onChange={(e) => setDocType(e.target.value as DocType)}>
          {DOC_TYPES.map((d) => (
            <option key={d} value={d}>
              {DOC_TYPE_NAME[d]}
            </option>
          ))}
        </Select>
      </div>
      <div className="min-w-44 flex-1">
        <Input
          label="Número"
          value={docNumber}
          onChange={(e) => setDocNumber(e.target.value)}
          required
          maxLength={40}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <button type="submit" className={SECONDARY} disabled={busy} aria-busy={busy || undefined}>
        Buscar
      </button>
    </form>
  );
}

function BookingsTable({
  rows,
  current,
  withTrip,
  onOpen,
}: {
  rows: Booking[];
  current: string | undefined;
  withTrip: boolean;
  onOpen: (id: string) => Promise<void>;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <ScrollRegion label="Reservas encontradas">
      <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
        <caption className="pb-2 text-left text-sm text-ink-muted">
          {rows.length === 1 ? '1 reserva' : `${rows.length} reservas, las más recientes primero`}
        </caption>
        <thead>
          <tr className="bg-canvas">
            {['Reserva', 'Pasajeros', 'Tramo', 'Total', 'Estado'].map((h) => (
              <th key={h} scope="col" className="px-3 py-2.5">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => {
            const left = holdMinutesLeft(b, now);
            const s = BOOKING_STATUS[b.status === 'HOLD' && left === 0 ? 'EXPIRED' : b.status];
            return (
              <tr key={b.id} className={`border-t border-divider ${b.id === current ? 'bg-canvas' : ''}`}>
                <th scope="row" className="px-3 py-1">
                  <button
                    type="button"
                    aria-current={b.id === current ? 'true' : undefined}
                    onClick={() => void onOpen(b.id)}
                    className="min-h-11 text-[0.9375rem] font-bold underline underline-offset-4"
                  >
                    {b.code}
                  </button>
                </th>
                <td className="px-3 py-1">{bookingPeople(b)}</td>
                <td className="px-3 py-1">
                  {b.origin} → {b.destination}
                  {withTrip && <span className="block text-ink-muted">{fmtDate(b.travelDate)}</span>}
                </td>
                <td className="px-3 py-1 whitespace-nowrap">S/ {b.sale?.total ?? b.total}</td>
                <td className="px-3 py-1">
                  <Chip tone={s.tone}>
                    {s.label}
                    {left > 0 && ` · ${left} min`}
                  </Chip>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}
