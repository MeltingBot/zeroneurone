import { describe, it, expect, vi, beforeEach } from 'vitest';

const present = new Set(['a', 'b', 'l1']);
const store = {
  updateEach: vi.fn(async (els: { id: string }[], lks: { id: string }[]) => ({
    elementIds: els.map((u) => u.id).filter((id) => present.has(id)),
    linkIds: lks.map((u) => u.id).filter((id) => present.has(id)),
  })),
};
const pushAction = vi.fn();
vi.mock('../stores', () => ({
  useDossierStore: { getState: () => store },
  useHistoryStore: { getState: () => ({ pushAction }) },
}));

import { applyReplacePlan } from './graphReplaceActions';

describe('applyReplacePlan', () => {
  beforeEach(() => vi.clearAllMocks());

  it('writes all changes in one call, skips items gone, and is undone as one action', async () => {
    const count = await applyReplacePlan({
      elements: [
        { id: 'a', before: { label: 'Marc' }, after: { label: 'Paul' }, count: 1 },
        { id: 'gone', before: { label: 'Marc' }, after: { label: 'Paul' }, count: 1 },
      ],
      links: [{ id: 'l1', before: { notes: 'Marc Marc' }, after: { notes: 'Paul Paul' }, count: 2 }],
      total: 4,
    });
    expect(count).toBe(3);
    expect(store.updateEach).toHaveBeenCalledTimes(1);
    expect(store.updateEach).toHaveBeenCalledWith(
      [{ id: 'a', changes: { label: 'Paul' } }, { id: 'gone', changes: { label: 'Paul' } }],
      [{ id: 'l1', changes: { notes: 'Paul Paul' } }],
    );
    expect(pushAction).toHaveBeenCalledTimes(1);
    expect(pushAction.mock.calls[0][0]).toEqual({
      type: 'update-each',
      undo: { bulkElements: [{ id: 'a', changes: { label: 'Marc' } }], bulkLinks: [{ id: 'l1', changes: { notes: 'Marc Marc' } }] },
      redo: { bulkElements: [{ id: 'a', changes: { label: 'Paul' } }], bulkLinks: [{ id: 'l1', changes: { notes: 'Paul Paul' } }] },
    });
  });

  it('records nothing when every item is gone', async () => {
    const count = await applyReplacePlan({ elements: [{ id: 'gone', before: { label: 'x' }, after: { label: 'y' }, count: 1 }], links: [], total: 1 });
    expect(count).toBe(0);
    expect(pushAction).not.toHaveBeenCalled();
  });
});
