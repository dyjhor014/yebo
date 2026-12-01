import sharp from 'sharp';
import { AppError } from '../errors/app-error';

const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
/** Lado mayor de una foto guardada, píxeles máximos de entrada y peso. */
const MAX_SIDE = 2000;
const MAX_PIXELS = 50_000_000;
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

/** El cuerpo trae una foto que no pasa de 5 MB (sin procesarla todavía). */
export function checkPhotoBody(body: unknown): asserts body is Buffer {
  if (!Buffer.isBuffer(body) || body.length === 0) {
    throw invalid('Envía la foto como JPEG, PNG o WebP en el cuerpo');
  }
  if (body.length > PHOTO_MAX_BYTES) {
    throw new AppError('PAYLOAD_TOO_LARGE', 'La foto pesa más de 5 MB', 413);
  }
}

/** El cuerpo de una petición, como foto recodificada: JPEG de hasta 2000 px, sin metadatos (ni ubicación). */
export async function jpegPhoto(body: unknown): Promise<{ data: Buffer; width: number; height: number }> {
  checkPhotoBody(body);
  const bad = () => invalid('La foto debe ser un JPEG, PNG o WebP válido');
  const meta = await sharp(body, { failOn: 'error', limitInputPixels: false })
    .metadata()
    .catch(() => {
      throw bad();
    });
  if (!['jpeg', 'png', 'webp'].includes(meta.format ?? '') || !meta.width || !meta.height) throw bad();
  if (meta.width * meta.height > MAX_PIXELS) {
    throw invalid('La foto tiene demasiados píxeles (máximo 50 millones)');
  }
  const { data, info } = await sharp(body, { failOn: 'error', limitInputPixels: MAX_PIXELS })
    .rotate()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer({ resolveWithObject: true })
    .catch(() => {
      throw invalid('La foto está dañada o no se puede leer');
    });
  return { data, width: info.width, height: info.height };
}
