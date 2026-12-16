import {
  AssignCargoRequestSchema,
  zoneTakesKind,
  type AssignCargoRequest,
  type CapacityDimension,
  type CargoDeskBoard,
  type CargoDeskTripOffer,
  type CargoDeskZone,
  type CargoItem,
  type CargoItemKind,
  type FitItem,
} from '@yebo/contracts';
import { fitZoneAlone, offers, type SlotOffer, type ZoneOffer } from './cargo-draft';
import { groups, kilos, meters } from './cargo-format';
import type { Built } from './shipment-draft';

/** Fase 10.5b · Dónde va cada renglón de un pedido contratado en el viaje elegido, mientras se elige. */
export type LinePlace = {
  /** False: este renglón no va en este viaje (se le da otro después). */
  include: boolean;
  zoneCode: string;
  slotCodes: string[];
};
export type AssignDraft = Record<number, LinePlace>;

export const fitOf = (l: CargoItem): FitItem => ({
  seq: l.seq,
  kind: l.kind,
  quantity: l.quantity,
  unitWeightKg: l.unitWeightKg,
  lengthCm: l.dimensions?.lengthCm ?? null,
  widthCm: l.dimensions?.widthCm ?? null,
  heightCm: l.dimensions?.heightCm ?? null,
});

const milli = (n: number) => Math.round(n * 1000);
const minus = (a: number, b: number) => (milli(a) - milli(b)) / 1000;

/** Lo que ocupan en una zona los renglones elegidos, por dimensión. */
function useOf(zone: CargoDeskZone, lines: readonly CargoItem[], draft: AssignDraft) {
  const use = new Map<CapacityDimension, number>();
  for (const l of lines) {
    const d = draft[l.seq];
    if (!d?.include || d.zoneCode !== zone.code) continue;
    const alone = fitZoneAlone(fitOf(l), zone);
    if (!alone.ok) continue;
    for (const o of alone.fit.occupies)
      use.set(o.dimension, minus(use.get(o.dimension) ?? 0, -Number(o.quantity)));
  }
  return use;
}

/** Las zonas para un renglón, descontado lo que ya tomaron los demás del mismo pedido. La API vuelve a comprobarlo. */
export function offersFor(
  board: CargoDeskBoard,
  lines: readonly CargoItem[],
  draft: AssignDraft,
  line: CargoItem,
): ZoneOffer[] {
  const others = lines.filter((l) => l.seq !== line.seq);
  const taken = new Set(
    others.flatMap((l) => {
      const d = draft[l.seq];
      return d?.include ? d.slotCodes.map((code) => `${d.zoneCode}/${code}`) : [];
    }),
  );
  const left: CargoDeskBoard = {
    ...board,
    zones: board.zones.map((zone) => {
      const use = useOf(zone, others, draft);
      return {
        ...zone,
        slots: zone.slots.map((s) => ({ ...s, free: s.free && !taken.has(`${zone.code}/${s.code}`) })),
        pools: zone.pools.map((p) => ({
          ...p,
          free: Math.max(0, minus(p.free, use.get(p.dimension) ?? 0)),
        })),
      };
    }),
  };
  return offers(left, fitOf(line), false).map((o) => ({
    ...o,
    slots: o.slots.map((s): SlotOffer =>
      taken.has(`${o.zone.code}/${s.slot.code}`) ? { ...s, state: 'taken' } : s,
    ),
  }));
}

/** Al elegir el viaje: cada renglón en la primera zona donde cabe. El espacio lo elige la persona. */
export function newAssignment(board: CargoDeskBoard, lines: readonly CargoItem[]): AssignDraft {
  let draft: AssignDraft = {};
  for (const line of lines) {
    const zones = offersFor(board, lines, draft, line);
    const zone = zones.find((z) => z.reason === null) ?? zones[0];
    draft = {
      ...draft,
      [line.seq]: { include: zone !== undefined, zoneCode: zone?.zone.code ?? '', slotCodes: [] },
    };
  }
  return draft;
}

