// Fusion bornée (décision 43) : la fusion finale d'un chargement en masse réunit ses lots en segments d'au
// plus `mergeMaxDocs` documents, chacun publié avant le suivant ; la compaction par niveaux ne refusionne
// pas ces segments « clos » ; `compact` avec `maxDocs` reprend une fusion interrompue sans rien réécrire
// de ce qui est déjà fait.

import { describe, expect, it } from 'vitest';
import { Engine, runsOf, type CommitProgress, type Doc, type EngineOptions } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';
import type { Segment } from '../../src/storage/segment';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 5 + 3) & 0xff);
const N = 2000;
// Ids dans le désordre : les lots (triés chacun) se recouvrent
const idOf = (i: number) => `d${String((i * 7919) % N).padStart(5, '0')}`;
const docOf = (i: number): Doc => ({ id: idOf(i), label: `mot${i} commun`, pos: { x: i % 50, y: Math.floor(i / 50) }, notes: 'n'.repeat(200) });
const ALL = Array.from({ length: N }, (_, i) => docOf(i));

async function open(dir: MemoryDir, opts: Partial<EngineOptions> = {}) {
  const db = await Engine.open(dir, { key: KEY, blockBytes: 512, cacheBytes: 1 << 16, bulkChunkDocs: 100, mergeMaxDocs: 500, ...opts } as EngineOptions);
  await db.ensureCollection('c');
  await db.ensureIndex('c', 'label');
  await db.ensurePointIndex('c', 'pos', { x: 'pos.x', y: 'pos.y' });
  await db.ensureTextIndex('c', 'text', ['label']);
  return db;
}

async function load(db: Engine, onProgress?: (p: CommitProgress) => void) {
  const l = await db.bulkLoad('c');
  for (let i = 0; i < N; i += 250) await l.add(ALL.slice(i, i + 250));
  return l.commit(onProgress ? { onProgress } : {});
}

/** Segments de la collection (ids et documents), dans l'ordre. */
const segmentsOf = (db: Engine) =>
  (db as unknown as { colls: Map<string, { segments: Segment[] }> }).colls.get('c')!.segments.map((s) => ({ id: s.meta.id, docs: s.meta.docs }));

/** Documents lus par un parcours complet. */
async function countAll(db: Engine): Promise<number> {
  let n = 0;
  let after: string | null = null;
  do {
    const page: { docs: Doc[]; next: string | null } = await db.scan('c', { limit: 300, after });
    n += page.docs.length;
    after = page.next;
  } while (after !== null);
  return n;
}

async function expectContent(db: Engine, present: readonly Doc[]) {
  const got = await db.getMany('c', ALL.map((d) => d.id));
  const keep = new Set(present.map((d) => d.id));
  ALL.forEach((d, i) => expect(got[i] ?? null, d.id).toEqual(keep.has(d.id) ? d : null));
  expect(await countAll(db)).toBe(present.length);
  const grid = await db.gridCount('c', 'pos', { minX: -1, minY: -1, maxX: 100, maxY: 100 }, { cols: 1, rows: 1 });
  expect(grid.total).toBe(present.length);
  for (const d of present.slice(0, 5)) {
    const word = (d['label'] as string).split(' ')[0]!;
    expect((await db.search('c', 'text', word, { limit: 2000 })).docs.map((x) => x.id)).toContain(d.id);
  }
  expect((await db.find('c', { where: { label: present[7]!['label'] as string } })).docs.map((x) => x.id)).toEqual([present[7]!.id]);
}

describe('runsOf', () => {
  const seg = (docs: number) => ({ meta: { docs } }) as Segment;
  it('paquets de voisins dans le plafond, somme égale comprise ; un segment trop gros seul ; déterministe', () => {
    const segs = [seg(100), seg(200), seg(200), seg(600), seg(50), seg(450), seg(1)];
    const sizes = (runs: Segment[][]) => runs.map((r) => r.map((s) => s.meta.docs));
    expect(sizes(runsOf(segs, 500))).toEqual([[100, 200, 200], [600], [50, 450], [1]]);
    expect(sizes(runsOf(segs, 500))).toEqual(sizes(runsOf(segs, 500)));
    expect(sizes(runsOf(segs, 500, (s) => s.meta.docs / 2))).toEqual([[100, 200, 200], [600, 50], [450, 1]]);
    expect(runsOf([], 500)).toEqual([]);
  });
});

