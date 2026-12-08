import { create } from 'zustand';

/**
 * The place of a DataLake element being corrected (DataLakeElementEditor),
 * pointed on the map: while `picking`, the map's next click gives `picked`
 * (the editor fills its latitude and longitude with it). `from`: its place
 * as stored, `to`: the one in the editor; both drawn on the map while the
 * editor is open.
 */

type Point = { lat: number; lng: number };

interface EditPickState {
  open: boolean;
  picking: boolean;
  from: Point | null;
  to: Point | null;
  /** The last point clicked, with a count so that the same point clicked twice is still told */
  picked: (Point & { n: number }) | null;
  set: (patch: Partial<Omit<EditPickState, 'set'>>) => void;
}

export const useDataLakeEditPick = create<EditPickState>((set) => ({
  open: false,
  picking: false,
  from: null,
  to: null,
  picked: null,
  set: (patch) => set(patch),
}));

/** The map clicked while a place is awaited: it is given to the editor; the pointing ends. */
export function placeEditPoint(lat: number, lng: number): void {
  const s = useDataLakeEditPick.getState();
  s.set({ picking: false, picked: { lat, lng, n: (s.picked?.n ?? 0) + 1 } });
}
