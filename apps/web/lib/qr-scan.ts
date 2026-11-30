import decodeQR from 'qr/decode.js';

/** Lado (px) de la imagen que se analiza: el QR del boleto tiene 77 módulos y así quedan varios píxeles por módulo. */
export const SCAN_SIDE = 720;
/** Pausa entre lecturas: unas 8 por segundo, sin calentar el celular. */
export const SCAN_EVERY_MS = 120;
/** El mismo QR sigue delante de la cámara al volver a escanear: no se lee otra vez enseguida. */
export const SAME_QR_MS = 4000;

/** El texto del QR de la imagen, o null si no hay ninguno legible. La imagen no sale del equipo. */
export function readQr(image: { width: number; height: number; data: Uint8ClampedArray }): string | null {
  try {
    return decodeQR(image, { timeLimit: 60 });
  } catch {
    return null;
  }
}

/** Parece el QR de un boleto YEBO (la API comprueba la firma). */
export const isTicketQr = (text: string): boolean => /^YB1\.[\w-]+\.[\w-]+$/.test(text);

/** Evita releer el mismo QR mientras sigue delante de la cámara. */
export function repeatFilter(now: () => number = Date.now) {
  let last: { text: string; at: number } | null = null;
  return (text: string): boolean => {
    const at = now();
    const repeated = last !== null && last.text === text && at - last.at < SAME_QR_MS;
    last = { text, at };
    return repeated;
  };
}
