import { describe, it, expect } from 'vitest';
import { collectFields, detectReferenceFields } from '../jsonMapping';

const scalar = (records: Record<string, unknown>[]) => collectFields(records).filter((f) => f.kind === 'scalar');

describe('references to records of the same table', () => {
  it('row-number ids: a column of small numbers (a height, a code) is no reference; a parent is', () => {
    // As an ANFR export: "id" numbers the rows, heights and codes are small numbers among them
    const records = Array.from({ length: 2000 }, (_, i) => ({
      id: String(i + 1),
      sup_nm_haut: String(10 + (i % 40)),
      nat_id: String(1 + (i % 9)),
      sta_nm_dpt: '003',
      parent_id: i > 0 ? String(1 + (i % 50)) : '',
    }));
    expect([...detectReferenceFields(records, scalar(records), 'id')]).toEqual(['parent_id']);
  });

  it('ids that are not row numbers are told by value, whatever the name', () => {
    const records = Array.from({ length: 300 }, (_, i) => ({ id: `P${1000 + i * 7}`, boss: i > 0 ? `P${1000 + (i % 20) * 7}` : '', size: String(i % 30) }));
    expect([...detectReferenceFields(records, scalar(records), 'id')]).toEqual(['boss']);
    const sparse = Array.from({ length: 300 }, (_, i) => ({ id: String(100000 + i * 37), chef: i > 0 ? String(100000 + (i % 20) * 37) : '' }));
    expect([...detectReferenceFields(sparse, scalar(sparse), 'id')]).toEqual(['chef']);
  });
});
