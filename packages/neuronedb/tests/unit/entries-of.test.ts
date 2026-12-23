// entriesOf : les entrées du CSR de plusieurs nœuds (voisin, date, sens), égales au relevé brut sur
// l'état courant (segments, delta, arêtes déplacées ou supprimées, arêtes sans date, boucles, fenêtres
// qui coupent une suite de dates égales), par date croissante ; limite, plafond et refus.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc } from '../../src/engine';
import { ENTRIES_MAX, ENTRIES_REQUESTS_MAX, UNDATED } from '../../src/shared';
import { MemoryDir } from '../../src/storage/fs';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 17 + 3) & 0xff);
type Direction = 'out' | 'in' | 'both';
type Entry = { nbr: string; at: number | null; out: number };

/** Entrées de `id` dans la fenêtre, comme entriesOf les range : date (sans date à la fin), voisin, partantes d'abord. */
function brute(model: Map<string, Doc>, id: string, w: [number, number] | null, direction: Direction): Entry[] {
  const out: Entry[] = [];
  for (const d of model.values()) {
    const from = d.from as string;
    const to = d.to as string;
    if (from !== id && to !== id) continue;
    const at = d.at as number | undefined;
    if (w !== null && (at === undefined || at < w[0] || at > w[1])) continue;
    // Une boucle (from = to = id) : une seule entrée, partante
    const leaving = from === id;
    if (direction !== 'both' && leaving !== (direction === 'out')) continue;
    out.push({ nbr: leaving ? to : from, at: at ?? null, out: leaving ? 1 : 0 });
  }
  const key = (e: Entry) => e.at ?? UNDATED;
  return out.sort((a, b) => key(a) - key(b) || (a.nbr < b.nbr ? -1 : a.nbr > b.nbr ? 1 : 0) || b.out - a.out);
}

/** La requête i d'un résultat d'entriesOf, en objets. */
function entriesAt(r: { nbr: string[]; at: (number | null)[]; out: Uint8Array; starts: Uint32Array }, i: number): Entry[] {
  const list: Entry[] = [];
  for (let k = r.starts[i]!; k < r.starts[i + 1]!; k++) list.push({ nbr: r.nbr[k]!, at: r.at[k]!, out: r.out[k]! });
  return list;
}

