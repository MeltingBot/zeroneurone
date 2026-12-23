// Chargement en masse en mode pipeline (exécuteurs Inline et Loopback) : mêmes résultats que l'écriture
// sur place, paquets de `runsOf`, doublons, stockage plein, annulation, purge pendant le chargement.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, runsOf, type CommitProgress, type Doc, type EngineOptions } from '../../src/engine';
import { fromShape, NeuroneDBError, toShape } from '../../src/errors';
import { InlineExecutor, LoopbackExecutor, type BulkEnv, type BulkExecutor, type LoopbackOptions } from '../../src/storage/bulkExecutor';
import { FileBusyError, MemoryDir } from '../../src/storage/fs';
import { Manifest } from '../../src/storage/manifest';
import { segmentFileNames, type SegmentMeta } from '../../src/storage/segment';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 5 + 3) & 0xff);
type Mode = 'place' | 'inline' | 'loopback';
const MODES: Mode[] = ['place', 'inline', 'loopback'];

interface Made {
  exec: BulkExecutor | null;
}

/** Ouvre une base ; `made.exec` est le dernier exécuteur créé (null sur place). */
async function open(dir: MemoryDir, mode: Mode, opts: EngineOptions & { loop?: LoopbackOptions; merges?: number; onMerge?: (seq: number) => void; mergeRunning?: { n: number } } = {}): Promise<{ db: Engine; made: Made }> {
  const made: Made = { exec: null };
  const { loop, merges, onMerge, mergeRunning, ...rest } = opts;
  const bulkExecutor =
    mode === 'place'
      ? undefined
      : (env: BulkEnv) => {
          const exec = mode === 'inline' ? new InlineExecutor(env, merges ?? 0) : new LoopbackExecutor(env, { slots: 3, maxMerges: merges ?? 0, ...loop });
          const merge = exec.merge.bind(exec);
          // Observe les fusions : appelé au départ de chacune, et nombre de fusions en vol
          exec.merge = (seq, metas) => {
            onMerge?.(seq);
            if (mergeRunning) mergeRunning.n++;
            const p = merge(seq, metas);
            const done = (): void => void (mergeRunning && mergeRunning.n--);
            p.then(done, done);
            return p;
          };
          return (made.exec = exec);
        };
  const db = await Engine.open(dir, { blockBytes: 256, cacheBytes: 1 << 16, bulkChunkDocs: 100, mergeMaxDocs: 500, ...rest, bulkExecutor });
  return { db, made };
}

function docs(seed: string, n: number, shuffled = true): Doc[] {
  const rng = createRng('pipe', seed);
  return Array.from({ length: n }, (_, i) => ({
    id: shuffled ? `d${(i * 7919) % n}-${i}` : `d${String(i).padStart(5, '0')}`,
    label: `fiche ${randInt(rng, 40)} ${['alpha', 'beta', 'gamma'][i % 3]}`,
    tag: ['a', 'b', 'c', 'd'][randInt(rng, 4)]!,
    x: randInt(rng, 100),
    y: randInt(rng, 100),
    text: `texte numero ${i} sur ${['Lyon', 'Lille', 'Paris'][i % 3]}`,
    vec: [randInt(rng, 9) + 1, randInt(rng, 9), randInt(rng, 9), randInt(rng, 9)],
  }));
}

async function declare(db: Engine, edges: boolean): Promise<void> {
  await db.ensureCollection('c', edges ? { edges: DEFAULT_EDGE_FIELDS } : {});
  await db.ensureIndex('c', 'tag');
  await db.ensureNgramIndex('c', 'label', { fold: 'case' });
  await db.ensureWordIndex('c', 'label');
  await db.ensureIntervalIndex('c', 'quand', { start: 'x', end: 'y' });
  if (!edges) {
    await db.ensurePointIndex('c', 'pos', { x: 'x', y: 'y' });
    await db.ensureGeoIndex('c', 'geo', { fallback: ['x'], pick: undefined });
    await db.ensureTextIndex('c', 'txt', ['text']);
    await db.ensureVectorIndex('c', 'v', { path: 'vec', dims: 4 });
  }
}

async function load(db: Engine, list: readonly Doc[], sizes = [250, 37, 1000], onProgress?: (p: CommitProgress) => void): Promise<ReturnType<Awaited<ReturnType<Engine['bulkLoad']>>['commit']>> {
  const l = await db.bulkLoad('c', { edges: (db.stats().collections['c'] as unknown as { edges?: boolean } | undefined)?.edges ? DEFAULT_EDGE_FIELDS : null });
  for (let i = 0, k = 0; i < list.length; k++) {
    const size = sizes[k % sizes.length]!;
    await l.add(list.slice(i, i + size), { onProgress });
    i += size;
  }
  return l.commit({ onProgress });
}

async function scanAll(db: Engine): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let after: string | null = null; ; ) {
    const page: { docs: Doc[]; next: string | null } = await db.scan('c', { limit: 700, after });
    out.push(...page.docs);
    if ((after = page.next) === null) return out;
  }
}

/** Attend une condition (événement observable) plutôt qu'un délai fixe. */
async function until(cond: () => boolean): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > 10_000) throw new Error('condition jamais atteinte');
    await new Promise((r) => setTimeout(r, 1));
  }
}

const segmentsOf = (db: Engine): { meta: SegmentMeta }[] => (db as unknown as { colls: Map<string, { segments: { meta: SegmentMeta }[] }> }).colls.get('c')!.segments;
const internals = (db: Engine) => db as unknown as { unpublished: Set<string>; auxBusy: number; sweepWanted: boolean; sweep(): Promise<void> };

/** Réponses des lectures et des index, indépendantes du découpage en segments. */
async function answers(db: Engine, edges: boolean) {
  const all = await scanAll(db);
  const out: Record<string, unknown> = { all, absent: await db.getMany('c', [all[0]!.id, 'absent']) };
  const tags: unknown[] = [];
  for (const t of ['a', 'b', 'c']) tags.push([await db.count('c', { where: { tag: t } }), (await db.find('c', { where: { tag: t }, limit: 50 })).docs.map((d) => d.id)]);
  out.tag = tags;
  if (edges) {
    out.adj = await db.adjacent('c', ['n3', 'n8', 'n41'], [-Infinity, Infinity]);
    out.adjWindow = await db.adjacent('c', ['n3', 'n8'], [20_000, 90_000]);
  } else {
    const rect = { minX: 10, minY: 10, maxX: 60, maxY: 70 };
    out.box = (await db.inBox('c', 'pos', rect, { limit: 1000 })).docs.map((d) => d.id).sort();
    out.grid = Array.from((await db.gridCount('c', 'pos', rect, { cols: 3, rows: 3 })).counts);
    out.search = (await db.search('c', 'txt', 'lyon', { limit: 30 })).docs.map((d) => d.id);
    out.similar = await db.similar('c', 'v', [3, 1, 4, 1], { k: 10 });
  }
  return out;
}

async function snapshot(db: Engine, edges: boolean) {
  return { ...(await answers(db, edges)), stats: db.stats().collections['c'], segs: segmentsOf(db).map((s) => s.meta.docs) };
}

