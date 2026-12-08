import { beforeEach, describe, expect, it } from 'vitest';
import { pickedIds, useDataLakePick } from './dataLakePick';
import { useTabStore } from '../stores/tabStore';

describe('dataLakePick', () => {
  beforeEach(() => useDataLakePick.setState({ dossierId: null, points: [] }));

  it('picks in order, and a point picked again is taken out', () => {
    const { toggle } = useDataLakePick.getState();
    toggle('d1', { id: 'a', label: 'A' });
    toggle('d1', { id: 'b', label: 'B' });
    expect(useDataLakePick.getState().points.map((p) => p.id)).toEqual(['a', 'b']);
    toggle('d1', { id: 'a', label: 'A' });
    expect([...pickedIds()]).toEqual(['b']);
  });

  it('starts again in another dossier', () => {
    useDataLakePick.getState().toggle('d1', { id: 'a', label: 'A' });
    useDataLakePick.getState().toggle('d2', { id: 'b', label: 'B' });
    expect(useDataLakePick.getState()).toMatchObject({ dossierId: 'd2', points: [{ id: 'b', label: 'B' }] });
  });

  it('removes one, and is emptied when the DataLake is left', () => {
    const { toggle, remove } = useDataLakePick.getState();
    toggle('d1', { id: 'a', label: 'A' });
    toggle('d1', { id: 'b', label: 'B' });
    remove('a');
    expect([...pickedIds()]).toEqual(['b']);
    useTabStore.setState({ dataLake: { kind: 'dossier' } });
    useTabStore.setState({ dataLake: null });
    expect(useDataLakePick.getState().points).toEqual([]);
  });
});
