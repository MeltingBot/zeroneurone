import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CanvasTab } from '../types';

// A slow storage: the write never ends during the test
const update = vi.fn(() => new Promise<void>(() => {}));
vi.mock('../db/repositories/tabRepository', () => ({ tabRepository: { update: (...a: unknown[]) => update(...(a as [])) } }));
vi.mock('../utils/dossierLock', () => ({ assertDossierWritable: () => {} }));
// No Y.Doc shown: the Y.Doc write is a no-op. Stubbed so its lazy imports
// (the whole storage graph) do not finish after the test environment is gone.
vi.mock('../services/syncService', () => ({ syncService: {} }));
vi.mock('../types/yjs', () => ({ getYMaps: () => ({}) }));
vi.mock('./dossierStore', () => ({ setLocalOpPending: () => {}, currentDossierYDoc: () => null }));
vi.mock('../services/yjs/tabMapper', () => ({ tabToYMap: () => ({}) }));

const { useTabStore } = await import('./tabStore');

const tab = (id: string, members: string[]): CanvasTab => ({
  id, dossierId: 'd', name: id, order: 0, memberElementIds: members, excludedElementIds: [],
  viewport: { x: 0, y: 0, zoom: 1 }, createdAt: new Date(), updatedAt: new Date(),
});

describe('addMembers', () => {
  beforeEach(() => {
    update.mockClear();
    useTabStore.setState({ tabs: [tab('A', ['a'])], extraTabIds: [] });
    useTabStore.getState().setActiveTab('A');
  });

  it('shows the new member at once, without waiting for the write', () => {
    void useTabStore.getState().addMembers('A', ['new']);
    expect(useTabStore.getState().memberSet.has('new')).toBe(true);
    expect(update).toHaveBeenCalledWith('d', 'A', { memberElementIds: ['a', 'new'] });
  });

  it('keeps both of two quick additions', () => {
    void useTabStore.getState().addMembers('A', ['x']);
    void useTabStore.getState().addMembers('A', ['y']);
    expect([...useTabStore.getState().memberSet].sort()).toEqual(['a', 'x', 'y']);
  });
});
