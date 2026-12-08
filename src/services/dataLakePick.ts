import { create } from 'zustand';
import { useTabStore } from '../stores/tabStore';
import { leftLake } from '../utils/dataLakeTarget';

/**
 * Points of the DataLake picked one by one (Ctrl or Cmd + click on the
 * canvas or the map), to be added to the working graph at once from the side
 * panel. Local to the session: emptied when the DataLake is left or the
 * dossier changes. Nothing is added without the user's click.
 */

export interface PickedPoint {
  id: string;
  label: string;
}

interface DataLakePickState {
  dossierId: string | null;
  /** In the order they were picked */
  points: PickedPoint[];
  /** Picked again: taken out */
  toggle: (dossierId: string, point: PickedPoint) => void;
  /** Several at once (a rectangle drawn): added after those picked, none twice */
  addMany: (dossierId: string, points: readonly PickedPoint[]) => void;
  remove: (id: string) => void;
  clear: () => void;
}

export const useDataLakePick = create<DataLakePickState>((set, get) => ({
  dossierId: null,
  points: [],
  toggle: (dossierId, point) => {
    const s = get();
    const points = s.dossierId === dossierId ? s.points : [];
    set({
      dossierId,
      points: points.some((p) => p.id === point.id) ? points.filter((p) => p.id !== point.id) : [...points, { id: point.id, label: point.label }],
    });
  },
  addMany: (dossierId, more) => {
    const s = get();
    const points = s.dossierId === dossierId ? s.points : [];
    const has = new Set(points.map((p) => p.id));
    const added = more.filter((p) => !has.has(p.id) && (has.add(p.id), true)).map((p) => ({ id: p.id, label: p.label }));
    set({ dossierId, points: added.length > 0 ? [...points, ...added] : points });
  },
  remove: (id) => set((s) => ({ points: s.points.filter((p) => p.id !== id) })),
  clear: () => set({ points: [] }),
}));

/** Ids picked, for the canvas and the map to ring them. */
export function pickedIds(): Set<string> {
  return new Set(useDataLakePick.getState().points.map((p) => p.id));
}

// Leaving the DataLake (or the dossier, which leaves it, or for another DataLake) empties the pick
useTabStore.subscribe((state, prev) => {
  if (leftLake(prev.dataLake, state.dataLake) && useDataLakePick.getState().points.length > 0) useDataLakePick.getState().clear();
});
