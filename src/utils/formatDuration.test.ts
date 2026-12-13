import { describe, expect, it } from 'vitest';
import { formatDuration } from './formatDuration';

describe('formatDuration', () => {
  it('rounds seconds by 5, minutes up, then adds hours', () => {
    expect(formatDuration(41_000, 'en')).toBe('40 sec');
    expect(formatDuration(1_000, 'en')).toBe('5 sec');
    expect(formatDuration(61_000, 'en')).toBe('2 min');
    expect(formatDuration(180_000, 'en')).toBe('3 min');
    expect(formatDuration(80 * 60_000, 'en')).toBe('1 hr 20 min');
    expect(formatDuration(120 * 60_000, 'en')).toBe('2 hr');
  });

  it('uses the language units', () => {
    // Intl separates the number and the unit with a no-break space in French
    const plain = (text: string) => text.replace(/\s/g, ' ');
    expect(plain(formatDuration(180_000, 'fr'))).toBe('3 min');
    expect(plain(formatDuration(40_000, 'fr'))).toBe('40 s');
  });
});
