import { CANVAS_INDEX, IMPORTED_ELEMENTS, ISLANDS_LAYOUT_COLLECTION, ISLANDS_LAYOUT_INDEX, LINKS_LAYOUT_COLLECTION, LINKS_LAYOUT_INDEX } from '../db/importedData';

/**
 * The layouts of the DataLake's canvas: the import grid (`position` of the
 * elements), the places on the map projected (massGeoLayout.ts), and the
 * elements laid out by their links (a collection of their own,
 * LINKS_LAYOUT_COLLECTION). The grid and the links layout are planes of
 * stored positions, each read on its own point index, the same way; the links
 * layout's documents hold only the id, the place and the tag (labels are read
 * from the elements). The islands (dataLakeIslands.ts) are a plane of the
 * same kind as the links layout, in a collection of their own.
 */
export type DataLakeLayout = 'grid' | 'geo' | 'links' | 'islands';
export type CanvasPlane = 'grid' | 'links' | 'islands';

export interface Plane {
  /** Collection the point index is on */
  collection: string;
  /** Point index of the positions */
  index: string;
  /** Its documents are the elements' own (labels and fields there); false: places only, by element id */
  elements: boolean;
}

export const PLANES: Record<CanvasPlane, Plane> = {
  grid: { collection: IMPORTED_ELEMENTS, index: CANVAS_INDEX, elements: true },
  links: { collection: LINKS_LAYOUT_COLLECTION, index: LINKS_LAYOUT_INDEX, elements: false },
  islands: { collection: ISLANDS_LAYOUT_COLLECTION, index: ISLANDS_LAYOUT_INDEX, elements: false },
};

/** The plane a layout reads its stored positions from (the geographic one projects coordinates instead: the grid's as a fallback). */
export const planeOf = (layout: DataLakeLayout): CanvasPlane => (layout === 'geo' ? 'grid' : layout);

/** A document's point in a plane (an element's `position`, or a links layout document's x and y), null when it has none. */
export function pointIn(d: Record<string, unknown>, plane: CanvasPlane): { x: number; y: number } | null {
  const p = (PLANES[plane].elements ? d.position : d) as { x?: unknown; y?: unknown } | undefined;
  return p && typeof p.x === 'number' && typeof p.y === 'number' ? { x: p.x, y: p.y } : null;
}
