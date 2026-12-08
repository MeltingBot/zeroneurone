// Index géographique (ensureGeoIndex) et condition near.
// - Recouvrement du cercle (nearCover) : tout point à au plus km du centre est dans un bloc gardé, y
//   compris au bord exact, près des pôles, de l'antiméridien, et pour des coordonnées hors bornes.
// - Une base avec l'index et une sans, mêmes écritures (segments, delta, retouches, suppressions,
//   compaction, réouverture) : requêtes aléatoires, mêmes ids que l'évaluation directe.
// - Réponse exacte (sans relire les documents), index lu (espion), formes servies et non servies.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRng, randInt, type Rng } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc } from '../../src/engine';
import { compileQuery, haversineKm, matches, type QueryExpr } from '../../src/planner/query';
import { MemoryDir } from '../../src/storage/fs';
import { PointIndex } from '../../src/storage/points';
import { nearCover } from '../../src/indexes/spatial/geo';

const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[randInt(rng, xs.length)]!;
const uniform = (rng: Rng) => randInt(rng, 1_000_000) / 1_000_000;

afterEach(() => vi.restoreAllMocks());

/** Point uniforme sur la sphère, ou près d'un pôle, ou de l'antiméridien. */
function spherePoint(rng: Rng): { lat: number; lng: number } {
  switch (randInt(rng, 4)) {
    case 0:
      return { lat: pick(rng, [90, -90, 89.9999, -89.9999]), lng: uniform(rng) * 360 - 180 };
    case 1:
      return { lat: uniform(rng) * 180 - 90, lng: pick(rng, [180, -180, 179.9999, -179.9999]) };
    default:
      return { lat: (Math.asin(2 * uniform(rng) - 1) * 180) / Math.PI, lng: uniform(rng) * 360 - 180 };
  }
}

