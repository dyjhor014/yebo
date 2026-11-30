import type {
  BoardingPassenger,
  BoardingStop,
  BoardingView,
  Luggage,
  ManifestCrew,
  ManifestPassenger,
} from '@yebo/contracts';

/** Lógica del embarque y del manifiesto (8.6c), sin interfaz. La API decide; esto solo prepara y explica. */

export type Situation = 'pending' | 'boarded' | 'denied' | 'noShow';

export const situationOf = (p: Pick<BoardingPassenger, 'ticketStatus' | 'lastEvent'>): Situation =>
  p.ticketStatus === 'BOARDED'
    ? 'boarded'
    : p.ticketStatus === 'NO_SHOW'
      ? 'noShow'
      : p.lastEvent?.event === 'DENIED'
        ? 'denied'
        : 'pending';

/** Paradas donde alguien sube (todas menos el destino, si admiten subir o ya tienen pasajeros). */
export const boardingStops = (stops: BoardingStop[]): BoardingStop[] =>
  stops.slice(0, -1).filter((s) => s.allowsBoarding || s.pending + s.boarded + s.denied + s.noShow > 0);

/** La parada que toca embarcar: la primera de subida que aún no sale o, si todas salieron, la última. */
export function currentStop(stops: BoardingStop[]): BoardingStop | null {
  const boardable = boardingStops(stops);
  return boardable.find((s) => s.actualDepartureAt === null) ?? boardable[boardable.length - 1] ?? null;
}

export type StopAction = { kind: 'depart' | 'arrive'; blockedBy: string | null };

/** Lo siguiente que se registra en una parada, y qué falta antes; null si ya está todo (o el viaje no está en curso). */
export function stopAction(view: BoardingView, seq: number): StopAction | null {
  const { stops, trip } = view;
  if (trip.status !== 'OPEN_FOR_SALE' && trip.status !== 'DEPARTED') return null;
  const stop = stops[seq];
  if (!stop || stop.actualDepartureAt !== null) return null;
  const last = seq === stops.length - 1;
  const previous = stops[seq - 1];
  if (!previous) return last ? null : { kind: 'depart', blockedBy: null };
  if (stop.actualArrivalAt !== null) return last ? null : { kind: 'depart', blockedBy: null };
  return {
    kind: 'arrive',
    blockedBy: previous.actualDepartureAt === null ? `Antes, la salida de ${previous.name}` : null,
  };
}

/** La última hora registrada (la que se puede revertir). */
export function lastTime(
  view: BoardingView,
): { kind: 'departure' | 'arrival'; stop: BoardingStop; at: string; by: string | null } | null {
  const stop = [...view.stops].reverse().find((s) => s.actualDepartureAt ?? s.actualArrivalAt);
  if (!stop) return null;
  const departed = stop.actualDepartureAt !== null;
  const event = [...view.timeEvents]
    .reverse()
    .find((e) => e.stopSeq === stop.seq && e.event === (departed ? 'DEPARTED' : 'ARRIVED'));
  return {
    kind: departed ? 'departure' : 'arrival',
    stop,
    at: (departed ? stop.actualDepartureAt : stop.actualArrivalAt) as string,
    by: event?.by ?? null,
  };
}

/** «Luis Tello, Elsa Ríos y Marta Solsol», o «… y 4 más». */
export function nameList(names: string[], max = 5): string {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} y ${rest} más`;
  const last = shown[shown.length - 1] ?? '';
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} y ${last}` : last;
}

export const fullName = (p: { givenNames: string; lastNames: string }): string =>
  `${p.givenNames} ${p.lastNames}`;
export const listName = (p: { givenNames: string; lastNames: string }): string =>
  `${p.lastNames}, ${p.givenNames}`;

const years = (n: number) => (n === 0 ? 'menos de 1 año' : n === 1 ? '1 año' : `${n} años`);
export const infantText = (i: { givenNames: string; age: number }): string =>
  `${i.givenNames}, ${years(i.age)}`;

/** Equipaje escrito a mano: piezas enteras y peso con coma o punto. */
export function parseLuggage(pieces: string, weight: string): Luggage | { error: string } {
  const p = pieces.trim() === '' ? 0 : Number(pieces);
  if (!Number.isInteger(p) || p < 0 || p > 50) return { error: 'Piezas: un número de 0 a 50' };
  const w = weight.trim().replace(',', '.');
  if (w === '') return { pieces: p, weightKg: null };
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(w)) return { error: 'Peso en kg con hasta 2 decimales' };
  if (p === 0 && Number(w) > 0) return { error: 'Sin piezas no hay peso' };
  return { pieces: p, weightKg: Number(w).toFixed(2) };
}

