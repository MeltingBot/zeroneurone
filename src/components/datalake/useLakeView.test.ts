import { describe, it, expect } from 'vitest';
import { readLakeView } from './useLakeView';

describe('readLakeView', () => {
  it('is the table unless the map was chosen', () => {
    expect(readLakeView(null)).toBe('table');
    expect(readLakeView({ getItem: () => null })).toBe('table');
    expect(readLakeView({ getItem: () => 'other' })).toBe('table');
    expect(readLakeView({ getItem: () => 'map' })).toBe('map');
  });
  it('falls back to the table when the storage refuses', () => {
    expect(readLakeView({ getItem: () => { throw new Error('denied'); } })).toBe('table');
  });
});
