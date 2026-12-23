// Index déclaré après coup, construit par des auxiliaires (`indexPool.ts`, `indexBuild.ts`) : un faux Worker
// en processus fait tourner BulkHelper (messages clonés, blocs transférés), avec pannes injectables. L'index
// construit par les auxiliaires doit être identique, en clair, à celui construit sur place (champ, points avec
// et sans filtre, texte, morceaux de mots, mots, vecteurs), base chiffrée ou non, versions masquées et
// suppressions comprises ; un repli silencieux rendrait ces égalités triviales, chaque test vérifie donc aussi
// ce que les auxiliaires ont construit.

import { afterEach, describe, expect, it } from 'vitest';
import { CHECKSUM } from '../../src/crypto/cipher';
import { openFileV3 } from '../../src/crypto/blocks';
import { deflatePoolSuspensions } from '../../src/crypto/deflatePool';
import { Engine, type Doc, type ProgressFn } from '../../src/engine';
import { NeuroneDBError } from '../../src/errors';
import { BulkHelper, type HelperReply, type HelperRequest } from '../../src/storage/bulkHelper';
import type { HelperPort } from '../../src/storage/bulkPool';
import { MemoryDir, readAll, type DirPeer } from '../../src/storage/fs';
import { IndexWorkerPool, type IndexEnv } from '../../src/storage/indexPool';
import { Manifest } from '../../src/storage/manifest';
import { indexFileNames, segmentFileNames, type SegmentMeta } from '../../src/storage/segment';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 3) & 0xff);
const PEER: DirPeer = { kind: 'opfs', path: ['neuronedb', 't'] };
const BLOCK = 256;
const N = 2400;

interface Behaviour {
  /** Jamais de `ready`. */
  silent?: boolean;
  /** `onerror` au démarrage. */
  errorOnStart?: boolean;
  /** L'auxiliaire tombe après avoir traité ce nombre de plages (tous segments confondus). */
  crashAfterChunks?: number;
  /** Le postMessage d'une plage lève DataCloneError. */
  cloneFails?: boolean;
  /** Erreur renvoyée à la place du premier segment. */
  failWith?: NeuroneDBError;
  /** Pas d'accusé d'annulation. */
  noAck?: boolean;
  /** Délai avant de traiter chaque message (ms). */
  delayMs?: number;
}

class FakePort implements HelperPort {
  onmessage: ((e: { data: HelperReply }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  terminated = false;
  segments = 0;
  chunks = 0;
  private dead = false;
  private readonly helper: BulkHelper;

  constructor(
    dir: MemoryDir,
    private readonly b: Behaviour,
  ) {
    this.helper = new BulkHelper((reply) => setTimeout(() => this.emit(reply), 0), async () => dir);
    if (b.errorOnStart) setTimeout(() => this.onerror?.({ preventDefault() {} }), 0);
    else if (!b.silent) setTimeout(() => this.emit({ t: 'ready' }), 0);
  }

  private emit(reply: HelperReply): void {
    if (this.terminated || this.dead) return;
    this.onmessage?.({ data: structuredClone(reply) });
  }

  postMessage(msg: HelperRequest, transfer: Transferable[] = []): void {
    if (this.terminated) throw new Error('terminé');
    if (msg.t === 'ixc' && this.b.cloneFails) throw new DOMException('non clonable', 'DataCloneError');
    if (msg.t === 'ix') {
      this.segments++;
      if (this.b.failWith !== undefined && this.segments === 1) {
        const err = this.b.failWith;
        setTimeout(() => this.emit({ t: 'err', seq: msg.seq, k: 'index', shape: { name: err.name, code: err.code, message: err.message } }), 0);
        return;
      }
    }
    if (msg.t === 'ixc') {
      this.chunks++;
      if (this.b.crashAfterChunks !== undefined && this.chunks > this.b.crashAfterChunks) {
        this.dead = true;
        setTimeout(() => this.onerror?.({ preventDefault() {} }), 0);
        return;
      }
    }
    if (msg.t === 'cancel' && this.b.noAck) return;
    const sent = structuredClone(msg, { transfer }); // les tampons transférés ne sont plus lisibles côté moteur
    if (this.b.delayMs) setTimeout(() => void this.helper.handle(sent), this.b.delayMs);
    else void this.helper.handle(sent);
  }

  terminate(): void {
    this.terminated = true;
  }
}

function docs(n: number): Doc[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `d${String((i * 7919) % n).padStart(5, '0')}-${i}`,
    tag: ['a', 'b', 'c'][i % 3]!,
    city: ['Paris', 'Lyon', 'Évry', 'Nîmes', 'Lille'][i % 5]!,
    n: i,
    m: i + (i % 7) * 10,
    x: (i * 37) % 1000,
    y: (i * 91) % 1000,
    text: `texte numéro ${i} du lot ${i % 11} avec ${['pomme', 'poire', 'cerise'][i % 3]}`,
    vec: [i % 5, (i * 3) % 7, 1],
    ...(i % 9 === 0 ? { rare: `r${i % 4}` } : {}),
  }));
}

