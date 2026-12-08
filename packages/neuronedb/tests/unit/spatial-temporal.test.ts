// Index de points (inBox) et d'intervalles (inWindow), contre le modèle logique : chargement par lots,
// delta, vidages, fusion par niveaux, compaction, réouverture, retouches et suppressions.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc, type EngineOptions } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';
import type { Rect } from '../../src/storage/points';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 23 + 7) & 0xff);
const DAY = 86_400_000;

function element(rng: () => number, id: string): Doc {
  const d: Doc = { id, label: `e${id}` };
  const k = randInt(rng, 10);
  if (k > 0) d.position = { x: randInt(rng, 4000) - 2000, y: (randInt(rng, 4000) - 2000) / 3 }; // canevas, négatifs compris
  if (k === 1) d.position = { x: 'pas un nombre', y: 3 }; // ignoré
  if (k === 2) d.geo = { lng: -5 + randInt(rng, 1000) / 100, lat: 42 + randInt(rng, 900) / 100 };
  const t = randInt(rng, 6);
  if (t > 0) d.debut = 1_700_000_000_000 + DAY * randInt(rng, 400); // un sur six sans date
  if (t > 2) d.fin = (d.debut as number) + DAY * randInt(rng, 30); // période
  if (t === 5 && randInt(rng, 3) === 0) d.fin = (d.debut as number) - DAY; // fin antérieure : un instant
  return d;
}

const inRect = (d: Doc, r: Rect) => {
  const p = d.position as { x?: unknown; y?: unknown } | undefined;
  return typeof p?.x === 'number' && typeof p.y === 'number' && p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;
};
const overlaps = (d: Doc, w: [number, number]) => {
  if (typeof d.debut !== 'number') return false;
  const end = typeof d.fin === 'number' && d.fin >= d.debut ? d.fin : d.debut;
  return d.debut <= w[1] && end >= w[0];
};
const startKey = (d: Doc) => [d.debut as number, d.id] as const;

async function expectModel(db: Engine, model: Map<string, Doc>): Promise<void> {
  const rects: Rect[] = [
    { minX: -500, minY: -300, maxX: 700, maxY: 200 },
    { minX: -2000, minY: -2000, maxX: 2000, maxY: 2000 },
    { minX: 13, minY: -1, maxX: 13, maxY: 1 }, // dégénéré, bords compris
  ];
  for (const r of rects) {
    const got = await db.inBox('c', 'canevas', r, { limit: 100_000 });
    expect(got.truncated).toBe(false);
    expect(got.docs.map((d) => d.id).sort(), JSON.stringify(r)).toEqual([...model.values()].filter((d) => inRect(d, r)).map((d) => d.id).sort());
  }
  const want = [...model.values()].filter((d) => inRect(d, rects[1]!)).length;
  if (want > 10) {
    const page = await db.inBox('c', 'canevas', rects[1]!, { limit: 10 });
    expect(page.truncated).toBe(true);
    expect(page.docs).toHaveLength(10);
    for (const d of page.docs) expect(inRect(d, rects[1]!)).toBe(true);
  }
  const windows: [number, number][] = [
    [1_700_000_000_000 + 100 * DAY, 1_700_000_000_000 + 130 * DAY],
    [1_700_000_000_000 + 250 * DAY, 1_700_000_000_000 + 250 * DAY],
    [-Infinity, Infinity],
  ];
  for (const w of windows) {
    const expected = [...model.values()]
      .filter((d) => overlaps(d, w))
      .sort((a, b) => startKey(a)[0] - startKey(b)[0] || (a.id < b.id ? -1 : 1))
      .map((d) => d.id);
    const found: string[] = [];
    let after: string | null = null;
    do {
      const page: { docs: Doc[]; next: string | null } = await db.inWindow('c', 'periode', w, { limit: 17, after });
      found.push(...page.docs.map((d) => d.id));
      after = page.next;
    } while (after !== null);
    expect(found, JSON.stringify(w)).toEqual(expected);
  }
}

