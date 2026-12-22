import { create } from 'zustand';
import { useTabStore } from '../stores/tabStore';
import { useDossierStore } from '../stores/dossierStore';
import { leftLake } from '../utils/dataLakeTarget';
import { TAG_INDEX_MAX } from './dataLakeTagDensity';

/**
 * The tags the DataLake's views are kept to (none: every tag): the canvas and
 * the map draw their elements alone (each tag's own point index,
 * dataLakeTagDensity), the matrix lists them alone. TAG_INDEX_MAX at most
 * (an index each, all read together). Local to the session; dropped when the
 * DataLake is left or the dossier changes.
 */
interface DataLakeTagFilter {
  tags: string[];
  /** The last tags chosen (RECENT_TAGS at most): their indexes kept, coming back to one is quick */
  recent: string[];
  /** Kept to these tags (none: every tag) */
  setTags: (tags: readonly string[]) => void;
  /** Kept to this tag alone (null: every tag) */
  setTag: (tag: string | null) => void;
  /** A tag checked, or unchecked (none checked beyond TAG_INDEX_MAX) */
  toggleTag: (tag: string) => void;
}

const RECENT_TAGS = 3;
/** The tags the views can be kept to at once (an index read for each). */
export const TAGS_SHOWN_MAX = TAG_INDEX_MAX;

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export const useDataLakeTagFilter = create<DataLakeTagFilter>((set, get) => ({
  tags: [],
  recent: [],
  setTags: (next) => {
    const tags = [...new Set(next)].slice(0, TAGS_SHOWN_MAX);
    if (same(tags, get().tags)) return;
    set((s) => ({ tags, recent: [...tags, ...s.recent.filter((x) => !tags.includes(x))].slice(0, Math.max(RECENT_TAGS, tags.length)) }));
  },
  setTag: (tag) => get().setTags(tag ? [tag] : []),
  toggleTag: (tag) => {
    const { tags, setTags } = get();
    setTags(tags.includes(tag) ? tags.filter((x) => x !== tag) : [...tags, tag]);
  },
}));

/** The tags chosen as one key (for effects: the same choice, the same key). */
export const tagsKey = (tags: readonly string[]) => tags.join('\u0000');

/**
 * The tags whose indexes a view keeps, most needed first: those chosen, the
 * last ones chosen, then the coloured ones (their colour in the density).
 */
export function wantedTags(present: readonly string[], colorOf: (tag: string) => string | null): { tag: string; color: string | null }[] {
  const { tags, recent } = useDataLakeTagFilter.getState();
  const out = new Map<string, string | null>();
  for (const t of [...tags, ...recent]) out.set(t, colorOf(t));
  for (const t of present) {
    const color = colorOf(t);
    if (color && !out.has(t)) out.set(t, color);
  }
  return [...out].map(([t, color]) => ({ tag: t, color }));
}

/**
 * The indexes of the tags chosen, among those of a view's space: undefined
 * for every tag, null while one of them is not built yet (nothing drawn).
 */
export function chosenIndexes<T extends { tag: string }>(tags: readonly string[], indexes: readonly T[]): T[] | undefined | null {
  if (tags.length === 0) return undefined;
  const found = tags.map((t) => indexes.find((x) => x.tag === t));
  return found.every((x): x is T => x !== undefined) ? found : null;
}

useTabStore.subscribe((state, prev) => {
  if (leftLake(prev.dataLake, state.dataLake)) useDataLakeTagFilter.getState().setTags([]);
});
useDossierStore.subscribe((state, prev) => {
  if (state.currentDossier?.id !== prev.currentDossier?.id) useDataLakeTagFilter.setState({ tags: [], recent: [] });
});
