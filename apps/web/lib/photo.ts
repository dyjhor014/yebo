/**
 * Fase 9.6c · Una foto de evidencia lista para subir: a lo más 1600 px de lado y en JPEG. Al redibujarla en un lienzo
 * pierde sus metadatos (la ubicación, el equipo) antes de salir del celular; la API además los quita.
 */
export const PHOTO_MAX_SIDE = 1600;

/** El tamaño final, sin agrandar nunca. */
export function fitSide(
  width: number,
  height: number,
  max = PHOTO_MAX_SIDE,
): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function shrinkPhoto(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const size = fitSide(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo preparar la foto');
  ctx.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('No se pudo preparar la foto'))),
      'image/jpeg',
      0.85,
    ),
  );
}
