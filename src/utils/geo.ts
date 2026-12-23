import type { GeoData, GeoPoint, GeoPolygon } from '../types';

export function isGeoPoint(geo: GeoData | null | undefined): geo is GeoPoint {
  return !!geo && geo.type === 'point';
}

/**
 * Parse a pasted GPS string in decimal degrees into a lat/lng pair, so a single
 * paste like "46.603354, 1.888334" fills both fields at once. Accepts comma,
 * semicolon or whitespace separators, an optional degree sign, and an optional
 * N/S/E/W cardinal per value ("46.6N 1.8E"). Decimal separator is the dot.
 * Returns null when the text doesn't contain a valid pair (e.g. a single number),
 * letting callers fall back to default paste behaviour.
 */
export function parseLatLngPair(text: string): { lat: number; lng: number } | null {
  if (!text) return null;
  const re = /([+-]?\d+(?:\.\d+)?)\s*°?\s*([NSEWnsew])?/g;
  const nums: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null && nums.length < 2) {
    let v = parseFloat(m[1]);
    if (Number.isNaN(v)) continue;
    const card = m[2]?.toUpperCase();
    if (card === 'S' || card === 'W') v = -Math.abs(v);
    else if (card === 'N' || card === 'E') v = Math.abs(v);
    nums.push(v);
  }
  if (nums.length < 2) return null;
  const [lat, lng] = nums;
  if (!isValidLngLat(lng, lat)) return null;
  return { lat, lng };
}

/** True when lng/lat are WGS 84 degrees MapLibre accepts */
export function isValidLngLat(lng: unknown, lat: unknown): boolean {
  return typeof lng === 'number' && typeof lat === 'number' &&
    Number.isFinite(lng) && Number.isFinite(lat) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

/** True when every coordinate of a point or zone is in WGS 84 range */
export function isGeoInRange(geo: GeoData): boolean {
  if (isGeoPoint(geo)) return isValidLngLat(geo.lng, geo.lat);
  return isValidLngLat(geo.center?.lng, geo.center?.lat) &&
    Array.isArray(geo.coordinates) &&
    geo.coordinates.every(c => Array.isArray(c) && isValidLngLat(c[0], c[1]));
}

export function isGeoPolygon(geo: GeoData | null | undefined): geo is GeoPolygon {
  return !!geo && geo.type === 'polygon';
}

/** Get the center coordinates for any GeoData (point position or polygon centroid) */
export function getGeoCenter(geo: GeoData): { lat: number; lng: number } {
  if (isGeoPoint(geo)) {
    return { lat: geo.lat, lng: geo.lng };
  }
  return geo.center;
}

/** Compute centroid of a polygon from its coordinate array */
export function computePolygonCenter(coordinates: [number, number][]): { lat: number; lng: number } {
  const n = coordinates.length;
  if (n === 0) return { lat: 0, lng: 0 };
  const sum = coordinates.reduce(
    (acc, [lng, lat]) => ({ lat: acc.lat + lat, lng: acc.lng + lng }),
    { lat: 0, lng: 0 }
  );
  return { lat: sum.lat / n, lng: sum.lng / n };
}

/** GeoJSON ring without its closing point (last = first), as ZN stores polygons */
export function openRing(ring: [number, number][]): [number, number][] {
  const n = ring.length;
  return n > 1 && ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1]
    ? ring.slice(0, -1)
    : ring;
}

/** Approximate area in km² (Shoelace formula on equirectangular projection), unrounded: see formatAreaKm2 */
export function computePolygonAreaKm2(coordinates: [number, number][]): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const n = coordinates.length;
  if (n < 3) return 0;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [lng1, lat1] = coordinates[i];
    const [lng2, lat2] = coordinates[j];
    area += toRad(lng2 - lng1) * (2 + Math.sin(toRad(lat1)) + Math.sin(toRad(lat2)));
  }
  return (Math.abs(area) * 6371 * 6371) / 2;
}

/** An area to show, in km² to three decimals (0.312: 312 000 m²) */
export function formatAreaKm2(km2: number): string {
  return km2.toFixed(3);
}