/** Elige o suelta un espacio: uno por unidad; al pasarse, suelta el que se eligió primero. */
export function toggleSlot(place: LinePlace, code: string, quantity: number): LinePlace {
  const slotCodes = place.slotCodes.includes(code)
    ? place.slotCodes.filter((c) => c !== code)
    : [...place.slotCodes, code].slice(-quantity);
  return { ...place, slotCodes };
}

/** Suelta los espacios que ya no están libres; `lost`, cuáles. */
export function dropBusy(board: CargoDeskBoard, draft: AssignDraft): { draft: AssignDraft; lost: string[] } {
  const lost: string[] = [];
  const next = Object.fromEntries(
    Object.entries(draft).map(([seq, place]) => {
      const slots = board.zones.find((z) => z.code === place.zoneCode)?.slots ?? [];
      const slotCodes = place.slotCodes.filter((code) => {
        const free = slots.some((s) => s.code === code && s.free);
        if (!free) lost.push(code);
        return free;
      });
      return [seq, { ...place, slotCodes }];
    }),
  );
  return { draft: next, lost };
}

const espacios = (n: number) => (n === 1 ? 'un espacio' : `${n} espacios`);

/** Lo primero que falta, dicho con su renglón; null si ya se puede asignar. */
export function assignProblem(
  board: CargoDeskBoard,
  lines: readonly CargoItem[],
  draft: AssignDraft,
): string | null {
  const going = lines.filter((l) => draft[l.seq]?.include);
  if (going.length === 0) return 'Elige al menos un renglón para este viaje';
  for (const line of going) {
    const d = draft[line.seq];
    const o = offersFor(board, lines, draft, line).find((z) => z.zone.code === d?.zoneCode);
    if (!d || !o) return `Renglón ${line.seq}: elige la zona`;
    if (o.reason)
      return o.reason.includes(`renglón ${line.seq}`) ? o.reason : `Renglón ${line.seq}: ${o.reason}`;
    if (o.zone.slots.length > 0 && d.slotCodes.length !== line.quantity)
      return `Renglón ${line.seq}: elige ${espacios(line.quantity)} en «${o.zone.name}»`;
  }
  return null;
}

