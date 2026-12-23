/**
 * Decoders plugins lend for images the browser cannot draw (HEIC…): ZN's
 * file preview shows the decoded image instead of the stored thumbnail.
 * The stored file stays as it is; the decoded copy lives only on screen.
 */
import { isDrawableImage } from '../utils/attachmentTypes';

export interface ImageDecoder {
  /** Whether this decoder reads the file (mime type and name as stored) */
  accepts: (file: { mimeType: string; filename: string }) => boolean;
  /** An image the browser draws (JPEG, PNG, WebP…) from the file's bytes */
  decode: (file: Blob) => Promise<Blob>;
}

const decoders = new Set<ImageDecoder>();
const addedListeners = new Set<() => void>();

/** Called each time a decoder is added; the function returned stops it. */
export function onImageDecoderAdded(listener: () => void): () => void {
  addedListeners.add(listener);
  return () => { addedListeners.delete(listener); };
}

/** Adds a decoder; the function returned removes it. */
export function registerImageDecoder(decoder: ImageDecoder): () => void {
  if (!decoder || typeof decoder.accepts !== 'function' || typeof decoder.decode !== 'function') {
    throw new TypeError('registerImageDecoder: { accepts, decode } functions are expected');
  }
  decoders.add(decoder);
  for (const listener of addedListeners) {
    try { listener(); } catch { /* a faulty listener is skipped */ }
  }
  return () => { decoders.delete(decoder); };
}

/** The first decoder that reads this file, for an image not drawable as it is. */
export function imageDecoderFor(mimeType: string, filename: string): ImageDecoder | null {
  if (isDrawableImage(mimeType, filename)) return null;
  for (const d of decoders) {
    try {
      if (d.accepts({ mimeType, filename })) return d;
    } catch { /* a faulty decoder is skipped */ }
  }
  return null;
}

/** The decoded image; rejects what the browser would not draw. */
export async function decodeImage(decoder: ImageDecoder, file: Blob): Promise<Blob> {
  const out = await decoder.decode(file);
  if (!(out instanceof Blob) || !isDrawableImage(out.type)) {
    throw new TypeError('Image decoder: a drawable image Blob is expected');
  }
  return out;
}

/**
 * The decoded image of a file ZN cannot draw, through a lent decoder; null
 * when no decoder reads it or the decoding fails. Lets ZN make the thumbnail
 * itself (a HEIC imported from a dossier archive, an undone removal…).
 */
export async function decodedForThumbnail(file: File): Promise<Blob | null> {
  const decoder = imageDecoderFor(file.type, file.name);
  if (!decoder) return null;
  try {
    return await decodeImage(decoder, file);
  } catch (error) {
    console.warn('Image decoder failed for the thumbnail:', error);
    return null;
  }
}

/** Test hook. */
export function clearImageDecoders(): void { decoders.clear(); }
