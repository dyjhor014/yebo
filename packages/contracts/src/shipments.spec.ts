import { randomInt } from 'node:crypto';
import {
  CreateShipmentRequestSchema,
  DeliveryPinSchema,
  ShipmentPartyInputSchema,
  ShipmentSettingsSchema,
  ShipmentsQuerySchema,
  packageLabel,
  parseShipmentCode,
  shipmentCode,
  shipmentLabel,
} from './index';

const U = (n: number) => `0195a000-0000-7000-8000-00000000000${n}`;
const party = (over: object = {}) => ({
  docType: 'DNI',
  docNumber: '45 678-912',
  givenNames: ' Rosa  María ',
  lastNames: 'Pinedo',
  phone: '987 654 321',
  ...over,
});
const request = (over: object = {}) => ({
  channelId: U(1),
  originBranchId: U(2),
  destinationBranchId: U(3),
  rateTableId: U(4),
  packages: [{ weightKg: '2.5', dimensions: null, goodsCategoryId: null, description: ' ' }],
  sender: party(),
  recipient: party({ docNumber: '11112222' }),
  description: 'Ropa usada',
  observations: '',
  declaredValue: null,
  declarationVersion: 'provisional-1',
  expectedTotal: '12.5',
  paymentMode: 'ORIGIN',
  payments: [{ method: 'CASH', walletBrand: null, amount: '12.5', reference: null, provider: null }],
  pin: null,
  ...over,
});
const codes = () => shipmentCode(Array.from({ length: 9 }, () => randomInt(32)));

describe('Fase 9.2 · código del envío', () => {
  it('se muestra, se dicta con espacios o guiones y con o sin YE, y vuelve al mismo', () => {
    for (let i = 0; i < 200; i++) {
      const code = codes();
      expect(code).toMatch(/^[2-9A-HJ-NP-Z]{10}$/);
      const label = shipmentLabel(code);
      expect(label).toMatch(/^YE-.{5}-.{5}$/);
      for (const raw of [code, label, label.toLowerCase(), label.replace(/-/g, ' ')]) {
        expect(parseShipmentCode(raw)).toBe(code);
      }
    }
    // Cifra a mano: todo ceros («2») suma 0; su verificador es «2».
    expect(shipmentCode([0, 0, 0, 0, 0, 0, 0, 0, 0])).toBe('2222222222');
    // Último valor 1, doblado = 2: el verificador es 32 − 2 = 30 → «Y».
    expect(shipmentCode([0, 0, 0, 0, 0, 0, 0, 0, 1])).toBe('222222223Y');
    expect(packageLabel('2222222222', 1)).toBe('YE-22222-22222-01');
    expect(packageLabel('2222222222', 100)).toBe('YE-22222-22222-100');
  });

  it('detecta cualquier carácter cambiado', () => {
    const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    for (let i = 0; i < 50; i++) {
      const code = codes();
      for (let at = 0; at < code.length; at++) {
        for (const c of alphabet) {
          if (c === code[at]) continue;
          expect(parseShipmentCode(code.slice(0, at) + c + code.slice(at + 1))).toBeNull();
        }
      }
    }
    // Y dos vecinos intercambiados (salvo el par 2–Z, límite conocido de Luhn mod 32).
    for (let i = 0; i < 200; i++) {
      const code = codes();
      for (let at = 0; at < code.length - 1; at++) {
        const pair = code.slice(at, at + 2);
        if (pair[0] === pair[1] || pair === '2Z' || pair === 'Z2') continue;
        expect(parseShipmentCode(`${code.slice(0, at)}${pair[1]}${pair[0]}${code.slice(at + 2)}`)).toBeNull();
      }
    }
    for (const bad of ['', 'YE', '222222222', '22222222222', '222222222O', "2222222222'"]) {
      expect(parseShipmentCode(bad)).toBeNull();
    }
  });
});

describe('Fase 9.2 · partes y petición', () => {
  it('normaliza documento y teléfono; el RUC va sin apellidos y lo demás con ellos', () => {
    expect(ShipmentPartyInputSchema.parse(party())).toEqual({
      docType: 'DNI',
      docNumber: '45678912',
      givenNames: 'Rosa María',
      lastNames: 'Pinedo',
      phone: '+51987654321',
    });
    const ruc = party({
      docType: 'RUC',
      docNumber: '20100070970',
      givenNames: 'Comercial SAC',
      lastNames: null,
    });
    expect(ShipmentPartyInputSchema.safeParse(ruc).success).toBe(true);
    const bad = [
      { ...ruc, lastNames: 'Pinedo' },
      { ...ruc, docNumber: '20100070971' },
      party({ lastNames: null }),
      party({ docNumber: '123' }),
      party({ phone: '12' }),
      party({ docType: 'BIRTH_CERT', docNumber: 'ABCD1234' }),
      party({ extra: 1 }),
    ];
    for (const p of bad) expect(ShipmentPartyInputSchema.safeParse(p).success).toBe(false);
  });

  it('PIN: texto de exactamente 4 dígitos, con ceros iniciales; nunca un número', () => {
    for (const ok of ['0042', '0000', '9999']) expect(DeliveryPinSchema.parse(ok)).toBe(ok);
    for (const bad of ['42', '00421', '12a4', ' 123', '1234\n', '١٢٣٤', 42, 1234, '']) {
      expect(DeliveryPinSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('petición: pago en origen con pagos y en destino sin ellos; textos vacíos pasan a null', () => {
    const parsed = CreateShipmentRequestSchema.parse(request());
    expect([parsed.observations, parsed.packages[0]?.description, parsed.expectedTotal]).toEqual([
      null,
      null,
      '12.50',
    ]);
    expect(
      CreateShipmentRequestSchema.safeParse(request({ paymentMode: 'DESTINATION', payments: [] })).success,
    ).toBe(true);
    const bad = [
      request({ payments: [] }),
      request({ paymentMode: 'DESTINATION' }),
      request({ packages: [] }),
      request({ packages: Array.from({ length: 101 }, () => request().packages[0]) }),
      request({ pin: 1234 }),
      request({ pin: undefined }),
      request({ description: 'x' }),
      request({ declaredValue: '0' }),
      request({ total: '1' }),
    ];
    for (const r of bad) expect(CreateShipmentRequestSchema.safeParse(r).success).toBe(false);
  });

  it('ajustes y búsqueda', () => {
    const s = { requireDeliveryPin: true, deliveryPinMaxAttempts: 3, allowPayAtDestination: false };
    expect(ShipmentSettingsSchema.safeParse(s).success).toBe(true);
    for (const n of [2, 11, 3.5]) {
      expect(ShipmentSettingsSchema.safeParse({ ...s, deliveryPinMaxAttempts: n }).success).toBe(false);
    }
    for (const ok of [{}, { code: 'YE-1' }, { docType: 'DNI', docNumber: '1' }]) {
      expect(ShipmentsQuerySchema.safeParse(ok).success).toBe(true);
    }
    for (const bad of [
      { docType: 'DNI' },
      { docNumber: '1' },
      { code: 'x', docType: 'DNI', docNumber: '1' },
      { q: 'x' },
    ]) {
      expect(ShipmentsQuerySchema.safeParse(bad).success).toBe(false);
    }
  });
});
