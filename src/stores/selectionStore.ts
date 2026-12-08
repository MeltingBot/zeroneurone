import { create } from 'zustand';
import type { ElementId, LinkId } from '../types';

function setsEqual<T>(a: Set<T>, b: Set<T>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

interface SelectionState {
  selectedElementIds: Set<ElementId>;
  selectedLinkIds: Set<LinkId>;
  editingElementId: ElementId | null;
  editingLinkId: LinkId | null;
  /** Last individually clicked element (key object for alignment) */
  lastClickedElementId: ElementId | null;
  /** Event to focus inside the element detail panel (scroll + expand) */
  focusedEventId: string | null;

  // Actions
  selectElement: (id: ElementId, addToSelection?: boolean) => void;
  setFocusedEventId: (eventId: string | null) => void;
  selectElements: (ids: ElementId[], addToSelection?: boolean) => void;
  deselectElement: (id: ElementId) => void;
  toggleElement: (id: ElementId) => void;

  selectLink: (id: LinkId, addToSelection?: boolean) => void;
  selectLinks: (ids: LinkId[], addToSelection?: boolean) => void;
  deselectLink: (id: LinkId) => void;
  toggleLink: (id: LinkId) => void;

  // Select both elements and links at once (for box selection)
  selectBoth: (elementIds: ElementId[], linkIds: LinkId[], addToSelection?: boolean) => void;

  clearSelection: () => void;
  /** Elements and links deleted: taken out of the selection, and out of editing */
  forget: (elementIds: Iterable<ElementId>, linkIds: Iterable<LinkId>) => void;

  // Editing
  startEditingElement: (id: ElementId) => void;
  startEditingLink: (id: LinkId) => void;
  stopEditing: () => void;

  // Derived
  hasSelection: () => boolean;
  getSelectedElementIds: () => ElementId[];
  getSelectedLinkIds: () => LinkId[];
}

export const useSelectionStore = create<SelectionState>((set, get) => ({
  selectedElementIds: new Set(),
  selectedLinkIds: new Set(),
  editingElementId: null,
  editingLinkId: null,
  lastClickedElementId: null,
  focusedEventId: null,

  setFocusedEventId: (eventId: string | null) => set({ focusedEventId: eventId }),

  selectElement: (id: ElementId, addToSelection = false) => {
    set((state) => {
      const newSet = addToSelection
        ? new Set(state.selectedElementIds)
        : new Set<ElementId>();
      newSet.add(id);
      return {
        selectedElementIds: newSet,
        selectedLinkIds: addToSelection ? state.selectedLinkIds : new Set(),
        lastClickedElementId: id,
      };
    });
  },

  selectElements: (ids: ElementId[], addToSelection = false) => {
    set((state) => {
      const newSet = addToSelection
        ? new Set(state.selectedElementIds)
        : new Set<ElementId>();
      ids.forEach((id) => newSet.add(id));
      return {
        selectedElementIds: newSet,
        selectedLinkIds: addToSelection ? state.selectedLinkIds : new Set(),
      };
    });
  },

  deselectElement: (id: ElementId) => {
    set((state) => {
      const newSet = new Set(state.selectedElementIds);
      newSet.delete(id);
      return { selectedElementIds: newSet };
    });
  },

  toggleElement: (id: ElementId) => {
    const { selectedElementIds } = get();
    if (selectedElementIds.has(id)) {
      get().deselectElement(id);
    } else {
      get().selectElement(id, true);
    }
  },

  selectLink: (id: LinkId, addToSelection = false) => {
    set((state) => {
      const newSet = addToSelection
        ? new Set(state.selectedLinkIds)
        : new Set<LinkId>();
      newSet.add(id);
      return {
        selectedLinkIds: newSet,
        selectedElementIds: addToSelection ? state.selectedElementIds : new Set(),
      };
    });
  },

  selectLinks: (ids: LinkId[], addToSelection = false) => {
    set((state) => {
      const newSet = addToSelection
        ? new Set(state.selectedLinkIds)
        : new Set<LinkId>();
      ids.forEach((id) => newSet.add(id));
      return {
        selectedLinkIds: newSet,
        selectedElementIds: addToSelection ? state.selectedElementIds : new Set(),
      };
    });
  },

  deselectLink: (id: LinkId) => {
    set((state) => {
      const newSet = new Set(state.selectedLinkIds);
      newSet.delete(id);
      return { selectedLinkIds: newSet };
    });
  },

  toggleLink: (id: LinkId) => {
    const { selectedLinkIds } = get();
    if (selectedLinkIds.has(id)) {
      get().deselectLink(id);
    } else {
      get().selectLink(id, true);
    }
  },

  selectBoth: (elementIds: ElementId[], linkIds: LinkId[], addToSelection = false) => {
    const state = get();
    const newElementSet = addToSelection
      ? new Set(state.selectedElementIds)
      : new Set<ElementId>();
    const newLinkSet = addToSelection
      ? new Set(state.selectedLinkIds)
      : new Set<LinkId>();
    elementIds.forEach((id) => newElementSet.add(id));
    linkIds.forEach((id) => newLinkSet.add(id));

    // Skip update if content unchanged (breaks infinite loop with onSelectionChange)
    if (setsEqual(newElementSet, state.selectedElementIds) &&
        setsEqual(newLinkSet, state.selectedLinkIds)) {
      return;
    }

    set({
      selectedElementIds: newElementSet,
      selectedLinkIds: newLinkSet,
      // Preserve key object if it's still in the new selection
      lastClickedElementId: state.lastClickedElementId && newElementSet.has(state.lastClickedElementId)
        ? state.lastClickedElementId
        : null,
    });
  },

  clearSelection: () => {
    set({
      selectedElementIds: new Set(),
      selectedLinkIds: new Set(),
      lastClickedElementId: null,
    });
  },

  forget: (elementIds, linkIds) => {
    const els = new Set(elementIds);
    const lks = new Set(linkIds);
    const s = get();
    const hitEl = [...s.selectedElementIds].some((id) => els.has(id));
    const hitLk = [...s.selectedLinkIds].some((id) => lks.has(id));
    const hitEdit = (s.editingElementId !== null && els.has(s.editingElementId)) || (s.editingLinkId !== null && lks.has(s.editingLinkId));
    const hitLast = s.lastClickedElementId !== null && els.has(s.lastClickedElementId);
    if (!hitEl && !hitLk && !hitEdit && !hitLast) return;
    set({
      ...(hitEl ? { selectedElementIds: new Set([...s.selectedElementIds].filter((id) => !els.has(id))) } : {}),
      ...(hitLk ? { selectedLinkIds: new Set([...s.selectedLinkIds].filter((id) => !lks.has(id))) } : {}),
      ...(s.editingElementId !== null && els.has(s.editingElementId) ? { editingElementId: null } : {}),
      ...(s.editingLinkId !== null && lks.has(s.editingLinkId) ? { editingLinkId: null } : {}),
      ...(hitLast ? { lastClickedElementId: null } : {}),
    });
  },

  startEditingElement: (id: ElementId) => {
    set({ editingElementId: id, editingLinkId: null });
  },

  startEditingLink: (id: LinkId) => {
    set({ editingLinkId: id, editingElementId: null });
  },

  stopEditing: () => {
    set({ editingElementId: null, editingLinkId: null });
  },

  hasSelection: () => {
    const { selectedElementIds, selectedLinkIds } = get();
    return selectedElementIds.size > 0 || selectedLinkIds.size > 0;
  },

  getSelectedElementIds: () => {
    return Array.from(get().selectedElementIds);
  },

  getSelectedLinkIds: () => {
    return Array.from(get().selectedLinkIds);
  },
}));
