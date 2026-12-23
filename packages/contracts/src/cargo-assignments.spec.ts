import {
  AssignCargoRequestSchema,
  QuickCargoSaleRequestSchema,
  fitCargo,
  slotSize,
  zoneTakesKind,
  type FitItem,
  type FitZone,
} from './index';

/**
 * Fase 10.2b · Compatibilidad física y ocupación (capacity-and-inventory, ejemplo G; F10-Q10). Cifras calculadas a mano.
 */
const truck: FitItem = {
  seq: 1,
  kind: 'TRUCK',
  quantity: 1,
  unitWeightKg: '18000.000',
  lengthCm: 950,
  widthCm: 250,
  heightCm: 380,
};
const deck: FitZone = {
  code: 'VEHICULOS',
  name: 'Cubierta de vehículos',
  kind: 'VEHICLE_DECK',
  service: 'VEHICLE_TRANSPORT',
  constraints: { maxLengthM: 10, maxWidthM: 2.8, maxHeightM: 4.2, maxUnitKg: 30000, manualApproval: false },
  dimensions: ['WEIGHT_KG', 'LINEAR_M'],
  hasSlots: true,
};
const v3 = { code: 'V3', lengthCm: 1000, widthCm: 300 };
const hold: FitZone = {
  code: 'BODEGA',
  name: 'Bodega',
  kind: 'HOLD',
  service: 'CARGO',
  constraints: null,
  dimensions: ['WEIGHT_KG', 'VOLUME_M3', 'UNITS'],
  hasSlots: false,
};
const sacks: FitItem = {
  seq: 3,
  kind: 'GENERAL',
  quantity: 40,
  unitWeightKg: '50.000',
  lengthCm: 80,
  widthCm: 50,
  heightCm: 20,
};
const failure = (r: ReturnType<typeof fitCargo>) => (r.ok ? null : r.message);

