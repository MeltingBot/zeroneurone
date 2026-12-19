import { describe, it, expect } from 'vitest';
import { isAllowedAttachment, isDrawableImage } from './attachmentTypes';

describe('isDrawableImage', () => {
  it('is true for images every browser draws', () => {
    expect(isDrawableImage('image/jpeg', 'a.jpg')).toBe(true);
    expect(isDrawableImage('image/png')).toBe(true);
  });

  it('is false for HEIC/HEIF, by type or by name', () => {
    expect(isDrawableImage('image/heic', 'IMG_0001.HEIC')).toBe(false);
    expect(isDrawableImage('image/heif')).toBe(false);
    expect(isDrawableImage('image/jpeg', 'IMG_0001.heic')).toBe(false);
  });

  it('is false for what is not an image', () => {
    expect(isDrawableImage('application/pdf', 'a.pdf')).toBe(false);
  });
});

describe('isAllowedAttachment', () => {
  it('accepts HEIC/HEIF', () => {
    expect(isAllowedAttachment('IMG_0001.HEIC', 'image/heic')).toBe(true);
    expect(isAllowedAttachment('IMG_0001.heif', 'image/heif')).toBe(true);
  });
});
