import { describe, it, expect } from 'vitest';
import { temporalBadgeZ } from './temporalUtils';

describe('temporalBadgeZ', () => {
  it('draws a badge-carrying node above plain nodes', () => {
    expect(temporalBadgeZ(0)).toBeGreaterThan(0);
    expect(temporalBadgeZ(1e9)).toBe(1);
  });
  it('puts the higher node over the lower one', () => {
    expect(temporalBadgeZ(100)).toBeGreaterThan(temporalBadgeZ(200));
  });
  it('stays below the selected-node band', () => {
    expect(temporalBadgeZ(-1e9)).toBe(999);
  });
});
