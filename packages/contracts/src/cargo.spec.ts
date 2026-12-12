import { randomInt } from 'node:crypto';
import {
  AcceptCargoQuoteRequestSchema,
  CargoDeliverRequestSchema,
  IssueCargoManifestRequestSchema,
  RefundCargoOrderRequestSchema,
  CargoAmountSchema,
  CargoItemInputSchema,
  CargoSettingsSchema,
  ContractCargoOrderRequestSchema,
  CreateCargoOrderRequestSchema,
  IssueCargoQuoteRequestSchema,
  cargoLabel,
  isVehicleKind,
  moduleOfKind,
  parseCargoCode,
  publicCargoStatus,
  shipmentCode,
} from './index';

const ID = '7f1d2c34-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const ID2 = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const party = {
  docType: 'DNI',
  docNumber: '45678912',
  givenNames: 'Rosa',
  lastNames: 'Pinedo',
  phone: '987654321',
};
const truck = (over: object = {}) => ({
  kind: 'TRUCK',
  description: 'Camión Volvo',
  quantity: 1,
  unitWeightKg: '18000',
  dimensions: { lengthCm: 950, widthCm: 250, heightCm: 380 },
  goodsCategoryId: null,
  priceClassCode: 'CAMION',
  vehicle: { plate: 'abc 123', brand: 'Volvo', model: 'FH', color: 'Blanco', vin: '', ownershipCard: null },
  ...over,
});
const sacks = (over: object = {}) => ({
  kind: 'GENERAL',
  description: 'Sacos de cemento',
  quantity: 40,
  unitWeightKg: '42.5',
  dimensions: null,
  goodsCategoryId: null,
  priceClassCode: null,
  vehicle: null,
  ...over,
});
const paths = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  r.success ? [] : (r.error?.issues ?? []).map((i) => i.path.join('.'));

describe('Fase 10.1 · código del pedido de carga', () => {
  it('se muestra con YC, se dicta con o sin guiones y vuelve al mismo; no confunde un envío', () => {
    for (let i = 0; i < 200; i++) {
      const code = shipmentCode(Array.from({ length: 9 }, () => randomInt(32)));
      const label = cargoLabel(code);
      expect(label).toMatch(/^YC-.{5}-.{5}$/);
      for (const raw of [code, label, label.toLowerCase(), label.replace(/-/g, ' ')]) {
        expect(parseCargoCode(raw)).toBe(code);
      }
      expect(parseCargoCode(`YE-${code.slice(0, 5)}-${code.slice(5)}`)).toBeNull();
      const other = code[9] === '2' ? '3' : '2';
      expect(parseCargoCode(code.slice(0, 9) + other)).toBeNull();
    }
  });
});

describe('Fase 10.1 · renglones', () => {
  it('cada tipo exige su módulo', () => {
    expect(['GENERAL', 'OVERSIZED', 'HEAVY_MACHINERY'].map((k) => moduleOfKind(k as never))).toEqual([
      'CARGO',
      'CARGO',
      'CARGO',
    ]);
    expect(['MOTORCYCLE', 'CAR', 'PICKUP', 'TRUCK', 'TRACTOR'].every((k) => isVehicleKind(k as never))).toBe(
      true,
    );
    expect(moduleOfKind('TRUCK')).toBe('VEHICLE_TRANSPORT');
  });

  it('un vehículo: uno por renglón, con placa normalizada, clase de tarifa y medidas; sin categoría', () => {
    const ok = CargoItemInputSchema.parse(truck());
    expect(ok.vehicle).toMatchObject({ plate: 'ABC123', vin: null });
    expect(paths(CargoItemInputSchema.safeParse(truck({ quantity: 2 })))).toEqual(['quantity']);
    expect(paths(CargoItemInputSchema.safeParse(truck({ vehicle: null })))).toEqual(['vehicle']);
    expect(paths(CargoItemInputSchema.safeParse(truck({ priceClassCode: null })))).toEqual([
      'priceClassCode',
    ]);
    expect(paths(CargoItemInputSchema.safeParse(truck({ goodsCategoryId: ID })))).toEqual([
      'goodsCategoryId',
    ]);
    expect(paths(CargoItemInputSchema.safeParse(truck({ dimensions: null })))).toEqual(['dimensions']);
    const vin = (v: string) =>
      CargoItemInputSchema.safeParse(truck({ vehicle: { ...truck().vehicle, vin: v } }));
    expect(vin('1hgcm82633a004352').success).toBe(true);
    expect(paths(vin('1HGCM82633A00435O'))).toEqual(['vehicle.vin']);
    expect(paths(vin('1HGCM82633A00435'))).toEqual(['vehicle.vin']);
  });

  it('la carga: sin placa ni clase; medidas solo para la sobredimensionada y la maquinaria', () => {
    expect(CargoItemInputSchema.safeParse(sacks()).success).toBe(true);
    expect(paths(CargoItemInputSchema.safeParse(sacks({ priceClassCode: 'AUTO' })))).toEqual([
      'priceClassCode',
    ]);
    expect(paths(CargoItemInputSchema.safeParse(sacks({ vehicle: truck().vehicle })))).toEqual(['vehicle']);
    expect(paths(CargoItemInputSchema.safeParse(sacks({ kind: 'OVERSIZED' })))).toEqual(['dimensions']);
    expect(paths(CargoItemInputSchema.safeParse(sacks({ kind: 'HEAVY_MACHINERY' })))).toEqual(['dimensions']);
    expect(CargoItemInputSchema.safeParse(sacks({ quantity: 10_000 })).success).toBe(false);
    expect(CargoItemInputSchema.safeParse(sacks({ unitWeightKg: '200000' })).success).toBe(true);
    expect(CargoItemInputSchema.safeParse(sacks({ unitWeightKg: '200001' })).success).toBe(false);
    expect(
      CargoItemInputSchema.safeParse(sacks({ dimensions: { lengthCm: 4001, widthCm: 100, heightCm: 100 } }))
        .success,
    ).toBe(false);
  });
});