/** Fichiers d'un manifeste : rien d'autre ne doit rester dans le répertoire. */
async function referenced(dir: MemoryDir, key: Uint8Array | null): Promise<Set<string>> {
  const body = (await Manifest.open<{ journal: string | null; collections: Record<string, { segments: SegmentMeta[] }> }>(dir, key))!.body;
  const live = new Set(['manifest-0', 'manifest-1']);
  if (body.journal !== null) live.add(body.journal);
  for (const c of Object.values(body.collections)) for (const s of c.segments) for (const f of segmentFileNames(s)) live.add(f);
  return live;
}

const isClean = async (dir: MemoryDir, db: Engine, key: Uint8Array | null) => {
  expect(new Set(await dir.list())).toEqual(await referenced(dir, key));
  expect(internals(db).unpublished.size).toBe(0);
  expect(internals(db).auxBusy).toBe(0);
};

describe('Chargement en masse en pipeline', () => {
  for (const key of [null, KEY]) {
    for (const edges of [false, true]) {
      it(`${key === null ? 'clair' : 'chiffré'}, ${edges ? 'arêtes' : 'documents'}, fusions par l'exécuteur ou non : mêmes résultats sur place, Inline et Loopback, avant et après réouverture`, async () => {
        // 1350 documents : paquets de 500, 500 et 350 (dernier paquet fermé au commit)
        const list: Doc[] = edges ? docs('e', 1350).map((d, i) => ({ id: d.id, from: `n${i % 60}`, to: `n${(i * 7) % 60}`, at: 1000 * (i % 300), tag: d.tag, label: d.label, x: d.x, y: d.y })) : docs('p', 1350);
        for (const merges of [0, 2]) {
          let reference: unknown = null;
          for (const mode of MODES) {
            const dir = new MemoryDir();
            // Le premier lot ne finit qu'après le second : fin dans le désordre, sans dépendre d'un délai
            let release: () => void = () => {};
            const held = new Promise<void>((r) => (release = r));
            const loop: LoopbackOptions = {
              gate: (kind, seq) => (kind === 'write' && seq === 0 ? held : undefined),
              after: (kind, seq) => {
                if (kind === 'write' && seq === 1) release();
              },
            };
            const { db, made } = await open(dir, mode, { key, merges, loop });
            await declare(db, edges);
            const r = await load(db, list);
            expect(r.docs).toBe(1350);
            const snap = await snapshot(db, edges);
            if (reference === null) reference = snap;
            else expect(snap, `${mode} merges=${merges}`).toEqual(reference);
            if (edges) expect((snap as unknown as { adj: unknown[] }).adj.length).toBeGreaterThan(0);
            await isClean(dir, db, key);
            db.close();
            const again = await Engine.open(dir, { key, blockBytes: 256, cacheBytes: 1 << 16 });
            expect(await snapshot(again, edges), `${mode} merges=${merges} rouvert`).toEqual(reference);
            again.close();
            if (mode === 'loopback') {
              const lb = made.exec as LoopbackExecutor;
              if (merges > 0) expect(lb.calls.merge).toBeGreaterThan(0); // les index fusionnés par l'exécuteur sont ceux comparés
              else expect(lb.calls.merge).toBe(0);
              // Bornes : au plus slots + 1 écritures (contre-pression), au plus maxMerges fusions, donc leur somme
              expect(lb.maxBy.write).toBeLessThanOrEqual(lb.slots + 1);
              expect(lb.maxBy.merge).toBeLessThanOrEqual(lb.maxMerges);
              expect(lb.maxConcurrency).toBeLessThanOrEqual(lb.slots + 1 + lb.maxMerges);
              expect(lb.maxBy.write).toBeGreaterThan(1);
              // Fin dans le désordre prouvée : le lot 1 finit avant le lot 0, retenu par la porte
              const order = lb.completions.filter((c) => c.kind === 'write').map((c) => c.seq);
              expect(order.indexOf(1)).toBeLessThan(order.indexOf(0));
            }
          }
        }
      }, 60_000);
    }
  }

  it('les paquets sont ceux de runsOf ; la compaction finale ne réécrit rien', async () => {
    for (const merges of [0, 1]) {
      for (const [n, chunk, cap] of [[1000, 100, 500], [1000, 100, 300], [1050, 100, 1000], [250, 100, 250], [90, 100, 300]] as const) {
        for (const mode of ['inline', 'loopback'] as const) {
          const dir = new MemoryDir();
          const rng = createRng('lat', `${mode}${n}`);
          const { db, made } = await open(dir, mode, { bulkChunkDocs: chunk, mergeMaxDocs: cap, merges, loop: { latency: () => randInt(rng, 6) } });
          await declare(db, false);
          const list = docs('r', n);
          await load(db, list, [chunk * 2 + 3, 17, 400]);
          const sizes = Array.from({ length: Math.ceil(n / chunk) }, (_, i) => Math.min(chunk, n - i * chunk));
          const expected = runsOf(sizes.map((docs) => ({ meta: { docs } }) as never), cap).map((r) => r.reduce((a, s) => a + (s as { meta: { docs: number } }).meta.docs, 0));
          expect(segmentsOf(db).map((s) => s.meta.docs), `${mode} merges=${merges} n=${n}`).toEqual(expected);
          if (merges > 0 && mode === 'loopback') expect((made.exec as LoopbackExecutor).calls.merge).toBe(expected.filter((_, i) => runsOf(sizes.map((docs) => ({ meta: { docs } }) as never), cap)[i]!.length > 1).length);
          const files = new Set(await dir.list());
          await db.compact('c', { maxDocs: db.mergeMax });
          expect(new Set(await dir.list())).toEqual(files);
          expect((await scanAll(db)).map((d) => d.id)).toEqual(list.map((d) => d.id).sort());
          await isClean(dir, db, null);
          db.close();
        }
      }
    }
  }, 60_000);

  for (const mode of ['inline', 'loopback'] as const) {
    it(`${mode} : un id en double (dans un lot, dans un paquet, entre paquets) est INVALID, rien ne reste`, async () => {
      for (const [where, dupAt, merges] of [['lot', 5, 0], ['paquet', 150, 1], ['paquet', 150, 0], ['paquets', 950, 1], ['paquets', 950, 0]] as const) {
        const dir = new MemoryDir();
        const { db } = await open(dir, mode, { mergeMaxDocs: 300, merges });
        await declare(db, false);
        const before = new Set(await dir.list());
        const list = docs('dup', 1000, false);
        list[dupAt] = { ...list[dupAt]!, id: list[where === 'lot' ? 3 : 10]!.id };
        const l = await db.bulkLoad('c');
        const err = await (async () => {
          await l.add(list);
          await l.commit();
        })().catch((e: unknown) => e);
        expect(err, `${where} ${merges}`).toMatchObject({ code: 'INVALID', message: `Id en double dans le chargement : ${list[where === 'lot' ? 3 : 10]!.id}` });
        await l.abort();
        expect(db.stats().collections['c']).toMatchObject({ segments: 0, docs: 0 });
        expect((await dir.list()).filter((n) => !before.has(n) && !n.startsWith('manifest-'))).toEqual([]);
        expect(internals(db).unpublished.size).toBe(0);
        expect(internals(db).auxBusy).toBe(0);
        const again = await db.bulkLoad('c'); // plus marquée en chargement
        await again.abort();
        db.close();
      }
    });
  }

  it('stockage plein pendant l écriture des lots : QUOTA non gardé, répertoire propre, base réutilisable', async () => {
    for (const key of [null, KEY]) {
      for (const mode of ['inline', 'loopback'] as const) {
        const dir = new MemoryDir();
        const { db } = await open(dir, mode, { key });
        await declare(db, false);
        const before = new Set(await dir.list());
        dir.quotaBytes = dir.usedBytes + 80_000;
        const l = await db.bulkLoad('c');
        const err = await (async () => {
          await l.add(docs('q', 1500));
          await l.commit();
        })().catch((e: unknown) => e);
        expect(err).toMatchObject({ code: 'QUOTA', info: { committed: false } });
        await l.abort();
        expect((await dir.list()).filter((n) => !before.has(n))).toEqual([]);
        await isClean(dir, db, key);
        dir.quotaBytes = null;
        const r = await load(db, docs('q', 400));
        expect(r.docs).toBe(400);
        db.close();
      }
    }
  });

  it('stockage plein pendant une fusion : lots publiés, QUOTA gardé, compaction reprise ensuite', async () => {
    const dir = new MemoryDir();
    // Le stockage se remplit au départ de la fusion du second paquet (tous les lots sont écrits) : la place d'une fusion manque, pas celle du manifeste
    const loop: LoopbackOptions = {
      fail: (kind, seq) => {
        if (kind === 'merge' && seq === 5) dir.quotaBytes = dir.usedBytes + 80_000;
        return undefined;
      },
    };
    const { db, made } = await open(dir, 'loopback', { merges: 1, mergeMaxDocs: 500, loop });
    await declare(db, false);
    const list = docs('m', 1000);
    const l = await db.bulkLoad('c');
    await l.add(list);
    const err = await l.commit().catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'QUOTA', info: { committed: true } });
    expect(fromShape(toShape(err)).info).toMatchObject({ committed: true });
    const lb = made.exec as LoopbackExecutor;
    expect(lb.calls.merge).toBe(2); // la seconde échoue, aucune autre n'est lancée
    expect(segmentsOf(db).map((x) => x.meta.docs)).toEqual([500, 100, 100, 100, 100, 100]); // le second paquet reste en lots
    expect((await scanAll(db)).length).toBe(1000);
    await isClean(dir, db, null);
    dir.quotaBytes = null;
    await db.compact('c', { maxDocs: db.mergeMax });
    expect(segmentsOf(db).map((s) => s.meta.docs)).toEqual([500, 500]);
    expect((await scanAll(db)).map((d) => d.id)).toEqual(list.map((d) => d.id).sort());
    db.close();
  });

  it('abort pendant des lots en vol : rien ne reste, un seul cancel, add rejeté proprement', async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', on);
    const dir = new MemoryDir();
    const { db, made } = await open(dir, 'loopback', { loop: { latency: () => 15 } });
    await declare(db, false);
    const before = new Set(await dir.list());
    const l = await db.bulkLoad('c');
    const adding = l.add(docs('a', 2000)).catch((e: unknown) => e);
    await until(() => (made.exec as LoopbackExecutor).running > 0); // des lots sont en vol
    await l.abort();
    expect(await adding).toMatchObject({ code: 'CLOSED' });
    await l.abort(); // sans effet
    await expect(l.add(docs('a', 1))).rejects.toMatchObject({ code: 'CLOSED' });
    await expect(l.commit()).rejects.toMatchObject({ code: 'CLOSED' });
    const lb = made.exec as LoopbackExecutor;
    expect(lb.cancels).toBe(1);
    expect(lb.disposes).toBe(1);
    expect(lb.running).toBe(0);
    expect((await dir.list()).filter((n) => !before.has(n))).toEqual([]);
    await isClean(dir, db, null);
    db.close();
    await new Promise((r) => setTimeout(r, 20));
    process.off('unhandledRejection', on);
    expect(unhandled).toEqual([]);
  });

  it('abort pendant une fusion : CLOSED, fichiers de fusion et lots supprimés', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const dir = new MemoryDir();
      const mergeRunning = { n: 0 };
      const { db, made } = await open(dir, mode, { merges: 1, mergeMaxDocs: 50_000, bulkChunkDocs: 1000, mergeRunning, loop: { latency: () => 1 } });
      await declare(db, false);
      const before = new Set(await dir.list());
      const l = await db.bulkLoad('c');
      await l.add(docs('f', 10_000));
      let aborted: Promise<void> | null = null;
      let inFlightAtAbort = 0;
      db.setPause(async () => {
        if (aborted === null && mergeRunning.n > 0) {
          inFlightAtAbort = mergeRunning.n; // la fusion du paquet est en cours
          aborted = l.abort();
        }
        await new Promise((r) => setTimeout(r, 0));
      });
      const err = await l.commit().catch((e: unknown) => e);
      await aborted;
      db.setPause(null);
      expect(aborted, mode).not.toBeNull();
      expect(inFlightAtAbort, mode).toBe(1);
      expect(mergeRunning.n, mode).toBe(0);
      expect(err, mode).toMatchObject({ code: 'CLOSED', name: 'NeuroneDBError' });
      if (mode === 'loopback') expect((made.exec as LoopbackExecutor).calls.merge).toBe(1);
      expect((await dir.list()).filter((n) => !before.has(n))).toEqual([]);
      expect(db.stats().collections['c']).toMatchObject({ segments: 0, docs: 0 });
      await isClean(dir, db, null);
      db.close();
    }
  }, 60_000);

  it('close() pendant un chargement : add rejeté CLOSED, orphelins purgés à la réouverture', async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', on);
    const dir = new MemoryDir();
    const { db } = await open(dir, 'loopback', { loop: { latency: () => 10 } });
    await declare(db, false);
    const l = await db.bulkLoad('c');
    const adding = l.add(docs('x', 2000)).catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 25));
    db.close();
    expect(await adding).toMatchObject({ code: 'CLOSED' });
    await l.abort();
    await new Promise((r) => setTimeout(r, 40));
    expect(internals(db).auxBusy).toBe(0);
    const again = await Engine.open(dir, { blockBytes: 256, cacheBytes: 1 << 16 });
    expect(new Set(await dir.list())).toEqual(await referenced(dir, null));
    expect(again.stats().collections['c']?.docs ?? 0).toBe(0);
    again.close();
    process.off('unhandledRejection', on);
    expect(unhandled).toEqual([]);
  });

  it('une purge demandée pendant le chargement ne supprime rien et se rejoue à la fin', async () => {
    const dir = new MemoryDir();
    const { db } = await open(dir, 'loopback');
    await declare(db, false);
    const l = await db.bulkLoad('c');
    await l.add(docs('s', 450));
    await new Promise((r) => setTimeout(r, 10));
    dir.store('orphan-0', new Uint8Array(4)); // ni manifeste ni chargeur ne le connaissent
    const before = new Set(await dir.list());
    await internals(db).sweep();
    expect(new Set(await dir.list())).toEqual(before);
    expect(internals(db).sweepWanted).toBe(true);
    await l.add(docs('s2', 10).map((d) => ({ ...d, id: `z${d.id}` })));
    const r = await l.commit();
    expect(r.docs).toBe(460);
    expect(internals(db).sweepWanted).toBe(false);
    expect(await dir.list()).not.toContain('orphan-0'); // la purge rejouée à la fin
    await isClean(dir, db, null);
    expect((await scanAll(db)).length).toBe(460);
    db.close();
  });

  it('pausePoint : appelé pendant l attente de créneau et celle du commit, lectures servies', async () => {
    const dir = new MemoryDir();
    const { db } = await open(dir, 'loopback', { bulkChunkDocs: 20, loop: { slots: 1, latency: () => 3 } });
    await declare(db, false);
    let pauses = 0;
    let reads = 0;
    db.setPause(async () => {
      pauses++;
      expect(await db.get('c', 'absent')).toBeNull();
      reads++;
    });
    const l = await db.bulkLoad('c');
    await l.add(docs('p', 400));
    const during = pauses;
    expect(during).toBeGreaterThan(0);
    const seen: CommitProgress[] = [];
    await l.commit({ onProgress: (p) => seen.push({ ...p }) });
    expect(pauses).toBeGreaterThan(during);
    expect(reads).toBe(pauses);
    db.setPause(null);
    const writes = seen.filter((p) => p.step === 'write');
    expect(writes.every((p) => p.done <= p.total)).toBe(true);
    db.close();
  });

  it('une panne d infrastructure d un lot sort au add suivant ou au commit, sans rien laisser', async () => {
    const dir = new MemoryDir();
    const { db } = await open(dir, 'loopback', { loop: { fail: (kind, seq) => (kind === 'write' && seq === 2 ? new Error('panne') : undefined) } });
    await declare(db, false);
    const before = new Set(await dir.list());
    const l = await db.bulkLoad('c');
    const err = await (async () => {
      await l.add(docs('i', 1000));
      await l.commit();
    })().catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'INTERNAL' });
    await l.abort();
    expect((await dir.list()).filter((n) => !before.has(n))).toEqual([]);
    await isClean(dir, db, null);
    db.close();
  });

  it('documents : même contenu par le texte JSON que sur place', async () => {
    const HALF = 'ab\ud83d';
    const list: Doc[] = [
      { id: 'x\ud83d', label: HALF, tag: 'a', z: -0, n: { u: undefined, k: 1e21 } as unknown as Doc['n'], arr: [undefined, 0.1 + 0.2] as unknown as Doc['arr'], q: 'ud83d \\ud83d 😀' },
      { id: 'b', label: '\ude00cd', tag: 'b', [`k${HALF}`]: 1 },
    ];
    const got: Doc[][] = [];
    for (const mode of MODES) {
      const { db } = await open(new MemoryDir(), mode);
      await declare(db, false);
      await load(db, list);
      got.push(await scanAll(db));
      db.close();
    }
    expect(got[1]).toEqual(got[0]);
    expect(got[2]).toEqual(got[0]);
    expect(JSON.stringify(got[1])).toBe(JSON.stringify(got[0]));
  });

  it('une purge pendant l écriture d un lot ne supprime pas ses fichiers non encore réclamés', async () => {
    const dir = new MemoryDir();
    const { db, made } = await open(dir, 'loopback', { loop: { latency: () => 20 } });
    await declare(db, false);
    const l = await db.bulkLoad('c');
    const adding = l.add(docs('w', 300));
    await until(() => (made.exec as LoopbackExecutor).running > 0); // lots en cours d'écriture
    await internals(db).sweep();
    await adding;
    const r = await l.commit();
    expect(r.docs).toBe(300);
    expect((await scanAll(db)).length).toBe(300);
    await isClean(dir, db, null);
    db.close();
  });

  it('un lot que la fusion n a pas pu supprimer est purgé à la fin du chargement', async () => {
    for (const fail of ['commit', 'ok'] as const) {
      const dir = new MemoryDir();
      const mergeRunning = { n: 0 };
      const { db, made } = await open(dir, 'loopback', { merges: 1, mergeMaxDocs: 500, mergeRunning });
      await declare(db, false);
      const remove = dir.remove.bind(dir);
      let busy: string | null = null;
      dir.remove = async (name: string) => {
        if (busy === null && !name.startsWith('manifest')) {
          busy = name; // une seule fois : la purge de fin de chargement doit réussir
          throw new FileBusyError(name);
        }
        return remove(name);
      };
      const l = await db.bulkLoad('c');
      await l.add(docs('u', 600));
      await until(() => (made.exec as LoopbackExecutor).calls.merge >= 1 && mergeRunning.n === 0); // la fusion du premier paquet est finie
      if (fail === 'commit') {
        dir.quotaBytes = 1; // la publication échoue
        await expect(l.commit()).rejects.toMatchObject({ code: 'QUOTA' });
        dir.quotaBytes = null;
        await l.abort();
      } else await l.commit();
      expect(busy).not.toBeNull();
      expect(new Set(await dir.list()), fail).toEqual(await referenced(dir, null));
      await isClean(dir, db, null);
      db.close();
    }
  });

  it('une panne d un lot sortie au add libère les purges sans abort explicite', async () => {
    const dir = new MemoryDir();
    const { db } = await open(dir, 'loopback', { loop: { slots: 1, latency: () => 2, fail: (kind, seq) => (kind === 'write' && seq === 0 ? new Error('panne') : undefined) } });
    await declare(db, false);
    const l = await db.bulkLoad('c');
    const err = await l.add(docs('g', 1000)).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'INTERNAL' });
    expect(internals(db).auxBusy).toBe(0);
    await isClean(dir, db, null);
    await l.abort();
    db.close();
  });

  it('les lots sont coupés aux mêmes documents qu sur place, seuil d octets compris', async () => {
    for (const edges of [false, true]) {
      const list: Doc[] = edges
        ? docs('b', 900).map((d, i) => ({ id: d.id, from: `n${i % 60}`, to: `n${(i * 7) % 60}`, at: 1000 * (i % 300), tag: d.tag }))
        : docs('b', 900).map((d) => ({ ...d, vec: [2, 2, 3, 4] }));
      const cut: number[][] = [];
      for (const mode of MODES) {
        for (const merges of mode === 'place' ? [0] : [0, 1]) {
          const { db } = await open(new MemoryDir(), mode, { merges, bulkChunkDocs: 100_000, bulkChunkBytes: 6000, mergeMaxDocs: 2 });
          await declare(db, edges);
          await load(db, list, [150, 41, 300]);
          cut.push(segmentsOf(db).map((s) => s.meta.docs));
          db.close();
        }
      }
      expect(cut[0]!.length, `edges=${edges}`).toBeGreaterThan(2); // le seuil d'octets joue
      for (const c of cut) expect(c).toEqual(cut[0]);
    }
  });

  it('progression en pipeline avec fusions : write, merge agrégé, check', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const { db } = await open(new MemoryDir(), mode, { merges: 2, mergeMaxDocs: 400, bulkChunkDocs: 50 });
      await declare(db, false);
      const seen: CommitProgress[] = [];
      await load(db, docs('pr', 1000), [1000], (p) => seen.push({ ...p }));
      const steps = new Set(seen.map((p) => p.step));
      expect(steps.has('write'), mode).toBe(true);
      expect(steps.has('merge'), mode).toBe(true);
      expect(steps.has('check'), mode).toBe(true);
      expect(steps.has('mergeIndex' as never), mode).toBe(false);
      for (const step of ['write', 'merge', 'check'] as const) {
        const ev = seen.filter((p) => p.step === step);
        expect(ev.every((p) => p.done <= p.total), `${mode} ${step}`).toBe(true);
        expect(ev.every((p, i) => i === 0 || p.done >= ev[i - 1]!.done), `${mode} ${step} monotone`).toBe(true);
      }
      db.close();
    }
  });

  it('valeurs que JSON transforme : les index voient le texte stocké, dans les deux exécuteurs', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const { db } = await open(new MemoryDir(), mode);
      await db.ensureCollection('c', {});
      await db.ensureIndex('c', 'when');
      const l = await db.bulkLoad('c');
      await l.add([{ id: 'a', when: new Date(0) as unknown as string }]);
      await l.commit();
      expect((await db.find('c', { where: { when: '1970-01-01T00:00:00.000Z' } })).docs.map((d) => d.id), mode).toEqual(['a']);
      expect((await db.get('c', 'a'))!.when).toBe('1970-01-01T00:00:00.000Z');
      db.close();
    }
  });

  it('chemin par défaut inchangé : aucune fabrique, mêmes étapes', async () => {
    const { db, made } = await open(new MemoryDir(), 'place', { bulkChunkDocs: 5000, mergeMaxDocs: 1_000_000 });
    await declare(db, false);
    const seen: CommitProgress[] = [];
    await load(db, docs('d', 12_000), [12_000], (p) => seen.push({ ...p }));
    expect([...new Set(seen.map((p) => p.step))]).toEqual(['write', 'index', 'check', 'merge', 'mergeIndex']);
    expect(made.exec).toBeNull();
    expect(internals(db).auxBusy).toBe(0);
    db.close();
  });

  it('valeurs que JSON transforme : mêmes résultats d index sur place, Inline et Loopback', async () => {
    const got: unknown[] = [];
    for (const mode of MODES) {
      const { db } = await open(new MemoryDir(), mode);
      await db.ensureCollection('c', {});
      await db.ensureIndex('c', 'x');
      await db.ensureIndex('c', 'when');
      const l = await db.bulkLoad('c');
      await l.add([
        { id: 'a', x: Number.NaN, when: new Date(5) as unknown as string },
        { id: 'b', x: Number.POSITIVE_INFINITY },
        { id: 'c', x: -0 },
      ]);
      await l.commit();
      const ids = async (where: Record<string, unknown>) => (await db.find('c', { where: where as never })).docs.map((d) => d.id).sort();
      got.push([await ids({ x: null }), await ids({ when: '1970-01-01T00:00:00.005Z' }), await ids({ x: 0 }), await scanAll(db)]);
      db.close();
    }
    expect(got[0]).toEqual([['a', 'b'], ['a'], ['c'], expect.anything()]);
    expect(got[1]).toEqual(got[0]);
    expect(got[2]).toEqual(got[0]);
  });

  it('un onProgress qui lève pendant une fusion fait échouer le commit avec son erreur, sans blocage', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const dir = new MemoryDir();
      const { db } = await open(dir, mode, { merges: 1, mergeMaxDocs: 300, bulkChunkDocs: 50 });
      await declare(db, false);
      const l = await db.bulkLoad('c');
      await l.add(docs('t', 300));
      const err = await Promise.race([
        l.commit({ onProgress: (p) => { if (p.step === 'merge') throw new Error('ui'); } }).catch((e: unknown) => e),
        new Promise((r) => setTimeout(() => r('hang'), 5000)),
      ]);
      expect(err, mode).toMatchObject({ message: 'ui' });
      await isClean(dir, db, null);
      expect(db.stats().collections['c']).toMatchObject({ segments: 0, docs: 0 });
      db.close();
    }
  }, 20_000);

  it('un onProgress qui lève à l envoi d un lot : add rejeté, chargement abandonné, rien de perdu en silence', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const dir = new MemoryDir();
      const { db } = await open(dir, mode);
      await declare(db, false);
      const l = await db.bulkLoad('c');
      await expect(l.add(docs('s', 250), { onProgress: () => { throw new Error('stop'); } }), mode).rejects.toThrow('stop');
      await expect(l.add(docs('s', 10)), mode).rejects.toMatchObject({ code: 'CLOSED' });
      await expect(l.commit(), mode).rejects.toMatchObject({ code: 'CLOSED' });
      await isClean(dir, db, null);
      const again = await db.bulkLoad('c'); // la collection est libre
      await again.abort();
      db.close();
    }
  });

  it('un crochet de pause qui lève pendant le nettoyage : collection libérée, fichiers purgés', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const dir = new MemoryDir();
      const { db } = await open(dir, mode, { loop: { latency: () => 15 } });
      await declare(db, false);
      const before = new Set(await dir.list());
      const l = await db.bulkLoad('c');
      const adding = l.add(docs('h', 2000)).catch((e: unknown) => e);
      await new Promise((r) => setTimeout(r, 5));
      db.setPause(async () => { throw new Error('host down'); });
      await l.abort();
      db.setPause(null);
      await adding;
      expect((await dir.list()).filter((n) => !before.has(n)), mode).toEqual([]);
      await isClean(dir, db, null);
      await (await db.bulkLoad('c')).abort();
      db.close();
    }
  });

  it('abort pendant le commit ne rend la main qu après le nettoyage', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const dir = new MemoryDir();
      const { db } = await open(dir, mode, { merges: 1, mergeMaxDocs: 50_000, bulkChunkDocs: 1000, loop: { latency: () => 1 } });
      await declare(db, false);
      const l = await db.bulkLoad('c');
      await l.add(docs('f', 10_000));
      const loading = (db as unknown as { loading: Set<string> }).loading;
      let aborted: Promise<boolean> | null = null;
      let calls = 0;
      db.setPause(async () => {
        if (calls++ === 1) aborted = l.abort().then(() => loading.has('c'));
        await new Promise((r) => setTimeout(r, 0));
      });
      const err = await l.commit().catch((e: unknown) => e);
      db.setPause(null);
      expect(err, mode).toMatchObject({ code: 'CLOSED' });
      expect(await aborted, mode).toBe(false); // la collection n'était plus en chargement à son retour
      db.close();
    }
  }, 60_000);

  it('close() pendant le commit, fusion en vol : commit CLOSED, aucun rejet non géré, orphelins purgés', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const unhandled: unknown[] = [];
      const on = (e: unknown) => unhandled.push(e);
      process.on('unhandledRejection', on);
      const dir = new MemoryDir();
      const { db } = await open(dir, mode, { merges: 1, mergeMaxDocs: 50_000, bulkChunkDocs: 1000, loop: { latency: () => 1 } });
      await declare(db, false);
      const l = await db.bulkLoad('c');
      await l.add(docs('g', 10_000));
      let calls = 0;
      db.setPause(async () => {
        if (calls++ === 1) db.close();
        await new Promise((r) => setTimeout(r, 0));
      });
      const err = await l.commit().catch((e: unknown) => e);
      db.setPause(null);
      expect(err, mode).toMatchObject({ code: 'CLOSED' });
      await new Promise((r) => setTimeout(r, 40));
      expect(internals(db).auxBusy, mode).toBe(0);
      const again = await Engine.open(dir, { blockBytes: 256, cacheBytes: 1 << 16 });
      expect(new Set(await dir.list()), mode).toEqual(await referenced(dir, null));
      expect(again.stats().collections['c']?.docs ?? 0).toBe(0);
      again.close();
      process.off('unhandledRejection', on);
      expect(unhandled, mode).toEqual([]);
    }
  }, 60_000);

  it('progression en pipeline : chaque étape atteint son total, merge agrégé, ordre write puis merge puis check', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const { db } = await open(new MemoryDir(), mode, { merges: 2, mergeMaxDocs: 400, bulkChunkDocs: 50 });
      await declare(db, false);
      const seen: CommitProgress[] = [];
      await load(db, docs('pe', 1000), [1000], (p) => seen.push({ ...p }));
      const last = (step: CommitProgress['step']) => seen.filter((p) => p.step === step).at(-1);
      expect(last('write'), mode).toMatchObject({ done: 20, total: 20 });
      expect(last('merge'), mode).toMatchObject({ done: 1000, total: 1000 }); // paquets de 400, 400 et 200
      const first = (step: CommitProgress['step']) => seen.findIndex((p) => p.step === step);
      expect(first('write')).toBeLessThan(first('merge'));
      expect(seen.map((p) => p.step).lastIndexOf('merge')).toBeLessThan(first('check'));
      db.close();
    }
  });
  it('un crochet de pause qui attend abort() pendant le commit ne bloque pas le commit', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const dir = new MemoryDir();
      const mergeRunning = { n: 0 };
      const { db } = await open(dir, mode, { merges: 1, mergeMaxDocs: 50_000, bulkChunkDocs: 1000, mergeRunning, loop: { latency: () => 1 } });
      await declare(db, false);
      const before = new Set(await dir.list());
      const l = await db.bulkLoad('c');
      await l.add(docs('r', 10_000));
      const loading = (db as unknown as { loading: Set<string> }).loading;
      let hooked = 0;
      let aborted = false;
      let stillLoading = true;
      db.setPause(async () => {
        if (mergeRunning.n > 0 && !aborted) {
          aborted = true;
          hooked++;
          await l.abort(); // attend la fin du commit, qui attend ce crochet
          stillLoading = loading.has('c');
        }
      });
      const err = await Promise.race([l.commit().catch((e: unknown) => e), new Promise((r) => setTimeout(() => r('hang'), 8000))]);
      db.setPause(null);
      expect(err, mode).toMatchObject({ code: 'CLOSED' });
      expect(hooked, mode).toBe(1);
      expect(stillLoading, mode).toBe(false);
      expect((await dir.list()).filter((n) => !before.has(n)), mode).toEqual([]);
      await isClean(dir, db, null);
      db.close();
    }
  }, 60_000);

  it('un onProgress asynchrone qui attend abort() pendant le commit : commit CLOSED, nettoyé', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const dir = new MemoryDir();
      const { db } = await open(dir, mode, { merges: 1, mergeMaxDocs: 500, bulkChunkDocs: 100 });
      await declare(db, false);
      const before = new Set(await dir.list());
      const l = await db.bulkLoad('c');
      await l.add(docs('o', 1000));
      let aborting: Promise<void> | null = null;
      const onProgress = ((p: CommitProgress) => {
        if (p.step === 'write' && aborting === null) aborting = l.abort();
      }) as (p: CommitProgress) => void;
      const err = await Promise.race([l.commit({ onProgress }).catch((e: unknown) => e), new Promise((r) => setTimeout(() => r('hang'), 8000))]);
      expect(err, mode).toMatchObject({ code: 'CLOSED' });
      await Promise.race([aborting, new Promise((_, rej) => setTimeout(() => rej(new Error('abort bloqué')), 3000))]);
      expect((await dir.list()).filter((n) => !before.has(n)), mode).toEqual([]);
      await isClean(dir, db, null);
      db.close();
    }
  });

  it('pausePoint : appelé pendant l attente des travaux du commit (settle), lectures servies', async () => {
    const dir = new MemoryDir();
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    let inCommit = false;
    let pausesInCommit = 0;
    // Le seul lot (soumis au commit) ne finit que lorsque l'hôte a été appelé, ou après 400 ms
    const loop: LoopbackOptions = { gate: () => Promise.race([held, new Promise<void>((r) => setTimeout(r, 400))]) };
    const { db } = await open(dir, 'loopback', { bulkChunkDocs: 20, loop });
    await declare(db, false);
    db.setPause(async () => {
      if (!inCommit) return;
      pausesInCommit++;
      expect(await db.get('c', 'absent')).toBeNull();
      release();
    });
    const l = await db.bulkLoad('c');
    await l.add(docs('q', 15)); // sous le seuil : rien n'est soumis avant le commit
    inCommit = true;
    await l.commit();
    db.setPause(null);
    expect(pausesInCommit).toBe(1);
    db.close();
  });

  it('stockage plein au départ d une fusion : lots publiés, QUOTA gardé, mêmes réponses, compaction reprise (Inline et Loopback, 1 et 2 fusions)', async () => {
    const list = docs('qm', 1500);
    const ref = await open(new MemoryDir(), 'place', { mergeMaxDocs: 500 });
    await declare(ref.db, false);
    await load(ref.db, list);
    const expected = await answers(ref.db, false);
    ref.db.close();
    for (const mode of ['inline', 'loopback'] as const) {
      for (const merges of [1, 2]) {
        const dir = new MemoryDir();
        let armed = false;
        const { db } = await open(dir, mode, {
          merges,
          mergeMaxDocs: 500,
          onMerge: (seq) => {
            // Troisième paquet (lots 10 à 14), lancé au commit : tous les lots sont écrits ; la place d'une fusion manque, pas celle du manifeste
            if (seq === 10) {
              dir.quotaBytes = dir.usedBytes + 80_000;
              armed = true;
            }
          },
        });
        await declare(db, false);
        const l = await db.bulkLoad('c');
        await l.add(list);
        const err = await l.commit().catch((e: unknown) => e);
        const tag = `${mode} merges=${merges}`;
        expect(err, tag).toMatchObject({ code: 'QUOTA', info: { committed: true } });
        expect(armed, tag).toBe(true);
        expect(segmentsOf(db).reduce((n, x) => n + x.meta.docs, 0), tag).toBe(1500);
        expect(segmentsOf(db).length, tag).toBeGreaterThan(3); // au moins un paquet reste en lots
        expect(await answers(db, false), tag).toEqual(expected);
        await isClean(dir, db, null);
        dir.quotaBytes = null;
        await db.compact('c', { maxDocs: db.mergeMax });
        expect(segmentsOf(db).map((x) => x.meta.docs), tag).toEqual([500, 500, 500]);
        expect(await answers(db, false), `${tag} compacté`).toEqual(expected);
        db.close();
      }
    }
  });

  it('contre-pression : au plus slots + 1 lots en vol, sans fusion', async () => {
    const dir = new MemoryDir();
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    // Les écritures sont retenues jusqu'à ce que slots + 1 soient en vol ; la suivante doit attendre une fin
    const { db, made } = await open(dir, 'loopback', {
      loop: { slots: 2, gate: (kind, seq) => (kind === 'write' ? (seq === 2 ? (release(), undefined) : held) : undefined) },
      bulkChunkDocs: 50,
    });
    await declare(db, false);
    await load(db, docs('bp', 1000), [1000]);
    const lb = made.exec as LoopbackExecutor;
    expect(lb.calls.write).toBe(20);
    expect(lb.calls.merge).toBe(0);
    expect(lb.maxBy.write).toBe(3);
    expect(lb.maxConcurrency).toBe(3);
    await isClean(dir, db, null);
    db.close();
  });
  it('lots mesurés sur le document relu : mêmes coupes sur place et en pipeline (vecteur typé, fonction)', async () => {
    const cases: { setup: (db: Engine) => Promise<void>; list: Doc[] }[] = [
      {
        setup: async (db) => void (await db.ensureVectorIndex('c', 'v', { path: 'v', dims: 4 })),
        list: Array.from({ length: 12 }, (_, i) => ({ id: `d${i}`, v: new Float32Array([1, 2, 3, 4 + i]) as unknown as number[], t: 'x' })),
      },
      {
        setup: async (db) => void (await db.ensureIndex('c', 'f')),
        list: Array.from({ length: 12 }, (_, i) => ({ id: `dddddddddddd${i}`, f: (() => 1) as unknown as number })),
      },
    ];
    for (const [k, c] of cases.entries()) {
      const cut: number[][] = [];
      for (const mode of MODES) {
        const { db } = await open(new MemoryDir(), mode, { bulkChunkDocs: 100_000, bulkChunkBytes: 100, mergeMaxDocs: 2 });
        await db.ensureCollection('c', {});
        await c.setup(db);
        const l = await db.bulkLoad('c');
        await l.add(c.list);
        await l.commit();
        cut.push(segmentsOf(db).map((s) => s.meta.docs));
        db.close();
      }
      expect(cut[0]!.length, `cas ${k}`).toBeGreaterThan(1);
      expect(cut[1], `cas ${k} inline`).toEqual(cut[0]);
      expect(cut[2], `cas ${k} loopback`).toEqual(cut[0]);
    }
  });

  it('seuil d octets : la coupe tombe sur l égalité exacte, comme sur place', async () => {
    const list: Doc[] = Array.from({ length: 12 }, (_, i) => ({ id: `d${String(i).padStart(2, '0')}`, t: 'xxxx' }));
    // id (3) + corps {"t":"xxxx"} (12) = 15 par document : 45 octets = 3 documents pile
    for (const mode of MODES) {
      const { db } = await open(new MemoryDir(), mode, { bulkChunkDocs: 100_000, bulkChunkBytes: 45, mergeMaxDocs: 2 });
      await db.ensureCollection('c', {});
      const l = await db.bulkLoad('c');
      await l.add(list);
      await l.commit();
      expect(segmentsOf(db).map((s) => s.meta.docs), mode).toEqual([3, 3, 3, 3]);
      db.close();
    }
  });

  it('id en double : le plus petit est nommé, même si un paquet fusionné en contient un plus grand', async () => {
    for (const mode of ['inline', 'loopback'] as const) {
      const { db } = await open(new MemoryDir(), mode, { merges: 1, mergeMaxDocs: 20, bulkChunkDocs: 10 });
      await db.ensureCollection('c', {});
      const ids = Array.from({ length: 40 }, (_, i) => `u${String(i).padStart(2, '0')}`);
      ids[0] = 'z'; // lot 0
      ids[10] = 'z'; // lot 1 : doublon dans le paquet (lots 0 et 1)
      ids[11] = 'a'; // lot 1
      ids[20] = 'a'; // lot 2 : doublon entre deux paquets
      const l = await db.bulkLoad('c');
      await l.add(ids.map((id) => ({ id })));
      const err = await l.commit().catch((e: unknown) => e);
      expect(err, mode).toMatchObject({ code: 'INVALID' });
      expect((err as Error).message, mode).toContain(': a');
      db.close();
    }
  });

  it('erreur du crochet de pause pendant add : le chargement est perdu, pas de lot manquant en silence', async () => {
    const dir = new MemoryDir();
    const { db } = await open(dir, 'loopback', { bulkChunkDocs: 10, loop: { slots: 1, latency: () => 20 } });
    await declare(db, false);
    let n = 0;
    db.setPause(async () => {
      if (n++ === 0) throw new Error('host');
    });
    const l = await db.bulkLoad('c');
    await expect(l.add(docs('h', 100))).rejects.toThrow('host');
    await expect(l.add(docs('h2', 10))).rejects.toBeDefined();
    await expect(l.commit()).rejects.toBeDefined();
    expect(internals(db).auxBusy).toBe(0);
    await isClean(dir, db, null);
    db.close();
  });

  it('un second abort rend la main une fois le nettoyage fait', async () => {
    const dir = new MemoryDir();
    const { db, made } = await open(dir, 'loopback', { loop: { latency: () => 15 } });
    await declare(db, false);
    const before = new Set(await dir.list());
    const l = await db.bulkLoad('c');
    const adding = l.add(docs('a2', 2000)).catch((e: unknown) => e);
    await until(() => (made.exec as LoopbackExecutor).running > 0);
    const first = l.abort();
    await l.abort();
    expect((await dir.list()).filter((x) => !before.has(x))).toEqual([]);
    expect(internals(db).auxBusy).toBe(0);
    await first;
    await adding;
    db.close();
  });

  it('une panne de fusion autre que QUOTA fait échouer le chargement, rien n est publié', async () => {
    const dir = new MemoryDir();
    const { db } = await open(dir, 'loopback', { merges: 1, mergeMaxDocs: 500, loop: { fail: (kind) => (kind === 'merge' ? new Error('panne') : undefined) } });
    await declare(db, false);
    const before = new Set(await dir.list());
    const l = await db.bulkLoad('c');
    await l.add(docs('mf', 400));
    await expect(l.commit()).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(segmentsOf(db).length).toBe(0);
    expect((await dir.list()).filter((x) => !before.has(x))).toEqual([]);
    await isClean(dir, db, null);
    db.close();
  });

  it('après un QUOTA de fusion, aucune autre fusion n est lancée, même pour un paquet fermé plus tard', async () => {
    const dir = new MemoryDir();
    const loop: LoopbackOptions = {
      latency: (kind, seq) => (kind === 'write' && seq >= 4 ? 30 : 0), // les derniers lots arrivent après l'échec
      fail: (kind, seq) => (kind === 'merge' && seq === 0 ? new NeuroneDBError('QUOTA', 'plein') : undefined),
    };
    const { db, made } = await open(dir, 'loopback', { merges: 1, mergeMaxDocs: 200, bulkChunkDocs: 100, loop });
    await declare(db, false);
    const list = docs('ms', 600);
    const l = await db.bulkLoad('c');
    await l.add(list);
    await l.commit();
    expect((made.exec as LoopbackExecutor).calls.merge).toBe(1);
    expect((await scanAll(db)).length).toBe(600);
    await isClean(dir, db, null);
    db.close();
  });

  it('fusion indisponible (null) : lots intacts, aucune autre fusion, mêmes réponses, aucune erreur', async () => {
    const dir = new MemoryDir();
    const loop: LoopbackOptions = {
      latency: (kind, seq) => (kind === 'write' && seq >= 4 ? 30 : 0),
      unavailable: (seq) => seq === 0,
    };
    const { db, made } = await open(dir, 'loopback', { merges: 1, mergeMaxDocs: 200, bulkChunkDocs: 100, loop });
    await declare(db, false);
    const list = docs('mn', 600);
    const l = await db.bulkLoad('c');
    await l.add(list);
    const res = await l.commit();
    expect(res.docs).toBe(600);
    expect((made.exec as LoopbackExecutor).calls.merge).toBe(1); // mergeStopped comme après un QUOTA
    expect(segmentsOf(db).map((s) => s.meta.docs)).toEqual([200, 200, 200]); // le compact final a fait le travail
    expect((await scanAll(db)).length).toBe(600);
    expect(internals(db).unpublished.size).toBe(0);
    await isClean(dir, db, null);
    db.close();
  });

  it('fusion indisponible : les lots de son paquet s ouvrent au commit avec des réessais allongés (10 essais, pas 3)', async () => {
    const dir = new MemoryDir();
    const loop: LoopbackOptions = { latency: (kind, seq) => (kind === 'write' && seq >= 4 ? 30 : 0), unavailable: (seq) => seq === 0 };
    const { db } = await open(dir, 'loopback', { merges: 1, mergeMaxDocs: 200, bulkChunkDocs: 100, loop });
    await declare(db, false);
    let armed = false;
    let busy = 0;
    const open0 = dir.open.bind(dir);
    dir.open = async (name: string, create: boolean) => {
      if (armed && !create && !name.startsWith('manifest') && busy++ < 6) throw new FileBusyError(name); // la première ouverture est celle d'un lot du paquet non fusionné
      return open0(name, create);
    };
    const l = await db.bulkLoad('c');
    await l.add(docs('sl', 600));
    const res = await l.commit({ onProgress: (p) => (armed ||= p.step === 'write' && p.done === p.total) });
    expect(res.docs).toBe(600);
    expect(busy).toBeGreaterThan(6);
    expect((await scanAll(db)).length).toBe(600);
    await isClean(dir, db, null);
    db.close();
  });

  it('progression des fusions : jamais en arrière, total ramené à ce qui est fusionné après un arrêt, compaction finale dans la même échelle', async () => {
    const dir = new MemoryDir();
    const loop: LoopbackOptions = {
      latency: (kind, seq) => (kind === 'write' && seq >= 4 ? 30 : 0),
      fail: (kind, seq) => (kind === 'merge' && seq === 2 ? new NeuroneDBError('QUOTA', 'plein') : undefined), // le second paquet échoue, le premier est fusionné
      after: (kind, seq) => void (kind === 'merge' && seq === 2 && (stopAt = seen.length)), // l'événement suivant est celui de l'arrêt
    };
    const seen: { done: number; total: number }[] = [];
    let stopAt = -1;
    const { db } = await open(dir, 'loopback', { merges: 1, mergeMaxDocs: 200, bulkChunkDocs: 100, loop });
    await declare(db, false);
    const l = await db.bulkLoad('c');
    await l.add(docs('pg', 600));
    await l.commit({ onProgress: (p) => p.step === 'merge' && seen.push({ done: p.done, total: p.total }) });
    expect(seen.length).toBeGreaterThan(2);
    for (let i = 1; i < seen.length; i++) expect(seen[i]!.done).toBeGreaterThanOrEqual(seen[i - 1]!.done);
    for (const e of seen) expect(e.done).toBeLessThanOrEqual(e.total);
    expect(seen[0]!.done).toBe(200); // premier paquet fusionné ; son total dépend de l'heure de fermeture du second (200 ou 400)
    expect(stopAt).toBeGreaterThan(0);
    expect(seen[stopAt]).toEqual({ done: 200, total: 200 }); // arrêt : le paquet en échec sort du total, le dernier paquet n'y entre pas
    expect(seen.at(-1)!.done).toBe(seen.at(-1)!.total);
    expect(seen.at(-1)!.total).toBe(600);
    db.close();
  });

  it('progression des fusions : un paquet fermé après l arrêt n entre pas dans le total d une fusion encore en vol', async () => {
    const dir = new MemoryDir();
    const loop: LoopbackOptions = {
      latency: (kind, seq) => (kind === 'write' ? (seq >= 6 ? 60 : seq >= 4 ? 30 : 0) : kind === 'merge' && seq === 0 ? 120 : 0), // le premier paquet fusionne longtemps
      fail: (kind, seq) => (kind === 'merge' && seq === 2 ? new NeuroneDBError('QUOTA', 'plein') : undefined), // le second échoue pendant ce temps, le troisième se ferme ensuite
    };
    const { db } = await open(dir, 'loopback', { merges: 2, mergeMaxDocs: 200, bulkChunkDocs: 100, loop });
    await declare(db, false);
    const seen: { done: number; total: number }[] = [];
    const l = await db.bulkLoad('c');
    await l.add(docs('pq', 800));
    await l.commit({ onProgress: (p) => p.step === 'merge' && seen.push({ done: p.done, total: p.total }) });
    expect(seen[0]).toEqual({ done: 200, total: 200 });
    db.close();
  });

  it('ouverture d un segment final : 3 essais sur FileBusyError', async () => {
    for (const fails of [2, Infinity]) {
      const dir = new MemoryDir();
      const { db } = await open(dir, 'loopback', { mergeMaxDocs: 500 });
      await declare(db, false);
      const open0 = dir.open.bind(dir);
      let busy = 0;
      dir.open = async (name: string, create: boolean) => {
        if (!create && !name.startsWith('manifest') && busy++ < fails) throw new FileBusyError(name);
        return open0(name, create);
      };
      const l = await db.bulkLoad('c');
      await l.add(docs('o', 150));
      if (fails === 2) {
        expect((await l.commit()).docs).toBe(150);
        expect((await scanAll(db)).length).toBe(150);
      } else {
        await expect(l.commit()).rejects.toBeInstanceOf(FileBusyError);
        expect(busy).toBe(3);
        await isClean(dir, db, null);
      }
      db.close();
    }
  });

  it('échec après ouverture des segments finaux : aucune poignée ne reste prise', async () => {
    const dir = new MemoryDir();
    const { db } = await open(dir, 'loopback', { bulkChunkDocs: 10, mergeMaxDocs: 500 });
    await db.ensureCollection('c', {});
    const held = new Map<string, number>();
    const open0 = dir.open.bind(dir);
    const remove0 = dir.remove.bind(dir);
    dir.open = async (name: string, create: boolean) => {
      const f = await open0(name, create);
      held.set(name, (held.get(name) ?? 0) + 1);
      const close = f.close.bind(f);
      f.close = () => {
        held.set(name, (held.get(name) ?? 1) - 1);
        close();
      };
      return f;
    };
    dir.remove = async (name: string) => {
      if ((held.get(name) ?? 0) > 0) throw new FileBusyError(name); // comme OPFS : un fichier tenu ne se supprime pas
      return remove0(name);
    };
    const ids = Array.from({ length: 30 }, (_, i) => `u${i}`);
    ids[25] = 'u3'; // doublon entre deux lots, vu à la comparaison finale (segments déjà ouverts)
    const l = await db.bulkLoad('c');
    await l.add(ids.map((id) => ({ id })));
    await expect(l.commit()).rejects.toMatchObject({ code: 'INVALID' });
    expect([...held.values()].filter((n) => n > 0)).toEqual([]);
    await isClean(dir, db, null);
    db.close();
  });
});