const clone = (d: Doc[]): Doc[] => structuredClone(d);

/** Collection de 2 400 documents en plusieurs segments, dont des versions masquées et des suppressions. */
async function fill(db: Engine): Promise<void> {
  await db.ensureCollection('c', {});
  const list = docs(N);
  const l = await db.bulkLoad('c');
  for (let i = 0; i < list.length; i += 130) await l.add(clone(list.slice(i, i + 130)));
  await l.commit();
  await db.putMany(
    'c',
    list.filter((_, i) => i % 13 === 0).map((d) => ({ ...d, tag: 'z', text: `réécrit ${String(d.id)}` })),
  );
  await db.deleteMany(
    'c',
    list.filter((_, i) => i % 17 === 0).map((d) => d.id),
  );
  await db.flush();
}

const OPTS = { blockBytes: BLOCK, cacheBytes: 1 << 16, bulkChunkDocs: 100, mergeMaxDocs: 700, bulkWorkers: 0 };

interface Rig {
  dir: MemoryDir;
  db: Engine;
  ports: FakePort[];
  pools: IndexWorkerPool[];
  factoryCalls: number;
}

async function open(b: Behaviour[] | Behaviour, o: { key?: Uint8Array | null; workers?: number; rangeDocs?: number; rangeBytes?: number; readyMs?: number; cancelAckMs?: number; factory?: boolean } = {}): Promise<Rig> {
  const dir = new MemoryDir();
  const rig: Rig = { dir, db: null as unknown as Engine, ports: [], pools: [], factoryCalls: 0 };
  const spawn = (): HelperPort => {
    const behaviour = Array.isArray(b) ? (b[rig.ports.length] ?? {}) : b;
    const p = new FakePort(dir, behaviour);
    rig.ports.push(p);
    return p;
  };
  rig.db = await Engine.open(dir, {
    ...OPTS,
    key: o.key ?? null,
    indexExecutor: (env: IndexEnv) => {
      rig.factoryCalls++;
      if (o.factory === false) return null;
      const pool = new IndexWorkerPool(env, { workers: o.workers ?? 3, peer: PEER, spawn, readyMs: o.readyMs ?? 200, cancelAckMs: o.cancelAckMs ?? 200, rangeDocs: o.rangeDocs ?? 300, rangeBytes: o.rangeBytes ?? 1 << 20 });
      rig.pools.push(pool);
      return pool;
    },
  });
  await fill(rig.db);
  return rig;
}

async function reference(key: Uint8Array | null): Promise<{ dir: MemoryDir; db: Engine }> {
  const dir = new MemoryDir();
  const db = await Engine.open(dir, { ...OPTS, key });
  await fill(db);
  return { dir, db };
}

type Collections = { colls: Map<string, { segments: { meta: SegmentMeta }[] }> };
const metas = (db: Engine): SegmentMeta[] => (db as unknown as Collections).colls.get('c')!.segments.map((x) => x.meta);

/** Contenu clair d'un fichier de segment : les noms (aléatoires) ne comptent pas, seuls les octets. */
async function plain(dir: MemoryDir, name: string): Promise<string> {
  const f = await dir.open(name, false);
  try {
    return Buffer.from(await openFileV3(CHECKSUM, name, readAll(f), BLOCK)).toString('hex');
  } finally {
    f.close();
  }
}

/** L'index annexe `key` de chaque segment, ses fichiers remplacés par leur contenu clair. */
async function content(dir: MemoryDir, db: Engine, key: string): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const m of metas(db)) {
    const files = m.indexes![key]!;
    const names = new Set(indexFileNames(files));
    const walk = async (v: unknown): Promise<unknown> => {
      if (typeof v === 'string') return names.has(v) ? plain(dir, v) : v;
      if (Array.isArray(v)) return Promise.all(v.map(walk));
      if (typeof v === 'object' && v !== null) return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await walk(x)] as const)));
      return v;
    };
    out.push(await walk(files));
  }
  return out;
}

