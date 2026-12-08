// contacts : les correspondants d'un nœud, avec le nombre d'arêtes et la première et la dernière date,
// égaux au comptage brut sur l'état courant (segments, delta, arêtes déplacées ou supprimées, arêtes
// sans date, fenêtres).

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 17 + 3) & 0xff);
type Side = { count: number; first: number | null; last: number | null };
type Contact = Side & { id: string; out: Side; in: Side };

function brute(model: Map<string, Doc>, id: string, w: [number, number] | null): Contact[] {
  type Acc = { count: number; first: number; last: number };
  const acc = (): Acc => ({ count: 0, first: Infinity, last: -Infinity });
  const side = (a: Acc): Side => ({ count: a.count, first: Number.isFinite(a.first) ? a.first : null, last: Number.isFinite(a.last) ? a.last : null });
  const per = new Map<string, { both: Acc; out: Acc; in: Acc }>();
  for (const d of model.values()) {
    const from = d.from as string;
    const to = d.to as string;
    if (from !== id && to !== id) continue;
    const at = d.at as number | undefined;
    if (w !== null && (at === undefined || at < w[0] || at > w[1])) continue;
    // Une boucle (from = to = id) : une seule arête, partante
    const out = from === id;
    const v = out ? to : from;
    let s = per.get(v);
    if (s === undefined) per.set(v, (s = { both: acc(), out: acc(), in: acc() }));
    for (const a of [s.both, out ? s.out : s.in]) {
      a.count++;
      if (at !== undefined) {
        a.first = Math.min(a.first, at);
        a.last = Math.max(a.last, at);
      }
    }
  }
  return [...per]
    .map(([v, s]) => ({ id: v, ...side(s.both), out: side(s.out), in: side(s.in) }))
    .sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function bruteHistogram(model: Map<string, Doc>, id: string, w: [number, number] | null, buckets: number, direction: 'out' | 'in' | 'both' = 'both') {
  const times: number[] = [];
  let undated = 0;
  for (const d of model.values()) {
    if (d.from !== id && d.to !== id) continue;
    const out = d.from === id;
    if (direction !== 'both' && out !== (direction === 'out')) continue;
    const at = d.at as number | undefined;
    if (at === undefined) {
      if (w === null) undated++;
      continue;
    }
    if (w !== null && (at < w[0] || at > w[1])) continue;
    times.push(at);
  }
  const from = w !== null ? w[0] : times.length ? Math.min(...times) : 0;
  const to = w !== null ? w[1] : times.length ? Math.max(...times) : 0;
  const counts = new Uint32Array(buckets);
  const span = to - from;
  for (const t of times) counts[span > 0 ? Math.min(buckets - 1, Math.floor(((t - from) / span) * buckets)) : 0]!++;
  return { from, to, counts, undated };
}

describe('contacts', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : égal au comptage brut, segments, delta, masques et fenêtres compris`, async () => {
      const rng = createRng('contacts', String(key === null));
      const db = await Engine.open(new MemoryDir(), { key, deltaMaxRows: 200, maxSegments: 3, cacheBytes: 1 << 20 });
      await db.ensureCollection('calls', { edges: DEFAULT_EDGE_FIELDS });
      const model = new Map<string, Doc>();
      const make = (id: string): Doc => {
        const d: Doc = { id, from: `n${randInt(rng, 12)}`, to: `n${randInt(rng, 12)}` };
        if (randInt(rng, 10) > 0) d.at = -5000 + randInt(rng, 10_000);
        return d;
      };
      for (let round = 0; round < 10; round++) {
        const docs = Array.from({ length: 150 }, () => make(`c${randInt(rng, 1500)}`));
        await db.putMany('calls', docs);
        for (const d of docs) model.set(d.id, d);
        const gone = Array.from({ length: 15 }, () => `c${randInt(rng, 1500)}`);
        await db.deleteMany('calls', gone);
        for (const id of gone) model.delete(id);
        for (const node of ['n0', 'n3', 'n11', 'absent']) {
          for (const w of [null, [-1000, 2000] as [number, number]]) {
            const got = await db.contacts('calls', node, w === null ? {} : { window: w });
            const want = brute(model, node, w);
            expect(got.total).toBe(want.length);
            expect(got.contacts).toEqual(want);
            for (const buckets of [1, 7]) {
              for (const direction of ['both', 'out', 'in'] as const) {
                const h = await db.histogram('calls', node, { buckets, direction, ...(w === null ? {} : { window: w }) });
                expect(h).toEqual(bruteHistogram(model, node, w, buckets, direction));
              }
            }
          }
        }
      }
      expect(db.stats().collections.calls!.segments).toBeGreaterThan(1);
      db.close();
    });
  }

  it('limite, refus', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('calls', { edges: DEFAULT_EDGE_FIELDS });
    await db.putMany('calls', Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, from: 'a', to: `b${i % 10}`, at: i })));
    const r = await db.contacts('calls', 'a', { limit: 3 });
    expect(r.total).toBe(10);
    expect(r.contacts.map((c) => c.count)).toEqual([3, 3, 3]);
    const none = { count: 0, first: null, last: null };
    expect(r.contacts[0]).toEqual({ id: 'b0', count: 3, first: 0, last: 20, out: { count: 3, first: 0, last: 20 }, in: none });
    expect((await db.contacts('calls', 'b0')).contacts).toEqual([{ id: 'a', count: 3, first: 0, last: 20, out: none, in: { count: 3, first: 0, last: 20 } }]);
    await expect(db.histogram('calls', 'a', { buckets: 2, direction: 'up' as never })).rejects.toMatchObject({ code: 'INVALID' });
    await db.ensureCollection('docs');
    await expect(db.contacts('docs', 'a')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.contacts('calls', 'a', { limit: 0 })).rejects.toMatchObject({ code: 'INVALID' });
    expect(await db.histogram('calls', 'a', { buckets: 3 })).toEqual({ from: 0, to: 29, counts: Uint32Array.from([10, 10, 10]), undated: 0 });
    expect(await db.histogram('calls', 'absent', { buckets: 2 })).toEqual({ from: 0, to: 0, counts: new Uint32Array(2), undated: 0 });
    await expect(db.histogram('calls', 'a', { buckets: 0 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.histogram('calls', 'a', { buckets: 10_001 })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
