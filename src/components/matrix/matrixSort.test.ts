import { describe, it, expect } from 'vitest';
import { compareSortValues, propertiesSortValue } from './matrixSort';
import type { Property } from '../../types';

const p = (value: Property['value'], type: Property['type'] = 'text'): Property => ({ key: 'k', value, type });

describe('propertiesSortValue', () => {
  it('sorts a cell of several values on the smallest ascending, the largest descending', () => {
    const props = [p('Martin'), p('Alpha'), p('Zola')];
    expect(propertiesSortValue(props, 'asc')).toBe('alpha');
    expect(propertiesSortValue(props, 'desc')).toBe('zola');
    expect(propertiesSortValue([p(30, 'number'), p(4, 'number')], 'asc')).toBe(4);
    expect(propertiesSortValue([p(new Date('2020-01-02')), p(new Date('2019-05-06'))], 'desc'))
      .toBe(new Date('2020-01-02').getTime());
  });

  it('ignores empty values and gives an empty key to an empty cell', () => {
    expect(propertiesSortValue([p(null), p('b')], 'asc')).toBe('b');
    expect(propertiesSortValue([], 'asc')).toBe('');
  });

  it('compares numbers by value, anything else as text', () => {
    expect(compareSortValues(4, 30)).toBeLessThan(0);
    expect(compareSortValues('4', '30')).toBeGreaterThan(0);
  });
});
