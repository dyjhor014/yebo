import {
  CARGO_ITEM_KIND_NAME,
  isVehicleKind,
  parseCargoCode,
  parseShipmentCode,
  type PublicCargoTracking,
  type PublicTracking,
  type PublicTrackingStatus,
} from '@yebo/contracts';
import { groups, lower, plural } from './cargo-format';

/** Fase 10.5d · Seguimiento público: una sola página para encomiendas (YE) y carga (YC). Sin nombres, valor ni placas. */
export type Found = { kind: 'parcel'; t: PublicTracking } | { kind: 'cargo'; t: PublicCargoTracking };

/** Dónde buscar lo escrito. Sin las letras del inicio, el mismo código podría ser de cualquiera de los dos. */
export function whereToLook(raw: string): Found['kind'][] {
  const text = raw.trim().toUpperCase();
  if (text.startsWith('YC')) return parseCargoCode(text) ? ['cargo'] : [];
  if (text.startsWith('YE')) return parseShipmentCode(text) ? ['parcel'] : [];
  return parseShipmentCode(text) ? ['parcel', 'cargo'] : [];
}

const part = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('es-PE', { ...options, timeZone: 'America/Lima' });
const DAY = part({ day: 'numeric', month: 'short' });
const YEAR = part({ day: 'numeric', month: 'short', year: 'numeric' });
const TIME = part({ hour: '2-digit', minute: '2-digit', hour12: false });
const stamp = (iso: string) => `${DAY.format(new Date(iso))}, ${TIME.format(new Date(iso))}`;

export type StageIcon = 'box' | 'place' | 'go' | 'arrive' | 'done';
export type Stage = {
  key: string;
  icon: StageIcon;
  label: string;
  place: string | null;
  when: string | null;
  state: 'done' | 'now' | 'next';
  /** Se está moviendo: el tramo hacia la etapa siguiente va en curso. */
  moving: boolean;
};
export type TrackingView = {
  label: string;
  leg: string;
  title: string;
  text: string;
  /** Vacío: anulada, devuelta o en revisión; no hay etapas que seguir. */
  stages: Stage[];
  /** Lo detallado, de lo más reciente a lo más antiguo (solo encomiendas: pasan por varios almacenes). */
  history: { label: string; detail: string }[];
  units: string[];
  pickup: PublicTracking['pickup'];
  /** Cómo se recoge; vacío si ya no hay qué recoger. */
  toCollect: string | null;
};

type Step = { status: string; icon: StageIcon; label: string; place?: (city: string) => string };
type Event = { status: string; city: string | null; at: string };
function stagesOf(
  steps: readonly Step[],
  current: number,
  events: readonly Event[],
  moving: boolean,
): Stage[] {
  return steps.map((s, i) => {
    // La última vez que pasó por ahí: una salida revertida puede repetirla.
    const e = i <= current ? events.findLast((x) => x.status === s.status) : undefined;
    return {
      key: s.status,
      icon: s.icon,
      label: s.label,
      place: e?.city ? (s.place?.(e.city) ?? e.city) : null,
      when: e ? stamp(e.at) : null,
      state: i < current ? 'done' : i === current ? 'now' : 'next',
      moving: moving && i === current,
    };
  });
}
const leftFrom = (city: string) => `Salió de ${city}`;

const CARGO_STEPS = [
  { status: 'CONTRACTED', icon: 'box', label: 'Contratada' },
  { status: 'SCHEDULED', icon: 'place', label: 'Con viaje' },
  { status: 'IN_TRANSIT', icon: 'go', label: 'En viaje', place: leftFrom },
  { status: 'ARRIVED', icon: 'arrive', label: 'Llegó' },
  { status: 'DELIVERED', icon: 'done', label: 'Entregada' },
] as const satisfies readonly Step[];
const PARCEL_STEPS = [
  { status: 'RECEIVED', icon: 'box', label: 'Recibida' },
  { status: 'IN_TRANSIT', icon: 'go', label: 'En camino', place: leftFrom },
  { status: 'READY_FOR_PICKUP', icon: 'arrive', label: 'Lista para recoger' },
  { status: 'DELIVERED', icon: 'done', label: 'Entregada' },
] as const satisfies readonly Step[];

const at = (events: readonly Event[], status: string) => events.findLast((e) => e.status === status)?.at;
const onDay = (iso: string | undefined) => (iso ? ` el ${YEAR.format(new Date(iso))}` : '');
const delivered = (city: string, iso: string | undefined) =>
  `Se entregó en ${city}${onDay(iso)}${iso ? `, a las ${TIME.format(new Date(iso))}` : ''}.`;

/** «1 camión», «2 autos», «40 unidades de carga general». */
export function unitsText(units: PublicCargoTracking['units']): string[] {
  const counts = new Map<(typeof units)[number]['kind'], number>();
  for (const u of units) counts.set(u.kind, (counts.get(u.kind) ?? 0) + u.quantity);
  return [...counts].map(([kind, n]) => {
    const name = lower(CARGO_ITEM_KIND_NAME[kind]);
    if (isVehicleKind(kind)) return `${groups(String(n))} ${plural(name, n)}`;
    return `${n === 1 ? '1 unidad' : `${groups(String(n))} unidades`} de ${name}`;
  });
}

