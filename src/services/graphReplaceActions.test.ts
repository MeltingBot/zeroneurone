import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = {
  elements: [{ id: 'a' }, { id: 'b' }],
  links: [{ id: 'l1' }],
  updateElement: vi.fn().mockResolvedValue(undefined),
  updateLink: vi.fn().mockResolvedValue(undefined),
};
const pushAction = vi.fn();
vi.mock('../stores', () => ({
  useDossierStore: { getState: () => store },
  useHistoryStore: { getState: () => ({ pushAction }) },
}));

import { applyReplacePlan } from './graphReplaceActions';

describe('applyReplacePlan', () => {
  beforeEach(() => vi.clearAllMocks());

  it('writes each change, skips items gone, and is undone as one action', async () => {
    const count = await applyReplacePlan({
      elements: [
        { id: 'a', before: { label: 'Marc' }, after: { label: 'Paul' }, count: 1 },
        { id: 'gone', before: { label: 'Marc' }, after: { label: 'Paul' }, count: 1 },
      ],
      links: [{ id: 'l1', before: { notes: 'Marc Marc' }, after: { notes: 'Paul Paul' }, count: 2 }],
      total: 4,
    });
    expect(count).toBe(3);
    expect(store.updateElement).toHaveBeenCalledTimes(1);
    expect(store.updateElement).toHaveBeenCalledWith('a', { label: 'Paul' });
    expect(store.updateLink).toHaveBeenCalledWith('l1', { notes: 'Paul Paul' });
    expect(pushAction).toHaveBeenCalledTimes(1);
    const action = pushAction.mock.calls[0][0];
    expect(action.type).toBe('update-bulk');
    expect(action.undo).toEqual({ bulkElements: [{ id: 'a', changes: { label: 'Marc' } }], bulkLinks: [{ id: 'l1', changes: { notes: 'Marc Marc' } }] });
    expect(action.redo.bulkCalls).toEqual([
      { kind: 'elements', ids: ['a'], changes: { label: 'Paul' } },
      { kind: 'links', ids: ['l1'], changes: { notes: 'Paul Paul' } },
    ]);
  });

  it('keeps what was written undoable when a write fails', async () => {
    store.updateLink.mockRejectedValueOnce(new Error('refusé'));
    await expect(applyReplacePlan({
      elements: [{ id: 'a', before: { label: 'x' }, after: { label: 'y' }, count: 1 }],
      links: [{ id: 'l1', before: { label: 'x' }, after: { label: 'y' }, count: 1 }],
      total: 2,
    })).rejects.toThrow('refusé');
    expect(pushAction.mock.calls[0][0].undo.bulkElements).toEqual([{ id: 'a', changes: { label: 'x' } }]);
    expect(pushAction.mock.calls[0][0].undo.bulkLinks).toEqual([]);
  });
});
