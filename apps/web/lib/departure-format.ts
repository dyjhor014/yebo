import type { BoardingStop, TransferDeskTrip, TransferSummary } from '@yebo/contracts';

/** Fase 9.8 · Salidas sin pasajeros: qué sale con el viaje y lo libre de su bodega. */

/** Al registrar la salida de una parada: las cargas listas que suben ahí salen; las que se cargan, se quedan. */
export function departing(
  transfers: TransferSummary[],
  seq: number,
): { ready: TransferSummary[]; loading: TransferSummary[]; packages: number } {
  const here = transfers.filter((t) => t.trip?.fromSeq === seq);
  const ready = here.filter((t) => t.status === 'READY');
  return {
    ready,
    loading: here.filter((t) => t.status === 'DRAFT'),
    packages: ready.reduce((n, t) => n + t.packages, 0),
  };
}

/** «2 cargas listas», «1 carga lista». */
export const readyText = (n: number) => (n === 1 ? '1 carga lista' : `${n} cargas listas`);
export const loadsText = (n: number) => (n === 0 ? 'sin carga' : n === 1 ? '1 carga' : `${n} cargas`);
export const packagesText = (n: number) => (n === 1 ? '1 bulto' : `${n} bultos`);

/** «Pucallpa → Contamana»: el tramo de una carga en el viaje. */
export const legText = (t: TransferSummary) => (t.trip ? `${t.trip.fromName} → ${t.trip.toName}` : '');

const trim = (n: number) => String(Math.round(n * 1000) / 1000);

/** Lo libre en kg de cada bodega por tramo: «Bodega · Pucallpa → Contamana», quedan 63.5 de 100 kg. */
export function holdLegs(
  trip: TransferDeskTrip,
): { key: string; label: string; used: number; text: string }[] {
  const stops = trip.stops;
  return trip.holds.flatMap((h) => {
    const pool = h.pools.find((p) => p.dimension === 'WEIGHT_KG');
    if (!pool || pool.capacity <= 0) return [];
    return stops.slice(0, -1).map((s, i) => {
      const free = pool.free[i] ?? pool.capacity;
      const next = stops[i + 1];
      return {
        key: `${h.zoneCode}-${s.seq}`,
        label: `${h.name} · ${s.name} → ${next?.name ?? ''}`,
        used: Math.min(1, Math.max(0, (pool.capacity - free) / pool.capacity)),
        text: `quedan ${trim(Math.max(0, free))} de ${trim(pool.capacity)} kg`,
      };
    });
  });
}

/** Lo siguiente que se registra en el viaje: la primera parada sin salida (o sin llegada, si es la última). */
export function nextStop(stops: BoardingStop[]): { stop: BoardingStop; kind: 'depart' | 'arrive' } | null {
  for (const [i, s] of stops.entries()) {
    const last = i === stops.length - 1;
    if (i > 0 && s.actualArrivalAt === null) return { stop: s, kind: 'arrive' };
    if (!last && s.actualDepartureAt === null) return { stop: s, kind: 'depart' };
  }
  return null;
}