export function buildAssignment(
  tripId: string,
  lines: readonly CargoItem[],
  draft: AssignDraft,
): Built<AssignCargoRequest> {
  const parsed = AssignCargoRequestSchema.safeParse({
    tripId,
    items: lines.flatMap((l) => {
      const d = draft[l.seq];
      return d?.include ? [{ itemSeq: l.seq, zoneCode: d.zoneCode, slotCodes: d.slotCodes }] : [];
    }),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, message: parsed.error.issues[0]?.message ?? 'Revisa los datos' };
}

// ---------------------------------------------------------------------------------------------------------------
// Lo que se muestra de cada renglón
// ---------------------------------------------------------------------------------------------------------------

export type FitRow = {
  measure: string;
  declared: string | null;
  max: string | null;
  /** Null: la zona pone un máximo y el renglón no declaró esa medida. */
  fits: boolean | null;
};

/** Cada medida de una unidad contra el máximo que manda: el de la zona o el del espacio elegido. */
export function fitRows(item: FitItem, offer: ZoneOffer, slotCodes: readonly string[]): FitRow[] {
  const c = offer.zone.constraints;
  const picked = offer.slots.filter((s) => slotCodes.includes(s.slot.code));
  const cm = (m: number | null | undefined) => (m == null ? null : Math.round(m * 100));
  const row = (
    measure: string,
    value: number | null,
    zoneMax: number | null,
    side: ((s: SlotOffer) => number) | null,
  ): FitRow => {
    let max = zoneMax;
    let from = '';
    for (const s of side ? picked : []) {
      const size = side?.(s) ?? Infinity;
      if (max === null || size < max) {
        max = size;
        from = ` (${s.slot.code})`;
      }
    }
    return {
      measure,
      declared: value === null ? null : `${meters(value)}\u00a0m`,
      max: max === null ? null : `${meters(max)}\u00a0m${from}`,
      fits: max === null ? true : value === null ? null : value <= max,
    };
  };
  const weight = Number(item.unitWeightKg);
  return [
    row('Largo', item.lengthCm, cm(c?.maxLengthM), (s) => s.size.lengthCm),
    row('Ancho', item.widthCm, cm(c?.maxWidthM), (s) => s.size.widthCm),
    row('Alto', item.heightCm, cm(c?.maxHeightM), null),
    {
      measure: 'Peso',
      declared: kilos(item.unitWeightKg),
      max: c?.maxUnitKg == null ? null : kilos(String(c.maxUnitKg)),
      fits: c?.maxUnitKg == null || weight <= c.maxUnitKg,
    },
  ];
}

const DIMENSION: Record<CapacityDimension, { name: string; unit: string }> = {
  WEIGHT_KG: { name: 'Peso', unit: 'kg' },
  LINEAR_M: { name: 'Metros lineales', unit: 'm' },
  VOLUME_M3: { name: 'Volumen', unit: 'm³' },
  UNITS: { name: 'Unidades', unit: 'unidades' },
  PERSONS: { name: 'Personas', unit: 'personas' },
};
export type Bar = { key: string; label: string; text: string; usedPct: number; ownPct: number };

/** Una barra de ocupación: lo que ya estaba, lo de este pedido y lo que queda. */
export function bar(p: {
  dimension: CapacityDimension;
  capacity: number;
  /** Sin contar lo propio. */
  used: number;
  own: number;
  tightest?: { from: string; to: string };
}): Bar {
  const { name, unit } = DIMENSION[p.dimension];
  const left = Math.max(0, minus(minus(p.capacity, p.used), p.own));
  const pct = (n: number) => (p.capacity > 0 ? Math.min(100, Math.max(0, (n / p.capacity) * 100)) : 0);
  const number = (n: number) => {
    const [int = '0', dec] = String(n).split('.');
    return groups(int) + (dec ? `.${dec}` : '');
  };
  return {
    key: p.dimension,
    label: p.tightest ? `${name} · ${p.tightest.from} → ${p.tightest.to}` : name,
    text: `quedan ${number(left)} de ${number(p.capacity)}\u00a0${unit}`,
    usedPct: pct(p.used),
    ownPct: Math.min(pct(p.own), 100 - pct(p.used)),
  };
}

/** La ocupación de una zona con lo elegido de este pedido. */
export function zoneBars(zone: CargoDeskZone, lines: readonly CargoItem[], draft: AssignDraft): Bar[] {
  const use = useOf(zone, lines, draft);
  return zone.pools.map((p) =>
    bar({
      dimension: p.dimension,
      capacity: p.capacity,
      used: minus(p.capacity, p.free),
      own: use.get(p.dimension) ?? 0,
      tightest: p.tightest,
    }),
  );
}

/** «Cubierta de vehículos: 5 espacios y 57 800 kg libres», de las zonas que reciben lo que falta asignar. */
export function spaceText(trip: CargoDeskTripOffer, kinds: readonly CargoItemKind[]): string[] {
  return trip.space
    .filter((z) => kinds.some((k) => zoneTakesKind(k, z)))
    .map((z) => {
      if (z.slots && z.slots.free === 0) return `${z.name}: sin espacios libres`;
      const parts = [
        z.slots && (z.slots.free === 1 ? '1 espacio' : `${z.slots.free} espacios`),
        z.weight && kilos(String(z.weight.free)),
      ].filter(Boolean);
      if (parts.length === 0) return z.name;
      return `${z.name}: ${parts.join(' y ')} ${z.slots?.free === 1 && !z.weight ? 'libre' : 'libres'}`;
    });
}