function cargoView(t: PublicCargoTracking): TrackingView {
  const step = {
    REGISTERED: -1,
    CONTRACTED: 0,
    SCHEDULED: 1,
    LOADED: 1,
    IN_TRANSIT: 2,
    ARRIVED: 3,
    DELIVERED: 4,
  };
  const base = {
    label: t.label,
    leg: `${t.originCity} → ${t.destinationCity}`,
    history: [],
    units: unitsText(t.units),
    pickup: t.pickup,
  };
  if (t.status === 'CANCELLED') {
    return {
      ...base,
      title: 'Anulada',
      text: `Este pedido se anuló${onDay(at(t.events, 'CANCELLED'))}. Comunícate con la agencia si tienes dudas.`,
      stages: [],
      units: [],
      toCollect: null,
    };
  }
  const [title, text] = {
    REGISTERED: ['Registrada', 'Todavía no está contratada. La agencia te dirá el precio y cómo sigue.'],
    CONTRACTED: ['Contratada', 'Todavía no tiene viaje. Aquí verás cuándo sale.'],
    SCHEDULED: ['Ya tiene viaje', `Cuando salga de ${t.originCity}, lo verás aquí.`],
    LOADED: ['Ya está cargada', `Cuando salga de ${t.originCity}, lo verás aquí.`],
    IN_TRANSIT: [
      `En viaje a ${t.destinationCity}`,
      'La agencia para recogerla aparecerá aquí cuando llegue.',
    ],
    ARRIVED: ['Ya puedes recogerla', ''],
    DELIVERED: ['Entregada', delivered(t.destinationCity, at(t.events, 'DELIVERED'))],
  }[t.status] as [string, string];
  return {
    ...base,
    title,
    text,
    stages: stagesOf(CARGO_STEPS, step[t.status], t.events, t.status === 'IN_TRANSIT'),
    toCollect:
      t.status === 'DELIVERED'
        ? null
        : 'Lleva tu documento. Si va otra persona, quien la envió tiene que autorizarla antes en la agencia.',
  };
}

const PARCEL_TITLE: Record<PublicTrackingStatus, string> = {
  RECEIVED: 'Recibida',
  IN_WAREHOUSE: 'En almacén',
  IN_TRANSIT: 'En camino',
  READY_FOR_PICKUP: 'Lista para recoger',
  DELIVERED: 'Entregada',
  RETURNED: 'Devuelta',
  CANCELLED: 'Anulada',
  IN_REVIEW: 'En revisión',
};
function parcelView(t: PublicTracking): TrackingView {
  const text: Record<PublicTrackingStatus, string> = {
    RECEIVED: 'La sucursal para recogerla aparecerá aquí cuando esté lista.',
    IN_WAREHOUSE: 'La sucursal para recogerla aparecerá aquí cuando esté lista.',
    IN_TRANSIT: 'La sucursal para recogerla aparecerá aquí cuando esté lista.',
    READY_FOR_PICKUP: '',
    DELIVERED: delivered(t.destinationCity, at(t.events, 'DELIVERED')),
    RETURNED: 'Se devolvió a quien la envió.',
    CANCELLED: 'Se anuló su recepción. Comunícate con la agencia donde se envió.',
    IN_REVIEW: 'La empresa está revisando tu envío. Comunícate con la agencia donde se envió.',
  };
  const open = ['RECEIVED', 'IN_WAREHOUSE', 'IN_TRANSIT', 'READY_FOR_PICKUP'].includes(t.status);
  const current =
    t.status === 'DELIVERED'
      ? 3
      : t.status === 'READY_FOR_PICKUP'
        ? 2
        : t.status === 'IN_TRANSIT' ||
            // Un almacén de paso: ya salió de donde se envió.
            (t.status === 'IN_WAREHOUSE' &&
              t.events.at(-1)?.city !== t.originCity &&
              at(t.events, 'IN_TRANSIT'))
          ? 1
          : 0;
  return {
    label: t.label,
    leg: `${t.originCity} → ${t.destinationCity}`,
    title: PARCEL_TITLE[t.status],
    text: text[t.status],
    stages:
      open || t.status === 'DELIVERED'
        ? stagesOf(PARCEL_STEPS, current, t.events, t.status === 'IN_TRANSIT')
        : [],
    history: [...t.events].reverse().map((e) => ({
      label: PARCEL_TITLE[e.status],
      detail: [e.city, stamp(e.at)].filter(Boolean).join(' · '),
    })),
    units: [],
    pickup: t.pickup,
    toCollect: !open
      ? null
      : t.requiresPin
        ? 'Lleva clave de entrega: la tiene quien la envió. Trae también tu documento.'
        : 'Trae tu documento: se entrega al destinatario o a quien autorizó quien la envió.',
  };
}
export const trackingView = (f: Found): TrackingView =>
  f.kind === 'cargo' ? cargoView(f.t) : parcelView(f.t);
