import { describe, it, expect, beforeEach } from 'vitest';
import { registerImageDecoder, imageDecoderFor, decodeImage, clearImageDecoders } from './imageDecoders';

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
});
