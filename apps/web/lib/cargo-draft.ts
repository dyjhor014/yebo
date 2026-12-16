import {
  CARGO_ITEM_KIND_NAME,
  CreateCargoOrderRequestSchema,
  QuickCargoSaleRequestSchema,
  deskFitSlot,
  deskFitZone,
  fitCargo,
  isVehicleKind,
  moduleOfKind,
  zoneTakesKind,
  CARGO_ITEM_KINDS,
  KINDS_WITH_DIMENSIONS,
  type CargoDesk,
  type CargoDeskBoard,
  type CargoDeskTrip,
  type CargoDeskZone,
  type CargoItemKind,
  type CargoVehicleFare,
  type CreateCargoOrderRequest,
  type FitItem,
  type FitResult,
  type QuickCargoSaleRequest,
} from '@yebo/contracts';
import { lower } from './cargo-format';
import { plain } from './rate-draft';
import { cents, paymentInput, type PaymentDraft } from './sale-draft';
import {
  amount,
  newParty,
  originsFor,
  partyInput,
  partyProblem,
  payProblem,
  withChannel,
  type Built,
  type PartyDraft,
} from './shipment-draft';

/** Fase 10.5a · El pedido de carga mientras se registra: lo que se escribe, y su paso al contrato. Medidas en metros. */
export type ItemDraft = {
  /** Solo para la lista en pantalla. */
  key: string;
  kind: CargoItemKind;
  description: string;
  quantity: string;
  weight: string;
  length: string;
  width: string;
  height: string;
  category: string;
  priceClass: string;
  plate: string;
  brand: string;
  model: string;
  color: string;
  vin: string;
  card: string;
};
export type RouteDraft = { channelId: string; originId: string; destinationId: string };
export type OrderDraft = RouteDraft & {
  sender: PartyDraft;
  recipient: PartyDraft;
  items: ItemDraft[];
  description: string;
  specialConditions: string;
  declaredValue: string;
};

const fail = (message: string) => ({ ok: false as const, message });

let nextKey = 0;
export const newItem = (kind: CargoItemKind, priceClass = ''): ItemDraft => ({
  key: `c${++nextKey}`,
  kind,
  description: '',
  quantity: '1',
  weight: '',
  length: '',
  width: '',
  height: '',
  category: '',
  priceClass,
  plate: '',
  brand: '',
  model: '',
  color: '',
  vin: '',
  card: '',
});

/** El canal de la vez anterior; si no, el primero donde se recibe carga. */
export function newRoute(desk: CargoDesk, channelId?: string): RouteDraft {
  const channel =
    desk.channels.find((c) => c.id === channelId) ??
    desk.channels.find((c) => originsFor(desk, c.id).length > 0) ??
    desk.channels[0];
  return withChannel({ channelId: '', originId: '', destinationId: '' }, desk, channel?.id ?? '');
}
export const newOrder = (desk: CargoDesk, items: ItemDraft[], channelId?: string): OrderDraft => ({
  ...newRoute(desk, channelId),
  sender: newParty(),
  recipient: newParty(),
  items,
  description: '',
  specialConditions: '',
  declaredValue: '',
});

/** Los tipos que la empresa puede transportar según sus módulos. */
export const kindsFor = (hasModule: (m: string) => boolean) =>
  CARGO_ITEM_KINDS.filter((k) => hasModule(moduleOfKind(k)));