describe('fitCargo', () => {
  it('ejemplo G: el camión cabe en V3; ocupa 18 000 kg y 9,50 m lineales; guarda cada comprobación', () => {
    const r = fitCargo(truck, deck, [v3]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.fit.occupies).toEqual([
      { dimension: 'WEIGHT_KG', quantity: '18000.000' },
      { dimension: 'LINEAR_M', quantity: '9.50' },
    ]);
    expect(r.fit.checks).toEqual([
      { measure: 'LENGTH', limit: 'ZONE', slotCode: null, value: 950, max: 1000 },
      { measure: 'WIDTH', limit: 'ZONE', slotCode: null, value: 250, max: 280 },
      { measure: 'HEIGHT', limit: 'ZONE', slotCode: null, value: 380, max: 420 },
      { measure: 'UNIT_WEIGHT', limit: 'ZONE', slotCode: null, value: 18000, max: 30000 },
      { measure: 'LENGTH', limit: 'SLOT', slotCode: 'V3', value: 950, max: 1000 },
      { measure: 'WIDTH', limit: 'SLOT', slotCode: 'V3', value: 250, max: 300 },
    ]);
    expect(r.fit.zone).toEqual({
      code: 'VEHICULOS',
      name: 'Cubierta de vehículos',
      kind: 'VEHICLE_DECK',
      constraints: deck.constraints,
    });
    expect(r.fit.unit).toEqual({ lengthCm: 950, widthCm: 250, heightCm: 380, weightKg: '18000.000' });
  });

  it('cada medida: por encima no cabe; en el límite, sí; sin máximo configurado, no se comprueba', () => {
    const over = (patch: Partial<FitItem>) => failure(fitCargo({ ...truck, ...patch }, deck, [v3]));
    expect(over({ lengthCm: 1001 })).toBe(
      'El renglón 1 no cabe en «Cubierta de vehículos»: mide 10.01 m de largo y el máximo es 10.00 m',
    );
    expect(over({ widthCm: 281 })).toBe(
      'El renglón 1 no cabe en «Cubierta de vehículos»: mide 2.81 m de ancho y el máximo es 2.80 m',
    );
    expect(over({ heightCm: 421 })).toBe(
      'El renglón 1 no cabe en «Cubierta de vehículos»: mide 4.21 m de alto y el máximo es 4.20 m',
    );
    expect(over({ unitWeightKg: '30000.001' })).toBe(
      'El renglón 1 no cabe en «Cubierta de vehículos»: pesa 30000.001 kg por unidad y el máximo es 30000 kg',
    );
    // En el límite exacto de la zona y del espacio.
    expect(
      fitCargo({ ...truck, lengthCm: 1000, widthCm: 280, heightCm: 420, unitWeightKg: '30000.000' }, deck, [
        v3,
      ]).ok,
    ).toBe(true);
    // Sin máximos, solo el espacio limita.
    const open = { ...deck, constraints: null };
    const r = fitCargo({ ...truck, heightCm: 1000, unitWeightKg: '199999.000' }, open, [v3]);
    expect(r.ok && r.fit.checks.map((c) => `${c.measure}/${c.limit}`)).toEqual(['LENGTH/SLOT', 'WIDTH/SLOT']);
    // Solo el largo configurado.
    const lengthOnly = {
      ...deck,
      constraints: { ...deck.constraints!, maxWidthM: null, maxHeightM: null, maxUnitKg: null },
    };
    const l = fitCargo(truck, lengthOnly, [v3]);
    expect(l.ok && l.fit.checks.filter((c) => c.limit === 'ZONE').map((c) => c.measure)).toEqual(['LENGTH']);
  });

  it('el espacio: el largo y el ancho del renglón contra los del espacio', () => {
    expect(failure(fitCargo(truck, deck, [{ code: 'V6', lengthCm: 600, widthCm: 300 }]))).toBe(
      'El renglón 1 no cabe en el espacio V6: mide 9.50 m de largo y el espacio, 6.00 m',
    );
    expect(failure(fitCargo(truck, deck, [{ code: 'V7', lengthCm: 1000, widthCm: 240 }]))).toBe(
      'El renglón 1 no cabe en el espacio V7: mide 2.50 m de ancho y el espacio, 2.40 m',
    );
    expect(fitCargo(truck, deck, [{ code: 'V8', lengthCm: 950, widthCm: 250 }]).ok).toBe(true);
    // El espacio del plano: lado mayor y lado menor, con cualquier giro (celdas de 50 cm).
    expect(slotSize({ w: 6, h: 20 }, 50)).toEqual({ lengthCm: 1000, widthCm: 300 });
    expect(slotSize({ w: 20, h: 6 }, 50)).toEqual({ lengthCm: 1000, widthCm: 300 });
  });

  it('espacios: uno por unidad en una zona que los tiene; ninguno en una que no', () => {
    expect(failure(fitCargo(truck, deck, []))).toBe(
      'Elige un espacio de «Cubierta de vehículos» para el renglón 1',
    );
    const two = { ...truck, kind: 'HEAVY_MACHINERY' as const, quantity: 2 };
    expect(failure(fitCargo(two, deck, [v3]))).toBe(
      'Elige 2 espacios de «Cubierta de vehículos» para el renglón 1, uno por unidad',
    );
    const both = fitCargo(two, deck, [v3, { ...v3, code: 'V4' }]);
    expect(both.ok && both.fit.occupies).toEqual([
      { dimension: 'WEIGHT_KG', quantity: '36000.000' },
      { dimension: 'LINEAR_M', quantity: '19.00' },
    ]);
    expect(failure(fitCargo(sacks, hold, [v3]))).toBe(
      'La zona «Bodega» no tiene espacios: el renglón 3 va sin espacio',
    );
    expect(failure(fitCargo(sacks, { ...hold, dimensions: [] }, []))).toBe(
      'La zona «Bodega» no tiene capacidad configurada',
    );
    // Una cubierta de vehículos sin espacios ni cupos de carga tampoco recibe.
    expect(failure(fitCargo(truck, { ...deck, hasSlots: false, dimensions: ['PERSONS'] }, []))).toBe(
      'La zona «Cubierta de vehículos» no tiene capacidad configurada',
    );
  });

  it('ocupación de 40 sacos en la bodega: 2000 kg, 3,2 m³ (al litro) y 40 unidades', () => {
    const r = fitCargo(sacks, hold, []);
    expect(r.ok && r.fit.occupies).toEqual([
      { dimension: 'WEIGHT_KG', quantity: '2000.000' },
      { dimension: 'VOLUME_M3', quantity: '3.200' },
      { dimension: 'UNITS', quantity: '40' },
    ]);
    // 80 × 50 × 20 = 80 000 cm³ por saco; × 40 = 3 200 000 cm³ = 3,2 m³. Un litro empezado cuenta entero.
    const odd = fitCargo({ ...sacks, quantity: 1, lengthCm: 11, widthCm: 11, heightCm: 11 }, hold, []);
    expect(odd.ok && odd.fit.occupies[1]).toEqual({ dimension: 'VOLUME_M3', quantity: '0.002' });
    // Peso con gramos: 12,345 kg × 3 = 37,035 kg.
    const grams = fitCargo({ ...sacks, quantity: 3, unitWeightKg: '12.345' }, hold, []);
    expect(grams.ok && grams.fit.occupies[0]).toEqual({ dimension: 'WEIGHT_KG', quantity: '37.035' });
  });

  it('faltan medidas: cuando la zona limita una medida o cuenta metros lineales o volumen', () => {
    const bare = { ...sacks, lengthCm: null, widthCm: null, heightCm: null };
    expect(failure(fitCargo(bare, hold, []))).toBe(
      'Faltan las medidas del renglón 3: la zona «Bodega» cuenta el volumen',
    );
    expect(fitCargo(bare, { ...hold, dimensions: ['WEIGHT_KG', 'UNITS'] }, []).ok).toBe(true);
    const cargoDeck: FitZone = {
      code: 'CUBIERTA',
      name: 'Cubierta de carga',
      kind: 'CARGO_DECK',
      service: 'CARGO',
      constraints: {
        maxLengthM: 12,
        maxWidthM: null,
        maxHeightM: null,
        maxUnitKg: null,
        manualApproval: true,
      },
      dimensions: ['WEIGHT_KG', 'LINEAR_M'],
      hasSlots: false,
    };
    expect(failure(fitCargo(bare, cargoDeck, []))).toBe(
      'Faltan las medidas del renglón 3: la zona «Cubierta de carga» limita el largo',
    );
    expect(failure(fitCargo(bare, { ...cargoDeck, constraints: null }, []))).toBe(
      'Faltan las medidas del renglón 3: la zona «Cubierta de carga» cuenta los metros lineales',
    );
  });

  it('qué zona recibe qué: la bodega de encomiendas no recibe carga; un vehículo no va en la bodega', () => {
    expect(zoneTakesKind('GENERAL', { kind: 'HOLD', service: 'CARGO' })).toBe(true);
    expect(zoneTakesKind('GENERAL', { kind: 'HOLD', service: 'PARCEL' })).toBe(false);
    expect(zoneTakesKind('GENERAL', { kind: 'VEHICLE_DECK', service: 'VEHICLE_TRANSPORT' })).toBe(false);
    expect(zoneTakesKind('HEAVY_MACHINERY', { kind: 'VEHICLE_DECK', service: 'VEHICLE_TRANSPORT' })).toBe(
      true,
    );
    expect(zoneTakesKind('TRUCK', { kind: 'CARGO_DECK', service: 'CARGO' })).toBe(true);
    expect(zoneTakesKind('CAR', { kind: 'SEATING', service: 'PASSENGER' })).toBe(false);
    const bed = { kind: 'TRUCK_BED', service: 'PASSENGER' } as const;
    expect([zoneTakesKind('GENERAL', bed), zoneTakesKind('MOTORCYCLE', bed)]).toEqual([true, true]);
    expect([zoneTakesKind('OVERSIZED', bed), zoneTakesKind('CAR', bed)]).toEqual([false, false]);
    expect(failure(fitCargo(truck, hold, []))).toBe('La zona «Bodega» no recibe camión (el renglón 1)');
  });
});

