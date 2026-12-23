'use client';

import type { CargoDeskBoard, CargoDeskTrip, CargoDeskTripOffer } from '@yebo/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cargoApi } from '@/lib/panel-api';
import { when } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';

/** «vie. 18 dic., 07:00 · MOTONAVE-02 · VJ-0012» */
export const tripName = (t: CargoDeskTrip) =>
  [t.departureAt && when(t.departureAt), t.vehicle?.code ?? 'sin unidad', t.code].filter(Boolean).join(' · ');

/** Los viajes a la venta que hacen un trayecto (Fase 10.5a); null mientras cargan. */
export function useTrips(originId: string, destinationId: string) {
  const [state, setState] = useState<{
    leg: string;
    trips: CargoDeskTripOffer[] | null;
    error: string | null;
  }>({ leg: '', trips: null, error: null });
  const leg = originId && destinationId ? `${originId}:${destinationId}` : '';
  useEffect(() => {
    if (!leg) return;
    let active = true;
    cargoApi
      .trips({ originBranchId: originId, destinationBranchId: destinationId })
      .then(({ trips }) => active && setState({ leg, trips, error: null }))
      .catch((e: unknown) => active && setState({ leg, trips: null, error: errorMessage(e) }));
    return () => {
      active = false;
    };
  }, [leg]);
  const current = leg !== '' && state.leg === leg ? state : null;
  return { trips: current?.trips ?? null, tripsError: current?.error ?? null };
}

/** Lo libre del viaje elegido; `reloadBoard` lo vuelve a leer y lo devuelve (null si no se pudo o ya es otro viaje). */
export function useBoard(originId: string, destinationId: string, tripId: string) {
  const [state, setState] = useState<{ id: string; board: CargoDeskBoard | null; error: string | null }>({
    id: '',
    board: null,
    error: null,
  });
  /** El turno de la última lectura, para descartar respuestas atrasadas. */
  const turn = useRef(0);
  const load = useCallback(async (): Promise<CargoDeskBoard | null> => {
    const mine = (turn.current += 1);
    if (!tripId) return null;
    try {
      const board = await cargoApi.board(tripId, {
        originBranchId: originId,
        destinationBranchId: destinationId,
      });
      if (turn.current !== mine) return null;
      setState({ id: tripId, board, error: null });
      return board;
    } catch (e) {
      if (turn.current === mine) setState({ id: tripId, board: null, error: errorMessage(e) });
      return null;
    }
  }, [tripId, originId, destinationId]);
  useEffect(() => {
    void load();
    return () => {
      turn.current += 1;
    };
  }, [load]);
  const current = tripId !== '' && state.id === tripId ? state : null;
  return { board: current?.board ?? null, boardError: current?.error ?? null, reloadBoard: load };
}
