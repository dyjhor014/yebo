import {
  cargoLabel,
  shipmentCheckChar,
  type PublicCargoTracking,
  type PublicTracking,
} from '@yebo/contracts';
import { trackingView, unitsText, whereToLook } from './public-tracking';

const body = 'H4T9KX2MP';
const code = `${body}${shipmentCheckChar(body)}`;
const at = (day: number) => `2026-12-${day}T15:40:00.000Z`;
const cargo = (
  status: PublicCargoTracking['status'],
  events: [PublicCargoTracking['status'], string, number][],
) =>
  trackingView({
    kind: 'cargo',
    t: {
      label: cargoLabel(code),
      companyName: 'Cargas',
      status,
      originCity: 'Pucallpa',
      destinationCity: 'Iquitos',
      units: [
        { kind: 'TRUCK', quantity: 1 },
        { kind: 'HEAVY_MACHINERY', quantity: 1 },
      ],
      pickup: null,
      events: events.map(([s, city, day]) => ({ status: s, city, at: at(day) })),
    },
  });
const parcel = (over: Partial<PublicTracking>) =>
  trackingView({
    kind: 'parcel',
    t: {
      label: 'YE-AAAAA-AAAAA',
      companyName: 'E',
      status: 'RECEIVED',
      originCity: 'Pucallpa',
      destinationCity: 'Iquitos',
      requiresPin: false,
      pickup: null,
      events: [{ status: 'RECEIVED', city: 'Pucallpa', at: at(16) }],
      ...over,
    },
  });
const states = (v: ReturnType<typeof trackingView>) => v.stages.map((s) => s.state).join(' ');

describe('seguimiento público (10.5d)', () => {
  it('busca donde dice el código; sin sus letras, en los dos', () => {
    expect(whereToLook(`yc ${code}`)).toEqual(['cargo']);
    expect(whereToLook(`YE-${code}`)).toEqual(['parcel']);
    expect(whereToLook(code)).toEqual(['parcel', 'cargo']);
    expect([whereToLook('YC-123'), whereToLook('hola')]).toEqual([[], []]);
  });

  it('carga en viaje: lo hecho con su fecha, y lo que falta sin ella', () => {
    const v = cargo('IN_TRANSIT', [
      ['REGISTERED', 'Pucallpa', 15],
      ['CONTRACTED', 'Pucallpa', 16],
      ['SCHEDULED', 'Pucallpa', 16],
      ['LOADED', 'Pucallpa', 17],
      ['IN_TRANSIT', 'Pucallpa', 18],
    ]);
    expect([v.title, v.leg]).toEqual(['En viaje a Iquitos', 'Pucallpa → Iquitos']);
    expect(states(v)).toBe('done done now next next');
    expect(v.stages[2]).toMatchObject({
      place: 'Salió de Pucallpa',
      when: expect.stringMatching(/^18 dic.*10:40$/),
      moving: true,
    });
    expect(v.stages[3]).toMatchObject({ place: null, when: null, moving: false });
    expect(v.units).toEqual(['1 camión', '1 unidad de maquinaria pesada']);
  });

  it('si perdió su viaje, vuelve a «Contratada» aunque ya lo tuvo', () => {
    const v = cargo('CONTRACTED', [
      ['CONTRACTED', 'Pucallpa', 14],
      ['SCHEDULED', 'Pucallpa', 15],
      ['CONTRACTED', 'Pucallpa', 16],
    ]);
    expect(states(v)).toBe('now next next next next');
    expect(v.stages[0]?.when).toMatch(/^16 dic/);
    expect(v.stages[1]?.when).toBeNull();
  });

  it('anulada: sin etapas ni cómo recogerla; entregada: con su fecha', () => {
    const gone = cargo('CANCELLED', [['CANCELLED', 'Pucallpa', 16]]);
    expect([gone.stages, gone.units, gone.toCollect]).toEqual([[], [], null]);
    expect(gone.text).toMatch(/se anuló el 16 dic.* 2026\. Comunícate/);
    const done = cargo('DELIVERED', [['DELIVERED', 'Iquitos', 20]]);
    expect(done.text).toMatch(/^Se entregó en Iquitos el 20 dic.* 2026, a las 10:40\.$/);
    expect([states(done), done.toCollect]).toEqual(['done done done done now', null]);
    expect(states(cargo('REGISTERED', []))).toBe('next next next next next');
  });

  it('encomiendas: un almacén de paso no la devuelve al inicio, y el historial lo cuenta', () => {
    expect(states(parcel({}))).toBe('now next next next');
    const v = parcel({
      status: 'IN_WAREHOUSE',
      requiresPin: true,
      events: [
        { status: 'RECEIVED', city: 'Pucallpa', at: at(14) },
        { status: 'IN_TRANSIT', city: 'Pucallpa', at: at(15) },
        { status: 'IN_WAREHOUSE', city: 'Contamana', at: at(16) },
      ],
    });
    expect([v.title, states(v)]).toEqual(['En almacén', 'done now next next']);
    expect(v.history.map((h) => h.label)).toEqual(['En almacén', 'En camino', 'Recibida']);
    expect(v.toCollect).toContain('Lleva clave de entrega');
    expect(parcel({ status: 'IN_REVIEW' }).stages).toEqual([]);
  });

  it('junta las unidades del mismo tipo', () => {
    expect(
      unitsText([
        { kind: 'TRUCK', quantity: 1 },
        { kind: 'TRUCK', quantity: 1 },
        { kind: 'GENERAL', quantity: 1200 },
      ]),
    ).toEqual(['2 camiones', '1 200 unidades de carga general']);
  });
});