describe('entriesOf', () => {
  for (const key of [null, KEY]) {
    it(`${key === null ? 'en clair' : 'chiffré'} : égal au relevé brut, segments, delta, masques, fenêtres et sens compris`, async () => {
      const rng = createRng('entries-of', String(key === null));
      const db = await Engine.open(new MemoryDir(), { key, deltaMaxRows: 200, maxSegments: 3, cacheBytes: 1 << 20 });
      await db.ensureCollection('calls', { edges: DEFAULT_EDGE_FIELDS });
      const model = new Map<string, Doc>();
      // Peu de dates distinctes : beaucoup d'arêtes à une même date, qu'une borne de fenêtre coupe
      const make = (id: string): Doc => {
        const d: Doc = { id, from: `n${randInt(rng, 12)}`, to: `n${randInt(rng, 12)}` };
        if (randInt(rng, 10) > 0) d.at = -500 + randInt(rng, 100) * 10;
        return d;
      };
      for (let round = 0; round < 10; round++) {
        const docs = Array.from({ length: 150 }, () => make(`c${randInt(rng, 1500)}`));
        await db.putMany('calls', docs);
        for (const d of docs) model.set(d.id, d);
        const gone = Array.from({ length: 15 }, () => `c${randInt(rng, 1500)}`);
        await db.deleteMany('calls', gone);
        for (const id of gone) model.delete(id);
        const windows: ([number, number] | null)[] = [null, [-200, 200], [100, 100]];
        for (let k = 0; k < 3; k++) {
          const a = -600 + randInt(rng, 120) * 10;
          windows.push([a, a + randInt(rng, 50) * 10]);
        }
        // Plusieurs requêtes par appel, le même nœud plusieurs fois, un nœud absent
        const requests = ['n0', 'n3', 'n11', 'absent', 'n3'].flatMap((id) => windows.map((w) => ({ id, w })));
        for (const direction of ['both', 'out', 'in'] as const) {
          const got = await db.entriesOf('calls', requests.map(({ id, w }) => (w === null ? { id } : { id, window: w })), { direction });
          expect(got.starts.length).toBe(requests.length + 1);
          requests.forEach(({ id, w }, i) => {
            expect(entriesAt(got, i)).toEqual(brute(model, id, w, direction));
            expect(got.truncated[i]).toBe(0);
          });
        }
      }
      expect(db.stats().collections.calls!.segments).toBeGreaterThan(1);
      db.close();
    });
  }

  it('limite par requête : les premières par date, truncated', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('calls', { edges: DEFAULT_EDGE_FIELDS });
    await db.putMany('calls', Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, from: 'a', to: `b${i % 10}`, at: 100 - i })));
    await db.putMany('calls', [{ id: 'u', from: 'b1', to: 'a' }]);
    const r = await db.entriesOf('calls', [{ id: 'a' }, { id: 'b1' }, { id: 'a', window: [80, 90] }], { limit: 3 });
    expect(entriesAt(r, 0)).toEqual([
      { nbr: 'b9', at: 71, out: 1 },
      { nbr: 'b8', at: 72, out: 1 },
      { nbr: 'b7', at: 73, out: 1 },
    ]);
    expect(entriesAt(r, 1)).toEqual([
      { nbr: 'a', at: 79, out: 0 },
      { nbr: 'a', at: 89, out: 0 },
      { nbr: 'a', at: 99, out: 0 },
    ]);
    expect(Array.from(r.truncated)).toEqual([1, 1, 1]);
    // Sans limite atteinte : l'arête sans date à la fin
    const all = await db.entriesOf('calls', [{ id: 'b1' }], { direction: 'out' });
    expect(entriesAt(all, 0)).toEqual([{ nbr: 'a', at: null, out: 1 }]);
    expect(all.truncated[0]).toBe(0);
    db.close();
  });

  it('plafond par appel, refus', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('calls', { edges: DEFAULT_EDGE_FIELDS });
    await db.putMany('calls', Array.from({ length: 1000 }, (_, i) => ({ id: `c${i}`, from: 'a', to: `b${i}`, at: i })));
    // 1 001 requêtes de 1 000 entrées : plus de 1 000 000 à rendre
    const many = Array.from({ length: ENTRIES_MAX / 1000 + 1 }, () => ({ id: 'a' }));
    await expect(db.entriesOf('calls', many, { limit: 1000 })).rejects.toMatchObject({ code: 'INVALID' });
    // Juste au plafond : servi
    const r = await db.entriesOf('calls', many.slice(1), { limit: 1000 });
    expect(r.nbr.length).toBe(ENTRIES_MAX);
    await expect(db.entriesOf('calls', Array.from({ length: ENTRIES_REQUESTS_MAX + 1 }, () => ({ id: 'z' })))).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.entriesOf('calls', [{ id: 'a', window: [5, 1] }])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.entriesOf('calls', [{ id: 3 as never }])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.entriesOf('calls', [{ id: 'a' }], { direction: 'up' as never })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.entriesOf('calls', [{ id: 'a' }], { limit: 0 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.entriesOf('calls', [{ id: 'a' }], { limit: ENTRIES_MAX + 1 })).rejects.toMatchObject({ code: 'INVALID' });
    await db.ensureCollection('docs');
    await expect(db.entriesOf('docs', [{ id: 'a' }])).rejects.toMatchObject({ code: 'INVALID' });
    expect(await db.entriesOf('calls', [])).toEqual({ nbr: [], at: [], out: new Uint8Array(0), starts: Uint32Array.of(0), truncated: new Uint8Array(0) });
    db.close();
  });
});