describe('peticiones de asignación', () => {
  const trip = '0190f3a0-0000-7000-8000-000000000001';
  it('cada renglón y cada espacio, una sola vez; códigos en mayúsculas', () => {
    const ok = AssignCargoRequestSchema.parse({
      tripId: trip,
      items: [
        { itemSeq: 1, zoneCode: 'vehiculos', slotCodes: ['v3'] },
        { itemSeq: 2, zoneCode: 'BODEGA', slotCodes: [] },
      ],
    });
    expect(ok.items[0]).toEqual({ itemSeq: 1, zoneCode: 'VEHICULOS', slotCodes: ['V3'] });
    const dup = AssignCargoRequestSchema.safeParse({
      tripId: trip,
      items: [
        { itemSeq: 1, zoneCode: 'A', slotCodes: ['V1'] },
        { itemSeq: 1, zoneCode: 'A', slotCodes: ['V1'] },
      ],
    });
    expect(dup.success ? [] : dup.error.issues.map((i) => i.message)).toEqual([
      'El renglón 1 va una sola vez',
      'El espacio V1 va una sola vez',
    ]);
    expect(AssignCargoRequestSchema.safeParse({ tripId: trip, items: [] }).success).toBe(false);
  });

  it('la venta rápida exige el pago', () => {
    const base = {
      channelId: trip,
      routeId: trip,
      expectedTotal: '400',
      acceptedBy: { docType: 'DNI', docNumber: '45678912', givenNames: 'Rosa', lastNames: 'Pinedo' },
      payments: [],
      tripId: trip,
      items: [{ itemSeq: 1, zoneCode: 'VEHICULOS', slotCodes: ['V1'] }],
    };
    const r = QuickCargoSaleRequestSchema.safeParse(base);
    expect(r.success ? null : r.error.issues[0]?.message).toBe('Registra el pago completo');
    const paid = QuickCargoSaleRequestSchema.parse({
      ...base,
      payments: [{ method: 'CASH', walletBrand: null, amount: '400', reference: null, provider: null }],
    });
    expect(paid.expectedTotal).toBe('400.00');
  });
});