async function clean(dir: MemoryDir, key: Uint8Array | null): Promise<void> {
  const body = (await Manifest.open<{ journal: string | null; collections: Record<string, { segments: SegmentMeta[] }> }>(dir, key))!.body;
  const live = new Set(['manifest-0', 'manifest-1']);
  if (body.journal !== null) live.add(body.journal);
  for (const c of Object.values(body.collections)) for (const s of c.segments) for (const f of segmentFileNames(s)) live.add(f);
  expect(new Set(await dir.list())).toEqual(live);
}

type Declare = (db: Engine, onProgress?: ProgressFn) => Promise<void>;
const DECLARATIONS: [string, string, Declare][] = [
  ['champ', 'field:tag', (db, onProgress) => db.ensureIndex('c', 'tag', { onProgress })],
  ['champ plié', 'field:city', (db, onProgress) => db.ensureIndex('c', 'city', { fold: true, onProgress })],
  ['points', 'point:pos', (db, onProgress) => db.ensurePointIndex('c', 'pos', { x: 'x', y: 'y', onProgress })],
  ['points avec where', 'point:posa', (db, onProgress) => db.ensurePointIndex('c', 'posa', { x: 'x', y: 'y', where: { path: 'tag', equals: 'a' }, onProgress })],
  ['texte', 'text:txt', (db, onProgress) => db.ensureTextIndex('c', 'txt', ['text', 'city'], { onProgress })],
  ['morceaux de mots', 'ngram:text', (db, onProgress) => db.ensureNgramIndex('c', 'text', { fold: true, onProgress })],
  ['mots', 'words:text', (db, onProgress) => db.ensureWordIndex('c', 'text', { onProgress })],
  ['intervalles', 'interval:span', (db, onProgress) => db.ensureIntervalIndex('c', 'span', { start: 'n', end: 'm', onProgress })],
  ['vecteurs', 'vector:vec', (db, onProgress) => db.ensureVectorIndex('c', 'vec', { path: 'vec', dims: 3, onProgress })],
];

/** Clé interne d'un index d'après sa déclaration (`specKey`), lue sur la collection de référence. */
function keyOf(db: Engine, prefix: string): string {
  const keys = Object.keys(metas(db)[0]!.indexes ?? {});
  const hit = keys.filter((k) => k.startsWith(prefix.split(':')[0]!) && k.includes(prefix.split(':')[1]!));
  expect(hit.length).toBe(1);
  return hit[0]!;
}

afterEach(() => {
  // Suspensions équilibrées : aucune ne doit rester d'un test à l'autre
  expect(deflatePoolSuspensions()).toBe(0);
});

