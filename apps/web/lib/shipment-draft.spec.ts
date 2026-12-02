import { type RateQuote, type ShipmentDesk } from '@yebo/contracts';
import {
  buildQuote,
  buildShipment,
  countedKg,
  newDraft,
  newPackage,
  originsFor,
  packageNote,
  packagesText,
  partyProblem,
  payProblem,
  pinProblem,
  quoteRows,
  quoteText,
  repeatPackage,
  stepProblem,
  withChannel,
  type ShipmentDraft,
} from './shipment-draft';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const branch = (n: number, name: string) => ({ id: id(n), name, code: name.slice(0, 3), locationName: name });
const desk = {
  channels: [
    { id: id(90), name: 'Mostrador', branchId: id(1) },
    { id: id(91), name: 'Agencia', branchId: null },
  ],
  origins: [branch(1, 'Yurimaguas'), branch(2, 'Lagunas')],
  destinations: [branch(1, 'Yurimaguas'), branch(3, 'Iquitos')],
  categories: [{ id: id(70), name: 'Combustibles', accepted: false }],
  rateTables: [{ id: id(80), name: 'Fluvial', needsDimensions: true }],
  settings: { requireDeliveryPin: true, allowPayAtDestination: true },
  declaration: { version: 'v1', text: 'Declaro.' },
} as unknown as ShipmentDesk;

const quote = {
  rateTableId: id(80),
  version: 1,
  volumetricFactor: 6000,
  amountStep: '0.10',
  lines: [
    {
      goodsCategoryId: null,
      packages: 2,
      billedKg: '28.500',
      billedM3: null,
      amount: '71.25',
      minApplied: false,
      prices: { pricePerKg: '2.50', pricePerM3: null, pricePerPackage: null, fixedPrice: null },
    },
  ],
  subtotal: '71.25',
  minApplied: false,
  total: '71.30',
} as unknown as RateQuote;

const person = (docNumber: string) => ({
  docType: 'DNI' as const,
  docNumber,
  givenNames: 'Rosa',
  lastNames: 'Pinedo',
  phone: '987654321',
});
const filled = (): ShipmentDraft => ({
  ...newDraft(desk),
  packages: [{ ...newPackage(), weight: '12,5', length: '40', width: '30', height: '50' }],
  sender: person('12345678'),
  recipient: person('87654321'),
  description: 'Ropa',
  acceptedVersion: 'v1',
  payments: [{ option: 'CASH', amount: '71.30', reference: '' }],
  pin: '4821',
  pinAgain: '4821',
});

describe('el borrador', () => {
  it('el mostrador fija el origen; una agencia lo elige y lo único posible ya viene puesto', () => {
    const d = newDraft(desk);
    expect(d).toMatchObject({ originId: id(1), destinationId: id(3), rateTableId: id(80) });
    expect(originsFor(desk, id(90))).toHaveLength(1);
    const agency = withChannel(d, desk, id(91));
    expect(agency.originId).toBe('');
    expect(originsFor(desk, id(91))).toHaveLength(2);
    expect(newDraft(desk, id(91)).channelId).toBe(id(91));
    expect(newDraft(desk, id(99)).channelId).toBe(id(90));
  });

  it('repetir un bulto copia sus datos con otra llave', () => {
    const p = { ...newPackage(), weight: '4' };
    const copy = repeatPackage(p);
    expect(copy.weight).toBe('4');
    expect(copy.key).not.toBe(p.key);
  });
});

