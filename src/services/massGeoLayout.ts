/**
 * The geographic layout of the DataLake's canvas: the imported elements that
 * have coordinates drawn where they are (Web Mercator, as the map), at a
 * scale of the canvas units: GEO_SCALE units per degree of longitude (France
 * spans about 100 000 units, the size of the grid of 800 000 elements). Read
 * from the mass's geographic index (GEO_INDEX): nothing is written, the grid
 * positions stay as imported.
 */

export const GEO_SCALE = 10_000;
/** The canvas's lowest zoom in the DataLake: the whole world in view (3.6 M units wide), overseas included. */
export const DATALAKE_MIN_ZOOM = 0.0002;
/** The canvas's lowest zoom elsewhere (the working graph's nodes). */
export const CANVAS_MIN_ZOOM = 0.005;
const RAD = Math.PI / 180;
/** Latitudes Web Mercator draws (beyond, the projection grows without bound). */
export const MAX_LAT = 85.05112878;

export type Rect = { minX: number; minY: number; maxX: number; maxY: number };

/** Canvas position of a point (y grows southward, as on the canvas). */
export function project(lng: number, lat: number): { x: number; y: number } {
  const l = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  return { x: lng * GEO_SCALE, y: -(GEO_SCALE / RAD) * Math.log(Math.tan(Math.PI / 4 + (l * RAD) / 2)) };
}

/** Longitude and latitude of a canvas position. */
export function unproject(x: number, y: number): { lng: number; lat: number } {
  const lat = (2 * Math.atan(Math.exp((-y * RAD) / GEO_SCALE)) - Math.PI / 2) / RAD;
  return { lng: x / GEO_SCALE, lat: Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) };
}

/** The box of longitudes (x) and latitudes (y) a canvas rectangle covers. */
export function canvasToGeo(r: Rect): Rect {
  const nw = unproject(r.minX, r.minY);
  const se = unproject(r.maxX, r.maxY);
  return {
    minX: Math.max(-180, Math.min(180, nw.lng)),
    maxX: Math.max(-180, Math.min(180, se.lng)),
    minY: se.lat,
    maxY: nw.lat,
  };
}

/** The canvas rectangle of a box of longitudes (x) and latitudes (y). */
export function geoToCanvas(b: Rect): Rect {
  const nw = project(b.minX, b.maxY);
  const se = project(b.maxX, b.minY);
  return { minX: nw.x, minY: nw.y, maxX: se.x, maxY: se.y };
}
