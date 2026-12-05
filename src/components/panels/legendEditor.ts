import { useSelectionStore, useUIStore } from '../../stores';

/** Show the legend section of the dossier detail, open: shortcut from the canvas box and the Views panel */
export function openLegendEditor(): void {
  useSelectionStore.getState().clearSelection();
  useUIStore.getState().setSidePanelTab('detail');
  useUIStore.setState({ legendEditorRequestedAt: Date.now() });
}
