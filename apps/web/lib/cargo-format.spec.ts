import type { CargoItem, CargoOrder, CargoPricing, CargoQuote, CargoTrackingEvent } from '@yebo/contracts';
import {
  canRefund,
  cargoEventName,
  className,
  contents,
  kilos,
  kindsText,
  lineDetail,
  money,
  pricingRows,
  quotePhase,
  signed,
  sizeM,
  totalKilos,
} from './cargo-format';

/** Los espacios que no se parten, como espacios normales. */
const txt = (s: string | null) => (s ?? '').replace(/\u00a0/g, ' ');
const item = (over: Partial<CargoItem>): CargoItem => ({
  id: 'i',
  seq: 1,
  kind: 'GENERAL',
  description: 'Sacos de cemento',
  quantity: 1,
  unitWeightKg: '50.000',
  dimensions: null,
  goodsCategory: null,
  priceClassCode: null,
  vehicle: null,
  ...over,
});
const truck = item({
  seq: 2,
  kind: 'TRUCK',
  description: 'Camión',
  unitWeightKg: '18000.000',
  priceClassCode: 'CAMION',
  vehicle: {
    plate: 'ABC-123',
    brand: 'Volvo',
    model: 'FMX',
    color: 'Blanco',
    vin: null,
    ownershipCard: null,
  },
});

describe('montos, pesos y medidas', () => {
  it('separa los miles y quita los ceros que sobran', () => {
    expect(txt(money('2676.00'))).toBe('S/ 2 676.00');
    expect(txt(money('1250000.50'))).toBe('S/ 1 250 000.50');
    expect(txt(money('90.00'))).toBe('S/ 90.00');
    expect(txt(kilos('18000.000'))).toBe('18 000 kg');
    expect(txt(kilos('1250.500'))).toBe('1 250.5 kg');
    expect(txt(signed('-0.04'))).toBe('− S/ 0.04');
  });
  it('medidas en metros y peso de todo', () => {
    expect(sizeM({ lengthCm: 950, widthCm: 250, heightCm: 340 })).toBe('9.50 × 2.50 × 3.40 m');
    expect(sizeM(null)).toBeNull();
    expect(txt(totalKilos([item({ quantity: 40 }), truck]))).toBe('20 000 kg');
  });
});

describe('qué lleva', () => {
  it('renglones y vehículos', () => {
    expect(contents(2, 1)).toBe('2 renglones · 1 vehículo');
    expect(contents(1, 1)).toBe('1 vehículo');
    expect(contents(1, 0)).toBe('1 renglón');
  });
  it('por tipos, con su plural', () => {
    expect(kindsText([{ kind: 'TRUCK' }, { kind: 'TRUCK' }, { kind: 'GENERAL' }])).toBe(
      '2 camiones y 1 renglón de carga general',
    );
  });
  it('el detalle dice que el peso es de cada unidad solo si son varias', () => {
    expect(txt(lineDetail(item({ quantity: 40 })))).toBe('Carga general · 40 unidades · 50 kg cada una');
    expect(txt(lineDetail(truck))).toBe('Volvo FMX blanco · 18 000 kg');
  });
  it('la clase de tarifa se lee con su nombre, también la propia de la empresa', () => {
    expect(className('CAMION')).toBe('Camión');
    expect(className('REMOLQUE_LARGO')).toBe('Remolque largo');
  });
});

describe('cómo se calcula', () => {
  const pricing = {
    rate: {
      subtotal: '1176.04',
      total: '1176.00',
      minApplied: false,
      amountStep: '0.10',
      lines: [
        {
          goodsCategoryId: null,
          packages: 1,
          billedKg: null,
          billedM3: null,
          billedLinearM: '9.800',
          minApplied: false,
          amount: '1176.04',
          prices: {
            pricePerKg: null,
            pricePerM3: null,
            pricePerPackage: null,
            fixedPrice: null,
            pricePerLinearM: '120.00',
          },
        },
      ],
    },
    routeId: 'r',
    fares: [{ itemSeq: 2, priceClassCode: 'CAMION', amount: '1500.00' }],
    computedTotal: '2676.00',
  } as unknown as CargoPricing;
  const rows = () =>
    pricingRows(pricing, [item({ description: 'Excavadora' }), truck], () => 'Pucallpa – Iquitos').map(
      (r) => ({ ...r, label: txt(r.label), base: txt(r.base) }),
    );

  it('cada vehículo con su tarifa, la carga por metro lineal y el redondeo: suman el total', () => {
    expect(rows()).toEqual([
      { seq: 1, label: '1 · Excavadora', base: '9.8 m lineales × S/ 120.00', amount: '1176.04' },
      {
        seq: 2,
        label: '2 · Camión ABC-123',
        base: 'Tarifa Camión, ruta Pucallpa – Iquitos',
        amount: '1500.00',
      },
      { seq: null, label: 'Redondeo a S/ 0.10', base: 'Tarifario de carga', amount: '-0.04' },
    ]);
    const cents = rows().reduce((n, r) => n + Math.round(Number(r.amount) * 100), 0);
    expect(cents).toBe(267600);
  });
});

describe('cotizaciones, anulación y seguimiento', () => {
  const day = (iso: string) => iso;
  const q = (over: Partial<CargoQuote>) =>
    ({ version: 1, validUntil: '2026-12-20', closed: null, ...over }) as CargoQuote;
  it('cada fase con sus palabras', () => {
    expect(quotePhase(q({ phase: 'SENT' }), undefined, day)).toBe('Vale hasta el 2026-12-20');
    expect(quotePhase(q({ phase: 'EXPIRED' }), undefined, day)).toBe('Venció el 2026-12-20');
    expect(quotePhase(q({ phase: 'SUPERSEDED' }), q({ version: 2 }), day)).toBe(
      'Reemplazada por la versión 2',
    );
    expect(quotePhase(q({ phase: 'REJECTED', closed: { reason: 'Muy caro', at: '' } }), undefined, day)).toBe(
      'No se aceptó: Muy caro',
    );
  });
  it('con algo cargado ya no se anula con devolución', () => {
    const o = (status: string, loadedAt: string | null, assigned = 'CONFIRMED') =>
      ({ status, assignments: [{ status: assigned, loadedAt }] }) as unknown as CargoOrder;
    expect(canRefund(o('SCHEDULED', null))).toBe(true);
    expect(canRefund(o('SCHEDULED', '2026-12-16T10:00:00Z'))).toBe(false);
    expect(canRefund(o('LOADED', '2026-12-16T10:00:00Z'))).toBe(false);
    expect(canRefund(o('APPROVED', null))).toBe(false);
  });
  it('el seguimiento nombra el cambio o el renglón', () => {
    const e = (over: object) => ({ status: null, event: null, itemSeq: null, ...over }) as CargoTrackingEvent;
    expect(cargoEventName(e({ status: 'REQUESTED' }))).toBe('Registrado');
    expect(cargoEventName(e({ status: 'CONTRACTED' }))).toBe('Contratado');
    expect(cargoEventName(e({ event: 'LOADED', itemSeq: 2 }))).toBe('Renglón 2 cargado');
  });
});
