import type { CargoDesk, CargoDeskBoard, CargoDeskTrip } from '@yebo/contracts';
import {
  buildOrder,
  buildQuickSale,
  classesFor,
  deskLack,
  faresFor,
  fitItem,
  itemProblem,
  newItem,
  newOrder,
  newRoute,
  offers,
  orderProblem,
  quickFare,
  quickOrder,
  quickProblem,
  toCm,
  usualClass,
  type ItemDraft,
  type OrderDraft,
  type QuickDraft,
} from './cargo-draft';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const branch = (n: number, name: string) => ({
  id: id(n),
  locationId: id(n + 100),
  name: `Puerto ${name}`,
  code: name.slice(0, 3),
  locationName: name,
});
const fare = (cls: string, amount: string, route = 300, from = 101, to = 102) => ({
  routeId: id(route),
  routeCode: 'PCL-IQT',
  routeName: 'Pucallpa – Iquitos',
  originLocationId: id(from),
  destinationLocationId: id(to),
  priceClassCode: cls,
  amount,
});
const desk = {
  channels: [{ id: id(90), name: 'Mostrador', kind: 'COUNTER', branchId: id(1) }],
  origins: [branch(1, 'Pucallpa')],
  destinations: [branch(2, 'Iquitos'), branch(3, 'Contamana')],
  categories: [],
  rateTables: [],
  vehicleFares: [fare('CAMION', '1500.00'), fare('AUTO', '600.00'), fare('MOTO', '90.00', 300, 101, 103)],
} as unknown as CargoDesk;

const person = {
  docType: 'DNI' as const,
  docNumber: '45678912',
  givenNames: 'Rosa',
  lastNames: 'Pinedo',
  phone: '987654321',
};
const truck = (over: Partial<ItemDraft> = {}): ItemDraft => ({
  ...newItem('TRUCK', 'CAMION'),
  weight: '18000',
  length: '9.50',
  width: '2.5',
  height: '3.40',
  plate: 'ABC-123',
  brand: 'Volvo',
  model: 'FMX',
  color: 'Blanco',
  ...over,
});
const order = (over: Partial<OrderDraft> = {}): OrderDraft => ({
  ...newOrder(desk, [truck()]),
  destinationId: id(2),
  sender: person,
  recipient: person,
  description: 'Traslado de un camión',
  ...over,
});

describe('el mostrador', () => {
  it('dice lo que le falta a la empresa', () => {
    expect(deskLack(desk)).toBeNull();
    expect(deskLack({ ...desk, channels: [] })).toMatch(/mostrador/);
    expect(deskLack({ ...desk, destinations: [] })).toMatch(/se entrega carga/);
  });
  it('propone un mostrador que recibe carga, con su origen', () => {
    const other = { id: id(89), name: 'Mostrador Iquitos', kind: 'COUNTER', branchId: id(2) };
    const two = { ...desk, channels: [other, ...desk.channels] } as CargoDesk;
    expect(newRoute(two)).toMatchObject({ channelId: id(90), originId: id(1) });
    expect(newRoute(two, id(89))).toMatchObject({ channelId: id(89), originId: '' });
  });
  it('las clases son las del trayecto; si no tiene, las de la empresa', () => {
    const leg = { originId: id(1), destinationId: id(2) };
    expect(faresFor(desk, leg)).toHaveLength(2);
    expect(classesFor(desk, leg)).toEqual(['AUTO', 'CAMION']);
    expect(classesFor(desk, { originId: id(1), destinationId: '' })).toEqual(['AUTO', 'CAMION', 'MOTO']);
  });
  it('propone la clase del tipo o la única', () => {
    expect(usualClass('TRUCK', ['AUTO', 'CAMION'])).toBe('CAMION');
    expect(usualClass('PICKUP', ['VEHICULO'])).toBe('VEHICULO');
    expect(usualClass('PICKUP', ['AUTO', 'CAMION'])).toBe('');
  });
});

