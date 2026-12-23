// One NeuroneDB base per dossier (neuronedbPool): the storage contract, plus
// what only the pool does — bases apart, opened while used, closed after,
// recorded on the dossier, re-encrypted, deleted. The engine runs in-process on
// memory directories, taken from the NeuroneDB checkout next to this copy
// (test only), imported by a computed path so that ZN's type check does not
// take in NeuroneDB's sources.
import { IMPORTED_ELEMENTS, IMPORTED_META, STATS_DOC } from './importedData';
import { readStatsDoc } from './lakeStatsDoc';
import { afterEach, describe, it, expect, vi } from 'vitest';
import type { DossierId } from '../types';
import { element, link, storageContract } from './storage.contract';
import type { RecoveryReport } from 'neuronedb';
import { BROKEN_COPY } from './brokenCopy';
import { baseNames, CopyIncompleteError, createNeuroneDBPool, DossierAbsentError, DossierBusyError, ReferentialAbsentError, referentialBaseNames, ReferentialBusyError, StorageFullError, type BaseFactory, type BaseHandle, type Markers, type NeuroneDBPool, type ReferentialRecord, type ReferentialRegistry } from './neuronedbPool';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

interface Engine {
  close(): void;
  scan(c: string, q: { limit?: number; after?: string | null }): Promise<{ docs: { id: string }[]; next: string | null }>;
}
interface EngineModule {
  Engine: {
    open(dir: unknown, opts?: Record<string, unknown>): Promise<Engine>;
    recover(src: unknown, dst: unknown, opts?: Record<string, unknown>): Promise<RecoveryReport>;
  };
}
interface MemoryDir {
  list(): Promise<string[]>;
  bytes(name: string): Uint8Array;
  store(name: string, data: Uint8Array): void;
}
interface FsModule {
  MemoryDir: new () => MemoryDir;
}
interface ManifestModule {
  Manifest: { open<T>(dir: unknown, key: Uint8Array | null): Promise<{ body: T } | null> };
}