describe('Index de points et d’intervalles', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : inBox et inWindow identiques au modèle, à travers tout le cycle de vie`, async () => {
      const rng = createRng('spatial', key === null ? 'clair' : 'clé');
      const dir = new MemoryDir();
      const opts: EngineOptions = { key, blockBytes: 256, cacheBytes: 16_384, deltaMaxRows: 120, maxSegments: 3, bulkChunkDocs: 300 };
      let db = await Engine.open(dir, opts);
      await db.ensureCollection('c');
      await db.ensurePointIndex('c', 'canevas', { x: 'position.x', y: 'position.y' }); // avant le chargement
      const model = new Map<string, Doc>();
      const base = Array.from({ length: 1000 }, (_, i) => element(rng, `b${String(i).padStart(4, '0')}`));
      base.push({ id: 'bord', position: { x: -500, y: 200 }, debut: 1_700_000_000_000 + 130 * DAY }); // sur les bords
      base.push({ id: 'longue', debut: 1_700_000_000_000 - 3650 * DAY, fin: 1_700_000_000_000 + 3650 * DAY }); // vingt ans
      const l = await db.bulkLoad('c');
      await l.add(base);
      await l.commit();
      for (const d of base) model.set(d.id, d);
      await db.ensureIntervalIndex('c', 'periode', { start: 'debut', end: 'fin' }); // après le chargement
      await db.ensurePointIndex('c', 'carte', { x: 'geo.lng', y: 'geo.lat' });
      await expectModel(db, model);
      let fresh = 0;
      for (let round = 0; round < 6; round++) {
        const ids = [...model.keys()];
        // Nouveaux, retouches (positions et dates changent), suppressions.
        const puts = [...Array.from({ length: 50 }, () => element(rng, `n${fresh++}`)), ...Array.from({ length: 40 }, () => element(rng, ids[randInt(rng, ids.length)]!))];
        await db.putMany('c', puts);
        for (const d of puts) model.set(d.id, d);
        const now = [...model.keys()];
        const dels = Array.from({ length: 25 }, () => now[randInt(rng, now.length)]!);
        await db.deleteMany('c', dels);
        for (const id of dels) model.delete(id);
        await expectModel(db, model);
        if (round % 2 === 1) {
          db.close();
          db = await Engine.open(dir, opts);
          await expectModel(db, model);
        }
      }
      expect(db.stats().collections['c']!.segments).toBeGreaterThan(1);
      await db.compact('c');
      await expectModel(db, model);
      db.close();
      db = await Engine.open(dir, opts);
      await expectModel(db, model);
      const geo = await db.inBox('c', 'carte', { minX: -5, minY: 42, maxX: 0, maxY: 47 });
      expect(geo.docs.map((d) => d.id).sort()).toEqual(
        [...model.values()]
          .filter((d) => {
            const g = d.geo as { lng: number; lat: number } | undefined;
            return g !== undefined && g.lng >= -5 && g.lng <= 0 && g.lat >= 42 && g.lat <= 47;
          })
          .map((d) => d.id)
          .sort(),
      );
      db.close();
    }, 60_000); // blocs de 256 octets et petit cache, comme search : ~7 s seul, 30 s dépassées sous charge
  }

  it("collection d'arêtes : intervalles sur le champ at déclaré (timeline des liens)", async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 3 });
    await db.ensureCollection('liens', { edges: DEFAULT_EDGE_FIELDS });
    await db.ensureIntervalIndex('liens', 'quand', { start: 'at' });
    await db.putMany('liens', [
      { id: 'l1', from: 'A', to: 'B', at: 10 },
      { id: 'l2', from: 'B', to: 'C' }, // sans date
      { id: 'l3', from: 'A', to: 'C', at: 30 },
      { id: 'l4', from: 'C', to: 'D', at: 20 },
    ]);
    const ids = async (w: [number, number]) => (await db.inWindow('liens', 'quand', w)).docs.map((d) => d.id);
    expect(await ids([0, 25])).toEqual(['l1', 'l4']);
    await db.flush();
    await db.compact('liens');
    expect(await ids([0, 25])).toEqual(['l1', 'l4']);
    expect(await ids([-Infinity, Infinity])).toEqual(['l1', 'l4', 'l3']);
    db.close();
  });

  it('déclarations et requêtes invalides', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
    await db.ensurePointIndex('c', 'p', { x: 'a.x', y: 'a.y' });
    await db.ensurePointIndex('c', 'p', { x: 'a.x', y: 'a.y' }); // sans effet
    await expect(db.ensurePointIndex('c', 'p', { x: 'b.x', y: 'b.y' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensurePointIndex('e', 'p', { x: 'from', y: 'y' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureIntervalIndex('c', '', { start: 't' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.inBox('c', 'absent', { minX: 0, minY: 0, maxX: 1, maxY: 1 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.inBox('c', 'p', { minX: 2, minY: 0, maxX: 1, maxY: 1 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.inWindow('c', 'p', [0, 1])).rejects.toMatchObject({ code: 'INVALID' });
    expect((await db.inBox('c', 'p', { minX: 0, minY: 0, maxX: 1, maxY: 1 })).docs).toEqual([]);
    db.close();
  });
});
