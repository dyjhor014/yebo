import { packageLabel, shipmentCode, type Shipment } from '@yebo/contracts';
import { closing, paysText, printHref, searchCode, sheets } from './shipment-format';

const s = (status: string, packages: [string, string | null][]) =>
  ({
    status,
    packages: packages.map(([st, w]) => ({ status: st, warehouse: w ? { id: w } : null })),
  }) as unknown as Shipment;

describe('qué se puede hacer con la encomienda', () => {
  it('recibida y junta: se devuelve o se anula', () => {
    expect(closing(s('RECEIVED', [['STORED', 'a']]))).toEqual({
      canReturn: true,
      canCancel: true,
      why: null,
    });
  });
  it('ya movida: se devuelve, no se anula', () => {
    expect(
      closing(
        s('READY_FOR_PICKUP', [
          ['STORED', 'a'],
          ['STORED', 'a'],
        ]),
      ),
    ).toMatchObject({
      canReturn: true,
      canCancel: false,
    });
  });
  it('en camino, con un faltante o separada: se explica', () => {
    expect(closing(s('IN_TRANSIT', [['IN_TRANSIT', null]])).why).toBe('va en camino');
    expect(
      closing(
        s('INCIDENT', [
          ['MISSING', null],
          ['STORED', 'a'],
        ]),
      ).why,
    ).toBe('falta un bulto');
    expect(
      closing(
        s('INCIDENT', [
          ['STORED', 'a'],
          ['STORED', 'b'],
        ]),
      ).why,
    ).toBe('sus bultos no están juntos');
  });
  it('un perdido no impide devolver el resto; cerrada, nada', () => {
    expect(
      closing(
        s('INCIDENT', [
          ['LOST', null],
          ['STORED', 'a'],
        ]),
      ).canReturn,
    ).toBe(true);
    expect(closing(s('DELIVERED', [['DELIVERED', null]]))).toEqual({
      canReturn: false,
      canCancel: false,
      why: null,
    });
  });
});

describe('buscar e imprimir', () => {
  it('acepta la etiqueta de un bulto o el código del envío y rechaza lo demás', () => {
    const code = shipmentCode([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const label = packageLabel(code, 2);
    expect(searchCode(`  ${label.toLowerCase()} `)).toBe(code);
    expect(searchCode('hola')).toBeNull();
  });
  it('seis etiquetas por hoja', () => {
    expect(sheets([1, 2, 3, 4, 5, 6, 7]).map((x) => x.length)).toEqual([6, 1]);
    expect(sheets([])).toEqual([]);
  });
  it('el enlace no lleva más que el identificador', () => {
    expect(printHref('x', 'constancia')).toBe('/panel/encomiendas/imprimir?encomienda=x&que=constancia');
  });
  it('los medios de pago', () => {
    expect(
      paysText([
        { method: 'CASH', walletBrand: null, amount: '50.00' },
        { method: 'WALLET', walletBrand: 'YAPE', amount: '21.30' },
      ] as never),
    ).toBe('Efectivo S/ 50.00 y Yape S/ 21.30');
  });
});
