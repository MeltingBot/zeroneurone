import { describe, it, expect, beforeEach } from 'vitest';
import { useSelectionStore } from './selectionStore';

describe('selectionStore.forget', () => {
  beforeEach(() => {
    useSelectionStore.setState({ selectedElementIds: new Set(), selectedLinkIds: new Set(), editingElementId: null, editingLinkId: null, lastClickedElementId: null });
  });

  it('takes the deleted elements and links out of the selection, the others kept', () => {
    useSelectionStore.getState().selectBoth(['a', 'b', 'c'], ['l1', 'l2']);
    useSelectionStore.setState({ editingElementId: 'b', editingLinkId: 'l2', lastClickedElementId: 'b' });
    useSelectionStore.getState().forget(['b', 'zz'], ['l2']);
    const s = useSelectionStore.getState();
    expect([...s.selectedElementIds].sort()).toEqual(['a', 'c']);
    expect([...s.selectedLinkIds]).toEqual(['l1']);
    expect(s.editingElementId).toBeNull();
    expect(s.editingLinkId).toBeNull();
    expect(s.lastClickedElementId).toBeNull();
  });

  it('leaves the state untouched when nothing deleted was selected', () => {
    useSelectionStore.getState().selectElements(['a']);
    const before = useSelectionStore.getState().selectedElementIds;
    useSelectionStore.getState().forget(['x'], ['y']);
    expect(useSelectionStore.getState().selectedElementIds).toBe(before);
  });
});