export function luggageText(l: { pieces: number; weightKg: string | null } | null): string {
  if (!l || l.pieces === 0) return 'sin equipaje';
  const pieces = l.pieces === 1 ? '1 pieza' : `${l.pieces} piezas`;
  return l.weightKg === null ? pieces : `${pieces}, ${l.weightKg} kg`;
}

// ---------------------------------------------------------------------------------------------------------------
// Manifiesto
// ---------------------------------------------------------------------------------------------------------------

export const CREW_ROLE: Record<ManifestCrew['role'], string> = {
  CAPTAIN: 'Capitán o patrón',
  DRIVER: 'Conductor',
  CREW: 'Tripulante',
};

export type CrewDraft = { name: string; role: ManifestCrew['role']; license: string };

/** La tripulación escrita: las filas vacías no cuentan; una licencia sin nombre es un error. */
export function parseCrew(rows: CrewDraft[]): ManifestCrew[] | { error: string } {
  const crew: ManifestCrew[] = [];
  for (const [i, row] of rows.entries()) {
    const name = row.name.trim();
    const license = row.license.trim();
    if (name === '' && license === '') continue;
    if (name.length < 2) return { error: `Escribe el nombre del tripulante ${i + 1}` };
    crew.push({ name, role: row.role, license: license === '' ? null : license });
  }
  return crew;
}

const COMPANION: Record<NonNullable<ManifestPassenger['minor']>['companionRelationship'], string> = {
  FATHER: 'su padre',
  MOTHER: 'su madre',
  GUARDIAN: 'tutor',
  RELATIVE: 'familiar',
  OTHER: 'otra persona',
  NONE: 'nadie',
};

/** «Con Carmen Ríos Díaz, familiar. Notarial N-2231, Notaría Ríos, 20/11/2026». */
export function minorText(m: NonNullable<ManifestPassenger['minor']>): string {
  const who =
    m.companionRelationship === 'NONE'
      ? 'Viaja solo'
      : m.companionName
        ? `Con ${m.companionName}, ${COMPANION[m.companionRelationship]}`
        : `Con ${COMPANION[m.companionRelationship]}`;
  const a = m.authorization;
  if (!a) return who;
  const [y, mo, d] = a.date.split('-');
  const kind = a.kind === 'NOTARIAL' ? 'Notarial' : 'Judicial';
  return `${who}. ${kind} ${a.number}, ${a.issuer}, ${d}/${mo}/${y}`;
}

export type ManifestRow = {
  n: string;
  name: string;
  docType: ManifestPassenger['docType'];
  docNumber: string;
  nationality: string;
  sex: 'F' | 'M';
  age: number;
  origin: string;
  destination: string;
  place: string;
  minor: string;
};

/** Una fila por persona: el infante va debajo de quien lo lleva, con su número y una letra. */
export function manifestRows(passengers: ManifestPassenger[]): ManifestRow[] {
  return passengers.flatMap((p, i) => {
    const n = String(i + 1);
    const row = (who: {
      docType: ManifestPassenger['docType'];
      docNumber: string;
      nationality: string;
      sex: ManifestPassenger['sex'];
      age: number;
    }) => ({
      docType: who.docType,
      docNumber: who.docNumber,
      nationality: who.nationality,
      sex: who.sex === 'FEMALE' ? ('F' as const) : ('M' as const),
      age: who.age,
      origin: p.origin,
      destination: p.destination,
      place: p.place,
    });
    const rows: ManifestRow[] = [
      { ...row(p), n, name: listName(p), minor: p.minor ? minorText(p.minor) : '' },
    ];
    if (p.infant) {
      rows.push({
        ...row(p.infant),
        n: `${n}a`,
        name: `${listName(p.infant)} (infante en brazos, con el n.º ${n})`,
        minor: '',
      });
    }
    return rows;
  });
}

/** «27 pasajeros y 1 infante en brazos: 28 personas». */
export function manifestTotal(passengers: ManifestPassenger[]): string {
  const infants = passengers.filter((p) => p.infant).length;
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const people = count(passengers.length, 'pasajero', 'pasajeros');
  const total = count(passengers.length + infants, 'persona', 'personas');
  return infants === 0
    ? `${people}`
    : `${people} y ${count(infants, 'infante', 'infantes')} en brazos: ${total}`;
}