async function modules() {
  return (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/manifest.ts`),
  ])) as [EngineModule, FsModule, ManifestModule];
}

/** Bases in memory, with what the tests watch: opens, closes, the bases present. */
async function memoryFactory() {
  const [{ Engine }, { MemoryDir }] = await modules();
  const dirs = new Map<string, MemoryDir>();
  const stats = { opens: 0, closes: 0, open: new Set<string>() };
  const factory: BaseFactory = {
    async open(name, key) {
      if (stats.open.has(name)) throw Object.assign(new Error(`BUSY ${name}`), { code: 'BUSY' });
      // Taken before the base is read, as the browser's Web Lock: two openings at once, one is BUSY
      stats.open.add(name);
      let dir = dirs.get(name);
      if (dir === undefined) dirs.set(name, (dir = new MemoryDir()));
      let engine: Engine;
      try {
        engine = await Engine.open(dir, { key, deltaMaxRows: 8, maxSegments: 2 });
      } catch (err) {
        stats.open.delete(name);
        throw err;
      }
      stats.opens++;
      const handle = engine as unknown as BaseHandle;
      const closeEngine = engine.close.bind(engine);
      // As in the browser: the base is free only once the close has finished
      handle.close = async () => {
        await new Promise((r) => setTimeout(r, 5));
        closeEngine();
        stats.closes++;
        stats.open.delete(name);
      };
      handle.exportCollection = async function* (collection, opts) {
        for (let after: string | null = null; ; ) {
          const page: { docs: { id: string }[]; next: string | null } = await engine.scan(collection, { limit: opts?.batch ?? 1000, after });
          if (page.docs.length > 0) yield page.docs;
          if ((after = page.next) === null) return;
        }
      };
      return handle;
    },
    async delete(name) {
      if (stats.open.has(name)) throw new Error(`BUSY ${name}`);
      dirs.delete(name);
    },
    list: async () => [...dirs.keys()],
    backupOf: (name) => {
      for (const suffix of ['-avant-migration', BROKEN_COPY]) if (name.endsWith(suffix)) return name.slice(0, -suffix.length);
      return null;
    },
    async copy(from, to) {
      if (stats.open.has(from)) throw new Error(`BUSY ${from}`);
      const src = dirs.get(from)!;
      const dst = new MemoryDir();
      for (const n of await src.list()) dst.store(n, src.bytes(n).slice());
      dirs.set(to, dst);
    },
    async recover(from, to, key, onProgress) {
      const dst = new MemoryDir();
      dirs.set(to, dst);
      return Engine.recover(dirs.get(from)!, dst, { key, renameLostIds: true, ...(onProgress ? { onProgress } : {}) });
    },
  };
  return { factory, stats, dirs };
}

function memoryMarkers(): Markers & { map: Map<DossierId, string> } {
  const map = new Map<DossierId, string>();
  const keyed = new Map<DossierId, boolean | undefined>();
  const stale = new Map<DossierId, string>();
  const kept = new Map<DossierId, { elements: number; links: number }>();
  const last = new Map<DossierId, { elements: number; links: number }>();
  return {
    map,
    counts: async (id) => kept.get(id) ?? null,
    setCounts: async (id, c) => {
      if (c === null) kept.delete(id);
      else {
        kept.set(id, c);
        last.set(id, c);
      }
    },
    lastCounts: async (id) => last.get(id) ?? null,
    get: async (id) => map.get(id) ?? null,
    set: async (id, base, encrypted, replaced) => {
      // As storageSelect's markers: the record is rewritten, the counts kept at the closing go with it
      kept.delete(id);
      if (base === null) map.delete(id);
      else map.set(id, base);
      keyed.set(id, base === null ? undefined : encrypted);
      if (replaced && base !== null) stale.set(id, replaced);
      else stale.delete(id);
    },
    clearStale: async (id) => {
      stale.delete(id);
    },
    encrypted: async (id) => keyed.get(id),
    all: async () => [...map].map(([dossierId, base]) => ({ dossierId, base, encrypted: keyed.get(dossierId), ...(stale.has(dossierId) ? { stale: stale.get(dossierId) } : {}) })),
  };
}

/** The referentials' records, with what the tests watch: the dossiers forgotten. */
function memoryReferentials(records: ReferentialRecord[] = []): ReferentialRegistry & { map: Map<string, ReferentialRecord>; forgotten: string[] } {
  const map = new Map(records.map((r) => [r.id, { ...r }]));
  const forgotten: string[] = [];
  return {
    map,
    forgotten,
    all: async () => [...map.values()].map((r) => ({ ...r })),
    setBase: async (id, base, encrypted, stale) => {
      const r = map.get(id);
      if (r) map.set(id, { ...r, base, encrypted, stale });
    },
    clearStale: async (id) => {
      const r = map.get(id);
      if (r) map.set(id, { ...r, stale: undefined });
    },
    remove: async (id) => {
      map.delete(id);
    },
    forgetDossier: async (dossierId) => {
      forgotten.push(dossierId);
    },
    clear: async () => map.clear(),
  };
}

/** A referential's base with a collection of rows, as a DataLake import leaves it. */
async function makeReferentialBase(factory: BaseFactory, name: string, key: Uint8Array | null, ids: string[]) {
  const base = await factory.open(name, key);
  await base.ensureCollection('rows');
  await base.ensureCollection('rowLinks', { edges: { from: 'fromId', to: 'toId' } });
  await base.putMany('rows', ids.map((id) => ({ id, label: id.toUpperCase() })));
  await base.putMany('rowLinks', [{ id: 'l1', fromId: ids[0], toId: ids[1] }]);
  await base.close();
}

async function makePool(key: Uint8Array | null = null) {
  const { factory, stats, dirs } = await memoryFactory();
  const markers = memoryMarkers();
  const pool = createNeuroneDBPool({ factory, markers, key: async () => key });
  return { pool, stats, dirs, markers, factory };
}

const d = (id: string) => id as DossierId;

storageContract('NeuroneDB, one base per dossier', async () => (await makePool()).pool);

describe('NeuroneDB pool', () => {
  it('makes no base for a dossier that does not exist: a read after a deletion leaves nothing', async () => {
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    const known = new Set(['A', 'B']);
    const pool = createNeuroneDBPool({ factory, markers, key: async () => null, exists: async (id) => known.has(id) });
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'B')] });
    known.delete('A'); // the record goes first, then the base
    await pool.deleteDossier(d('A'));
    await expect(pool.dossier(d('A')).elements.count()).rejects.toBeInstanceOf(DossierAbsentError);
    await expect(pool.dossier(d('Z')).elements.insert([element('z', 'Z')])).rejects.toBeInstanceOf(DossierAbsentError);
    expect([...dirs.keys()]).toEqual([baseNames(d('B'))[0]]);
    expect(await pool.dossier(d('B')).elements.count()).toBe(1);
  });

  it('sweeps the bases of dossiers gone: marked or not, either name; keeps the others and open ones', async () => {
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    const known = new Set(['A', 'B', 'C']);
    const pool = createNeuroneDBPool({ factory, markers, key: async () => null, exists: async (id) => known.has(id) });
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'B'), element('c', 'C')] });
    // Gone without their bases: A marked; and a base with no marker (made by a late read before the guard)
    known.delete('A');
    await factory.open(baseNames(d('Y'))[1], null).then((h) => h.close());
    // C open while the sweep runs
    let swept: string[] = [];
    await pool.using(d('C'), async () => {
      known.delete('C');
      swept = await pool.sweepOrphans();
    });
    expect(swept.sort()).toEqual([...baseNames(d('A')), baseNames(d('Y'))[1]].sort());
    expect([...dirs.keys()].sort()).toEqual([baseNames(d('B'))[0], baseNames(d('C'))[0]].sort());
    expect(await markers.get(d('A'))).toBeNull();
    expect(await markers.get(d('B'))).toBe(baseNames(d('B'))[0]);
  });

  it('sweeps the old base a re-encryption cut short left (unencrypted), not the one in use', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 7);
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    // The tab closes between the new base's record and the old one's deletion
    let cut = true;
    const cutting: BaseFactory = {
      ...factory,
      async delete(name) {
        if (cut && name === baseNames(d('A'))[0] && (await markers.get(d('A'))) === baseNames(d('A'))[1]) throw new Error('tab closed');
        return factory.delete(name);
      },
    };
    let on = false;
    const pool = createNeuroneDBPool({ factory: cutting, markers, key: async () => (on ? key : null), exists: async () => true });
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'B')] });
    await expect(pool.rekey(null, key)).rejects.toThrow('tab closed');
    on = true;
    expect(dirs.has(baseNames(d('A'))[0])).toBe(true); // the unencrypted copy, left
    cut = false;
    expect(await pool.sweepOrphans()).toEqual([baseNames(d('A'))[0]]);
    expect([...dirs.keys()].sort()).toEqual([baseNames(d('A'))[1], baseNames(d('B'))[0]].sort());
    expect((await markers.all()).find((m) => m.dossierId === 'A')?.stale).toBeUndefined();
    expect((await pool.dossier(d('A')).elements.get('a'))?.id).toBe('a');
    expect(await pool.sweepOrphans()).toEqual([]);
  });

  it('deleting a dossier another tab holds is refused (BUSY) before anything of it is forgotten', async () => {
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    const referentials = memoryReferentials();
    const forgotten: (DossierId | null)[] = [];
    const tab = () => createNeuroneDBPool({ factory, markers, key: async () => null, referentials, forget: async (id) => void forgotten.push(id) });
    const [tabA, tabB] = [tab(), tab()];
    await tabA.insertByDossier({ elements: [element('a', 'A')] });
    await tabA.pin(d('A'));
    await expect(tabB.deleteDossier(d('A'))).rejects.toThrow(/BUSY/);
    expect(forgotten).toEqual([]);
    expect(referentials.forgotten).toEqual([]);
    expect(await markers.get(d('A'))).toBe(baseNames(d('A'))[0]);
    expect(dirs.has(baseNames(d('A'))[0])).toBe(true);
    await tabA.unpin(d('A'));
    await tabB.deleteDossier(d('A'));
    expect(forgotten).toEqual(['A']);
    expect(referentials.forgotten).toEqual(['A']);
  });

  it('keeps the safety copy of a base moving to a newer format while its dossier exists', async () => {
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    const known = new Set(['A', 'B']);
    const pool = createNeuroneDBPool({ factory, markers, key: async () => null, exists: async (id) => known.has(id) });
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'B')] });
    for (const x of ['A', 'B']) await factory.open(`${baseNames(d(x))[0]}-avant-migration`, null).then((h) => h.close());
    known.delete('B');
    const swept = await pool.sweepOrphans();
    expect(swept).toContain(`${baseNames(d('B'))[0]}-avant-migration`);
    expect(dirs.has(`${baseNames(d('A'))[0]}-avant-migration`)).toBe(true);
    expect(dirs.has(baseNames(d('A'))[0])).toBe(true);
  });

  it('keeps each dossier in its own base: the same id in two dossiers does not collide', async () => {
    const { pool, dirs, markers } = await makePool();
    await pool.insertByDossier({ elements: [element('same', 'A', { label: 'dans A' }), element('same', 'B', { label: 'dans B' })] });
    expect((await pool.dossier(d('A')).elements.get('same'))?.label).toBe('dans A');
    expect((await pool.dossier(d('B')).elements.get('same'))?.label).toBe('dans B');
    expect([...dirs.keys()].sort()).toEqual([baseNames(d('A'))[0], baseNames(d('B'))[0]].sort());
    expect(await markers.get(d('A'))).toBe(baseNames(d('A'))[0]);
    await pool.deleteDossier(d('A'));
    expect([...dirs.keys()]).toEqual([baseNames(d('B'))[0]]);
    expect(await markers.get(d('A'))).toBeNull();
    expect((await pool.dossier(d('B')).elements.get('same'))?.label).toBe('dans B');
  });

  it('opens a base for an operation and closes it after; using keeps it open across operations', async () => {
    const { pool, stats } = await makePool();
    await pool.dossier(d('A')).elements.insert([element('a', 'A')]);
    expect(stats.open.size).toBe(0);
    const before = stats.opens;
    await pool.using(d('A'), async () => {
      await pool.dossier(d('A')).elements.insert([element('b', 'A')]);
      await pool.using(d('A'), async () => {
        await pool.dossier(d('A')).elements.patch([{ id: 'a', changes: { label: 'x' } }]);
      });
      expect(stats.open.size).toBe(1); // the inner use did not close it
      await pool.dossier(d('A')).links.insert([link('ab', 'a', 'b', 'A')]);
    });
    expect(stats.opens - before).toBe(1);
    expect(stats.open.size).toBe(0);
    expect(await pool.dossier(d('A')).elements.count()).toBe(2);
  });

  it('a closed dossier counts its elements and links from the counts kept at closing, without opening its base', async () => {
    const { pool, stats, markers } = await makePool();
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'A')], links: [link('ab', 'a', 'b', 'A')] });
    const opens = stats.opens;
    expect(await pool.dossier(d('A')).elements.count()).toBe(2);
    expect(await pool.dossier(d('A')).links.count()).toBe(1);
    expect(stats.opens).toBe(opens);
    // Opened again (a page closed without closing the dossier leaves no counts): counted from the base
    await pool.pin(d('A'));
    expect(await markers.counts(d('A'))).toBeNull();
    await pool.dossier(d('A')).elements.insert([element('c', 'A')]);
    expect(await pool.dossier(d('A')).elements.count()).toBe(3);
    await pool.unpin(d('A'));
    expect(await markers.counts(d('A'))).toEqual({ elements: 3, links: 1, lake: 0 });
    // Its DataLake counted too (the home page shows its size)
    await pool.withBase(d('A'), async (base) => {
      await base.ensureCollection(IMPORTED_ELEMENTS);
      await base.putMany(IMPORTED_ELEMENTS, [{ id: 'm1', label: 'un' }, { id: 'm2', label: 'deux' }] as never);
    });
    expect(await markers.counts(d('A'))).toEqual({ elements: 3, links: 1, lake: 2 });
  });

  it('totals: a dossier whose base another tab holds counts as it last closed', async () => {
    const { pool: tabA, factory, markers } = await makePool();
    const tabB = createNeuroneDBPool({ factory, markers, key: async () => null });
    await tabA.insertByDossier({ elements: [element('a', 'A'), element('b', 'A')], links: [link('ab', 'a', 'b', 'A')] });
    await tabA.insertByDossier({ elements: [element('c', 'C')], links: [] });
    await tabA.pin(d('A'));
    await tabA.dossier(d('A')).elements.insert([element('x', 'A')]); // not counted until it closes again
    await expect(tabB.dossier(d('A')).elements.count()).rejects.toMatchObject({ code: 'BUSY' });
    expect(await tabB.totals()).toMatchObject({ elements: 3, links: 1 });
    await tabA.unpin(d('A'));
    expect(await tabB.totals()).toMatchObject({ elements: 4, links: 1 });
  });

  it('hold keeps the base open across writes (an import), its release closes it once', async () => {
    const { pool, stats } = await makePool();
    const release = await pool.hold(d('A'));
    const opens = stats.opens;
    for (let i = 0; i < 10; i++) await pool.dossier(d('A')).elements.insert([element(`e${i}`, 'A')]);
    expect(stats.opens).toBe(opens);
    expect(stats.open.size).toBe(1);
    await release();
    await release(); // a second release does nothing
    expect(stats.open.size).toBe(0);
    await pool.deleteDossier(d('A')); // free: not waiting for anyone
    expect(await pool.dossier(d('A')).elements.count()).toBe(0);
  });

  it('a base closing while the dossier opens again: the opening waits, no BUSY', async () => {
    const { pool } = await makePool();
    const release = await pool.hold(d('A'));
    await pool.dossier(d('A')).elements.insert([element('a', 'A')]);
    // The import ends (release closes the base) as the dossier page opens it (pin)
    const [, pinned] = await Promise.allSettled([release(), pool.pin(d('A'))]);
    expect(pinned.status).toBe('fulfilled');
    expect(await pool.dossier(d('A')).elements.count()).toBe(1);
    await pool.unpin(d('A'));
  });

  it('opens and closes the same base 50 times in a row', async () => {
    const { pool, stats } = await makePool();
    for (let i = 0; i < 50; i++) await pool.dossier(d('A')).elements.put([element(`e${i}`, 'A')]);
    expect(await pool.dossier(d('A')).elements.count()).toBe(50);
    expect(stats.opens).toBe(stats.closes + 0);
    expect(stats.open.size).toBe(0);
  });

  it('pin keeps the base open while the dossier is open; unpin closes it after pending operations', async () => {
    const { pool, stats } = await makePool();
    await pool.pin(d('A'));
    const opened = stats.opens;
    for (let i = 0; i < 5; i++) await pool.dossier(d('A')).elements.put([element(`e${i}`, 'A')]);
    expect(stats.opens).toBe(opened);
    expect(stats.open.size).toBe(1);
    const pending = pool.dossier(d('A')).elements.put([element('late', 'A')]);
    await pool.unpin(d('A'));
    await pending;
    expect(stats.open.size).toBe(0);
    expect(await pool.dossier(d('A')).elements.count()).toBe(6);
  });

  it('a first use that fails leaves no marker, and the next one starts over', async () => {
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    let fail = true;
    const adopted: string[] = [];
    const pool = createNeuroneDBPool({
      factory,
      markers,
      key: async () => null,
      adopt: async (dossierId, base) => {
        await base.putMany('elements', [{ id: 'from-dexie', dossierId }]);
        if (fail) throw new Error('interrupted');
        adopted.push(dossierId);
      },
    });
    await expect(pool.dossier(d('A')).elements.count()).rejects.toThrow('interrupted');
    expect(await markers.get(d('A'))).toBeNull();
    fail = false;
    expect(await pool.dossier(d('A')).elements.count()).toBe(1);
    expect(adopted).toEqual(['A']);
    expect(await markers.get(d('A'))).toBe(baseNames(d('A'))[0]);
    expect(dirs.size).toBe(1);
  });

  it('re-encrypts every base under a new key, in the other name, and deletes the old one', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const { pool, dirs, markers, factory } = await makePool(null);
    await pool.insertByDossier({ elements: [element('a', 'A'), element('z', 'B')], views: [{ id: 'v', dossierId: 'A', name: 'Vue' } as never] });
    await pool.pin(d('A'));
    await pool.rekey(null, key);
    const [first, second] = baseNames(d('A'));
    expect(await markers.get(d('A'))).toBe(second);
    expect(dirs.has(first)).toBe(false);
    expect(dirs.has(second)).toBe(true);
    expect((await pool.dossier(d('A')).elements.get('a'))?.id).toBe('a');
    expect(await pool.dossier(d('A')).views.count()).toBe(1);
    expect(await pool.dossier(d('B')).elements.count()).toBe(1);
    await pool.closeAll();
    await expect(factory.open(second, null)).rejects.toThrow(); // encrypted now: no key, no opening
  });

  it('re-encryption keeps every collection of a base, with its indexes (imported mass data)', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 7);
    const { pool, factory, markers } = await makePool(null);
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    // A collection of its own, with a point index and edge fields, as imported data has
    const base = await factory.open((await markers.get(d('A')))!, null);
    await base.ensureCollection('importedLinks', { edges: { from: 'fromId', to: 'toId' } });
    await base.ensureCollection('importedElements');
    await base.ensurePointIndex('importedElements', 'canvas', { x: 'position.x', y: 'position.y' });
    await base.putMany('importedElements', [{ id: 'n1', position: { x: 5, y: 5 } }, { id: 'n2', position: { x: 500, y: 500 } }]);
    await base.putMany('importedLinks', [{ id: 'c1', fromId: 'n1', toId: 'n2' }]);
    await base.close();
    await pool.rekey(null, key);
    const moved = await factory.open((await markers.get(d('A')))!, key);
    expect((await moved.inBox('importedElements', 'canvas', { minX: 0, minY: 0, maxX: 10, maxY: 10 })).docs.map((x) => x.id)).toEqual(['n1']);
    expect(await moved.adjacent('importedLinks', ['n1'])).toEqual([['n1', 'n2']]);
    expect((await moved.get('elements', 'a'))?.id).toBe('a');
    // A base of one dossier has no dossierId index (every row is of it)
    expect((await moved.collections()).find((c) => c.name === 'elements')!.indexes.some((s) => s.kind === 'field' && s.path === 'dossierId')).toBe(false);
    await moved.close();
  });

  it('an interrupted re-encryption leaves every dossier readable, removes the partial copy, and resumes', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 3);
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    // The copy of B fails halfway (a full storage, say)
    let failB = true;
    const failing: BaseFactory = {
      ...factory,
      async open(name, k) {
        const handle = await factory.open(name, k);
        if (failB && name === baseNames(d('B'))[1]) {
          handle.bulkLoad = async () => {
            throw Object.assign(new Error('QuotaExceededError'), { code: 'QUOTA' });
          };
        }
        return handle;
      },
    };
    let on = false;
    const pool = createNeuroneDBPool({ factory: failing, markers, key: async () => (on ? key : null) });
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'B'), element('c', 'C')] });
    await pool.pin(d('B'));
    await expect(pool.rekey(null, key)).rejects.toThrow('QuotaExceededError');
    on = true; // encryption on, as the migration leaves it
    expect(dirs.has(baseNames(d('B'))[1])).toBe(false); // the partial copy is gone
    expect(await markers.encrypted(d('A'))).toBe(true);
    expect(await markers.encrypted(d('B'))).toBe(false);
    // Read for real (a count of a closed dossier comes from the kept counts, no base opened)
    for (const x of ['A', 'B', 'C']) expect((await pool.dossier(d(x)).elements.get(x.toLowerCase()))?.id).toBe(x.toLowerCase());
    await pool.closeAll();

    // Next session: the encryption state says on, each base opens under its own key
    const next = createNeuroneDBPool({ factory: failing, markers, key: async () => key });
    for (const x of ['A', 'B', 'C']) expect((await next.dossier(d(x)).elements.get(x.toLowerCase()))?.id).toBe(x.toLowerCase());
    // Resumed: only the dossiers left are copied
    failB = false;
    await next.rekey(null, key);
    expect(await Promise.all(['A', 'B', 'C'].map((x) => markers.encrypted(d(x))))).toEqual([true, true, true]);
    expect(await markers.get(d('A'))).toBe(baseNames(d('A'))[1]); // copied once, not back again
    for (const x of ['A', 'B', 'C']) expect((await next.dossier(d(x)).elements.get(x.toLowerCase()))?.id).toBe(x.toLowerCase());
    await next.closeAll();
    expect(dirs.size).toBe(3);
  // About 0.5 s alone, ten times that when the whole suite loads every core: CPU-bound, not waiting on a clock
  }, 30_000);

  it('a re-encryption is refused before a copy the storage left cannot hold, with nothing written', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 9);
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    const pool = createNeuroneDBPool({ factory: { ...factory, size: async () => 500 * 2 ** 20 }, markers, key: async () => null, free: async () => 400 * 2 ** 20 });
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    await expect(pool.rekey(null, key)).rejects.toBeInstanceOf(StorageFullError);
    expect([...dirs.keys()]).toEqual([baseNames(d('A'))[0]]);
    expect(await markers.encrypted(d('A'))).toBe(false);
    expect((await pool.dossier(d('A')).elements.get('a'))?.id).toBe('a');
  });

  it('rows keep the Date values of properties (marked, read back as Dates); a base of the earlier format is brought to the current one once', async () => {
    const { pool, factory, markers } = await makePool();
    const born = new Date('1980-05-01T10:00:00.000Z');
    await pool.insertByDossier({
      elements: [element('a', 'A', { properties: [{ key: 'Naissance', value: born, type: 'date' }, { key: 'Note', value: '2024-03-05T00:00:00Z', type: 'text' }] }), element('b', 'A')],
      links: [link('l', 'a', 'b', 'A')],
    });
    await pool.dossier(d('A')).elements.patch([{ id: 'a', changes: { label: 'Durand' } }]);
    const a = await pool.dossier(d('A')).elements.get('a');
    expect(a?.properties[0]!.value).toEqual(born);
    expect(a?.properties[1]).toEqual({ key: 'Note', value: '2024-03-05T00:00:00Z', type: 'text' }); // ZN's reading not carried out
    await pool.closeAll();
    type Row = { properties: { value: unknown; asDate?: unknown }[]; _q?: unknown };
    const base = await factory.open((await markers.get(d('A')))!, null);
    const stored = (await base.get('elements', 'a')) as unknown as Row;
    expect(stored.properties[0]!.value).toEqual({ $date: born.toISOString() });
    // ZN reads this zoned midnight as the calendar day: its reading is stored beside the text
    expect(stored.properties[1]!.asDate).toEqual({ $date: new Date(2024, 2, 5).toISOString() });
    expect(await base.get('znMeta', 'rowFormat')).toEqual({ id: 'rowFormat', version: 2 });
    expect((await base.stats()).collections.elementsQuery).toBeUndefined();
    // A base of the earlier format: a Date kept as its ISO text, a projection in the row, a query collection, no mark
    const old = {
      ...element('c', 'A'),
      properties: [{ key: 'Vu', value: '2001-02-03T04:05:06.000Z', type: 'date' }, { key: 'Texte', value: '2001-02-03', type: 'text' }, { key: 'Copié', value: '2001-02-03T04:05:06.000Z', type: 'text' }],
      _q: { stale: true },
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    await base.putMany('elements', [old as never]);
    await base.ensureCollection('elementsQuery');
    await base.putMany('elementsQuery', [{ id: 'c', _q: {} }]);
    await base.deleteMany('znMeta', ['rowFormat']);
    await base.close();
    const c = await pool.dossier(d('A')).elements.get('c');
    expect(c?.properties[0]!.value).toEqual(new Date('2001-02-03T04:05:06.000Z'));
    expect(c?.properties[1]!.value).toBe('2001-02-03');
    expect(c?.properties[2]!.value).toBe('2001-02-03T04:05:06.000Z'); // a text property keeps its text
    expect(c && '_q' in c).toBe(false);
    expect((await pool.dossier(d('A')).elements.get('a'))?.properties[0]!.value).toEqual(born);
    await pool.closeAll();
    const again = await factory.open((await markers.get(d('A')))!, null);
    const row = (await again.get('elements', 'c')) as unknown as Row;
    expect(row.properties[0]!.value).toEqual({ $date: '2001-02-03T04:05:06.000Z' });
    expect('_q' in row).toBe(false);
    expect((await again.stats()).collections.elementsQuery?.docs).toBe(0);
    expect(await again.get('znMeta', 'rowFormat')).toEqual({ id: 'rowFormat', version: 2 });
    await again.close();
  });

  it('a base of the earlier format is not rewritten when the storage left cannot hold it: opening refused, nothing written', async () => {
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    let free = 10 * 2 ** 30;
    const pool = createNeuroneDBPool({ factory: { ...factory, size: async () => 500 * 2 ** 20 }, markers, key: async () => null, free: async () => free });
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    await pool.closeAll();
    const base = await factory.open((await markers.get(d('A')))!, null);
    await base.deleteMany('znMeta', ['rowFormat']);
    await base.close();
    free = 400 * 2 ** 20;
    await expect(pool.dossier(d('A')).elements.get('a')).rejects.toBeInstanceOf(StorageFullError);
    expect(dirs.size).toBe(1);
    const still = await factory.open((await markers.get(d('A')))!, null);
    expect(await still.get('znMeta', 'rowFormat')).toBeNull();
    await still.close();
    free = 10 * 2 ** 30;
    expect((await pool.dossier(d('A')).elements.get('a'))?.id).toBe('a');
    await pool.closeAll();
  });

  it('a read of the base waits for the writes asked before it', async () => {
    const { pool } = await makePool();
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    await pool.pin(d('A'));
    for (let round = 0; round < 20; round++) {
      // Writes asked, not awaited, then a read of the base itself
      const writes = [
        pool.dossier(d('A')).elements.put([element(`p${round}`, 'A', { label: `v${round}` })]),
        pool.dossier(d('A')).elements.patch([{ id: 'a', changes: { label: `a${round}` } }]),
        pool.dossier(d('A')).elements.delete([`p${round - 1}`]),
      ];
      const seen = await pool.withBase(d('A'), async (base) => ({
        added: (await base.get('elements', `p${round}`))?.label,
        patched: (await base.get('elements', 'a'))?.label,
        gone: await base.get('elements', `p${round - 1}`),
      }));
      expect(seen).toEqual({ added: `v${round}`, patched: `a${round}`, gone: null });
      await Promise.all(writes);
    }
    await pool.closeAll();
  });

  it('a row index of an earlier fold is replaced at opening (one fold per expression in the engine)', async () => {
    const { pool, factory, markers } = await makePool();
    await pool.insertByDossier({ elements: [element('a', 'A', { label: 'Émile' }), element('b', 'A', { label: 'emile' })] });
    await pool.closeAll();
    const base = await factory.open((await markers.get(d('A')))!, null);
    expect(await base.dropIndex('elements', 'label', { cast: ['text'] })).toBe(true);
    await base.ensureIndex('elements', 'label', { fold: true, cast: ['text'] }); // as an earlier version declared it
    await base.ensureIndex('elements', 'date', { fallback: ['dateRange.start'], cast: ['instant', 'day'] }); // retired since
    await base.ensureIndex('elements', 'dossierId'); // not kept in a base of one dossier
    await base.close();
    expect((await pool.dossier(d('A')).elements.get('a'))?.label).toBe('Émile'); // opened again
    await pool.closeAll();
    const again = await factory.open((await markers.get(d('A')))!, null);
    const label = (await again.collections()).find((c) => c.name === 'elements')!.indexes.filter((s) => s.kind === 'field' && s.path === 'label');
    expect(label).toEqual([{ kind: 'field', path: 'label', fold: 'case', expr: { cast: ['text'] } }]);
    const kept = (await again.collections()).find((c) => c.name === 'elements')!.indexes;
    expect(kept.some((s) => s.kind === 'field' && s.path === 'dossierId')).toBe(false);
    expect(kept.some((s) => s.kind === 'field' && JSON.stringify(s.expr?.cast) === '["instant","day"]')).toBe(false);
    expect((await again.query('elements', { path: 'label', cast: 'text', op: 'eq', value: 'ÉMILE', fold: 'case' })).ids).toEqual(['a']);
    await again.close();
  });

  it('the panel asks the engine for its indexes only: a query it would answer by reading everything is left to memory', async () => {
    const { pool } = await makePool();
    await pool.insertByDossier({
      elements: [
        element('a', 'A', { label: 'Jean Martin', notes: 'vu à Lyon', geo: { type: 'point', lat: 45.76, lng: 4.83 } as never }),
        element('b', 'A', { label: 'Zoé', geo: { type: 'polygon', center: { lat: 45.77, lng: 4.84 } } as never }),
        element('c', 'A', { label: 'Loin', events: [{ id: 'e', date: new Date(0), label: 'x', geo: { type: 'point', lat: 45.75, lng: 4.82 } }] as never }),
      ],
    });
    const { runOnNeuroneDB } = await import('../services/query/ndb/run');
    const { parseQuery } = await import('../services/query/parser');
    const ask = (q: string) => pool.withBase(d('A'), (base) => runOnNeuroneDB(base, parseQuery(q).ast!, { indexOnly: true }));
    expect(await ask('label = "jean martin"')).toMatchObject({ exact: true, elementIds: new Set(['a']) });
    expect(await ask('label CONTAINS "mart"')).toMatchObject({ exact: true, elementIds: new Set(['a']) });
    expect(await ask('label LIKE "jean martn"')).toMatchObject({ exact: true, elementIds: new Set(['a']) }); // by the vocabulary
    expect(await ask('notes CONTAINS "lyon"')).toMatchObject({ unplanned: true, elementIds: null });
    expect(await ask('geo NEAR 45.76,4.83 3km')).toMatchObject({ exact: true, elementIds: new Set(['a', 'b']) }); // a point, a zone's center
    expect(await ask('event.geo NEAR 45.75,4.82 1km')).toMatchObject({ exact: true, elementIds: new Set(['c']) });
    expect(await pool.withBase(d('A'), (base) => runOnNeuroneDB(base, parseQuery('notes CONTAINS "lyon"').ast!))).toMatchObject({ exact: true, elementIds: new Set(['a']) });
    await pool.closeAll();
  });

  it('a view of the canvas reads its elements by their position (point index), the overview counts them by cells', async () => {
    const { pool } = await makePool();
    const at = (id: string, x: number, y: number) => element(id, 'A', { position: { x, y } });
    await pool.insertByDossier({ elements: [at('a', 10, 10), at('b', 500, 20), at('c', 15, 480), at('d', -300, -300)] });
    await pool.dossier(d('A')).elements.patch([{ id: 'b', changes: { position: { x: 20, y: 30 } } }]); // moved into the view
    const ids = await pool.withBase(d('A'), async (base) => (await base.inBox('elements', 'canvas', { minX: 0, minY: 0, maxX: 100, maxY: 100 })).docs.map((x) => x.id).sort());
    expect(ids).toEqual(['a', 'b']);
    const grid = await pool.withBase(d('A'), (base) => base.gridCount('elements', 'canvas', { minX: -400, minY: -400, maxX: 600, maxY: 600 }, { cols: 2, rows: 2 }));
    expect(grid.total).toBe(4);
    expect([...grid.counts]).toEqual([3, 0, 1, 0]); // cells of 500: a, b, d in the first, c below it
    await pool.closeAll();
  });

  it('sweeps referential bases without a record and records without a base; keeps the others, apart from dossier bases', async () => {
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    const [r1] = referentialBaseNames('r1');
    const referentials = memoryReferentials([
      { id: 'r1', base: r1, encrypted: false },
      { id: 'r2', base: referentialBaseNames('r2')[0], encrypted: false }, // its base gone
    ]);
    const known = new Set(['A']);
    const pool = createNeuroneDBPool({ factory, markers, key: async () => null, exists: async (id) => known.has(id), referentials });
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    await makeReferentialBase(factory, r1, null, ['x', 'y']);
    await makeReferentialBase(factory, referentialBaseNames('r3')[1], null, ['x', 'y']); // no record
    const swept = await pool.sweepOrphans();
    expect(swept).toEqual([referentialBaseNames('r3')[1]]);
    expect([...dirs.keys()].sort()).toEqual([baseNames(d('A'))[0], r1].sort());
    expect([...referentials.map.keys()]).toEqual(['r1']);
  });

  it('a referential base open in a tab is not swept', async () => {
    const { factory, dirs } = await memoryFactory();
    const referentials = memoryReferentials();
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    const name = referentialBaseNames('r9')[0];
    const open = await factory.open(name, null); // being made: base first, record after
    expect(await pool.sweepOrphans()).toEqual([]);
    await open.close();
    expect(dirs.has(name)).toBe(true);
  });

  it('deleting a dossier forgets its attachments and keeps the referential base', async () => {
    const { factory, dirs } = await memoryFactory();
    const [r1] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: r1, encrypted: false }]);
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    await makeReferentialBase(factory, r1, null, ['x', 'y']);
    await pool.deleteDossier(d('A'));
    expect(referentials.forgotten).toEqual(['A']);
    expect([...dirs.keys()]).toEqual([r1]);
    expect(referentials.map.has('r1')).toBe(true);
  });

  it('sweeps the old base of a referential whose re-encryption was cut short, not its base', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 13);
    const { factory, dirs } = await memoryFactory();
    const [first, second] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: first, encrypted: false }]);
    let cut = true;
    const cutting: BaseFactory = {
      ...factory,
      async delete(name) {
        if (cut && name === first && referentials.map.get('r1')?.base === second) throw new Error('tab closed');
        return factory.delete(name);
      },
    };
    const pool = createNeuroneDBPool({ factory: cutting, markers: memoryMarkers(), key: async () => null, referentials });
    await makeReferentialBase(factory, first, null, ['x', 'y']);
    await expect(pool.rekey(null, key)).rejects.toThrow('tab closed');
    expect(referentials.map.get('r1')?.stale).toBe(first);
    cut = false;
    expect(await pool.sweepOrphans()).toEqual([first]);
    expect([...dirs.keys()]).toEqual([second]);
    expect(referentials.map.get('r1')?.stale).toBeUndefined();
  });

  it('re-encrypts referential bases with the dossiers: every collection copied under the new key, the old base deleted', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 11);
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    const [first, second] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: first, encrypted: false }]);
    const pool = createNeuroneDBPool({ factory, markers, key: async () => null, referentials });
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    await makeReferentialBase(factory, first, null, ['x', 'y']);
    await pool.rekey(null, key);
    expect(referentials.map.get('r1')).toEqual({ id: 'r1', base: second, encrypted: true });
    expect(dirs.has(first)).toBe(false);
    await expect(factory.open(second, null)).rejects.toThrow();
    const moved = await factory.open(second, key);
    expect((await moved.get('rows', 'y'))?.label).toBe('Y');
    expect(await moved.adjacent('rowLinks', ['x'])).toEqual([['x', 'y']]);
    await moved.close();
    // And back in plaintext, to the first name
    await pool.rekey(key, null);
    expect(referentials.map.get('r1')).toEqual({ id: 'r1', base: first, encrypted: false });
    expect([...dirs.keys()].sort()).toEqual([baseNames(d('A'))[0], first].sort());
  });

  it('a re-encryption is refused before any copy while a referential is open in another tab (D7)', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 13);
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    const [first] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: first, encrypted: false }]);
    const pool = createNeuroneDBPool({ factory, markers, key: async () => null, referentials });
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    await makeReferentialBase(factory, first, null, ['x', 'y']);
    const other = await factory.open(first, null); // another tab holds it
    const err = await pool.rekey(null, key).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReferentialBusyError);
    expect((err as ReferentialBusyError).referentialId).toBe('r1');
    expect(await markers.encrypted(d('A'))).toBe(false);
    expect([...dirs.keys()].sort()).toEqual([baseNames(d('A'))[0], first].sort());
    await other.close();
    await pool.rekey(null, key);
    expect(await markers.encrypted(d('A'))).toBe(true);
    expect(referentials.map.get('r1')?.encrypted).toBe(true);
  });

  it('checks the referentials alone before an encryption: refused while another tab holds one, nothing written', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 41);
    const { factory, dirs } = await memoryFactory();
    const [first] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: first, encrypted: false }]);
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await makeReferentialBase(factory, first, null, ['x', 'y']);
    // Opened in this tab: closed for the check, not taken for another tab's
    await pool.withReferential('r1', async (base) => base.stats());
    await pool.checkFree(null, true);
    const other = await factory.open(first, null); // another tab holds it
    const err = await pool.checkFree(null, true).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReferentialBusyError);
    // Decrypting: only the encrypted ones are checked
    await pool.checkFree(key, false);
    await other.close();
    expect(referentials.map.get('r1')).toEqual({ id: 'r1', base: first, encrypted: false });
    expect([...dirs.keys()]).toEqual([first]);
    // Released: the encryption itself goes through
    await pool.rekey(null, key);
    expect(referentials.map.get('r1')?.encrypted).toBe(true);
    await pool.closeAll();
  });

  it('a re-encryption is refused before any copy while a dossier is open in another tab', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 51);
    const { pool, factory, dirs, markers } = await makePool();
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'B')] });
    const other = await factory.open(baseNames(d('B'))[0], null); // another tab holds B
    const err = await pool.rekey(null, key).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DossierBusyError);
    expect((err as DossierBusyError).dossierId).toBe('B');
    // A, free, is not copied either: no dossier left halfway
    expect(await markers.encrypted(d('A'))).toBe(false);
    expect([...dirs.keys()].sort()).toEqual([baseNames(d('A'))[0], baseNames(d('B'))[0]].sort());
    // The check alone, made before the encryption migrates anything else
    expect(await pool.checkFree(null, true).catch((e: unknown) => e)).toBeInstanceOf(DossierBusyError);
    // Decrypting: only the encrypted ones are checked
    await pool.checkFree(key, false);
    await other.close();
    await pool.checkFree(null, true);
    await pool.rekey(null, key);
    expect(await markers.encrypted(d('A'))).toBe(true);
    expect(await markers.encrypted(d('B'))).toBe(true);
    await pool.closeAll();
  });

  it('a dossier open in this tab is not taken for another tab\'s by the check', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 57);
    const { pool, markers } = await makePool();
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    await pool.pin(d('A'));
    await pool.checkFree(null, true);
    await pool.rekey(null, key);
    expect(await markers.encrypted(d('A'))).toBe(true);
    expect((await pool.dossier(d('A')).elements.get('a'))?.id).toBe('a');
    await pool.closeAll();
  });

  it('keeps the counts of the dossiers it copies, and says how far it is', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 61);
    const { pool, stats } = await makePool();
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'A'), element('c', 'B')] });
    const seen: [number, number][] = [];
    await pool.rekey(null, key, (done, total) => seen.push([done, total]));
    expect(seen).toEqual([[0, 2], [1, 2], [2, 2]]);
    // The home page's counts: answered from the counts kept, no base opened for them
    const opens = stats.opens;
    expect(await pool.dossier(d('A')).elements.count()).toBe(2);
    expect(await pool.dossier(d('B')).elements.count()).toBe(1);
    expect(stats.opens).toBe(opens);
  });

  it('keeps the source when its copy misses rows: the copy is dropped, nothing else changes', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 71);
    const { factory, dirs } = await memoryFactory();
    const markers = memoryMarkers();
    // The export of B's base loses its last row
    const lossy: BaseFactory = {
      ...factory,
      async open(name, k, ...rest) {
        const handle = await factory.open(name, k, ...rest);
        if (name === baseNames(d('B'))[0]) {
          const all = handle.exportCollection.bind(handle);
          handle.exportCollection = async function* (collection, o) {
            const rows = [];
            for await (const docs of all(collection, o)) rows.push(...docs);
            if (rows.length > 0) yield rows.slice(0, collection === 'elements' ? -1 : undefined);
          };
        }
        return handle;
      },
    };
    const pool = createNeuroneDBPool({ factory: lossy, markers, key: async () => null });
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'B'), element('c', 'B')] });
    const err = await pool.rekey(null, key).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CopyIncompleteError);
    expect(await markers.get(d('B'))).toBe(baseNames(d('B'))[0]);
    expect(await markers.encrypted(d('B'))).toBe(false);
    expect(dirs.has(baseNames(d('B'))[1])).toBe(false);
    expect((await pool.dossier(d('B')).elements.getMany(['b', 'c'])).filter(Boolean)).toHaveLength(2);
    await pool.closeAll();
  });

  it('a failure to write back the counts does not undo the copy', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 73);
    const { factory, dirs } = await memoryFactory();
    const base = memoryMarkers();
    let copying = false;
    const markers: Markers = {
      ...base,
      setCounts: async (id, c) => {
        if (copying && c !== null) throw new Error('DatabaseClosedError');
        return base.setCounts(id, c);
      },
    };
    const pool = createNeuroneDBPool({ factory, markers, key: async () => (copying ? null : null) });
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    copying = true;
    await pool.rekey(null, key);
    copying = false;
    expect(await markers.get(d('A'))).toBe(baseNames(d('A'))[1]);
    expect([...dirs.keys()]).toEqual([baseNames(d('A'))[1]]);
    expect((await pool.dossier(d('A')).elements.get('a'))?.id).toBe('a');
    await pool.closeAll();
  });

  it('two closings of a dossier in use both end once it is released (a re-encryption and the dossier closing)', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 83);
    const { pool, markers } = await makePool();
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    const release = await pool.hold(d('A'));
    const rekey = pool.rekey(null, key);
    await new Promise((r) => setTimeout(r, 20)); // the re-encryption waits for A
    const closed = pool.unpin(d('A'));
    await release();
    await Promise.all([rekey, closed]);
    expect(await markers.encrypted(d('A'))).toBe(true);
    expect((await pool.dossier(d('A')).elements.get('a'))?.id).toBe('a');
    await pool.closeAll();
  });

  it("this tab's reads during a re-encryption wait for the copy: no false 'other tab'", async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 79);
    const { pool, markers } = await makePool();
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'B'), element('c', 'C')] });
    const errors: unknown[] = [];
    let finished = false;
    const rekey = pool.rekey(null, key).finally(() => (finished = true));
    // One reader per dossier, reading again and again while the copy runs (its reads one after the
    // other, as the browser's worker serves them); capped, so it ends whatever happens
    const reader = async (id: string) => {
      for (let i = 0; i < 500 && !finished; i++) {
        try {
          expect((await pool.dossier(d(id.toUpperCase())).elements.get(id))?.id).toBe(id);
        } catch (err) {
          errors.push(err);
        }
      }
    };
    await Promise.all([rekey, reader('a'), reader('b'), reader('c')]);
    expect(errors).toEqual([]);
    for (const id of ['A', 'B', 'C']) expect(await markers.encrypted(d(id))).toBe(true);
    await pool.closeAll();
  }, 30_000);

  it("after a re-encryption that failed, a new dossier's base follows the key in force, not the one tried", async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 67);
    const { factory } = await memoryFactory();
    const markers = memoryMarkers();
    // Encryption on; decrypting fails on the copy of B
    const failing: BaseFactory = {
      ...factory,
      async open(name, k, ...rest) {
        if (name === baseNames(d('B'))[1] && k === null) throw new Error('disk error');
        return factory.open(name, k, ...rest);
      },
    };
    const pool = createNeuroneDBPool({ factory: failing, markers, key: async () => key });
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'B')] });
    await expect(pool.rekey(key, null)).rejects.toThrow('disk error');
    expect(await markers.encrypted(d('A'))).toBe(false); // copied before the failure
    expect(await markers.encrypted(d('B'))).toBe(true);
    // Encryption still on: a new dossier's base is made under the DEK
    await pool.insertByDossier({ elements: [element('c', 'C')] });
    expect(await markers.encrypted(d('C'))).toBe(true);
    // Every dossier readable with the key its record says
    expect((await pool.dossier(d('A')).elements.get('a'))?.id).toBe('a');
    expect((await pool.dossier(d('B')).elements.get('b'))?.id).toBe('b');
    expect((await pool.dossier(d('C')).elements.get('c'))?.id).toBe('c');
    await pool.closeAll();
  });

  it('a resumed re-encryption skips the referentials copied already', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 17);
    const { factory, dirs } = await memoryFactory();
    const [, second] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: second, encrypted: true }]);
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => key, referentials });
    await makeReferentialBase(factory, second, key, ['x', 'y']);
    await pool.rekey(null, key);
    expect(referentials.map.get('r1')?.base).toBe(second);
    expect([...dirs.keys()]).toEqual([second]);
  });

  it('clear deletes referential bases and records with the dossiers', async () => {
    const { factory, dirs } = await memoryFactory();
    const [r1] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: r1, encrypted: false }]);
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    await makeReferentialBase(factory, r1, null, ['x', 'y']);
    await makeReferentialBase(factory, referentialBaseNames('r4')[0], null, ['x', 'y']);
    await pool.clear();
    expect(dirs.size).toBe(0);
    expect(referentials.map.size).toBe(0);
  });

  it('a listing without any base removes no referential record (it may have failed)', async () => {
    const { factory } = await memoryFactory();
    const referentials = memoryReferentials([{ id: 'r1', base: referentialBaseNames('r1')[0], encrypted: false }]);
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    expect(await pool.sweepOrphans()).toEqual([]);
    expect(referentials.map.has('r1')).toBe(true);
  });

  it('deleting a dossier without a base forgets its attachments too', async () => {
    const { factory } = await memoryFactory();
    const referentials = memoryReferentials();
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await pool.deleteDossier(d('Q'));
    expect(referentials.forgotten).toEqual(['Q']);
  });

  it('a referential is held from the check to its copy: no tab takes it while the dossiers are copied', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 19);
    const { factory } = await memoryFactory();
    const [first] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: first, encrypted: false }]);
    let tried: unknown = null;
    const watching: BaseFactory = {
      ...factory,
      async open(name, k) {
        // Another tab trying the referential while dossier A is copied
        if (name === baseNames(d('A'))[1]) tried = await factory.open(first, null).then((h) => h.close(), (e: unknown) => e);
        return factory.open(name, k);
      },
    };
    const pool = createNeuroneDBPool({ factory: watching, markers: memoryMarkers(), key: async () => null, referentials });
    await pool.insertByDossier({ elements: [element('a', 'A')] });
    await makeReferentialBase(factory, first, null, ['x', 'y']);
    await pool.rekey(null, key);
    expect((tried as { code?: string } | null)?.code).toBe('BUSY');
    expect(referentials.map.get('r1')?.encrypted).toBe(true);
  });

  it('a referential copy the storage left cannot hold is refused; the referential stays readable, nothing held', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 23);
    const { factory, dirs } = await memoryFactory();
    const [first] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: first, encrypted: false }]);
    const sized: BaseFactory = { ...factory, size: async (name) => (name === first ? 500 * 2 ** 20 : 0) };
    const pool = createNeuroneDBPool({ factory: sized, markers: memoryMarkers(), key: async () => null, free: async () => 400 * 2 ** 20, referentials });
    await makeReferentialBase(factory, first, null, ['x', 'y']);
    await expect(pool.rekey(null, key)).rejects.toBeInstanceOf(StorageFullError);
    expect(referentials.map.get('r1')).toEqual({ id: 'r1', base: first, encrypted: false });
    expect([...dirs.keys()]).toEqual([first]);
    const again = await factory.open(first, null); // closed after the refusal
    expect((await again.get('rows', 'x'))?.label).toBe('X');
    await again.close();
  });

  it('a referential is made base first, then recorded, and stays open for the session', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 29);
    const { factory, stats, dirs } = await memoryFactory();
    const referentials = memoryReferentials();
    let shared: unknown;
    const watching: BaseFactory = { ...factory, open: (name, k, onStep, o) => ((shared = o?.shared), factory.open(name, k, onStep)) };
    const pool = createNeuroneDBPool({ factory: watching, markers: memoryMarkers(), key: async () => key, referentials });
    await pool.createReferential('r1', async (rec) => {
      expect(dirs.has(rec.base)).toBe(true); // the base is there before its record
      referentials.map.set(rec.id, rec);
    });
    expect(shared).toBe(true);
    expect(referentials.map.get('r1')).toEqual({ id: 'r1', base: referentialBaseNames('r1')[0], encrypted: true });
    await pool.withReferential('r1', (base) => base.putMany('importedElements', [{ id: 'x' }]));
    const opens = stats.opens;
    expect((await pool.withReferential('r1', (base) => base.get('importedElements', 'x')))?.id).toBe('x');
    expect(stats.opens).toBe(opens); // kept open, not opened again
    await pool.closeAll();
    expect(stats.open.size).toBe(0);
    // Opened again, under the key its record says
    expect((await pool.withReferential('r1', (base) => base.get('importedElements', 'x')))?.id).toBe('x');
    await pool.closeAll();
  });

  it('a referential whose record fails is not left: no base, no record', async () => {
    const { factory, dirs } = await memoryFactory();
    const referentials = memoryReferentials();
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await expect(pool.createReferential('r1', async () => {
      throw new Error('record refused');
    })).rejects.toThrow('record refused');
    expect(dirs.size).toBe(0);
    await expect(pool.withReferential('r1', async () => 0)).rejects.toBeInstanceOf(ReferentialAbsentError);
  });

  it('a referential opened in this tab is closed before a re-encryption, not taken for another tab', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 31);
    const { factory } = await memoryFactory();
    const referentials = memoryReferentials();
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await pool.createReferential('r1', async (rec) => void referentials.map.set(rec.id, rec));
    await pool.withReferential('r1', (base) => base.putMany('importedElements', [{ id: 'x' }]));
    await pool.rekey(null, key);
    expect(referentials.map.get('r1')).toEqual({ id: 'r1', base: referentialBaseNames('r1')[1], encrypted: true });
    expect((await pool.withReferential('r1', (base) => base.get('importedElements', 'x')))?.id).toBe('x');
    await pool.closeAll();
  });

  it('a referential whose base is damaged: recovered, kept, its raw copy gone with it', async () => {
    const { factory, dirs } = await memoryFactory();
    const referentials = memoryReferentials();
    const [first, second] = referentialBaseNames('r1');
    const made = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await made.createReferential('r1', async (rec) => void referentials.map.set(rec.id, rec));
    await made.withReferential('r1', async (base) => {
      await base.putMany(IMPORTED_ELEMENTS, Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, label: `M${i}` })));
      await base.flush();
    });
    await made.closeAll();
    // Its segments' Bloom filters damaged: the base no longer opens
    const dir = dirs.get(first)!;
    const [, , { Manifest }] = await modules();
    type Body = { collections: Record<string, { segments: { files: Record<string, string> }[] }> };
    for (const seg of (await Manifest.open<Body>(dir, null))!.body.collections[IMPORTED_ELEMENTS]!.segments) {
      const bytes = dir.bytes(seg.files.bloom!);
      bytes[0] = bytes[0]! ^ 0xff;
    }
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await expect(pool.withReferential('r1', async (base) => base.stats())).rejects.toMatchObject({ code: 'CORRUPT' });
    const report = await pool.recoverReferential('r1');
    expect(report.collections[IMPORTED_ELEMENTS]).toMatchObject({ recovered: 30, lost: 0 });
    expect(referentials.map.get('r1')?.base).toBe(first); // not moved yet
    await pool.keepRecoveredReferential('r1');
    expect(referentials.map.get('r1')).toMatchObject({ base: second, encrypted: false });
    expect([...dirs.keys()].sort()).toEqual([first + BROKEN_COPY, second].sort());
    expect(await pool.withReferential('r1', async (base) => (await base.stats()).collections[IMPORTED_ELEMENTS]?.docs)).toBe(30);
    await pool.dropReferential('r1');
    expect(dirs.size).toBe(0);
  });

  it('a referential\'s statistics are marked stale by a write to its rows, through any read, and by its recovery', async () => {
    const { factory } = await memoryFactory();
    const referentials = memoryReferentials();
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await pool.createReferential('r1', async (rec) => void referentials.map.set(rec.id, rec));
    const statsOf = () => pool.withReferential('r1', (base) => readStatsDoc(base));
    // Reads and writes elsewhere: no mark
    await pool.withReferential('r1', async (base) => {
      await base.ensureCollection('other');
      await base.putMany('other', [{ id: 'x' }]);
    });
    expect(await statsOf()).toBeNull();
    // A write to the elements: marked before it lands, and again once it has
    await pool.withReferential('r1', (base) => base.putMany(IMPORTED_ELEMENTS, [{ id: 'x' }]));
    expect(await statsOf()).toMatchObject({ stale: true });
    const rev0 = ((await statsOf()) as { staleRev: number }).staleRev;
    // The same handle each time (caches keyed by it, as the id sets', keep working)
    const [a, b] = await Promise.all([pool.withReferential('r1', async (base) => base), pool.withReferential('r1', async (base) => base)]);
    expect(a).toBe(b);
    await pool.withReferential('r1', async (base) => {
      await base.putMany(IMPORTED_ELEMENTS, [{ id: 'y' }]);
      await base.deleteMany(IMPORTED_ELEMENTS, ['y']);
    });
    expect((await statsOf())?.staleRev).toBe(rev0 + 2);
    // Fresh figures (an import's), then a recovery: stale again, whatever the recovered base copied
    await pool.withReferential('r1', (base) => base.putMany(IMPORTED_META, [{ id: STATS_DOC, at: 1, total: 1, staleRev: 2 }]));
    expect((await statsOf())?.stale).toBeUndefined();
    await pool.recoverReferential('r1');
    await pool.keepRecoveredReferential('r1');
    expect(await statsOf()).toMatchObject({ stale: true, at: 1 });
  });

  it('a referential recovered, then encrypted: its raw copy, under no key, goes', async () => {
    const { factory, dirs } = await memoryFactory();
    const referentials = memoryReferentials();
    const [first] = referentialBaseNames('r1');
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await pool.createReferential('r1', async (rec) => void referentials.map.set(rec.id, rec));
    await pool.withReferential('r1', (base) => base.putMany(IMPORTED_ELEMENTS, [{ id: 'x' }]));
    await pool.recoverReferential('r1');
    await pool.keepRecoveredReferential('r1');
    expect(dirs.has(first + BROKEN_COPY)).toBe(true);
    await pool.rekey(null, Uint8Array.from({ length: 32 }, (_, i) => i + 9));
    expect(dirs.has(first + BROKEN_COPY)).toBe(false);
    expect([...dirs.keys()]).toEqual([referentials.map.get('r1')!.base]);
  });

  it('a referential recovery discarded: the recovered base goes, the record unchanged', async () => {
    const { factory, dirs } = await memoryFactory();
    const referentials = memoryReferentials();
    const [first] = referentialBaseNames('r1');
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await pool.createReferential('r1', async (rec) => void referentials.map.set(rec.id, rec));
    await pool.withReferential('r1', (base) => base.putMany(IMPORTED_ELEMENTS, [{ id: 'x' }]));
    await pool.recoverReferential('r1');
    await pool.discardRecoveredReferential('r1');
    expect(referentials.map.get('r1')?.base).toBe(first);
    expect([...dirs.keys()].sort()).toEqual([first, first + BROKEN_COPY].sort());
  });

  it('dropping a referential closes and deletes its base and record', async () => {
    const { factory, dirs } = await memoryFactory();
    const referentials = memoryReferentials();
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await pool.createReferential('r1', async (rec) => void referentials.map.set(rec.id, rec));
    await pool.dropReferential('r1');
    expect(dirs.size).toBe(0);
    expect(referentials.map.size).toBe(0);
  });

  it('refuses to drop a referential another tab holds, deleting nothing', async () => {
    const { factory, dirs } = await memoryFactory();
    const [first] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: first, encrypted: false }]);
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await makeReferentialBase(factory, first, null, ['x', 'y']);
    const other = await factory.open(first, null); // another tab holds it
    expect(await pool.dropReferential('r1').catch((e: unknown) => e)).toBeInstanceOf(ReferentialBusyError);
    expect([...dirs.keys()]).toEqual([first]);
    expect(referentials.map.has('r1')).toBe(true);
    await other.close();
    // Read in this tab: closed for the check, not counted as another tab
    await pool.withReferential('r1', async (base) => base.stats());
    await pool.dropReferential('r1');
    expect(dirs.size).toBe(0);
    expect(referentials.map.size).toBe(0);
  });

  it('replaces a referential\'s rows in its other base, the old one kept when the filling fails', async () => {
    const { factory, dirs } = await memoryFactory();
    const [first, second] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: first, encrypted: false }]);
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials });
    await makeReferentialBase(factory, first, null, ['x', 'y']);
    // Another tab holding it: refused before any write
    const other = await factory.open(first, null);
    let filled = false;
    expect(await pool.replaceReferential('r1', async () => void (filled = true)).catch((e: unknown) => e)).toBeInstanceOf(ReferentialBusyError);
    expect(filled).toBe(false);
    await other.close();
    // Read in this tab: closed for the replacement
    await pool.withReferential('r1', async (base) => base.stats());
    // Failed half way: the new base goes, the old one is read as before
    const failed = await pool.replaceReferential('r1', async (base) => {
      await base.ensureCollection('rows');
      await base.putMany('rows', [{ id: 'z' }]);
      throw new Error('archive cut');
    }).catch((e: unknown) => e);
    expect((failed as Error).message).toBe('archive cut');
    expect([...dirs.keys()]).toEqual([first]);
    expect(referentials.map.get('r1')?.base).toBe(first);
    expect((await pool.withReferential('r1', (base) => base.get('rows', 'x')))?.id).toBe('x');
    // Filled: the record on the new base, the old one gone
    await pool.replaceReferential('r1', async (base) => {
      await base.ensureCollection('rows');
      await base.putMany('rows', [{ id: 'z' }]);
    });
    expect(referentials.map.get('r1')).toEqual({ id: 'r1', base: second, encrypted: false });
    expect([...dirs.keys()]).toEqual([second]);
    expect(await pool.withReferential('r1', (base) => base.get('rows', 'x'))).toBeNull();
    expect((await pool.withReferential('r1', (base) => base.get('rows', 'z')))?.id).toBe('z');
    await pool.closeAll();
  });

  it('replaces an encrypted referential with the current key, its record saying so', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 71);
    const { factory, dirs } = await memoryFactory();
    const [first, second] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: first, encrypted: true }]);
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => key, referentials });
    await makeReferentialBase(factory, first, key, ['x', 'y']);
    await pool.replaceReferential('r1', async (base) => {
      await base.ensureCollection('rows');
      await base.putMany('rows', [{ id: 'z' }]);
    });
    expect(referentials.map.get('r1')).toEqual({ id: 'r1', base: second, encrypted: true });
    expect([...dirs.keys()]).toEqual([second]);
    // Written with the key: unreadable without it
    expect(await factory.open(second, null).then(async (h) => { await h.close(); return 'opened'; }, () => 'refused')).toBe('refused');
    expect((await pool.withReferential('r1', (base) => base.get('rows', 'z')))?.id).toBe('z');
    await pool.closeAll();
  });

  it('tells which referential changed leading tab', async () => {
    const { factory } = await memoryFactory();
    const referentials = memoryReferentials();
    let fire: () => void = () => {};
    const leading: BaseFactory = {
      ...factory,
      async open(name, k) {
        const handle = await factory.open(name, k);
        (handle as unknown as { onLeaderChange: (cb: () => void) => () => void }).onLeaderChange = (cb) => ((fire = cb), () => {});
        return handle;
      },
    };
    const pool = createNeuroneDBPool({ factory: leading, markers: memoryMarkers(), key: async () => null, referentials });
    const seen: string[] = [];
    pool.onReferentialLeader((id) => seen.push(id));
    await pool.createReferential('r1', async (rec) => void referentials.map.set(rec.id, rec));
    fire();
    expect(seen).toEqual(['r1']);
    await pool.closeAll();
  });

  it('refuses a referential id that would leave its prefix', () => {
    expect(() => referentialBaseNames('../zn-A')).toThrow();
    expect(referentialBaseNames('3f2a-9c')).toEqual(['znref-3f2a-9c', 'znref-3f2a-9c-b']);
  });

  it('clear deletes every dossier base and the bases no dossier points to', async () => {
    const { pool, dirs, factory } = await makePool();
    await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'B')] });
    await (await factory.open('zn-orphan', null)).close();
    await pool.clear();
    expect(dirs.size).toBe(0);
    expect(Object.values(await pool.totals()).every((n) => n === 0)).toBe(true);
  });

  describe('recovery of a broken base (CORRUPT)', () => {
    /** A dossier with 2 elements and a DataLake of 30 rows (in segments), its base closed, then its DataLake segments' Bloom filters damaged. */
    async function broken(key: Uint8Array | null) {
      const made = await makePool(key);
      const { pool, dirs, markers } = made;
      await pool.insertByDossier({ elements: [element('a', 'A'), element('b', 'A')] });
      await pool.withBase(d('A'), async (base) => {
        await base.ensureCollection(IMPORTED_ELEMENTS);
        await base.putMany(IMPORTED_ELEMENTS, Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, label: `M${i}` })));
        await base.flush();
      });
      const name = markers.map.get(d('A'))!;
      const dir = dirs.get(name)!;
      const [, , { Manifest }] = await modules();
      type Body = { collections: Record<string, { segments: { files: Record<string, string> }[] }> };
      const body = (await Manifest.open<Body>(dir, key))!.body;
      for (const seg of body.collections[IMPORTED_ELEMENTS]!.segments) {
        const bytes = dir.bytes(seg.files.bloom!);
        bytes[0] = bytes[0]! ^ 0xff;
      }
      await expect(pool.dossier(d('A')).elements.all()).rejects.toMatchObject({ code: 'CORRUPT' });
      return { ...made, name };
    }

    for (const key of [null, Uint8Array.from({ length: 32 }, (_, i) => i + 7)]) {
      it(`${key ? 'encrypted' : 'plaintext'}: recovered into the other name, kept, the raw copy left by the sweep`, async () => {
        const { pool, dirs, markers, name, factory } = await broken(key);
        const [first, second] = baseNames(d('A'));
        const other = name === first ? second : first;
        const report = await pool.recoverDossier(d('A'));
        expect(report.collections[IMPORTED_ELEMENTS]).toMatchObject({ recovered: 30, lost: 0 });
        expect(report.collections.elements).toMatchObject({ recovered: 2, lost: 0 });
        // Not moved yet: the dossier is still on its broken base
        expect(markers.map.get(d('A'))).toBe(name);
        expect([...dirs.keys()].sort()).toEqual([name, name + BROKEN_COPY, other].sort());
        await pool.keepRecovered(d('A'));
        expect(markers.map.get(d('A'))).toBe(other);
        expect([...dirs.keys()].sort()).toEqual([name + BROKEN_COPY, other].sort());
        expect(await pool.dossier(d('A')).elements.count()).toBe(2);
        expect(await pool.withBase(d('A'), async (base) => (await base.stats()).collections[IMPORTED_ELEMENTS]?.docs)).toBe(30);
        await pool.closeAll();
        // The sweep of a later session: the dossier exists, its raw copy goes with it
        const sweeper = createNeuroneDBPool({ factory, markers, key: async () => key, exists: async () => true });
        expect(await sweeper.sweepOrphans()).toEqual([]);
        expect(dirs.has(name + BROKEN_COPY)).toBe(true);
      });
    }

    it('kept, then the dossier deleted: its raw copy goes with it', async () => {
      const { pool, dirs, name } = await broken(null);
      await pool.recoverDossier(d('A'));
      await pool.keepRecovered(d('A'));
      expect(dirs.has(name + BROKEN_COPY)).toBe(true);
      await pool.deleteDossier(d('A'));
      expect([...dirs.keys()]).toEqual([]);
    });

    it('kept, then encrypted: its raw copy, under no key, goes', async () => {
      const { pool, dirs, markers, name } = await broken(null);
      await pool.recoverDossier(d('A'));
      await pool.keepRecovered(d('A'));
      const kept = markers.map.get(d('A'))!;
      await pool.rekey(null, Uint8Array.from({ length: 32 }, (_, i) => i + 3));
      expect(dirs.has(name + BROKEN_COPY)).toBe(false);
      expect([...dirs.keys()]).toEqual([markers.map.get(d('A'))]);
      expect(markers.map.get(d('A'))).not.toBe(kept);
    });

    it('a re-encryption resumed after the copy, before the copies dropped: they go on the resumed run', async () => {
      const { pool, dirs, markers, name } = await broken(null);
      await pool.recoverDossier(d('A'));
      await pool.keepRecovered(d('A'));
      const key = Uint8Array.from({ length: 32 }, (_, i) => i + 3);
      await pool.rekey(null, key);
      // The interrupted run: its base copied and recorded under the new key, its raw copy still there
      dirs.set(name + BROKEN_COPY, dirs.get(markers.map.get(d('A'))!)!);
      await pool.rekey(null, key);
      expect(dirs.has(name + BROKEN_COPY)).toBe(false);
    });

    it('a block of its DataLake damaged in an open base: the refused read told, with its dossier', async () => {
      const { pool, dirs, markers } = await makePool(null);
      await pool.insertByDossier({ elements: [element('a', 'A')] });
      await pool.withBase(d('A'), async (base) => {
        await base.ensureCollection(IMPORTED_ELEMENTS);
        await base.putMany(IMPORTED_ELEMENTS, Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, label: `M${i}` })));
        await base.flush();
      });
      const dir = dirs.get(markers.map.get(d('A'))!)!;
      const [, , { Manifest }] = await modules();
      type Body = { collections: Record<string, { segments: { files: Record<string, string> }[] }> };
      for (const seg of (await Manifest.open<Body>(dir, null))!.body.collections[IMPORTED_ELEMENTS]!.segments) {
        const bytes = dir.bytes(seg.files.docBytes!);
        bytes[20] = bytes[20]! ^ 0xff;
      }
      const told: string[] = [];
      pool.onCorrupt((id) => told.push(id));
      // The base opens: its graph is read
      expect(await pool.dossier(d('A')).elements.all()).toHaveLength(1);
      expect(told).toEqual([]);
      await expect(pool.withBase(d('A'), (base) => base.getMany(IMPORTED_ELEMENTS, ['m0']))).rejects.toMatchObject({ code: 'CORRUPT' });
      expect(told).toEqual([d('A')]);
    });

    it('a base that does not open: not told (its opening fails)', async () => {
      const { pool } = await broken(null);
      const told: string[] = [];
      pool.onCorrupt((id) => told.push(id));
      await expect(pool.withBase(d('A'), async (base) => base.stats())).rejects.toMatchObject({ code: 'CORRUPT' });
      expect(told).toEqual([]);
    });

    it('an empty base in place of the recovery: kept, the dossier on it, empty, the raw copy kept', async () => {
      const { pool, dirs, markers, name } = await broken(null);
      const [first, second] = baseNames(d('A'));
      const other = name === first ? second : first;
      await pool.recoverDossier(d('A'));
      // What the recovery wrote replaced by an empty base; the raw copy made by the recovery reused
      await pool.emptyRecovered(d('A'));
      await pool.keepRecovered(d('A'));
      expect(markers.map.get(d('A'))).toBe(other);
      expect([...dirs.keys()].sort()).toEqual([name + BROKEN_COPY, other].sort());
      expect(await pool.dossier(d('A')).elements.all()).toEqual([]);
      expect(await pool.withBase(d('A'), async (base) => (await base.stats()).collections[IMPORTED_ELEMENTS]?.docs ?? 0)).toBe(0);
      // Written then as any dossier
      await pool.insertByDossier({ elements: [element('a', 'A')] });
      expect(await pool.dossier(d('A')).elements.all()).toHaveLength(1);
    });

    it('an empty base with no recovery before: the raw copy made first', async () => {
      const { pool, dirs, name } = await broken(null);
      await pool.emptyRecovered(d('A'));
      expect(dirs.has(name + BROKEN_COPY)).toBe(true);
    });

    it('discarded: the recovered base goes, the dossier stays on its broken base', async () => {
      const { pool, dirs, markers, name } = await broken(null);
      await pool.recoverDossier(d('A'));
      await pool.discardRecovered(d('A'));
      expect(markers.map.get(d('A'))).toBe(name);
      expect([...dirs.keys()].sort()).toEqual([name, name + BROKEN_COPY].sort());
      await expect(pool.dossier(d('A')).elements.all()).rejects.toMatchObject({ code: 'CORRUPT' });
    });
  });
});

// The real timer, taken before any test fakes the clock
const realSetTimeout = globalThis.setTimeout;

describe('NeuroneDB pool: referential bases released when idle', () => {
  const IDLE = 1000;
  afterEach(() => {
    vi.useRealTimers();
  });

  async function idlePool() {
    const { factory, stats, dirs } = await memoryFactory();
    const [first, second] = referentialBaseNames('r1');
    const referentials = memoryReferentials([{ id: 'r1', base: first, encrypted: false }]);
    const pool = createNeuroneDBPool({ factory, markers: memoryMarkers(), key: async () => null, referentials, referentialIdleMs: IDLE });
    await makeReferentialBase(factory, first, null, ['x', 'y']);
    vi.useFakeTimers();
    return { pool, factory, stats, dirs, referentials, first, second };
  }
  /** Settles `p`, moving the fake clock on: the memory bases take a few ms to close. */
  async function run<T>(p: Promise<T>): Promise<T> {
    let done = false;
    const watched = p.finally(() => void (done = true));
    watched.catch(() => {});
    while (!done) await vi.advanceTimersByTimeAsync(5);
    return watched;
  }
  const read = (pool: NeuroneDBPool) => run(pool.withReferential('r1', async (base) => (await base.get('rows', 'x'))?.id));
  /**
   * Waits for `p` without moving the fake clock on: opening a base takes real I/O turns, and a wait that
   * advanced the clock meanwhile would let the idle delay run out under load (a slow machine, a full suite).
   */
  async function reached(p: Promise<void>): Promise<void> {
    let done = false;
    void p.then(() => void (done = true));
    while (!done) {
      await vi.advanceTimersByTimeAsync(0);
      await new Promise<void>((r) => realSetTimeout(r, 1));
    }
  }
  /**
   * A read of `id` held open: `entered` settles once its callback runs (the base is open: opening it takes
   * real I/O turns, a count of fake-clock steps cannot tell when), `release` lets it end, `done` is its result.
   * Wait for `entered` with `run`, never by a fixed number of timer steps.
   */
  function held<T = void>(pool: NeuroneDBPool, id = 'r1', use: (base: { get(c: string, id: string): Promise<{ id: string } | null> }) => Promise<T> | T = () => undefined as T) {
    let release!: () => void;
    let enter!: () => void;
    const entered = new Promise<void>((r) => (enter = r));
    const gate = new Promise<void>((r) => (release = r));
    const done = pool.withReferential(id, async (base) => {
      enter();
      await gate;
      return use(base as never);
    });
    done.catch(() => {});
    return { entered, release, done };
  }

  it('closes the base after the idle delay without a read, and a read opens it again', async () => {
    const { pool, stats } = await idlePool();
    expect(await read(pool)).toBe('x');
    expect(stats.open.size).toBe(1);
    await vi.advanceTimersByTimeAsync(IDLE - 100);
    expect(stats.open.size).toBe(1);
    await read(pool); // the delay starts again after each read
    await vi.advanceTimersByTimeAsync(IDLE - 100);
    expect(stats.open.size).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(stats.open.size).toBe(0);
    const opens = stats.opens;
    expect(await read(pool)).toBe('x');
    expect(stats.opens).toBe(opens + 1);
    await run(pool.closeAll());
  });

  it('does not close a base under a read that runs past the delay, closes it after the read', async () => {
    const { pool, stats } = await idlePool();
    const running = held(pool, 'r1', async (base) => (await base.get('rows', 'y'))?.id);
    await reached(running.entered);
    await vi.advanceTimersByTimeAsync(IDLE * 3);
    expect(stats.open.size).toBe(1);
    await run(pool.closeIdleReferentials()); // in use: left
    expect(stats.open.size).toBe(1);
    running.release();
    expect(await running.done).toBe('y');
    await vi.advanceTimersByTimeAsync(IDLE - 100);
    expect(stats.open.size).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(stats.open.size).toBe(0);
  });

  it('keeps a held base open past the delay, closes it after the release; the background still closes it', async () => {
    const { pool, stats } = await idlePool();
    const release = pool.holdReferential('r1');
    expect(stats.open.size).toBe(0); // a hold opens nothing
    expect(await read(pool)).toBe('x');
    await vi.advanceTimersByTimeAsync(IDLE * 5);
    expect(stats.open.size).toBe(1);
    const opens = stats.opens;
    expect(await read(pool)).toBe('x');
    expect(stats.opens).toBe(opens); // not opened again
    release();
    release(); // a second call changes nothing
    await vi.advanceTimersByTimeAsync(IDLE - 100);
    expect(stats.open.size).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(stats.open.size).toBe(0);
    // Held, the tab in the background: closed all the same, opened again by the next read
    const again = pool.holdReferential('r1');
    await read(pool);
    await run(pool.closeIdleReferentials());
    expect(stats.open.size).toBe(0);
    expect(await read(pool)).toBe('x');
    await vi.advanceTimersByTimeAsync(IDLE * 3);
    expect(stats.open.size).toBe(1);
    again();
    await vi.advanceTimersByTimeAsync(IDLE + 10);
    expect(stats.open.size).toBe(0);
  });

  it('counts overlapping reads: the base stays open until the last one ends', async () => {
    const { pool, stats } = await idlePool();
    const a = held(pool);
    await reached(a.entered);
    await read(pool);
    await vi.advanceTimersByTimeAsync(IDLE * 2);
    expect(stats.open.size).toBe(1);
    a.release();
    await a.done;
    await vi.advanceTimersByTimeAsync(IDLE + 10);
    expect(stats.open.size).toBe(0);
  });

  it('a read arriving while the base is closing waits for the close and opens it again', async () => {
    const { pool, stats } = await idlePool();
    await read(pool);
    const closing = pool.closeIdleReferentials();
    const reading = read(pool); // the close takes a few ms: the base is still held
    expect(stats.open.size).toBe(1);
    await vi.advanceTimersByTimeAsync(50);
    await closing;
    expect(await reading).toBe('x');
    expect(stats.open.size).toBe(1);
    expect(stats.opens - stats.closes).toBe(1);
    await run(pool.closeAll());
    expect(stats.open.size).toBe(0);
  });

  it('closeIdleReferentials closes the unused bases only', async () => {
    const { pool, factory, stats, referentials } = await idlePool();
    const [first2] = referentialBaseNames('r2');
    referentials.map.set('r2', { id: 'r2', base: first2, encrypted: false });
    vi.useRealTimers();
    await makeReferentialBase(factory, first2, null, ['a', 'b']);
    vi.useFakeTimers();
    await read(pool);
    const busy = held(pool, 'r2');
    await reached(busy.entered);
    expect(stats.open.size).toBe(2);
    const closing = pool.closeIdleReferentials();
    await vi.advanceTimersByTimeAsync(50);
    await closing;
    expect([...stats.open]).toEqual([first2]);
    busy.release();
    await busy.done;
    await run(pool.closeAll());
  });

  it('closeIdleReferentials also waits for a close already running', async () => {
    const { pool, stats } = await idlePool();
    await read(pool);
    await vi.advanceTimersByTimeAsync(IDLE); // the idle timer fires: the close starts
    let settled = false;
    const closing = pool.closeIdleReferentials().then(() => void (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(50);
    await closing;
    expect(stats.open.size).toBe(0);
  });

  it('a read ending in a hidden tab releases the base at once, not after the delay', async () => {
    const { pool, stats } = await idlePool();
    const running = held(pool);
    await reached(running.entered);
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    try {
      running.release();
      await running.done;
      await vi.advanceTimersByTimeAsync(50);
      expect(stats.open.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('another tab can delete the referential once this one let it go; before, it is refused', async () => {
    const { pool, factory, stats, dirs, first } = await idlePool();
    await read(pool);
    await expect(factory.delete(first)).rejects.toThrow('BUSY'); // this tab still holds it
    await run(pool.closeIdleReferentials()); // the tab goes to the background
    expect(stats.open.size).toBe(0);
    await factory.delete(first);
    expect(dirs.has(first)).toBe(false);
  });

  it('another tab can open and replace it alone after the idle delay', async () => {
    const { pool, factory, stats, first } = await idlePool();
    await read(pool);
    await expect(factory.open(first, null)).rejects.toThrow('BUSY');
    await vi.advanceTimersByTimeAsync(IDLE + 50);
    expect(stats.open.size).toBe(0);
    const other = await factory.open(first, null);
    await run(Promise.resolve(other.close()));
    expect(await read(pool)).toBe('x'); // opened again by the next read
    await run(pool.closeAll());
  });

  it('drop and replace work with timers pending, and no timer is left', async () => {
    const { pool, dirs, referentials, first } = await idlePool();
    await read(pool);
    expect(vi.getTimerCount()).toBe(1);
    await run(pool.replaceReferential('r1', async (base) => {
      await base.ensureCollection('rows');
      await base.putMany('rows', [{ id: 'z' }]);
    }));
    expect(vi.getTimerCount()).toBe(0);
    expect(referentials.map.get('r1')?.base).not.toBe(first);
    await read(pool);
    expect(vi.getTimerCount()).toBe(1);
    await run(pool.dropReferential('r1'));
    expect(vi.getTimerCount()).toBe(0);
    expect(dirs.size).toBe(0);
    await read(pool).catch(() => {}); // absent: counted reads leave no timer either
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rekey with a base open and a timer pending copies it, no timer left after closeAll', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 3);
    const { pool, referentials } = await idlePool();
    await read(pool);
    await run(pool.rekey(null, key));
    expect(referentials.map.get('r1')?.encrypted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await run(pool.closeAll());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves the dossiers\' bases alone', async () => {
    const { pool, stats } = await idlePool();
    await run(pool.insertByDossier({ elements: [element('a', 'A')] }));
    const before = stats.open.size;
    await read(pool);
    await run(pool.closeIdleReferentials());
    await vi.advanceTimersByTimeAsync(IDLE * 2);
    expect(stats.open.size).toBe(before);
    await run(pool.closeAll());
  });
});
