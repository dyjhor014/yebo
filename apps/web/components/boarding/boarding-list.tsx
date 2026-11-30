'use client';

import type { BoardingTrip } from '@yebo/contracts';
import { Alert, Input } from '@yebo/ui/form';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Chip, Empty, Loading, PAGE_BODY, PageHeader, today } from '@/components/panel/kit';
import { TRIP_STATUS } from '@/components/trips/trip-kit';
import { boardingApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';
import { fmtInstant } from './boarding-kit';

/** Embarque (8.6c): los viajes de un día, para quien embarca sin gestionar viajes. */
export function BoardingList() {
  const [date, setDate] = useState(() => today());
  const [trips, setTrips] = useState<BoardingTrip[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!date) return;
    let live = true;
    setTrips(null);
    setError(null);
    boardingApi
      .trips(date)
      .then((r) => live && setTrips(r.trips))
      .catch((e: unknown) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [date]);

  return (
    <>
      <PageHeader
        title="Embarque"
        subtitle="Elige el viaje: embarca, registra las horas y emite el manifiesto."
      />
      <div className={PAGE_BODY}>
        <div className="max-w-56">
          <Input label="Fecha" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        {error && <Alert>{error}</Alert>}
        {!trips ? (
          !error && date !== '' && <Loading what="los viajes" />
        ) : trips.length === 0 ? (
          <Empty>
            No hay viajes con paradas ese día. Solo aparecen los que están a la venta, en viaje o ya llegaron.
          </Empty>
        ) : (
          <ul aria-label="Viajes del día" className="rounded-xl border border-divider bg-raised">
            {trips.map((t) => (
              <li key={t.id} className="border-t border-divider first:border-t-0">
                <Link
                  href={`/panel/embarque/${t.id}`}
                  className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 px-5 py-4 hover:bg-ink/5"
                >
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-[0.9375rem] font-bold">
                      {t.origin} → {t.destination}
                    </span>
                    <span className="text-sm text-ink-muted">
                      Sale {fmtInstant(t.plannedDepartureAt)} · {t.vehicle ? t.vehicle.name : 'sin unidad'} ·{' '}
                      {t.code}
                    </span>
                  </span>
                  <Chip tone={TRIP_STATUS[t.status].tone}>{TRIP_STATUS[t.status].label}</Chip>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