/** Lo que le falta a la empresa (o a la persona) para poder atender; null si nada. */
export function deskLack(desk: CargoDesk): string | null {
  if (desk.channels.length === 0)
    return 'No tienes un mostrador donde atender: pide que te asignen una sucursal o que se active su canal.';
  if (desk.origins.length === 0)
    return 'Ninguna sucursal recibe carga: márcalo en la sucursal, en Ubicaciones.';
  if (desk.destinations.length === 0)
    return 'En ninguna sucursal se entrega carga: márcalo en la sucursal, en Ubicaciones.';
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Tarifas de vehículos
// ---------------------------------------------------------------------------------------------------------------

/** Las tarifas de hoy entre dos sucursales. */
export function faresFor(
  desk: CargoDesk,
  r: Pick<RouteDraft, 'originId' | 'destinationId'>,
): CargoVehicleFare[] {
  const from = desk.origins.find((b) => b.id === r.originId)?.locationId;
  const to = desk.destinations.find((b) => b.id === r.destinationId)?.locationId;
  return desk.vehicleFares.filter((f) => f.originLocationId === from && f.destinationLocationId === to);
}
const unique = (codes: string[]) => [...new Set(codes)].sort();
/** Las clases con tarifa en el trayecto; si no hay ninguna, todas las de la empresa (se podrá cotizar cuando la haya). */
export function classesFor(desk: CargoDesk, r: Pick<RouteDraft, 'originId' | 'destinationId'>): string[] {
  const own = unique(faresFor(desk, r).map((f) => f.priceClassCode));
  return own.length > 0 ? own : unique(desk.vehicleFares.map((f) => f.priceClassCode));
}
const USUAL_CLASS: Partial<Record<CargoItemKind, string>> = {
  MOTORCYCLE: 'MOTO',
  CAR: 'AUTO',
  PICKUP: 'CAMIONETA',
  TRUCK: 'CAMION',
  TRACTOR: 'TRACTOR',
};
/** La clase que se propone para un tipo: la de su nombre o la única; si no, se elige. */
export function usualClass(kind: CargoItemKind, classes: readonly string[]): string {
  const usual = USUAL_CLASS[kind];
  if (usual && classes.includes(usual)) return usual;
  return classes.length === 1 && classes[0] ? classes[0] : '';
}

// ---------------------------------------------------------------------------------------------------------------
// Renglones
// ---------------------------------------------------------------------------------------------------------------

/** «9.50» m → 950 cm; null si no es una medida con hasta 2 decimales. */
export function toCm(text: string): number | null {
  const v = plain(text);
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(v)) return null;
  const cm = Math.round(Number(v) * 100);
  return cm > 0 ? cm : null;
}
const sides = (i: ItemDraft) => [i.length, i.width, i.height] as const;
const noSides = (i: ItemDraft) => sides(i).every((s) => s.trim() === '');
export function dimensionsOf(i: ItemDraft) {
  const [lengthCm, widthCm, heightCm] = sides(i).map(toCm);
  return lengthCm && widthCm && heightCm ? { lengthCm, widthCm, heightCm } : null;
}
export const needsSides = (kind: CargoItemKind) => KINDS_WITH_DIMENSIONS.includes(kind);

function itemInput(i: ItemDraft) {
  const vehicle = isVehicleKind(i.kind);
  return {
    kind: i.kind,
    // Un vehículo ya se describe con sus datos.
    description:
      i.description.trim() ||
      (vehicle ? `${CARGO_ITEM_KIND_NAME[i.kind]} ${i.brand.trim()} ${i.model.trim()}`.trim() : ''),
    quantity: vehicle ? 1 : Number(plain(i.quantity)),
    unitWeightKg: plain(i.weight),
    dimensions: dimensionsOf(i),
    goodsCategoryId: vehicle ? null : i.category || null,
    priceClassCode: vehicle ? i.priceClass || null : null,
    vehicle: vehicle
      ? {
          plate: i.plate,
          brand: i.brand,
          model: i.model,
          color: i.color,
          vin: i.vin,
          ownershipCard: i.card,
        }
      : null,
  };
}