describe('Fusion bornée du chargement en masse', () => {
  it('lots réunis en segments d’au plus mergeMaxDocs, mêmes résultats, avant et après réouverture', async () => {
    const dir = new MemoryDir();
    let db = await open(dir);
    const steps: CommitProgress[] = [];
    const r = await load(db, (p) => steps.push(p));
    expect(r).toMatchObject({ docs: N, segments: 4 });
    expect(segmentsOf(db).map((s) => s.docs)).toEqual([500, 500, 500, 500]);
    await expectContent(db, ALL);
    // Avancement de la fusion : une seule barre, croissante, jusqu'au total
    const merge = steps.filter((p) => p.step === 'merge');
    expect(merge.every((p) => p.total === N)).toBe(true);
    expect(merge.every((p, i) => i === 0 || p.done >= merge[i - 1]!.done)).toBe(true);
    expect(merge.at(-1)!.done).toBe(N);
    db.close();
    db = await open(dir);
    await expectContent(db, ALL);
    db.close();
  });

  it('tout tient dans le plafond : un seul segment, comme avant', async () => {
    const db = await open(new MemoryDir(), { mergeMaxDocs: 1_000_000 });
    expect(await load(db)).toMatchObject({ docs: N, segments: 1 });
    await expectContent(db, ALL);
    db.close();
  });

  it('espace au pic : un paquet en plus, pas tout le chargement', async () => {
    const peak = async (mergeMaxDocs: number) => {
      const dir = new MemoryDir();
      const db = await open(dir, { mergeMaxDocs });
      const writeAt = dir.writeAt.bind(dir);
      let max = 0;
      dir.writeAt = (...a: Parameters<typeof writeAt>) => {
        writeAt(...a);
        max = Math.max(max, dir.usedBytes);
      };
      let before = 0;
      await load(db, (p) => {
        if (p.step === 'check' && before === 0) before = dir.usedBytes;
      });
      const after = dir.usedBytes;
      db.close();
      return { extra: max - Math.max(before, after), after };
    };
    const bounded = await peak(500);
    const whole = await peak(1_000_000);
    // Un paquet est un quart du tout ; la fusion d'un seul coup en demande le tout
    expect(bounded.extra).toBeLessThan(0.45 * bounded.after);
    expect(whole.extra).toBeGreaterThan(0.8 * whole.after);
  });

  it('stockage plein au milieu de la fusion : chargement validé, paquets faits gardés, reprise par compact(maxDocs)', async () => {
    const dir = new MemoryDir();
    let db = await open(dir);
    let armed = false;
    const err = await load(db, (p) => {
      if (!armed && p.step === 'merge' && p.done > 700) {
        armed = true;
        dir.quotaBytes = dir.usedBytes + 2000;
      }
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'QUOTA', info: { committed: true } });
    dir.quotaBytes = null;
    const sizes = segmentsOf(db).map((s) => s.docs);
    expect(sizes[0]).toBe(500); // premier paquet fusionné et publié
    expect(sizes.length).toBeGreaterThan(4); // le reste encore en lots
    await expectContent(db, ALL);
    await db.compact('c', { maxDocs: 500 });
    expect(segmentsOf(db).map((s) => s.docs)).toEqual([500, 500, 500, 500]);
    await expectContent(db, ALL);
    db.close();
    db = await open(dir);
    await expectContent(db, ALL);
    db.close();
  });

  it('compact(maxDocs) : segments sains laissés tels quels, masqués réécrits, masques des autres gardés ; rappelé, il n’écrit rien', async () => {
    const dir = new MemoryDir();
    const db = await open(dir);
    await load(db);
    const before = segmentsOf(db);
    // Dix documents du deuxième segment supprimés (vidés en un segment de masques)
    const second = new Set<string>();
    for (const d of ALL) if (second.size < 10 && (await db.getMany('c', [d.id]))[0] !== null) second.add(d.id);
    const gone = ALL.filter((d) => second.has(d.id));
    await db.deleteMany('c', [...second]);
    await db.flush();
    await db.compact('c', { maxDocs: 500 });
    const after = segmentsOf(db);
    expect(after.reduce((n, s) => n + s.docs, 0)).toBe(N - 10);
    // Les segments sans masque gardent leur id
    const kept = after.filter((s) => before.some((b) => b.id === s.id));
    expect(kept.length).toBeGreaterThanOrEqual(2);
    expect(db.stats().collections['c']).toMatchObject({ masks: 0 });
    await expectContent(
      db,
      ALL.filter((d) => !gone.includes(d)),
    );
    // Rappelée sans changement : rien de réécrit
    const used = dir.usedBytes;
    await db.compact('c', { maxDocs: 500 });
    expect(segmentsOf(db)).toEqual(after);
    expect(dir.usedBytes).toBe(used);
    // Sans maxDocs : tout réuni, comme avant
    await db.compact('c');
    expect(segmentsOf(db).map((s) => s.docs)).toEqual([N - 10]);
    db.close();
  });

  it('compaction par niveaux : les segments clos ne sont pas refusionnés par les vidages suivants', async () => {
    const dir = new MemoryDir();
    const db = await open(dir, { deltaMaxRows: 40, maxSegments: 2 });
    await load(db);
    const closed = segmentsOf(db).map((s) => s.id);
    expect(closed).toHaveLength(4);
    const extra: Doc[] = [];
    for (let k = 0; k < 12; k++) {
      const batch = Array.from({ length: 40 }, (_, j) => ({ id: `x${String(k * 40 + j).padStart(4, '0')}`, label: `extra${k * 40 + j}`, pos: { x: j, y: k } }));
      extra.push(...batch);
      await db.putMany('c', batch);
    }
    await db.flush();
    const now = segmentsOf(db);
    expect(now.filter((s) => closed.includes(s.id)).map((s) => s.id)).toEqual(closed);
    // Les nouveaux, fusionnés entre eux par niveaux (deux par niveau au plus)
    expect(now.length - closed.length).toBeLessThanOrEqual(6);
    expect(await countAll(db)).toBe(N + extra.length);
    db.close();
  });

  it('compact(maxDocs) plus petit que les segments : le segment de masques seuls part une fois, puis plus rien n’est réécrit', async () => {
    const dir = new MemoryDir();
    const db = await open(dir);
    await load(db);
    const victims = ALL.slice(0, 5).map((d) => d.id);
    await db.deleteMany('c', victims);
    await db.flush();
    expect(segmentsOf(db).at(-1)!.docs).toBe(0); // le vidage n'a écrit que des masques
    await db.compact('c', { maxDocs: 400 });
    const after = segmentsOf(db);
    expect(after.every((s) => s.docs > 0)).toBe(true);
    expect(after.reduce((n, s) => n + s.docs, 0)).toBe(N - 5);
    const used = dir.usedBytes;
    await db.compact('c', { maxDocs: 400 });
    expect(segmentsOf(db)).toEqual(after);
    expect(dir.usedBytes).toBe(used);
    await expectContent(db, ALL.filter((d) => !victims.includes(d.id)));
    db.close();
  });

  it('plafond sous deux vidages : les segments de vidage restent fusionnés par niveaux', async () => {
    const db = await open(new MemoryDir(), { deltaMaxRows: 40, maxSegments: 2, mergeMaxDocs: 50 });
    for (let k = 0; k < 16; k++) await db.putMany('c', Array.from({ length: 40 }, (_, j) => ({ id: `y${String(k * 40 + j).padStart(4, '0')}`, label: 'y' })));
    await db.flush();
    // Sans borne basse, chaque vidage de 40 (plus de la moitié de 50) aurait été clos : 16 segments
    expect(segmentsOf(db).length).toBeLessThanOrEqual(8);
    expect(await countAll(db)).toBe(640);
    db.close();
  });

  it('option invalide refusée', async () => {
    await expect(Engine.open(new MemoryDir(), { key: KEY, mergeMaxDocs: 1 } as EngineOptions)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(Engine.open(new MemoryDir(), { key: KEY, mergeMaxDocs: 2.5 } as EngineOptions)).rejects.toMatchObject({ code: 'INVALID' });
  });
});
