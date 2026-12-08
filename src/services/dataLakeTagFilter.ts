import { create } from 'zustand';
import { useTabStore } from '../stores/tabStore';
import { useDossierStore } from '../stores/dossierStore';
import { leftLake } from '../utils/dataLakeTarget';

/**
 * The tag the DataLake's views are kept to (null: every tag): the canvas and
 * the map draw its elements alone (its own point index, dataLakeTagDensity),
 * the matrix lists them alone. Local to the session; dropped when the
 * DataLake is left or the dossier changes.
 */
interface DataLakeTagFilter {
  tag: string | null;
  /** The last tags chosen (RECENT_TAGS at most): their indexes kept, coming back to one is quick */
  recent: string[];
  setTag: (tag: string | null) => void;
}

const RECENT_TAGS = 3;

export const useDataLakeTagFilter = create<DataLakeTagFilter>((set) => ({
  tag: null,
  recent: [],
  setTag: (tag) => set((s) => ({ tag, recent: tag ? [tag, ...s.recent.filter((x) => x !== tag)].slice(0, RECENT_TAGS) : s.recent })),
}));

/**
 * The tags whose indexes a view keeps, most needed first: the one chosen,
 * the last ones chosen, then the coloured ones (their colour in the density).
 */
export function wantedTags(present: readonly string[], colorOf: (tag: string) => string | null): { tag: string; color: string | null }[] {
  const { tag, recent } = useDataLakeTagFilter.getState();
  const out = new Map<string, string | null>();
  for (const t of [...(tag ? [tag] : []), ...recent]) out.set(t, colorOf(t));
  for (const t of present) {
    const color = colorOf(t);
    if (color && !out.has(t)) out.set(t, color);
  }
  return [...out].map(([t, color]) => ({ tag: t, color }));
}

useTabStore.subscribe((state, prev) => {
  if (leftLake(prev.dataLake, state.dataLake)) useDataLakeTagFilter.getState().setTag(null);
});
useDossierStore.subscribe((state, prev) => {
  if (state.currentDossier?.id !== prev.currentDossier?.id) useDataLakeTagFilter.setState({ tag: null, recent: [] });
});
