// Images figées (export cohérent) : une image lue page par page reste égale à l'état de son ouverture,
// malgré les écritures, vidages et compactions faits entre deux pages ; les segments remplacés sont
// gardés tant qu'une image les lit, puis supprimés à sa libération.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc, type EngineOptions } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';
import { Manifest } from '../../src/storage/manifest';
import { segmentFileNames, type SegmentMeta } from '../../src/storage/segment';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 101) & 0xff);
const byId = (a: Doc, b: Doc) => (a.id < b.id ? -1 : 1);

async function referenced(dir: MemoryDir, key: Uint8Array | null): Promise<Set<string>> {
  const body = (await Manifest.open<{ journal: string | null; collections: Record<string, { segments: SegmentMeta[] }> }>(dir, key))!.body;
  const live = new Set(['manifest-0', 'manifest-1']);
  if (body.journal !== null) live.add(body.journal);
  for (const c of Object.values(body.collections)) {
    for (const s of c.segments) {
      for (const f of segmentFileNames(s)) live.add(f);
    }
  }
  return live;
}

describe('Images figées', () => {
  for (const key of [null, KEY]) {
    for (const edges of [false, true]) {
      it(`${key === null ? 'en clair' : 'chiffré'}, ${edges ? 'arêtes' : 'documents'} : l'image reste celle de son ouverture malgré écritures, vidages et compaction`, async () => {
        const rng = createRng('snapshot', `${key === null}-${edges}`);
        const dir = new MemoryDir();
        const opts: EngineOptions = { key, deltaMaxRows: 40, maxSegments: 3 };
        const db = await Engine.open(dir, opts);
        await db.ensureCollection('c', { edges: edges ? DEFAULT_EDGE_FIELDS : null });
        const make = (id: string): Doc => (edges ? { id, from: `n${randInt(rng, 20)}`, to: `n${randInt(rng, 20)}`, at: 1000 * randInt(rng, 99), v: randInt(rng, 1e6) } : { id, v: randInt(rng, 1e6) });
        const model = new Map<string, Doc>();
        const write = async (n: number) => {
          const ids = [...model.keys()];
          const puts = Array.from({ length: n }, () => make(randInt(rng, 3) === 0 && ids.length > 0 ? ids[randInt(rng, ids.length)]! : `d${randInt(rng, 900)}`));
          const dels = Array.from({ length: Math.floor(n / 4) }, () => ids[randInt(rng, Math.max(1, ids.length))] ?? 'rien');
          await db.writeMany([{ collection: 'c', delete: dels, put: puts }]);
          for (const id of dels) model.delete(id);
          for (const d of puts) model.set(d.id, d);
        };
        for (let k = 0; k < 8; k++) await write(30); // plusieurs segments, masques, delta
        const frozen = [...model.values()].sort(byId);
        const snap = db.openSnapshot('c');
        const seen: Doc[] = [];
        let after: string | null = null;
        let page = 0;
        do {
          const r: { docs: Doc[]; next: string | null } = await db.scanSnapshot(snap, { limit: 13, after });
          seen.push(...r.docs);
          after = r.next;
          // Entre deux pages : écritures, et parfois vidage puis compaction complète (segments remplacés).
          await write(25);
          if (page % 3 === 2) {
            await db.flush();
            await db.compact('c');
          }
          page++;
        } while (after !== null);
        expect(seen).toEqual(frozen);
        // Les segments remplacés sont encore là pendant l'image, puis disparaissent à sa libération.
        expect((await dir.list()).length).toBeGreaterThan((await referenced(dir, key)).size);
        await db.releaseSnapshot(snap);
        expect(new Set(await dir.list())).toEqual(await referenced(dir, key));
        // La collection, elle, suit les écritures.
        const live: Doc[] = [];
        for (let a: string | null = null; ; ) {
          const r: { docs: Doc[]; next: string | null } = await db.scan('c', { limit: 500, after: a });
          live.push(...r.docs);
          if ((a = r.next) === null) break;
        }
        expect(live).toEqual([...model.values()].sort(byId));
        db.close();
      });
    }
  }

  it('plusieurs images, libérées dans le désordre ; image inconnue ; fermeture avec une image ouverte', async () => {
    const dir = new MemoryDir();
    let db = await Engine.open(dir, { deltaMaxRows: 5, maxSegments: 2 });
    await db.putMany('c', Array.from({ length: 20 }, (_, i) => ({ id: `a${i}` })));
    const s1 = db.openSnapshot('c');
    await db.putMany('c', [{ id: 'b' }]);
    await db.compact('c');
    const s2 = db.openSnapshot('c');
    await db.deleteMany('c', ['a0']);
    await db.compact('c');
    expect((await db.scanSnapshot(s1, { limit: 100 })).docs.map((d) => d.id)).not.toContain('b');
    expect((await db.scanSnapshot(s2, { limit: 100 })).docs.map((d) => d.id)).toContain('b');
    expect((await db.scanSnapshot(s2, { limit: 100 })).docs.map((d) => d.id)).toContain('a0');
    await db.releaseSnapshot(s2);
    expect((await db.scanSnapshot(s1, { limit: 100 })).docs).toHaveLength(20);
    await db.releaseSnapshot(s1);
    await db.releaseSnapshot(s1); // sans effet
    await expect(db.scanSnapshot(s1)).rejects.toMatchObject({ code: 'CLOSED' });
    expect(db.openSnapshots).toBe(0);
    expect(new Set(await dir.list())).toEqual(await referenced(dir, null));
    // Fermée avec une image ouverte : les segments gardés sont purgés à la réouverture.
    db.openSnapshot('c');
    await db.putMany('c', [{ id: 'z' }]);
    await db.compact('c');
    db.close();
    db = await Engine.open(dir);
    expect(new Set(await dir.list())).toEqual(await referenced(dir, null));
    expect((await db.scan('c', { limit: 100 })).docs).toHaveLength(21);
    db.close();
  });
});

describe('Images figées, arêtes par fenêtres', () => {
  it('au-delà d’une fenêtre (2^19 documents), l’export rend les mêmes arêtes que la lecture document par document', async () => {
    const rng = createRng('snapshot-window', 'csr');
    const db = await Engine.open(new MemoryDir(), { cacheBytes: 4 * 2 ** 20 });
    const n = (1 << 19) + 70_001;
    const load = await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS });
    for (let i = 0; i < n; i += 100_000) {
      await load.add(Array.from({ length: Math.min(100_000, n - i) }, (_, j) => ({ id: `d${String(i + j).padStart(7, '0')}`, from: `n${randInt(rng, 5000)}`, to: `n${randInt(rng, 5000)}`, at: -1e12 + 1000 * randInt(rng, 1e9) })));
    }
    await load.commit();
    const snap = db.openSnapshot('c');
    let after: string | null = null;
    let seen = 0;
    do {
      const a = await db.scanSnapshot(snap, { limit: 10_000, after });
      const b = await db.scan('c', { limit: 10_000, after });
      expect(a).toEqual(b);
      seen += a.docs.length;
      after = a.next;
    } while (after !== null);
    expect(seen).toBe(n);
    await db.releaseSnapshot(snap);
    db.close();
  }, 300_000); // blocs compressés : 121 s sous Node (43 s sans compression, mesuré le 2026-11-09)
});
