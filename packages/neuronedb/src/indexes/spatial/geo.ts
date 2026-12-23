// Rectangles qui couvrent un cercle sur la sphère (condition `near`, index géographique) : sert seulement
// à écarter des blocs de points, chaque point gardé étant ensuite jugé par la distance elle-même. Sûr :
// tout point à au plus `km` du centre (distance de haversine, rayon 6371 km, celle de `near`) est dans un
// rectangle rendu, avec une marge.

const EARTH_RADIUS_KM = 6371;
const deg = (r: number) => (r * 180) / Math.PI;
const rad = (d: number) => (d * Math.PI) / 180;

/**
 * Test d'un bloc (rectangle englobant exact de ses points : minY, maxY en latitude, minX, maxX en
 * longitude) : vrai s'il peut contenir un point à au plus `km` de (lat0, lng0). Un bloc dont un point
 * sort de [-90, 90] × [-180, 180] est toujours gardé (la distance de haversine y reste définie, le
 * rectangle non). null : centre hors de ces bornes, pas de plan.
 */
export function nearCover(lat0: number, lng0: number, km: number): ((minY: number, maxY: number, minX: number, maxX: number) => boolean) | null {
  if (!(Math.abs(lat0) <= 90) || !(Math.abs(lng0) <= 180) || !(km >= 0)) return null;
  const outside = (minY: number, maxY: number, minX: number, maxX: number) => maxY > 90 || minY < -90 || maxX > 180 || minX < -180;
  const d = km / EARTH_RADIUS_KM;
  // Un quart du globe ou plus : tous les blocs (la distance juge chaque point)
  if (d >= Math.PI / 2) return () => true;
  const dd = deg(d) * (1 + 1e-9) + 1e-9;
  const lo = lat0 - dd;
  const hi = lat0 + dd;
  // Un pôle dans le cercle : toutes les longitudes
  if (hi >= 90 || lo <= -90) {
    const a = Math.max(-90, lo);
    const b = Math.min(90, hi);
    return (minY, maxY, minX, maxX) => outside(minY, maxY, minX, maxX) || (maxY >= a && minY <= b);
  }
  // Plus grande largeur en longitude du cercle (pas à la latitude du centre)
  const s = Math.sin(rad(dd)) / Math.cos(rad(lat0));
  const dl = s >= 1 ? 180 : deg(Math.asin(s)) * (1 + 1e-9) + 1e-9;
  const ranges: [number, number][] =
    dl >= 180
      ? [[-180, 180]]
      : lng0 - dl < -180
        ? [[lng0 - dl + 360, 180], [-180, lng0 + dl]]
        : lng0 + dl > 180
          ? [[lng0 - dl, 180], [-180, lng0 + dl - 360]]
          : [[lng0 - dl, lng0 + dl]];
  return (minY, maxY, minX, maxX) => outside(minY, maxY, minX, maxX) || (maxY >= lo && minY <= hi && ranges.some(([a, b]) => maxX >= a && minX <= b));
}