/** Lo que falta en un renglón, dicho con su campo; null si está completo. */
export function itemProblem(i: ItemDraft): string | null {
  const vehicle = isVehicleKind(i.kind);
  if (vehicle && !i.priceClass) return 'elige la clase de tarifa';
  if (!vehicle && i.description.trim().length < 3) return 'describe la carga';
  if (vehicle) {
    for (const [value, name] of [
      [i.plate, 'la placa'],
      [i.brand, 'la marca'],
      [i.model, 'el modelo'],
      [i.color, 'el color'],
    ] as const)
      if (value.trim() === '') return `escribe ${name}`;
  } else if (!/^[1-9]\d{0,3}$/.test(plain(i.quantity))) return 'la cantidad es un número entero, de 1 a 9999';
  if (!/^\d{1,6}(\.\d{1,3})?$/.test(plain(i.weight)) || Number(plain(i.weight)) <= 0)
    return 'escribe el peso por unidad, en kg';
  if (noSides(i)) {
    if (needsSides(i.kind)) return 'escribe el largo, el ancho y el alto, en metros';
  } else if (dimensionsOf(i) === null)
    return 'largo, ancho y alto en metros, con hasta 2 decimales (p. ej., 9.50)';
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// El pedido
// ---------------------------------------------------------------------------------------------------------------

export const ORDER_STEPS = ['Trayecto y personas', 'Qué se transporta', 'Revisar', 'Listo'] as const;
export type OrderStep = 0 | 1 | 2 | 3;

export const routeProblem = (r: RouteDraft) =>
  !r.originId ? 'Elige de dónde sale' : !r.destinationId ? 'Elige a dónde llega' : null;

/** El primer problema de un paso, o null si se puede seguir. */
export function orderProblem(step: OrderStep, d: OrderDraft): string | null {
  switch (step) {
    case 0:
      return (
        routeProblem(d) ?? partyProblem('Remitente', d.sender) ?? partyProblem('Consignatario', d.recipient)
      );
    case 1: {
      if (d.items.length === 0) return 'Agrega al menos un renglón';
      for (const [n, item] of d.items.entries()) {
        const problem = itemProblem(item);
        if (problem) return `Renglón ${n + 1}: ${problem}`;
      }
      // Lo demás (placa, VIN, máximos) lo dice el contrato, con su renglón.
      const built = buildOrder({ ...d, description: 'Pedido', declaredValue: '', specialConditions: '' });
      return built.ok ? null : built.message;
    }
    case 2:
      if (d.description.trim().length < 3) return 'Describe el pedido';
      if (plain(d.declaredValue) !== '' && !value(d.declaredValue))
        return 'Valor declarado en soles, mayor que 0 y con hasta 2 decimales (p. ej., 480000.00)';
      return null;
    default:
      return null;
  }
}
/** La carga admite valores de más de 100 000 soles (maquinaria). */
function value(text: string): string | null {
  const v = plain(text);
  return amount(v) ?? (/^\d{1,9}(\.\d{1,2})?$/.test(v) && Number(v) > 0 ? v : null);
}

export function buildOrder(d: OrderDraft): Built<CreateCargoOrderRequest> {
  const parsed = CreateCargoOrderRequestSchema.safeParse({
    channelId: d.channelId,
    originBranchId: d.originId,
    destinationBranchId: d.destinationId,
    sender: partyInput(d.sender),
    recipient: partyInput(d.recipient),
    description: d.description,
    specialConditions: d.specialConditions,
    declaredValue: value(d.declaredValue),
    items: d.items.map(itemInput),
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const [issue] = parsed.error.issues;
  const path = issue?.path ?? [];
  const at = path[0] === 'items' && typeof path[1] === 'number' ? `Renglón ${path[1] + 1}: ` : '';
  const message = issue?.message ?? 'revisa los datos';
  return fail(at ? at + (/^[A-Z]{2}/.test(message) ? message : lower(message)) : message);
}

// ---------------------------------------------------------------------------------------------------------------
// Qué cabe dónde
// ---------------------------------------------------------------------------------------------------------------

/** El renglón para compararlo con una zona; null mientras falten su peso o sus medidas. */
export function fitItem(i: ItemDraft, seq = 1): FitItem | null {
  const weight = plain(i.weight);
  if (!/^\d{1,6}(\.\d{1,3})?$/.test(weight) || Number(weight) <= 0) return null;
  const d = dimensionsOf(i);
  if (!d && (needsSides(i.kind) || !noSides(i))) return null;
  return {
    seq,
    kind: i.kind,
    quantity: isVehicleKind(i.kind) ? 1 : Number(plain(i.quantity)) || 1,
    unitWeightKg: Number(weight).toFixed(3),
    lengthCm: d?.lengthCm ?? null,
    widthCm: d?.widthCm ?? null,
    heightCm: d?.heightCm ?? null,
  };
}

export type SlotOffer = {
  slot: CargoDeskZone['slots'][number];
  /** `taken`: lo tomó otro renglón del mismo pedido. */
  state: 'free' | 'busy' | 'small' | 'taken';
  size: { lengthCm: number; widthCm: number };
};
export type ZoneOffer = {
  zone: CargoDeskZone;
  /** Por qué no va en esta zona (no cabe, pesa de más, no queda peso, exige aprobación); null si puede ir. */
  reason: string | null;
  slots: SlotOffer[];
};
const LEFT = {
  WEIGHT_KG: (n: number) => `${n} kg`,
  LINEAR_M: (n: number) => `${n} m lineales`,
  VOLUME_M3: (n: number) => `${n} m³`,
  UNITS: (n: number) => `${n} unidades`,
  PERSONS: (n: number) => `${n} personas`,
} as const;

/** Contra la zona sola, con espacios a la medida: si no cabe, el motivo es de la zona; si cabe, lo que ocupa. */
export function fitZoneAlone(item: FitItem, zone: CargoDeskZone): FitResult {
  const target = deskFitZone(zone);
  return fitCargo(
    item,
    target,
    target.hasSlots
      ? Array.from({ length: item.quantity }, (_, n) => ({
          code: `${n}`,
          lengthCm: item.lengthCm ?? 0,
          widthCm: item.widthCm ?? 0,
        }))
      : [],
  );
}

/** Las zonas del viaje que reciben ese tipo, con lo que se puede elegir en cada una. La API vuelve a comprobarlo. */
export function offers(board: CargoDeskBoard, item: FitItem, noApproval: boolean): ZoneOffer[] {
  return board.zones
    .filter((z) => zoneTakesKind(item.kind, z))
    .map((zone): ZoneOffer => {
      const target = deskFitZone(zone);
      const slots = zone.slots.map((slot): SlotOffer => {
        const size = deskFitSlot(slot, board.cellCm);
        // Cada unidad va en un espacio.
        const fits = fitCargo({ ...item, quantity: 1 }, target, [size]).ok;
        return { slot, size, state: !slot.free ? 'busy' : fits ? 'free' : 'small' };
      });
      const own = fitZoneAlone(item, zone);
      const reason = (): string | null => {
        if (noApproval && zone.constraints?.manualApproval)
          return 'Esta zona exige la aprobación de otra persona: registra un pedido y asígnalo.';
        if (!own.ok) return own.message;
        const short = own.fit.occupies
          .map((o) => ({
            need: Number(o.quantity),
            pool: zone.pools.find((p) => p.dimension === o.dimension),
          }))
          .find(({ need, pool }) => pool && need > pool.free + 1e-9);
        if (short?.pool) return `En esta zona solo quedan ${LEFT[short.pool.dimension](short.pool.free)}.`;
        if (target.hasSlots && !slots.some((s) => s.state === 'free'))
          return slots.some((s) => s.state === 'small')
            ? 'No cabe en ninguno de los espacios libres.'
            : 'Todos los espacios están ocupados en ese tramo.';
        const free = slots.filter((s) => s.state === 'free').length;
        if (target.hasSlots && free < item.quantity)
          return `Necesita ${item.quantity} espacios y solo ${free === 1 ? 'queda 1' : `quedan ${free}`} donde quepa.`;
        return null;
      };
      return { zone, reason: reason(), slots };
    });
}

// ---------------------------------------------------------------------------------------------------------------
// Venta rápida
// ---------------------------------------------------------------------------------------------------------------

export type PlaceDraft = { zoneCode: string; slotCode: string | null };
export type QuickDraft = RouteDraft & {
  item: ItemDraft;
  tripId: string;
  place: PlaceDraft | null;
  sender: PartyDraft;
  samePerson: boolean;
  recipient: PartyDraft;
  payments: PaymentDraft[];
};

/** La tarifa del vehículo en la ruta del viaje elegido. */
export const quickFare = (desk: CargoDesk, d: QuickDraft, trip: CargoDeskTrip | undefined) =>
  faresFor(desk, d).find((f) => f.routeId === trip?.routeId && f.priceClassCode === d.item.priceClass);

/** El pedido que se registra primero, con el vehículo y las personas. */
export const quickOrder = (d: QuickDraft): OrderDraft => ({
  channelId: d.channelId,
  originId: d.originId,
  destinationId: d.destinationId,
  sender: d.sender,
  recipient: d.samePerson ? d.sender : d.recipient,
  items: [d.item],
  description:
    `${CARGO_ITEM_KIND_NAME[d.item.kind]} ${d.item.plate.trim().toUpperCase()}, venta rápida`.replace(
      ' ,',
      ',',
    ),
  specialConditions: '',
  declaredValue: '',
});

export function quickProblem(d: QuickDraft, fare: CargoVehicleFare | undefined): string | null {
  const item = itemProblem(d.item);
  const vehicle = () => {
    const built = buildOrder(quickOrder(d));
    return built.ok ? null : built.message.replace(/^Renglón 1: /, 'Vehículo: ');
  };
  return (
    routeProblem(d) ??
    (item && `Vehículo: ${item}`) ??
    (!d.tripId ? 'Elige el viaje' : null) ??
    (!fare ? 'La ruta de ese viaje no tiene tarifa para esa clase de vehículo' : null) ??
    (!d.place ? 'Elige el espacio del viaje' : null) ??
    partyProblem('Remitente', d.sender) ??
    (d.samePerson ? null : partyProblem('Consignatario', d.recipient)) ??
    vehicle() ??
    payProblem({ paymentMode: 'ORIGIN', payments: d.payments }, cents(fare?.amount ?? '') ?? 0)
  );
}

export function buildQuickSale(d: QuickDraft, fare: CargoVehicleFare): Built<QuickCargoSaleRequest> {
  const { docType, docNumber, givenNames, lastNames } = partyInput(d.sender);
  const parsed = QuickCargoSaleRequestSchema.safeParse({
    channelId: d.channelId,
    routeId: fare.routeId,
    expectedTotal: fare.amount,
    acceptedBy: { docType, docNumber, givenNames, lastNames },
    payments: d.payments.map(paymentInput),
    tripId: d.tripId,
    items: d.place
      ? [
          {
            itemSeq: 1,
            zoneCode: d.place.zoneCode,
            slotCodes: d.place.slotCode ? [d.place.slotCode] : [],
          },
        ]
      : [],
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  return fail(parsed.error.issues[0]?.message ?? 'Revisa los datos');
}
