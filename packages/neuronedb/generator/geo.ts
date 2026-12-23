import { normal, type Rng } from './rng';

export interface LatLon {
  lat: number;
  lon: number;
}

const KM_PER_DEG_LAT = 111.32;

/** Agglomérations simulées : centre, étalement (écart type en km), poids. */
export const URBAN_CENTERS: readonly { center: LatLon; sdKm: number; weight: number }[] = [
  { center: { lat: 45.76, lon: 4.84 }, sdKm: 4, weight: 0.6 },
  { center: { lat: 45.7, lon: 5.0 }, sdKm: 2.5, weight: 0.25 },
  { center: { lat: 45.85, lon: 4.75 }, sdKm: 2, weight: 0.15 },
];

/** Lieu de rendez-vous du réseau caché (vérité de terrain). */
export const MEETING_SPOT: LatLon = { lat: 45.7062, lon: 4.9871 };

export function offsetMeters(p: LatLon, dxMeters: number, dyMeters: number): LatLon {
  const dLat = dyMeters / 1000 / KM_PER_DEG_LAT;
  const dLon = dxMeters / 1000 / (KM_PER_DEG_LAT * Math.cos((p.lat * Math.PI) / 180));
  return { lat: p.lat + dLat, lon: p.lon + dLon };
}

export function jitter(rng: Rng, p: LatLon, sdMeters: number): LatLon {
  return offsetMeters(p, normal(rng) * sdMeters, normal(rng) * sdMeters);
}

export function haversineMeters(a: LatLon, b: LatLon): number {
  const R = 6_371_008.8;
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}
