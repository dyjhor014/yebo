import encodeQR from 'qr';

/** Margen en blanco alrededor del QR, en módulos (ISO/IEC 18004). */
const QUIET = 4;

/**
 * El QR como un solo trazo SVG (un rectángulo por tira de módulos), con corrección media (15 %): la carga firmada ocupa
 * 77 módulos de lado. `size` incluye el margen en blanco.
 */
export function qrPath(text: string): { size: number; path: string } {
  const rows = encodeQR(text, 'raw', { ecc: 'medium', border: QUIET });
  let path = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      if (!row[x]) continue;
      const start = x;
      while (row[x + 1]) x += 1;
      path += `M${start} ${y}h${x + 1 - start}v1H${start}z`;
    }
  });
  return { size: rows.length, path };
}
