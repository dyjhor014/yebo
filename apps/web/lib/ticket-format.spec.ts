import { parseSaleCode, ticketLabel, type TicketFace } from '@yebo/contracts';
import decodeQR from 'qr/decode.js';
import { qrPath } from './qr';
import {
  ticketDay,
  ticketDocument,
  ticketDuration,
  ticketInfant,
  ticketStatus,
  ticketStops,
  ticketTime,
} from './ticket-format';

const face: TicketFace = {
  code: 'H4T9KX2MPA',
  status: 'ISSUED',
  qr: 'YB1.x.y',
  company: { tradeName: 'Naviera Ucayali', legalName: 'Naviera Ucayali SAC', taxId: '20512345678' },
  modality: 'RIVER',
  vehicle: { name: 'Lancha Ucayali', registration: 'PA-12345-MF' },
  bookingCode: 'K7M2PQ9R',
  tripCode: 'PCL-IQT-261130-0700',
  tripCancelled: false,
  origin: 'Pucallpa',
  destination: 'Yurimaguas',
  departureLocal: '2026-11-30T07:00',
  arrivalLocal: '2026-12-01T19:00',
  durationMinutes: 2160,
  stops: [],
  passenger: { givenNames: 'Rosa', lastNames: 'Pérez', docType: 'DNI', docNumberMasked: '••••8912' },
  infant: null,
  place: 'Asiento 2C',
  currency: 'PEN',
  amount: '80.00',
  channelName: 'Agencia Malecón',
  issuedLocal: '2026-11-29T10:18',
};

/** Pinta el trazo en una imagen RGBA de `scale` píxeles por módulo, como la vería una cámara. */
function paint({ size, path }: { size: number; path: string }, scale = 4) {
  const width = size * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y, w] of path.matchAll(/M(\d+) (\d+)h(\d+)v1H\d+z/g)) {
    for (let py = Number(y) * scale; py < (Number(y) + 1) * scale; py += 1) {
      for (let px = Number(x) * scale; px < (Number(x) + Number(w)) * scale; px += 1) {
        data.fill(0, (py * width + px) * 4, (py * width + px) * 4 + 3);
      }
    }
  }
  return { width, height: width, data };
}

describe('QR del boleto', () => {
  it('el trazo se lee y devuelve exactamente la carga firmada, con su margen en blanco', () => {
    const payload = `YB1.${'eyJ2IjoxLCJ0IjoiMDE5'.repeat(14)}.${'a-B_c9'.repeat(14)}xy`;
    const qr = qrPath(payload);
    expect(decodeQR(paint(qr))).toBe(payload);
    const xs = [...qr.path.matchAll(/M(\d+) (\d+)h(\d+)/g)];
    expect(Math.min(...xs.map((m) => Number(m[1])))).toBe(4);
    expect(Math.min(...xs.map((m) => Number(m[2])))).toBe(4);
    expect(Math.max(...xs.map((m) => Number(m[1]) + Number(m[3])))).toBe(qr.size - 4);
  });

  it('una carga del tamaño real ocupa 77 módulos: cabe en la térmica de 58 mm a 4 puntos por módulo', () => {
    expect(qrPath('a'.repeat(369)).size).toBe(77 + 8);
    expect((85 * 4 * 25.4) / 203).toBeLessThan(48);
  });
});

describe('textos del boleto', () => {
  it('fechas, horas y duración', () => {
    expect(ticketDay('2026-11-30T07:00', { upper: true })).toBe('Lun 30 nov 2026');
    expect(ticketDay('2026-12-01T19:00', { year: false })).toBe('mar 1 dic');
    expect(ticketDay('2026-11-29T10:18', { weekday: false })).toBe('29 nov 2026');
    expect(ticketTime('2026-11-30T07:00')).toBe('07:00');
    expect([2160, 90, 45, 0].map(ticketDuration)).toEqual(['≈ 36 h', '≈ 1 h 30 min', '≈ 45 min', '≈ 0 min']);
  });

  it('documento, infante y estado', () => {
    expect(ticketDocument(face)).toBe('DNI ••••8912');
    expect(ticketDocument({ ...face, passenger: { ...face.passenger, docType: 'BIRTH_CERT' } })).toBe(
      'Partida ••••8912',
    );
    expect(ticketInfant(face)).toBeNull();
    expect([0, 1, 2].map((age) => ticketInfant({ ...face, infant: { givenNames: 'Mateo', age } }))).toEqual([
      'Mateo, menos de 1 año',
      'Mateo, 1 año',
      'Mateo, 2 años',
    ]);
    expect(ticketStatus(face)).toBe('Confirmado');
    expect(ticketStatus({ ...face, tripCancelled: true })).toBe('Viaje cancelado');
  });

  it('con muchas paradas, el PDF muestra las primeras, la de bajada y cuántas faltan', () => {
    const stops = Array.from({ length: 14 }, (_, seq) => ({
      seq,
      name: `P${seq}`,
      arrivalLocal: null,
      departureLocal: null,
    }));
    const short = ticketStops({ ...face, stops });
    expect([short.stops.length, short.hidden, short.stops.at(-1)?.name]).toEqual([6, 8, 'P13']);
    expect(ticketStops({ ...face, stops: stops.slice(0, 6) }).hidden).toBe(0);
  });

  it('código visible y búsqueda: el del boleto con o sin YB, el de la reserva, y lo demás no', () => {
    expect(ticketLabel('H4T9KX2MPA')).toBe('YB-H4T9K-X2MPA');
    for (const text of ['H4T9KX2MPA', 'yb-h4t9k-x2mpa', ' YB H4T9K X2MPA']) {
      expect(parseSaleCode(text)).toEqual({ kind: 'TICKET', code: 'H4T9KX2MPA' });
    }
    // Un código que empieza por YB no pierde esas letras.
    expect(parseSaleCode('YB23456789')).toEqual({ kind: 'TICKET', code: 'YB23456789' });
    expect(parseSaleCode('ybk7m2pq')).toEqual({ kind: 'BOOKING', code: 'YBK7M2PQ' });
    for (const bad of ['', '123', 'K7M2PQ9O', 'K7M2PQ9RX', 'YB-H4T9K-X2MPA-1']) {
      expect(parseSaleCode(bad)).toBeNull();
    }
  });
});
