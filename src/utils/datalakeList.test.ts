import { describe, it, expect } from 'vitest';
import { filterSortDataLakes } from './datalakeList';

const row = (name: string, createdAt: number) => ({ id: name, name, createdAt, dossiers: 0 });
const rows = [row('Sociétés', 20), row('antennes', 30), row('Zones', 10)];

describe('filterSortDataLakes', () => {
  it('sorts by name', () => {
    expect(filterSortDataLakes(rows, '', 'name').map((r) => r.name)).toEqual(['antennes', 'Sociétés', 'Zones']);
  });
  it('sorts newest first by creation', () => {
    expect(filterSortDataLakes(rows, '', 'created').map((r) => r.name)).toEqual(['antennes', 'Sociétés', 'Zones']);
    expect(filterSortDataLakes([row('a', 1), row('b', 2)], '', 'created').map((r) => r.name)).toEqual(['b', 'a']);
  });
  it('filters on the name, case ignored, and leaves the input alone', () => {
    expect(filterSortDataLakes(rows, ' ZON ', 'name').map((r) => r.name)).toEqual(['Zones']);
    expect(filterSortDataLakes(rows, 'nothing', 'name')).toEqual([]);
    expect(rows.map((r) => r.name)).toEqual(['Sociétés', 'antennes', 'Zones']);
  });
  it('in discreet mode, never matches a hidden DataLake and puts it after the others by name', () => {
    const hidden = { ...row('Alpha secret', 5), hiddenInDiscreet: true };
    const all = [...rows, hidden];
    expect(filterSortDataLakes(all, 'alpha', 'name', true)).toEqual([]);
    expect(filterSortDataLakes(all, 'alpha', 'name', false).map((r) => r.name)).toEqual(['Alpha secret']);
    expect(filterSortDataLakes(all, '', 'name', true).map((r) => r.name)).toEqual(['antennes', 'Sociétés', 'Zones', 'Alpha secret']);
    expect(filterSortDataLakes(all, '', 'name', false)[0].name).toBe('Alpha secret');
  });
});
