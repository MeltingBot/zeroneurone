import type { Property } from '../../types';
import { parsePropertyDate } from '../../utils/dates';

/** Sort key of a cell: a number when it has one (number, date), else lowercase text */
export type SortValue = string | number;

export type SortDirection = 'asc' | 'desc';

/** Numbers by value, anything else as text */
export function compareSortValues(a: SortValue, b: SortValue): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function propertySortValue(prop: Property): SortValue {
  if (prop.value == null) return '';
  if (typeof prop.value === 'number') return prop.value;
  if (prop.value instanceof Date || prop.type === 'date' || prop.type === 'datetime') {
    return parsePropertyDate(prop.value)?.getTime() ?? '';
  }
  return String(prop.value).toLowerCase();
}

/**
 * Sort key of a property column whose cell may hold several values (a merge
 * leaves them): the smallest ascending, the largest descending, so the row
 * sits where its first value in that order would.
 */
export function propertiesSortValue(props: readonly Property[], direction: SortDirection): SortValue {
  const values = props.map(propertySortValue).filter((v) => v !== '');
  if (values.length === 0) return '';
  return values.reduce((best, v) => {
    const cmp = compareSortValues(v, best);
    return (direction === 'asc' ? cmp < 0 : cmp > 0) ? v : best;
  });
}