describe('cotizar', () => {
  it('acepta coma decimal y medidas vacías; dice en qué bulto está el problema', () => {
    const d = filled();
    const ok = buildQuote(d);
    expect(ok.ok && ok.data.packages[0]).toMatchObject({ weightKg: '12.500', dimensions: { lengthCm: 40 } });
    const free = buildQuote({ ...d, packages: [{ ...newPackage(), weight: '3' }] });
    expect(free.ok && free.data.packages[0]?.dimensions).toBeNull();
    const bad = buildQuote({
      ...d,
      packages: [...d.packages, { ...newPackage(), weight: '3', length: '4' }],
    });
    expect(bad).toEqual({ ok: false, message: 'Bulto 2: largo, ancho y alto en cm enteros, de 1 a 1000' });
    const weight = buildQuote({ ...d, packages: [{ ...newPackage(), weight: 'x' }] });
    expect(!weight.ok && weight.message).toMatch(/^Bulto 1: peso en kg/);
    expect(buildQuote({ ...d, destinationId: '' })).toEqual({ ok: false, message: 'Elige a dónde llega' });
  });

  it('explica el peso que cuenta y resume los bultos', () => {
    const p = { ...newPackage(), weight: '4', length: '40', width: '60', height: '40' };
    expect(packageNote(p, 6000)).toBe('Cuenta 16 kg por su volumen: pesa 4 kg');
    expect(packageNote({ ...p, weight: '20' }, 6000)).toBe(
      'Cuenta 20 kg: pesa lo mismo o más que su volumen (16 kg)',
    );
    expect(packageNote(p, null)).toBeNull();
    expect(packageNote({ ...p, height: '' }, 6000)).toBeNull();
    expect(countedKg('4.000', { lengthCm: 40, widthCm: 60, heightCm: 40 }, 6000)).toBe('16');
    // El volumen sube al gramo: 25³ / 6000 = 2.604 1… kg → 2.605 kg.
    expect(countedKg('1', { lengthCm: 25, widthCm: 25, heightCm: 25 }, 6000)).toBe('2.605');
    expect(packagesText([p, { ...p, weight: '12.5' }])).toBe('2 · 16.5 kg · 0.192 m³');
    expect(packagesText([p, { ...newPackage(), weight: '1' }])).toBe('2 · 5 kg');
    expect(packagesText([newPackage()])).toBe('1');
  });

  it('el resumen y la constancia cuentan el redondeo, el mínimo y lo recibido sin precios', () => {
    expect(quoteRows(quote, () => undefined)).toEqual([
      { label: 'Se cobran', value: '28.5 kg' },
      { label: 'Precio por kg', value: 'S/ 2.50' },
      { label: 'Subtotal', value: 'S/ 71.25' },
      { label: 'Redondeo a S/ 0.10', value: '+ S/ 0.05' },
    ]);
    expect(quoteText(quote)).toBe('28.5 kg × S/ 2.50, redondeado a S/ 0.10');
    const min = { ...quote, minApplied: true, total: '80.00' };
    expect(quoteText(min)).toBe('28.5 kg × S/ 2.50, mínimo por envío');
    // Con el mínimo, el total no es un redondeo del subtotal.
    const labels = quoteRows(min, () => undefined).map((r) => r.label);
    expect(labels).toContain('Mínimo por envío');
    expect(labels).not.toContain('Redondeo a S/ 0.10');
    const old = { ...quote, subtotal: '71.30', lines: [{ ...quote.lines[0]!, prices: undefined }] };
    expect(quoteText(old)).toBe('S/ 71.25');
  });

  it('con varias líneas, cada fila dice su categoría', () => {
    const two = { ...quote, lines: [quote.lines[0]!, { ...quote.lines[0]!, goodsCategoryId: id(70) }] };
    const labels = quoteRows(two, () => 'Frágil').map((r) => r.label);
    expect(labels[0]).toBe('Sin categoría: se cobran');
    expect(labels).toContain('Frágil: precio por kg');
  });
});

describe('cada paso', () => {
  it('personas: con RUC pide razón social; un documento mal escrito se explica', () => {
    const p = person('12345678');
    expect(partyProblem('Remitente', p)).toBeNull();
    expect(partyProblem('Remitente', { ...p, docNumber: '123' })).toMatch(/^Remitente: DNI/);
    expect(partyProblem('Remitente', { ...p, phone: '12' })).toMatch(/^Remitente: Teléfono no válido/);
    expect(partyProblem('Destinatario', { ...p, lastNames: ' ' })).toBe(
      'Destinatario: escribe los apellidos',
    );
    expect(
      partyProblem('Remitente', { ...p, docType: 'RUC', docNumber: '20100047218', givenNames: ' ' }),
    ).toBe('Remitente: escribe la razón social');
  });

  it('contenido: pide la declaración de la versión vigente', () => {
    const d = filled();
    expect(stepProblem(2, d, desk, quote)).toBeNull();
    expect(stepProblem(2, { ...d, acceptedVersion: 'v0' }, desk, quote)).toMatch(/aceptar la declaración/);
    expect(stepProblem(2, { ...d, declaredValue: '0' }, desk, quote)).toMatch(/mayor que 0/);
    expect(stepProblem(2, { ...d, description: ' a ' }, desk, quote)).toBe('Describe el contenido');
  });

  it('clave y cobro', () => {
    const d = filled();
    expect(stepProblem(3, d, desk, quote)).toBeNull();
    expect(pinProblem('482', '482')).toMatch(/4 dígitos/);
    expect(pinProblem('4821', '4822')).toMatch(/no son iguales/);
    expect(payProblem({ ...d, payments: [{ option: 'CASH', amount: '70', reference: '' }] }, 7130)).toMatch(
      /suman S\/ 70\.00/,
    );
    expect(
      payProblem({ ...d, payments: [{ option: 'YAPE', amount: '71.30', reference: ' ' }] }, 7130),
    ).toMatch(/número de operación/);
    expect(payProblem({ ...d, paymentMode: 'DESTINATION', payments: [] }, 7130)).toBeNull();
    expect(stepProblem(0, d, desk, null)).toBe('Espera el precio antes de seguir');
  });
});

describe('recibir', () => {
  it('arma la petición; al pagar en destino no lleva pagos y sin clave exigida no lleva clave', () => {
    const d = filled();
    const a = buildShipment(d, desk, quote);
    expect(a.ok && a.data).toMatchObject({ expectedTotal: '71.30', pin: '4821', declaredValue: null });
    const free = { ...desk, settings: { ...desk.settings, requireDeliveryPin: false } };
    const b = buildShipment({ ...d, paymentMode: 'DESTINATION', declaredValue: '650' }, free, quote);
    expect(b.ok && b.data).toMatchObject({ payments: [], pin: null, declaredValue: '650.00' });
  });

  it('con RUC, el nombre es la razón social y no hay apellidos', () => {
    const d = filled();
    const a = buildShipment(
      { ...d, sender: { ...d.sender, docType: 'RUC', docNumber: '20100047218', givenNames: 'Naviera SAC' } },
      desk,
      quote,
    );
    expect(a.ok && a.data.sender).toMatchObject({ givenNames: 'Naviera SAC', lastNames: null });
  });
});