/**
 * Find the closest point on a polygon boundary to a target [lng, lat].
 * Returns [lng, lat] on the edge of the polygon.
 */
export function closestPointOnPolygon(
  coordinates: [number, number][],
  target: [number, number]
): [number, number] {
  let bestDist = Infinity;
  let best: [number, number] = coordinates[0] || target;
  const n = coordinates.length;

  for (let i = 0; i < n; i++) {
    const a = coordinates[i];
    const b = coordinates[(i + 1) % n];
    const p = closestPointOnSegment(a, b, target);
    const d = (p[0] - target[0]) ** 2 + (p[1] - target[1]) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best;
}

function closestPointOnSegment(
  a: [number, number], b: [number, number], p: [number, number]
): [number, number] {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return a;
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
  t = Math.max(0, Math.min(1, t));
  return [a[0] + t * dx, a[1] + t * dy];
}

/** Point-in-polygon test (ray casting algorithm). Coordinates are [lng, lat]. */
export function pointInPolygon(coordinates: [number, number][], point: [number, number]): boolean {
  const [px, py] = point;
  const n = coordinates.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = coordinates[i];
    const [xj, yj] = coordinates[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Generate a circle polygon approximation around a center point */
export function generateCirclePolygon(
  center: [number, number],
  radiusKm: number,
  segments = 36
): [number, number][] {
  const [cLng, cLat] = center;
  const latRad = (cLat * Math.PI) / 180;
  // 1 degree of latitude ≈ 111.32 km
  const dLat = radiusKm / 111.32;
  const dLng = radiusKm / (111.32 * Math.cos(latRad));
  const coords: [number, number][] = [];
  for (let i = 0; i < segments; i++) {
    const angle = (2 * Math.PI * i) / segments;
    coords.push([cLng + dLng * Math.cos(angle), cLat + dLat * Math.sin(angle)]);
  }
  return coords;
}

/** Generate a square polygon around a center point */
export function generateSquarePolygon(
  center: [number, number],
  halfSideKm: number
): [number, number][] {
  const [cLng, cLat] = center;
  const latRad = (cLat * Math.PI) / 180;
  const dLat = halfSideKm / 111.32;
  const dLng = halfSideKm / (111.32 * Math.cos(latRad));
  return [
    [cLng - dLng, cLat + dLat], // top-left
    [cLng + dLng, cLat + dLat], // top-right
    [cLng + dLng, cLat - dLat], // bottom-right
    [cLng - dLng, cLat - dLat], // bottom-left
  ];
}

/**
 * Normalize legacy geo format ({ lat, lng } without type) to GeoPoint.
 * Used during import and migration.
 */
export function normalizeGeo(raw: unknown): GeoData | null {
  if (!raw || typeof raw !== 'object') return null;
  const geo = raw as { type?: unknown; lat?: unknown; lng?: unknown; altitude?: unknown };
  if (geo.type === 'point' || geo.type === 'polygon') return raw as GeoData;
  // Legacy format: { lat, lng } without type discriminator
  if (typeof geo.lat === 'number' && typeof geo.lng === 'number') {
    return { type: 'point', lat: geo.lat, lng: geo.lng, ...(typeof geo.altitude === 'number' ? { altitude: geo.altitude } : {}) };
  }
  return null;
}

/** A circle of `radiusM` metres around a point, as a closed ring of [lng, lat] (64 sides). */
export function circleRing(lat: number, lng: number, radiusM: number): [number, number][] {
  const R = 6_371_000;
  const d = radiusM / R;
  const la = (lat * Math.PI) / 180;
  const lo = (lng * Math.PI) / 180;
  const ring: [number, number][] = [];
  for (let i = 0; i <= 64; i++) {
    const b = (2 * Math.PI * i) / 64;
    const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
    const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
    ring.push([(lo2 * 180) / Math.PI, (la2 * 180) / Math.PI]);
  }
  return ring;
}

/** The convex hull of points [lng, lat] (monotone chain), counter-clockwise, not closed. */
export function convexHull(points: readonly [number, number][]): [number, number][] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length <= 2) return pts;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}
