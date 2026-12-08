/**
 * A GeoJSON FeatureCollection as a table of records, for the field mapping
 * (JsonMappingImportModal) and through it the mass import: each feature is a
 * record of its properties, plus columns read from its geometry.
 *
 * - Point: its latitude and longitude; MultiPoint: its first point.
 * - Polygon, MultiPolygon: the outer ring of the polygon, or of the largest
 *   part (holes dropped, as the GeoJSON import), as a contour column of
 *   [lat, lng] pairs (the mapping makes it a zone on the canvas), and its
 *   center as latitude and longitude (the mass, which holds points only,
 *   places the record there).
 * - No geometry, LineString or any other: the record is kept, unlocated.
 * Coordinates out of WGS 84 range are dropped (record kept). A file in
 * Lambert 93 (legacy `crs` member) is converted, as the GeoJSON import does.
 */

import { computePolygonAreaKm2, computePolygonCenter, isValidLngLat, openRing } from '../utils/geo';
import { isLambert93CrsName, lambert93ToWgs84 } from '../utils/lambert93';
import { MASS_SUGGEST } from './massImport';

/** Prefixes tried for the columns read from the geometry, the first one under which no property has any. */
const PREFIXES = ['', 'geo_', 'geometrie_', '_geo_'];

interface Feature {
  id?: unknown;
  geometry?: { type?: unknown; coordinates?: unknown } | null;
  properties?: Record<string, unknown> | null;
}

/** True when `data` is a GeoJSON FeatureCollection. */
export function isFeatureCollection(data: unknown): data is { type: 'FeatureCollection'; features: unknown[]; crs?: { properties?: { name?: unknown } } } {
  return !!data && typeof data === 'object'
    && (data as { type?: unknown }).type === 'FeatureCollection'
    && Array.isArray((data as { features?: unknown }).features);
}

/** Features of a GeoJSON text, counted without parsing it (`"type": "Feature"`); 0 when it is no FeatureCollection. */
export function countGeoJSONFeatures(text: string): number {
  if (!/"type"\s*:\s*"FeatureCollection"/.test(text)) return 0;
  let n = 0;
  const re = /"type"\s*:\s*"Feature"\s*[,}]/g;
  while (re.exec(text)) n++;
  return n;
}

/** Names of the geometry columns, none of them a property name. */
function geometryKeys(taken: ReadonlySet<string>): { lat: string; lng: string; contour: string } {
  const keys = (p: string) => ({ lat: `${p}latitude`, lng: `${p}longitude`, contour: `${p}contour` });
  for (const p of PREFIXES) {
    const k = keys(p);
    if (!taken.has(k.lat) && !taken.has(k.lng) && !taken.has(k.contour)) return k;
  }
  let n = 2;
  while (Object.values(keys(`_geo${n}_`)).some((k) => taken.has(k))) n++;
  return keys(`_geo${n}_`);
}

/** A GeoJSON text whose features are enough for the mass import to be offered (MASS_SUGGEST): it goes to the field mapping. */
export function isMassGeoJSON(text: string): boolean {
  return countGeoJSONFeatures(text) > MASS_SUGGEST;
}

function isPair(c: unknown): c is [number, number] {
  return Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number';
}

/** Outer rings ([lng, lat], open) of a Polygon's or MultiPolygon's coordinates. */
function outerRings(type: string, coordinates: unknown): [number, number][][] {
  const parts = type === 'Polygon' ? [coordinates] : coordinates;
  if (!Array.isArray(parts)) return [];
  return parts
    .filter((rings): rings is unknown[] => Array.isArray(rings) && Array.isArray(rings[0]))
    .map((rings) => (rings[0] as unknown[]).filter(isPair))
    .map((ring) => openRing(ring))
    .filter((ring) => ring.length >= 3);
}

/** The records of a FeatureCollection (see the module comment). */
export function featureCollectionRecords(data: { features: unknown[]; crs?: { properties?: { name?: unknown } } }): Record<string, unknown>[] {
  const features = data.features.filter((f): f is Feature => !!f && typeof f === 'object');
  const taken = new Set<string>();
  for (const f of features) {
    if (f.properties && typeof f.properties === 'object') for (const k of Object.keys(f.properties)) taken.add(k);
  }
  const { lat: latKey, lng: lngKey, contour: contourKey } = geometryKeys(taken);
  const toWgs84 = isLambert93CrsName(data.crs?.properties?.name) ? lambert93ToWgs84 : null;
  const wgs = (c: [number, number]): [number, number] => (toWgs84 ? toWgs84(c) : c);

  return features.map((f) => {
    const record: Record<string, unknown> = {};
    const props = f.properties && typeof f.properties === 'object' ? f.properties : {};
    // A feature's own id (RFC 7946 §3.2), unless a property already holds one
    if (f.id != null && f.id !== '' && !('id' in props)) record.id = f.id;
    Object.assign(record, props);

    const type = typeof f.geometry?.type === 'string' ? f.geometry.type : '';
    const coords = f.geometry?.coordinates;
    let point: [number, number] | null = null;
    if (type === 'Point' && isPair(coords)) point = wgs(coords);
    else if (type === 'MultiPoint' && Array.isArray(coords) && isPair(coords[0])) point = wgs(coords[0]);
    else if (type === 'Polygon' || type === 'MultiPolygon') {
      const rings = outerRings(type, coords).map((ring) => ring.map(wgs));
      if (rings.length > 0 && rings.every((ring) => ring.every(([lng, lat]) => isValidLngLat(lng, lat)))) {
        const ring = rings.reduce((a, b) => (computePolygonAreaKm2(b) > computePolygonAreaKm2(a) ? b : a));
        const center = computePolygonCenter(ring);
        record[contourKey] = ring.map(([lng, lat]) => [lat, lng]);
        point = [center.lng, center.lat];
      }
    }
    if (point && isValidLngLat(point[0], point[1])) {
      record[latKey] = point[1];
      record[lngKey] = point[0];
    }
    return record;
  });
}