describe('Fase 10.1 · pedido, cotización y aceptación', () => {
  const order = (over: object = {}) => ({
    channelId: ID,
    originBranchId: ID,
    destinationBranchId: ID2,
    sender: party,
    recipient: party,
    description: 'Obra del puerto',
    specialConditions: null,
    declaredValue: '450000',
    items: [truck(), sacks()],
    ...over,
  });

  it('los montos de la carga admiten la maquinaria y se normalizan', () => {
    expect(CargoAmountSchema.parse('450000')).toBe('450000.00');
    expect(CargoAmountSchema.parse('0012.5')).toBe('12.50');
    expect(CargoAmountSchema.parse('999999999.99')).toBe('999999999.99');
    for (const bad of ['0', '0.00', '1.234', '-5', '1000000000', 'abc']) {
      expect(CargoAmountSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('el pedido: origen distinto del destino, al menos un renglón y como mucho 50', () => {
    expect(CreateCargoOrderRequestSchema.parse(order()).declaredValue).toBe('450000.00');
    expect(paths(CreateCargoOrderRequestSchema.safeParse(order({ destinationBranchId: ID })))).toEqual([
      'destinationBranchId',
    ]);
    expect(paths(CreateCargoOrderRequestSchema.safeParse(order({ items: [] })))).toEqual(['items']);
    expect(CreateCargoOrderRequestSchema.safeParse(order({ items: Array(51).fill(sacks()) })).success).toBe(
      false,
    );
    expect(CreateCargoOrderRequestSchema.safeParse(order({ extra: 1 })).success).toBe(false);
  });

  it('otro total va siempre con su motivo, y el motivo solo con otro total', () => {
    const issue = (over: object) =>
      IssueCargoQuoteRequestSchema.safeParse({
        rateTableId: ID,
        routeId: null,
        expectedComputedTotal: '6516',
        finalTotal: null,
        overrideReason: null,
        ...over,
      });
    expect(issue({}).success).toBe(true);
    expect(issue({ finalTotal: '6000', overrideReason: 'Cliente frecuente' }).success).toBe(true);
    expect(paths(issue({ finalTotal: '6000' }))).toEqual(['overrideReason']);
    expect(paths(issue({ overrideReason: 'Sin total' }))).toEqual(['overrideReason']);
  });

  it('la aceptación: por dónde, quién y el total que vio', () => {
    const accept = (over: object) =>
      AcceptCargoQuoteRequestSchema.safeParse({
        via: 'PHONE',
        acceptedBy: { docType: 'DNI', docNumber: '45678912', givenNames: 'Rosa', lastNames: 'Pinedo' },
        expectedTotal: '6000',
        ...over,
      });
    expect(accept({}).success).toBe(true);
    expect(accept({ via: 'EMAIL' }).success).toBe(false);
    expect(
      accept({ acceptedBy: { docType: 'DNI', docNumber: '123', givenNames: 'Rosa', lastNames: 'P' } })
        .success,
    ).toBe(false);
  });

  it('los ajustes: vigencia de 1 a 90 días, términos de hasta 4000 caracteres y pago en destino', () => {
    const settings = (over: object) =>
      CargoSettingsSchema.safeParse({
        quoteValidDays: 7,
        quoteTerms: null,
        allowPayAtDestination: false,
        ...over,
      }).success;
    expect(settings({ quoteTerms: 'Precio en soles' })).toBe(true);
    expect(settings({ quoteValidDays: null })).toBe(true);
    expect(settings({ quoteValidDays: 0 })).toBe(false);
    expect(settings({ quoteValidDays: 91 })).toBe(false);
    expect(settings({ quoteTerms: 'x'.repeat(4001) })).toBe(false);
    expect(settings({ allowPayAtDestination: true })).toBe(true);
    expect(CargoSettingsSchema.safeParse({ quoteValidDays: 7, quoteTerms: null }).success).toBe(false);
  });

  it('contratar: pago completo en origen o, sin pagos, en destino; el total se normaliza', () => {
    const cash = { method: 'CASH', walletBrand: null, amount: '6516', reference: null, provider: null };
    const contract = (over: object) =>
      ContractCargoOrderRequestSchema.safeParse({
        channelId: ID,
        expectedTotal: '6516',
        paymentMode: 'ORIGIN',
        payments: [cash],
        ...over,
      });
    const ok = contract({});
    expect(ok.success && ok.data.expectedTotal).toBe('6516.00');
    expect(ok.success && ok.data.payments[0]?.amount).toBe('6516.00');
    expect(contract({ payments: [] }).success).toBe(false);
    expect(contract({ paymentMode: 'DESTINATION', payments: [] }).success).toBe(true);
    expect(contract({ paymentMode: 'DESTINATION' }).success).toBe(false);
    expect(contract({ payments: Array.from({ length: 6 }, () => cash) }).success).toBe(false);
    expect(contract({ expectedTotal: '0' }).success).toBe(false);
    expect(contract({ channelId: 'mostrador' }).success).toBe(false);
    expect(contract({ extra: true }).success).toBe(false);
  });
});

describe('Fase 10.3b · entrega y seguimiento público', () => {
  const receiver = { docType: 'DNI', docNumber: '41234567', givenNames: 'Luis', lastNames: 'Ríos' };

  it('la petición de entrega normaliza las placas y exige notas de al menos 3 caracteres', () => {
    const r = CargoDeliverRequestSchema.parse({ receiver, plates: [' abc-123 '], notes: null });
    expect(r.plates).toEqual(['ABC-123']);
    expect(CargoDeliverRequestSchema.parse({ receiver, notes: null }).plates).toEqual([]);
    expect(CargoDeliverRequestSchema.safeParse({ receiver, plates: [], notes: 'ok' }).success).toBe(false);
    expect(
      CargoDeliverRequestSchema.safeParse({ receiver: { ...receiver, docType: 'RUC' }, notes: null }).success,
    ).toBe(false);
    expect(CargoDeliverRequestSchema.safeParse({ receiver, notes: null, extra: 1 }).success).toBe(false);
  });

  it('el estado público junta lo previo a contratar y llama «llegó» a lo descargado', () => {
    expect(['REQUESTED', 'QUOTED', 'APPROVED'].map((s) => publicCargoStatus(s as never))).toEqual([
      'REGISTERED',
      'REGISTERED',
      'REGISTERED',
    ]);
    expect(publicCargoStatus('UNLOADED')).toBe('ARRIVED');
    expect(publicCargoStatus('IN_TRANSIT')).toBe('IN_TRANSIT');
    expect(publicCargoStatus('DELIVERED')).toBe('DELIVERED');
    expect(publicCargoStatus('CANCELLED')).toBe('CANCELLED');
  });
});

describe('Fase 10.3c · anulación con devolución y manifiesto', () => {
  it('lo que se devuelve admite 0 y se normaliza a dos decimales; el motivo es obligatorio', () => {
    const r = (refundAmount: string, reason = 'El cliente desistió') =>
      RefundCargoOrderRequestSchema.safeParse({ reason, refundAmount });
    expect(r('0').data?.refundAmount).toBe('0.00');
    expect(r('0150.5').data?.refundAmount).toBe('150.50');
    expect(r('-1').success).toBe(false);
    expect(r('1.234').success).toBe(false);
    expect(r('10', 'x').success).toBe(false);
    expect(
      RefundCargoOrderRequestSchema.safeParse({ reason: 'Desiste', refundAmount: '0', x: 1 }).success,
    ).toBe(false);
  });

  it('el manifiesto es de todo el viaje o de una parada del viaje', () => {
    expect(IssueCargoManifestRequestSchema.parse({ stopSeq: null }).stopSeq).toBeNull();
    expect(IssueCargoManifestRequestSchema.parse({ stopSeq: 3 }).stopSeq).toBe(3);
    expect(IssueCargoManifestRequestSchema.safeParse({ stopSeq: 50 }).success).toBe(false);
    expect(IssueCargoManifestRequestSchema.safeParse({ stopSeq: -1 }).success).toBe(false);
  });
});
