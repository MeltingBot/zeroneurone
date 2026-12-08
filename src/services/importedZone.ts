import { create } from 'zustand';
import { withLakeBase } from '../db/storageSelect';
import { useTabStore } from '../stores/tabStore';
import { zoneCount, type Ring, type ZoneSpace } from './dataLakeZone';
import { circleRing } from '../utils/geo';
import { leftLake } from '../utils/dataLakeTarget';

/**
 * The zone of selection of the DataLake: a polygon drawn on its map, or the
 * polygon of a working graph element, whose elements of the imported mass
 * the side panel lists (dataLakeZone.ts). Not an element of the graph: local
 * to the session, drawn on the map while it is open, gone when it is closed,
 * when the DataLake is left, or when the dossier changes (which leaves it).
 * A rectangle drawn on the DataLake's canvas (Shift + drag, MassLayer.tsx) is
 * one too ('box'), on the grid's positions or on the map's coordinates.
 * Its count is read once per zone, in the background.
 */

export type ImportedZoneKind = 'zone' | 'place' | 'box';

export interface ImportedZone {
  /** A new number for each zone opened */
  id: number;
  dossierId: string;
  /** Open ring of [lng, lat], or of canvas positions (`space: 'canvas'`) */
  ring: [number, number][];
  /** Where the ring lies: on the map, or on the DataLake's grid */
  space: ZoneSpace;
  /** Label of the working graph element the zone comes from, null for a zone drawn */
  label: string | null;
  /** 'place': points drawn on top of each other on the map, clicked (a ring just around them); 'box': a rectangle drawn on the DataLake's canvas */
  kind: ImportedZoneKind;
  /** Frame the map on it (a zone opened from another view) */
  fit: boolean;
  /** A place clicked ('place'): its centre and radius in metres, the ring being the circle they make */
  center?: { lat: number; lng: number };
  radiusM?: number;
}

interface ImportedZoneState {
  zone: ImportedZone | null;
  /** Elements of the mass inside the zone, once counted; `failed`: the count could not be read */
  count: { id: number; value: number | null; failed: string | null } | null;
  open: (dossierId: string, ring: readonly (readonly [number, number])[], options?: { label?: string | null; fit?: boolean; kind?: ImportedZoneKind; space?: ZoneSpace }) => void;
  close: () => void;
  /** The elements within `radiusM` metres of a point clicked (a zone of kind 'place') */
  openPlace: (dossierId: string, center: { lat: number; lng: number }, radiusM?: number) => void;
  /** The place shown again with another radius, around the same centre */
  setPlaceRadius: (radiusM: number) => void;
}

/** Radius of a place clicked, by default (metres): the support itself (its operators and bands). */
export const PLACE_RADIUS_M = 25;

let next = 0;

export const useImportedZone = create<ImportedZoneState>((set, get) => ({
  zone: null,
  count: null,
  open: (dossierId, ring, options = {}) => {
    const id = ++next;
    const zone: ImportedZone = { id, dossierId, ring: ring.map(([x, y]) => [x, y]), label: options.label ?? null, fit: options.fit ?? false, kind: options.kind ?? 'zone', space: options.space ?? 'geo' };
    set({ zone, count: { id, value: null, failed: null } });
    void withLakeBase(dossierId, (base) => zoneCount(base, zone.ring as Ring, zone.space))
      .then((value) => {
        if (get().zone?.id === id) set({ count: { id, value: value ?? 0, failed: null } });
      })
      .catch((err) => {
        if (get().zone?.id === id) set({ count: { id, value: null, failed: err instanceof Error ? err.message : String(err) } });
      });
  },
  close: () => set({ zone: null, count: null }),
  openPlace: (dossierId, center, radiusM = PLACE_RADIUS_M) => {
    // The circle, open (its first point not repeated)
    const ring = circleRing(center.lat, center.lng, radiusM).slice(0, -1);
    get().open(dossierId, ring, { kind: 'place' });
    const zone = get().zone;
    if (zone) set({ zone: { ...zone, center, radiusM } });
  },
  setPlaceRadius: (radiusM) => {
    const zone = get().zone;
    if (zone?.kind === 'place' && zone.center) get().openPlace(zone.dossierId, zone.center, radiusM);
  },
}));

// Leaving the DataLake (or the dossier, which leaves it, or for another DataLake) closes the zone
useTabStore.subscribe((state, prev) => {
  if (leftLake(prev.dataLake, state.dataLake) && useImportedZone.getState().zone) useImportedZone.getState().close();
});