describe('medidas y renglones', () => {
  it('metros a centímetros', () => {
    expect([toCm('9.50'), toCm('2,5'), toCm('3')]).toEqual([950, 250, 300]);
    expect([toCm('9.505'), toCm('0'), toCm(''), toCm('950')]).toEqual([null, null, null, null]);
  });
  it('dice el campo que falta', () => {
    expect(itemProblem(truck())).toBeNull();
    expect(itemProblem(truck({ priceClass: '' }))).toMatch(/clase de tarifa/);
    expect(itemProblem(truck({ plate: '' }))).toMatch(/placa/);
    expect(itemProblem(truck({ weight: '' }))).toMatch(/peso/);
    expect(itemProblem(truck({ height: '3.405' }))).toMatch(/2 decimales/);
    const sacks = { ...newItem('GENERAL'), description: 'Sacos', weight: '50', quantity: '40' };
    expect(itemProblem(sacks)).toBeNull();
    expect(itemProblem({ ...sacks, length: '1' })).toMatch(/2 decimales/);
    expect(itemProblem({ ...sacks, kind: 'HEAVY_MACHINERY' })).toMatch(/largo/);
  });
});

describe('el pedido', () => {
  it('cada paso se detiene en lo suyo, con su renglón', () => {
    expect(orderProblem(0, order({ destinationId: '' }))).toBe('Elige a dónde llega');
    expect(orderProblem(0, order({ recipient: { ...person, givenNames: '' } }))).toMatch(/Consignatario/);
    expect(orderProblem(1, order({ items: [] }))).toMatch(/al menos un renglón/);
    expect(orderProblem(1, order({ items: [truck(), truck({ brand: '' })] }))).toMatch(/^Renglón 2: /);
    expect(orderProblem(1, order({ items: [truck({ vin: 'CORTO' })] }))).toMatch(/^Renglón 1: /);
    expect(orderProblem(2, order({ declaredValue: 'mucho' }))).toMatch(/Valor declarado/);
    expect(orderProblem(2, order({ declaredValue: '480000' }))).toBeNull();
  });
  it('pasa al contrato en centímetros y describe el vehículo con sus datos', () => {
    const built = buildOrder(order({ declaredValue: '480000' }));
    if (!built.ok) throw new Error(built.message);
    expect(built.data.items[0]).toMatchObject({
      description: 'Camión Volvo FMX',
      quantity: 1,
      dimensions: { lengthCm: 950, widthCm: 250, heightCm: 340 },
      goodsCategoryId: null,
      priceClassCode: 'CAMION',
    });
    expect(Number(built.data.declaredValue)).toBe(480000);
  });
});

