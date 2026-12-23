import { describe, expect, it } from 'vitest';
import { actionsFor, rowActionContext } from './dataLakeRowActions';
import type { DataLakeRowAction } from '../types/plugins';

const action = (id: string, extra: Partial<DataLakeRowAction> = {}): DataLakeRowAction => ({ id, label: id, icon: 'X', run: () => {}, ...extra });
const row = { id: 'r1', label: 'Beta' };

describe('rowActionContext', () => {
  it('names the referential of a referential\'s key only', () => {
    expect(rowActionContext('d1', 'd1', 'element')).toEqual({ dossierId: 'd1', rowType: 'element' });
    expect(rowActionContext('d1', 'ref:r9', 'link')).toEqual({ dossierId: 'd1', rowType: 'link', referentialId: 'r9' });
  });
});

describe('actionsFor', () => {
  const actions = [action('old'), action('opted', { referentials: true }), action('filtered', { referentials: true, appliesTo: (_r, c) => !c.referentialId })];

  it('offers every action on the dossier\'s DataLake', () => {
    expect(actionsFor(actions, row, rowActionContext('d1', 'd1', 'element')).map((a) => a.id)).toEqual(['old', 'opted', 'filtered']);
  });

  it('offers on a referential\'s rows only the actions declaring referentials, appliesTo still applied', () => {
    expect(actionsFor(actions, row, rowActionContext('d1', 'ref:r9', 'element')).map((a) => a.id)).toEqual(['opted']);
  });
});
