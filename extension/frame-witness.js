import { CoordinationError } from './errors.js';

const width = 1100;
const height = 760;
const size = 64;

export async function frameWitness(data, { x, y }) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= width || y < 0 || y >= height)
    throw new CoordinationError(
      'INVALID_REQUEST',
      'Choose an integer guard point in the viewport.',
    );
  let bitmap;
  try {
    if (typeof data !== 'string' || data.length > 6 * 1024 * 1024) throw Error();
    const decoded = atob(data);
    const bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < bytes.length; index++) bytes[index] = decoded.charCodeAt(index);
    bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    if (bitmap.width !== width || bitmap.height !== height) throw Error();
    const left = Math.max(0, Math.min(x - size / 2, width - size));
    const top = Math.max(0, Math.min(y - size / 2, height - size));
    const canvas = new OffscreenCanvas(size, size);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, left, top, size, size, 0, 0, size, size);
    const pixels = context.getImageData(0, 0, size, size).data;
    const digest = await crypto.subtle.digest('SHA-256', pixels);
    return btoa(String.fromCharCode(...new Uint8Array(digest)));
  } catch {
    throw new CoordinationError(
      'OBSERVATION_REQUIRED',
      'Chrome did not return a comparable target image. Take a fresh guarded screenshot.',
    );
  } finally {
    bitmap?.close();
  }
}
