import { describe, it, expect, beforeEach } from 'vitest';
import { registerImageDecoder, imageDecoderFor, decodeImage, clearImageDecoders, decodedForThumbnail } from './imageDecoders';

const heic = {
  accepts: (f: { mimeType: string; filename: string }) => /\.hei[cf]$/i.test(f.filename),
  decode: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
};

describe('image decoders lent by plugins', () => {
  beforeEach(() => clearImageDecoders());

  it('finds a decoder for an image the browser cannot draw, none for a drawable one', () => {
    const off = registerImageDecoder(heic);
    expect(imageDecoderFor('image/heic', 'IMG_0001.HEIC')).toBe(heic);
    expect(imageDecoderFor('image/jpeg', 'IMG_0002.JPG')).toBeNull();
    off();
    expect(imageDecoderFor('image/heic', 'IMG_0001.HEIC')).toBeNull();
  });

  it('skips a decoder whose test throws', () => {
    registerImageDecoder({ accepts: () => { throw new Error('boom'); }, decode: heic.decode });
    registerImageDecoder(heic);
    expect(imageDecoderFor('image/heic', 'IMG_0001.HEIC')).toBe(heic);
  });

  it('accepts only a drawable image as decoded output', async () => {
    await expect(decodeImage(heic, new Blob(['x']))).resolves.toBeInstanceOf(Blob);
    const bad = { ...heic, decode: async () => new Blob(['x'], { type: 'image/heic' }) };
    await expect(decodeImage(bad, new Blob(['x']))).rejects.toThrow(TypeError);
  });

  it('refuses a decoder without its functions', () => {
    expect(() => registerImageDecoder({} as never)).toThrow(TypeError);
  });

  it('decodes a file for its thumbnail, null without a decoder or when it fails', async () => {
    const file = new File(['heic'], 'IMG_0001.HEIC', { type: 'image/heic' });
    expect(await decodedForThumbnail(file)).toBeNull();
    registerImageDecoder(heic);
    expect((await decodedForThumbnail(file))?.type).toBe('image/jpeg');
    expect(await decodedForThumbnail(new File(['x'], 'IMG_0002.JPG', { type: 'image/jpeg' }))).toBeNull();
    clearImageDecoders();
    registerImageDecoder({ ...heic, decode: async () => { throw new Error('boom'); } });
    expect(await decodedForThumbnail(file)).toBeNull();
  });
});