describe('qué cabe dónde', () => {
  const slot = (code: string, x: number, h: number, free = true) => ({ code, x, y: 0, w: 6, h, free });
  const limits = {
    maxLengthM: 10,
    maxWidthM: 2.8,
    maxHeightM: 4.2,
    maxUnitKg: 30000,
    manualApproval: false,
  };
  const board = {
    cellCm: 50,
    modality: 'RIVER',
    zones: [
      {
        code: 'VEHICULOS',
        name: 'Cubierta de vehículos',
        kind: 'VEHICLE_DECK',
        service: 'VEHICLE_TRANSPORT',
        constraints: limits,
        slots: [slot('V1', 0, 20), slot('V2', 6, 20, false), slot('V6', 12, 12)],
        pools: [{ dimension: 'WEIGHT_KG', capacity: 60000, free: 20000 }],
      },
      {
        code: 'MAQUINARIA',
        name: 'Maquinaria',
        kind: 'CARGO_DECK',
        service: 'CARGO',
        constraints: { ...limits, manualApproval: true },
        slots: [],
        pools: [{ dimension: 'LINEAR_M', capacity: 30, free: 30 }],
      },
      {
        code: 'BODEGA',
        name: 'Bodega',
        kind: 'HOLD',
        service: 'CARGO',
        constraints: null,
        slots: [],
        pools: [],
      },
    ],
  } as unknown as CargoDeskBoard;
  const fit = (over: Partial<ItemDraft> = {}) => {
    const f = fitItem(truck(over));
    if (!f) throw new Error('faltan medidas');
    return f;
  };

  it('libre, ocupado y no cabe; sin las zonas que no reciben el tipo', () => {
    const [deck, machinery, ...rest] = offers(board, fit(), false);
    expect(rest).toEqual([]);
    expect(deck?.reason).toBeNull();
    expect(deck?.slots.map((s) => s.state)).toEqual(['free', 'busy', 'small']);
    expect(machinery?.reason).toBeNull();
  });
  it('en la venta rápida no se ofrece lo que exige aprobación', () => {
    expect(offers(board, fit(), true)[1]?.reason).toMatch(/aprobación/);
  });
  it('explica la zona que no puede recibirlo: medidas, cupo o espacios', () => {
    expect(offers(board, fit({ height: '4.50' }), true)[0]?.reason).toMatch(/alto/);
    expect(offers(board, fit({ weight: '25000' }), true)[0]?.reason).toBe(
      'En esta zona solo quedan 20000 kg.',
    );
    const full = {
      ...board,
      zones: board.zones.map((z) => ({ ...z, slots: z.slots.map((s) => ({ ...s, free: false })) })),
    };
    expect(offers(full, fit(), true)[0]?.reason).toMatch(/ocupados/);
  });
  it('sin peso o medidas todavía no se puede decir', () => {
    expect(fitItem(truck({ weight: '' }))).toBeNull();
    expect(fitItem(truck({ length: '' }))).toBeNull();
  });
});

describe('venta rápida', () => {
  const trip = { id: id(500), routeId: id(300) } as CargoDeskTrip;
  const draft = (over: Partial<QuickDraft> = {}): QuickDraft => ({
    channelId: id(90),
    originId: id(1),
    destinationId: id(2),
    item: truck(),
    tripId: trip.id,
    place: { zoneCode: 'VEHICULOS', slotCode: 'V1' },
    sender: person,
    samePerson: true,
    recipient: person,
    payments: [{ option: 'CASH', amount: '1500.00', reference: '' }],
    ...over,
  });
  const price = quickFare(desk, draft(), trip);

  it('el precio es el de la ruta del viaje', () => {
    expect(price?.amount).toBe('1500.00');
    expect(quickFare(desk, draft(), { ...trip, routeId: id(301) })).toBeUndefined();
    expect(quickFare(desk, draft(), undefined)).toBeUndefined();
  });
  it('pide lo que falta, en el orden de la pantalla', () => {
    expect(quickProblem(draft(), price)).toBeNull();
    expect(quickProblem(draft({ item: truck({ plate: '' }), tripId: '' }), undefined)).toMatch(/^Vehículo: /);
    expect(quickProblem(draft({ tripId: '' }), undefined)).toBe('Elige el viaje');
    expect(quickProblem(draft(), undefined)).toMatch(/no tiene tarifa/);
    expect(quickProblem(draft({ place: null }), price)).toBe('Elige el espacio del viaje');
    expect(quickProblem(draft({ payments: [] }), price)).not.toBeNull();
  });
  it('recibe la misma persona y acepta quien remite', () => {
    expect(quickOrder(draft()).recipient).toBe(quickOrder(draft()).sender);
    expect(quickOrder(draft()).description).toBe('Camión ABC-123, venta rápida');
    if (!price) throw new Error('sin tarifa');
    const built = buildQuickSale(draft(), price);
    if (!built.ok) throw new Error(built.message);
    expect(built.data).toMatchObject({
      routeId: id(300),
      expectedTotal: '1500.00',
      acceptedBy: { docNumber: '45678912', givenNames: 'Rosa' },
      items: [{ itemSeq: 1, zoneCode: 'VEHICULOS', slotCodes: ['V1'] }],
    });
  });
});
