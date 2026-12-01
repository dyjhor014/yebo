import {
  CreateWarehouseRequestSchema,
  ReceivePackageRequestSchema,
  TransferRequestSchema,
  packageLabel,
  parsePackageLabel,
  shipmentCode,
  transferLabel,
} from './index';

const U = (n: number) => `0195a000-0000-7000-8000-00000000000${n}`;

describe('Fase 9.3 · etiquetas', () => {
  it('lee la etiqueta de un bulto o el código del envío, como se dicte', () => {
    for (let n = 0; n < 32; n++) {
      const code = shipmentCode([n, 1, 2, 3, 4, 5, 6, 7, 31 - n]);
      expect(parsePackageLabel(code)).toEqual({ code, seq: null });
      for (const seq of [1, 9, 42, 100]) {
        const label = packageLabel(code, seq);
        for (const raw of [label, label.toLowerCase(), label.replace(/-/g, ' '), ` ${label} `]) {
          expect(parsePackageLabel(raw)).toEqual({ code, seq });
        }
      }
      for (const bad of [`${packageLabel(code, 1)}1x`, `${code}-00`, `${code}-101`, `${code}-1`, '', '01']) {
        expect(parsePackageLabel(bad)).toBeNull();
      }
    }
    expect(transferLabel('ABCDEFGH')).toBe('TR-ABCD-EFGH');
  });
});

describe('Fase 9.3 · peticiones', () => {
  const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
    schema.safeParse(v).success;

  it('almacén: en una sucursal o en una ubicación, y nunca con el prefijo de los de sucursal', () => {
    const w = { code: 'dep-1', name: 'Depósito', kind: 'DEPOT', branchId: null, locationId: U(1) };
    expect(CreateWarehouseRequestSchema.parse(w).code).toBe('DEP-1');
    for (const bad of [
      { branchId: U(2) },
      { locationId: null },
      { code: 'ALM-1' },
      { kind: 'AGENCY' },
      { name: 'x' },
    ]) {
      expect(ok(CreateWarehouseRequestSchema, { ...w, ...bad })).toBe(false);
    }
  });

  it('traslado: en un viaje o con su descripción, y entre almacenes distintos', () => {
    const trip = { tripId: U(3), fromSeq: 0, toSeq: 2, zoneCode: 'BODEGA' };
    const t = {
      originWarehouseId: U(1),
      destinationWarehouseId: U(2),
      trip: null,
      carrier: 'Camión',
      observations: '',
    };
    expect(ok(TransferRequestSchema, t)).toBe(true);
    expect(ok(TransferRequestSchema, { ...t, trip, carrier: ' ' })).toBe(true);
    for (const bad of [
      { carrier: null },
      { trip },
      { destinationWarehouseId: U(1) },
      { carrier: null, trip: { ...trip, toSeq: 0 } },
      { carrier: null, trip: { ...trip, fromSeq: 2 } },
    ]) {
      expect(ok(TransferRequestSchema, { ...t, ...bad })).toBe(false);
    }
  });

  it('recibir: un daño se describe', () => {
    const r = { code: 'x', condition: 'OK', notes: '' };
    expect(ok(ReceivePackageRequestSchema, r)).toBe(true);
    expect(ok(ReceivePackageRequestSchema, { ...r, condition: 'DAMAGED' })).toBe(false);
    expect(ok(ReceivePackageRequestSchema, { ...r, condition: 'DAMAGED', notes: 'Caja abierta' })).toBe(true);
  });
});