describe('index construit par des auxiliaires', () => {
  for (const key of [null, KEY]) {
    it(`même index que sur place pour chaque sorte (${key === null ? 'clair' : 'chiffré'})`, async () => {
      const rig = await open({ delayMs: 1 }, { key });
      const ref = await reference(key);
      expect(metas(rig.db).length).toBeGreaterThanOrEqual(3);
      expect(metas(rig.db).map((m) => m.docs)).toEqual(metas(ref.db).map((m) => m.docs));
      let built = 0;
      for (const [label, prefix, declare] of DECLARATIONS) {
        await declare(rig.db);
        await declare(ref.db);
        const pool = rig.pools.at(-1)!;
        built += pool.helperSegments;
        expect(pool.helperSegments, label).toBe(metas(rig.db).length);
        expect(pool.replayedSegments, label).toBe(0);
        const k = keyOf(rig.db, prefix);
        if (key === null) expect(await content(rig.dir, rig.db, k), label).toEqual(await content(ref.dir, ref.db, k));
      }
      expect(built).toBe(DECLARATIONS.length * metas(rig.db).length);
      expect(rig.ports.every((p) => p.terminated)).toBe(true);
      // Mêmes réponses, chiffrées ou non
      const q = async (db: Engine) => ({
        tag: (await db.find('c', { where: { tag: 'a' }, limit: 5000 })).docs.map((d) => d.id),
        city: await db.count('c', { where: { city: 'lyon' } }),
        box: (await db.inBox('c', 'pos', { minX: 100, maxX: 400, minY: 0, maxY: 500 }, { limit: 5000 })).docs.map((d) => d.id).sort(),
        boxa: (await db.inBox('c', 'posa', { minX: 0, maxX: 1000, minY: 0, maxY: 1000 }, { limit: 5000 })).docs.map((d) => d.id).sort(),
        grid: Array.from((await db.gridCount('c', 'pos', { minX: 0, maxX: 1000, minY: 0, maxY: 1000 }, { cols: 4, rows: 4 })).counts),
        search: (await db.search('c', 'txt', 'pomme lyon', { limit: 5000 })).docs.map((d) => d.id),
        reecrit: (await db.search('c', 'txt', 'réécrit', { limit: 5000 })).docs.map((d) => d.id),
      });
      expect(await q(rig.db)).toEqual(await q(ref.db));
      expect((await q(rig.db)).tag.length).toBeGreaterThan(100);
      if (key === null) {
        await clean(rig.dir, key);
        await rig.db.close();
        await clean(rig.dir, key);
      } else await rig.db.close();
      await ref.db.close();
    });
  }

  it('progression : monotone, de 0 au total', async () => {
    const rig = await open({ delayMs: 1 }, { rangeDocs: 100 });
    const seen: number[] = [];
    let total = -1;
    await rig.db.ensureIndex('c', 'tag', {
      onProgress: (p) => {
        expect(p.step).toBe('build');
        total = p.total;
        seen.push(p.done);
      },
    });
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(total);
    expect(total).toBe(metas(rig.db).reduce((n, m) => n + m.docs, 0));
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!);
    expect(rig.pools[0]!.helperSegments).toBe(metas(rig.db).length);
    await rig.db.close();
  });

  it('les lectures de l hôte sont servies pendant la construction', async () => {
    const rig = await open({ delayMs: 3 }, { rangeDocs: 100 });
    let calls = 0;
    rig.db.setPause(async () => void calls++);
    await rig.db.ensureIndex('c', 'tag');
    expect(calls).toBeGreaterThan(5);
    await rig.db.close();
  });

  it('les segments les plus gros partent les premiers', async () => {
    const rig = await open({ delayMs: 1 }, { workers: 1 });
    await rig.db.ensureIndex('c', 'tag');
    const sizes = metas(rig.db).map((m) => m.docs);
    expect(rig.pools[0]!.helperSegments).toBe(sizes.length);
    expect(rig.ports.length).toBe(1);
    await rig.db.close();
  });

  it('auxiliaire qui tombe en plein segment : segment rejoué sur place, même index, progression monotone', async () => {
    const rig = await open([{ crashAfterChunks: 1 }, { delayMs: 1 }], { workers: 2, rangeDocs: 100 });
    const ref = await reference(null);
    const seen: number[] = [];
    let total = 0;
    await rig.db.ensureIndex('c', 'tag', { onProgress: (p) => (seen.push(p.done), (total = p.total)) });
    await ref.db.ensureIndex('c', 'tag');
    const pool = rig.pools[0]!;
    expect(pool.replayedSegments).toBeGreaterThan(0);
    expect(pool.helperSegments + pool.replayedSegments).toBe(metas(rig.db).length);
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(total);
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!);
    const k = keyOf(rig.db, 'field:tag');
    expect(await content(rig.dir, rig.db, k)).toEqual(await content(ref.dir, ref.db, k));
    expect(rig.ports.every((p) => p.terminated)).toBe(true);
    await rig.db.close();
    await clean(rig.dir, null);
    await ref.db.close();
  });

  for (const [label, behaviour, opts] of [
    ['Worker qui ne démarre pas (onerror)', { errorOnStart: true }, {}],
    ['pas de ready dans le délai', { silent: true }, { readyMs: 30 }],
    ['plage non clonable (DataCloneError)', { cloneFails: true }, {}],
  ] as [string, Behaviour, { readyMs?: number }][]) {
    it(`${label} : tout est construit sur place`, async () => {
      const rig = await open(behaviour, opts);
      const ref = await reference(null);
      await rig.db.ensureIndex('c', 'tag');
      await ref.db.ensureIndex('c', 'tag');
      const pool = rig.pools[0]!;
      expect(pool.helperSegments).toBe(0);
      expect(pool.replayedSegments).toBe(metas(rig.db).length);
      expect(rig.ports.every((p) => p.terminated)).toBe(true);
      const k = keyOf(rig.db, 'field:tag');
      expect(await content(rig.dir, rig.db, k)).toEqual(await content(ref.dir, ref.db, k));
      await rig.db.close();
      await clean(rig.dir, null);
      await ref.db.close();
    });
  }

  it('erreur déterministe : remontée telle quelle, rien publié, aucun fichier orphelin, l index se déclare ensuite', async () => {
    const rig = await open([{ failWith: new NeuroneDBError('CORRUPT', 'bloc refusé') }, { delayMs: 5 }, { delayMs: 5 }]);
    const before = (await rig.dir.list()).sort();
    await expect(rig.db.ensureIndex('c', 'tag')).rejects.toMatchObject({ code: 'CORRUPT' });
    expect(rig.db.collections()[0]!.indexes).toEqual([]);
    expect((await rig.dir.list()).sort()).toEqual(before);
    expect(rig.ports.every((p) => p.terminated)).toBe(true);
    // Le premier segment seul échoue : un nouvel essai (autre auxiliaire, sans panne) aboutit
    await rig.db.ensureIndex('c', 'tag');
    expect(rig.pools.at(-1)!.helperSegments).toBeGreaterThan(0);
    await rig.db.close();
    await clean(rig.dir, null);
  });

  it('erreur sur un auxiliaire pendant que d autres écrivent : accusés d annulation, fichiers supprimés', async () => {
    const rig = await open([{ delayMs: 2 }, { failWith: new NeuroneDBError('QUOTA', 'plein') }, { delayMs: 2 }], { workers: 3, rangeDocs: 50 });
    await expect(rig.db.ensureIndex('c', 'tag')).rejects.toMatchObject({ code: 'QUOTA' });
    expect(rig.db.collections()[0]!.indexes).toEqual([]);
    await rig.db.close();
    await clean(rig.dir, null);
  });

  it('sans accusé d annulation : l auxiliaire est terminé après le délai', async () => {
    const rig = await open([{ delayMs: 20, noAck: true }, { failWith: new NeuroneDBError('INVALID', 'non') }], { workers: 2, rangeDocs: 50, cancelAckMs: 40 });
    await expect(rig.db.ensureIndex('c', 'tag')).rejects.toMatchObject({ code: 'INVALID' });
    expect(rig.ports.every((p) => p.terminated)).toBe(true);
    await rig.db.close();
  });

  it('collection d arêtes ou segments aux vecteurs retirés : sur place, aucun auxiliaire', async () => {
    const dir = new MemoryDir();
    let calls = 0;
    const db = await Engine.open(dir, { ...OPTS, indexExecutor: () => (calls++, null) });
    await db.ensureCollection('g', { edges: { from: 'from', to: 'to' } });
    await db.putMany(
      'g',
      Array.from({ length: 300 }, (_, i) => ({ id: `e${i}`, from: `n${i % 20}`, to: `n${(i * 3) % 20}`, k: i % 4 })),
    );
    await db.flush();
    await db.ensureIndex('g', 'k');
    expect(await db.count('g', { where: { k: 1 } })).toBe(75);
    expect(calls).toBe(0); // arêtes : pas de fabrique appelée
    await db.ensureCollection('c', {});
    await db.ensureVectorIndex('c', 'vec', { path: 'vec', dims: 3 });
    const l = await db.bulkLoad('c');
    await l.add(clone(docs(400)));
    await l.commit();
    expect((db as unknown as Collections).colls.get('c')!.segments.every((s) => (s.meta.stripped?.length ?? 0) > 0)).toBe(true);
    await db.ensureIndex('c', 'tag');
    expect(calls).toBe(0); // vecteurs retirés des corps : sur place
    expect(await db.count('c', { where: { tag: 'a' } })).toBe(134);
    await db.close();
  });

  it('fabrique sans exécuteur (null) : sur place', async () => {
    const rig = await open({}, { factory: false });
    await rig.db.ensureIndex('c', 'tag');
    expect(rig.factoryCalls).toBe(1);
    expect(rig.ports.length).toBe(0);
    expect((await rig.db.find('c', { where: { tag: 'a' }, limit: 10 })).docs.length).toBe(10);
    await rig.db.close();
  });

  it('seuil de taille : sans fabrique injectée, une petite collection ne lance aucun auxiliaire', async () => {
    const db = await Engine.open(new MemoryDir(), { ...OPTS });
    await fill(db);
    expect(db.indexExecutor).toBeNull(); // Node : pas de Worker
    expect(db.indexMinDocs).toBeGreaterThan(N);
    await db.ensureIndex('c', 'tag');
    await db.close();
  });
});
