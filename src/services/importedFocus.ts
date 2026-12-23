import { create } from 'zustand';
import type { ImportedHit } from './importedPromotion';
import { useTabStore } from '../stores/tabStore';
import { lakeKey } from '../utils/dataLakeTarget';

/**
 * An imported element to open in the side panel's "Imported data" tab, asked
 * from another view (a site clicked on the map, an item of the DataLake's
 * timeline or matrix). The request waits until the panel takes it: the panel
 * may only be mounted by the request itself (its tab opened at the same time).
 */
/** A link shown in the DataLake's views: its ends, its date, its label (or type), its place (its own, else its device's nearest position) */
export interface ShownLink {
  id: string;
  fromId: string;
  toId: string;
  at: number | null;
  /** `at` is a calendar day, not an instant */
  atDay: boolean;
  label: string | null;
  place: { lat: number; lng: number } | null;
  /** Its place estimated (no place of its own): where its device was around it, a closed ring of [lng, lat]; null for a place recorded */
  area: [number, number][] | null;
  /** With an area: the time from the link to the position nearest in time (ms, after it when positive) */
  gapMs: number | null;
  /** With an area: the positions it was made of, [lng, lat] (shown, to read where it comes from) */
  fixes: [number, number][];
}

interface ImportedFocus {
  /** The request not taken yet, or null */
  hit: ImportedHit | null;
  /** With the request: the other end of a link clicked, whose links with it are unfolded */
  unfold: string | null;
  /** With `unfold`: the link shown among them, unfolded (a link found by the search), and the other end's label */
  link: { id: string; otherLabel: string } | null;
  /** With the request: the side panel tab it came from, which « back » reopens at the start of the path (the query's results) */
  returnTab: 'query' | null;
  open: (hit: ImportedHit, unfold?: string, link?: { id: string; otherLabel: string }, returnTab?: 'query') => void;
  /** The panel took the request */
  taken: () => void;
  /** An element to centre the DataLake's view on, asked with a request; the view takes it, mounted or once it mounts */
  flyTo: string | null;
  flown: () => void;
  /** A place to centre the DataLake's map (or its canvas, laid out geographically) on; the view shown takes it */
  flyToPoint: { lat: number; lng: number } | null;
  flyPoint: (lat: number, lng: number) => void;
  pointFlown: () => void;
  /** The element the panel shows (drawn selected on the DataLake's canvas and map), null for none */
  current: string | null;
  /** Another element shown: the link drawn (currentLink) goes, unless the element is one of its ends (none shown keeps it) */
  setCurrent: (id: string | null) => void;
  /** A link shown (a plugin locating a message): drawn on the DataLake's canvas between its ends, its place on the map, its line on the timeline */
  currentLink: ShownLink | null;
  setCurrentLink: (link: ShownLink | null) => void;
}

export const useImportedFocus = create<ImportedFocus>((set) => ({
  hit: null,
  unfold: null,
  link: null,
  returnTab: null,
  open: (hit, unfold, link, returnTab) => set({ hit: { ...hit }, unfold: unfold ?? null, link: unfold ? link ?? null : null, flyTo: hit.id, returnTab: returnTab ?? null }),
  flyTo: null,
  flown: () => set({ flyTo: null }),
  taken: () => set({ hit: null, unfold: null, link: null }),
  flyToPoint: null,
  flyPoint: (lat, lng) => set({ flyToPoint: { lat, lng } }),
  pointFlown: () => set({ flyToPoint: null }),
  current: null,
  // None shown (a panel opening or closing) keeps the link; another element shown drops it
  setCurrent: (id) => set((s) => ({
    current: id,
    currentLink: s.currentLink && (id === null || id === s.currentLink.fromId || id === s.currentLink.toId) ? s.currentLink : null,
  })),
  currentLink: null,
  setCurrentLink: (link) => set({ currentLink: link }),
}));

// Another DataLake shown (a referential, or back from one): nothing asked of the one left or shown from it
// kept. The dossier's DataLake closed keeps it, as its panel stays (the same key)
useTabStore.subscribe((state, prev) => {
  if (lakeKey('', prev.dataLake) !== lakeKey('', state.dataLake)) {
    useImportedFocus.setState({ hit: null, unfold: null, link: null, returnTab: null, flyTo: null, flyToPoint: null, current: null, currentLink: null });
  }
});