describe('index géographique', () => {
  it('recouvrement : tout point à au plus km du centre est dans un bloc gardé (bords, pôles, antiméridien)', () => {
    const rng = createRng('geo', 'cover');
    const radii = [0, 1e-6, 0.5, 5, 100, 2000, 9999, 10_008, 15_000, 20_015, 25_000];
    let inside = 0;
    for (let n = 0; n < 4000; n++) {
      const c = spherePoint(rng);
      const p = spherePoint(rng);
      // Au bord exact : le rayon est la distance du point
      const km = randInt(rng, 3) === 0 ? haversineKm(c.lat, c.lng, p.lat, p.lng) : pick(rng, radii);
      const touch = nearCover(c.lat, c.lng, km)!;
      expect(touch).not.toBeNull();
      if (haversineKm(c.lat, c.lng, p.lat, p.lng) <= km) {
        inside++;
        expect(touch(p.lat, p.lat, p.lng, p.lng), JSON.stringify({ c, p, km })).toBe(true);
      }
      // Points voisins sur le méridien et le parallèle du centre, au rayon exact
      for (const q of [
        { lat: Math.min(90, c.lat + (km / 6371) * (180 / Math.PI)), lng: c.lng },
        { lat: Math.max(-90, c.lat - (km / 6371) * (180 / Math.PI)), lng: c.lng },
      ]) {
        const r = haversineKm(c.lat, c.lng, q.lat, q.lng);
        if (r <= km) expect(nearCover(c.lat, c.lng, r)!(q.lat, q.lat, q.lng, q.lng), JSON.stringify({ c, q, r })).toBe(true);
      }
    }
    expect(inside).toBeGreaterThan(1000);
    // Coordonnées hors bornes : le bloc est gardé ; centre hors bornes : pas de plan
    expect(nearCover(45, 4, 5)!(95, 95, 4, 4)).toBe(true);
    expect(nearCover(45, 4, 5)!(45, 45, 190, 190)).toBe(true);
    expect(nearCover(95, 4, 5)).toBeNull();
    // Assez étroit : 5 km à 45° de latitude, un bloc à 1° est écarté ; près de 180°, les deux côtés
    expect(nearCover(45, 4, 5)!(45, 45, 5, 5)).toBe(false);
    expect(nearCover(0, 179.99, 5)!(0, 0, -179.99, -179.99)).toBe(true);
    expect(nearCover(0, 179.99, 5)!(0, 0, 179.5, 179.5)).toBe(false);
  });

  it('avec ou sans index, à travers vidages, compactions et réouverture : les ids de l’évaluation directe, sans relire les documents', async () => {
    const rng = createRng('geo', 'planner');
    const opts = { deltaMaxRows: 60, maxSegments: 3, cacheBytes: 1 << 20 };
    const dir = new MemoryDir();
    let indexed = await Engine.open(dir, opts);
    const plain = await Engine.open(new MemoryDir(), opts);
    await indexed.ensureCollection('c');
    await plain.ensureCollection('c');
    const centres = [{ lat: 45.5, lng: 4.8 }, { lat: 0.01, lng: 179.99 }, { lat: 89.99, lng: 10 }, { lat: -33.9, lng: 18.4 }];
    const near = () => {
      const c = pick(rng, centres);
      const lng = c.lng + (uniform(rng) - 0.5) * 0.2;
      // Longitude ramenée dans [-180, 180) : l'antiméridien des deux côtés
      return { lat: Math.min(90, c.lat + (uniform(rng) - 0.5) * 0.2), lng: ((((lng + 180) % 360) + 360) % 360) - 180 };
    };
    const geo = (): never => {
      switch (randInt(rng, 8)) {
        case 0:
          return null as never;
        case 1:
          return { type: 'polygon', center: near() } as never; // une zone : son centre, par le repli
        case 2:
          return [near(), near()] as never; // une liste de points
        case 3:
          return { lat: '45.5', lng: 4.8 } as never; // latitude en texte : pas un point
        case 4:
          return { lat: 95, lng: 190 } as never; // hors bornes
        default:
          return { type: 'point', ...near() } as never;
      }
    };
    const doc = (id: string): Doc => ({
      id,
      ...(randInt(rng, 6) > 0 ? { geo: geo() } : {}),
      ...(randInt(rng, 3) === 0 ? { events: Array.from({ length: randInt(rng, 3) }, () => (randInt(rng, 2) === 0 ? { geo: near() } : { geo: { center: near() } })) } : {}),
      n: randInt(rng, 5),
    });
    const GEO = { fallback: ['geo.center'] };
    const EVENTS = { pick: { take: ['geo.center', 'geo'] } };
    await indexed.ensureIndex('c', 'n');
    const visits = vi.spyOn(PointIndex.prototype, 'visit');
    const reads = vi.spyOn(Engine.prototype, 'getMany');
    const model = new Map<string, Doc>();
    let used = 0;
    for (let round = 0; round < 8; round++) {
      if (round === 2) {
        await indexed.ensureGeoIndex('c', 'geo', GEO);
        await indexed.ensureGeoIndex('c', 'events', EVENTS);
      }
      if (round === 5) {
        indexed.close();
        indexed = await Engine.open(dir, opts);
      }
      if (round === 6) await indexed.compact('c');
      const docs = Array.from({ length: 80 }, () => doc(`d${String(randInt(rng, 300)).padStart(3, '0')}`));
      const gone = Array.from({ length: 8 }, () => `d${String(randInt(rng, 300)).padStart(3, '0')}`);
      const late = Array.from({ length: 6 }, () => doc(`d${String(randInt(rng, 300)).padStart(3, '0')}`));
      for (const db of [indexed, plain]) {
        await db.putMany('c', docs);
        await db.deleteMany('c', gone);
        await db.putMany('c', late);
      }
      for (const d of docs) model.set(d.id, d);
      for (const id of gone) model.delete(id);
      for (const d of late) model.set(d.id, d);
      for (let k = 0; k < 40; k++) {
        const c = near();
        // Rayon : quelconque, ou la distance exacte d'un point présent (au bord)
        const any = [...model.values()].find((d) => d.geo && typeof d.geo === 'object' && !Array.isArray(d.geo) && typeof (d.geo as { lat?: unknown }).lat === 'number') as { geo: { lat: number; lng: number } } | undefined;
        const km = any && randInt(rng, 3) === 0 ? haversineKm(c.lat, c.lng, any.geo.lat, any.geo.lng) : pick(rng, [0.5, 3, 12, 40, 30_000]);
        const leaf: QueryExpr = randInt(rng, 3) === 0 ? { path: 'events', ...EVENTS, op: 'near', value: [c.lat, c.lng, km] } : { path: 'geo', ...GEO, op: 'near', value: [c.lat, c.lng, km] };
        const e: QueryExpr = pick(rng, [leaf, leaf, { not: leaf }, { and: [leaf, { path: 'n', op: 'eq', value: randInt(rng, 5) }] }]);
        const want = [...model.values()].filter((d) => matches(d, compileQuery(e))).map((d) => d.id).sort();
        visits.mockClear();
        reads.mockClear();
        // Centre tiré hors des bornes (longitude au-delà de 180) : non planifié, relu sans l'option
        const first = await indexed.query('c', e, { limit: 10_000, indexOnly: round >= 2 });
        const served = first.unplanned !== true;
        const got = served ? first : await indexed.query('c', e, { limit: 10_000 });
        expect(got.ids, JSON.stringify(e)).toEqual(want);
        if (round >= 2 && served) {
          used += visits.mock.calls.length;
          expect(reads.mock.calls.length, JSON.stringify(e)).toBe(0); // réponse exacte : aucun document relu
        }
        expect((await plain.query('c', e, { limit: 10_000 })).ids).toEqual(want);
      }
    }
    expect(used).toBeGreaterThan(100);
    expect(indexed.stats().collections.c!.segments).toBeGreaterThan(1);
    indexed.close();
    plain.close();
  });

  it('formes servies et non servies ; centre hors bornes ; déclarations refusées', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
    await db.ensureGeoIndex('c', 'geo', { fallback: ['geo.center'] });
    await db.putMany('c', [{ id: 'a', geo: { lat: 45.5, lng: 4.8 } }, { id: 'b', geo: { center: { lat: 45.51, lng: 4.8 } } }, { id: 'c', geo: [{ lat: 0, lng: 0 }, { lat: 45.5, lng: 4.81 }] }]);
    await db.flush();
    const visits = vi.spyOn(PointIndex.prototype, 'visit');
    expect((await db.query('c', { path: 'geo', fallback: ['geo.center'], op: 'near', value: [45.5, 4.8, 2] })).ids).toEqual(['a', 'b', 'c']);
    expect(visits).toHaveBeenCalled();
    visits.mockClear();
    // Sans le repli : une autre expression, pas servie
    expect(await db.query('c', { path: 'geo', op: 'near', value: [45.5, 4.8, 2] }, { indexOnly: true })).toMatchObject({ unplanned: true });
    expect((await db.query('c', { path: 'geo', op: 'near', value: [45.5, 4.8, 2] })).ids).toEqual(['a', 'c']);
    expect(visits).not.toHaveBeenCalled();
    // Centre hors bornes : pas de plan
    expect(await db.query('c', { path: 'geo', fallback: ['geo.center'], op: 'near', value: [95, 4.8, 2] }, { indexOnly: true })).toMatchObject({ unplanned: true });
    await expect(db.ensureGeoIndex('c', 'x', { keyed: 'k' } as never)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureGeoIndex('c', 'x', { cast: ['text'] } as never)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureGeoIndex('e', 'from')).rejects.toMatchObject({ code: 'INVALID' });
    expect(await db.dropIndex('c', 'geo', { fallback: ['geo.center'], kind: 'geo' })).toBe(true);
    expect(db.collections().find((x) => x.name === 'c')!.indexes).toEqual([]);
    db.close();
  });
});
