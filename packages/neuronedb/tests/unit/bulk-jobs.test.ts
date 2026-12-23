// Travaux du chargement en masse en fonctions libres (writeLot, mergePacket), fusion annulable,
// TrackingDir et garde de purge du moteur.

import { describe, expect, it } from 'vitest';
import { Engine, type Doc } from '../../src/engine';
import { BlockCache } from '../../src/storage/cache';
import { LotBuilder, mergePacket, prepareLot, writeLot } from '../../src/storage/bulkJobs';
import { mergeSegments } from '../../src/storage/compact';
import { MemoryDir, TrackingDir } from '../../src/storage/fs';
import { Segment, segmentFileNames, type SegmentMeta } from '../../src/storage/segment';
import type { IndexSpec } from '../../src/indexes/specs';

const BLOCK = 256;
const INDEXES: IndexSpec[] = [{ kind: 'field', path: 'k', fold: false }];
const doc = (id: string, k: number): Doc => ({ id, k, label: `doc ${id}` });
const texts = (ids: string[]) => ids.map((id, i) => JSON.stringify(doc(id, i % 7)));
const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(6, '0')}`);

async function lots(dir: MemoryDir, lists: string[][]): Promise<SegmentMeta[]> {
  const out: SegmentMeta[] = [];
  for (const l of lists) out.push(await writeLot(dir, null, BLOCK, prepareLot(null, INDEXES, texts(l))));
  return out;
}

const files = (metas: readonly SegmentMeta[]) => metas.flatMap((m) => segmentFileNames(m));

describe('LotBuilder et prepareLot', () => {
  it('prepareLot donne le même lot que push document par document', () => {
    const list = ids('a', 20);
    const lot = new LotBuilder(null, INDEXES);
    for (const t of texts(list)) lot.push(JSON.parse(t) as Doc);
    expect(lot.size).toBe(20);
    const a = lot.take();
    const b = prepareLot(null, INDEXES, texts(list));
    expect(b.ids).toEqual(a.ids);
    expect(b.bodies).toEqual(a.bodies);
    expect(lot.size).toBe(0);
    expect(lot.chars).toBe(0);
  });
});

describe('mergePacket', () => {
  it('fusionne des lots, supprime leurs fichiers, rend un segment lisible', async () => {
    const dir = new MemoryDir();
    const db = await Engine.open(dir, { key: null, blockBytes: BLOCK, cacheBytes: 1 << 16 }); // avant : sa purge d'ouverture
    const lists = [ids('a', 300), ids('b', 200), ids('c', 100)];
    const metas = await lots(dir, lists);
    const lotFiles = files(metas);
    const before = (await dir.list()).length - lotFiles.length; // manifestes, journal
    const { meta, removed } = await mergePacket(dir, null, BLOCK, metas, { edges: false, indexes: INDEXES, cacheBytes: 1 << 16 });
    expect(meta.docs).toBe(600);
    expect([...removed].sort()).toEqual([...lotFiles].sort());
    const left = await dir.list();
    expect(left.some((f) => lotFiles.includes(f))).toBe(false);
    for (const f of segmentFileNames(meta)) expect(left).toContain(f);
    expect(left.length).toBe(segmentFileNames(meta).length + before);

    // Publié par un moteur : tous les documents sont lisibles
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'k');
    await db.bulkLoad('c');
    const seg = await Segment.open(dir, null, (db as unknown as { cache: BlockCache }).cache, meta);
    await db.publishBulk('c', [seg]);
    expect(await db.get('c', 'b000199')).toEqual(doc('b000199', 199 % 7));
    expect(await db.get('c', 'c000099')).toEqual(doc('c000099', 99 % 7));
    expect(await db.get('c', 'zzz')).toBeNull();
    db.close();
  });

  it('id en double entre lots : INVALID, lots intacts, aucun fichier en plus', async () => {
    const dir = new MemoryDir();
    const metas = await lots(dir, [ids('a', 50), [...ids('b', 10), 'a000007']]);
    const before = [...(await dir.list())].sort();
    const err = await mergePacket(dir, null, BLOCK, metas, { edges: false, indexes: INDEXES, cacheBytes: 1 << 16 }).catch((e) => e);
    expect(err).toMatchObject({ code: 'INVALID', message: 'Id en double dans le chargement : a000007' });
    expect([...(await dir.list())].sort()).toEqual(before);
  });

  it('sans l\'option, un id en double entre segments reste une corruption', async () => {
    const dir = new MemoryDir();
    const metas = await lots(dir, [ids('a', 5), ['a000003']]);
    const cache = new BlockCache(1 << 16, BLOCK);
    const segs = [await Segment.open(dir, null, cache, metas[0]!), await Segment.open(dir, null, cache, metas[1]!)];
    const before = [...(await dir.list())].sort();
    const err = await mergeSegments(dir, null, BLOCK, segs.map((seg) => ({ seg })), { edges: false, indexes: INDEXES }).catch((e) => e);
    expect(err).toMatchObject({ code: 'CORRUPT' });
    expect([...(await dir.list())].sort()).toEqual(before);
    for (const s of segs) s.close();
  });

  it('annulation en cours de fusion : AbortError, lots intacts, sorties supprimées', async () => {
    const dir = new MemoryDir();
    const metas = await lots(dir, [ids('a', 3000), ids('b', 3000), ids('c', 3000)]);
    const before = [...(await dir.list())].sort();
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 0);
    const err = await mergePacket(dir, null, BLOCK, metas, { edges: false, indexes: INDEXES, cacheBytes: 1 << 16, signal: ctl.signal }).catch((e) => e);
    expect(err).toMatchObject({ name: 'AbortError' });
    expect([...(await dir.list())].sort()).toEqual(before);
  });

  it('annulation vue même si scheduler.yield ne cède pas à la boucle (Chromium dans un Worker)', async () => {
    const g = globalThis as { scheduler?: unknown };
    const saved = g.scheduler;
    g.scheduler = { yield: () => Promise.resolve() }; // une micro-tâche : aucun message ni minuterie n'est servi
    try {
      const dir = new MemoryDir();
      const metas = await lots(dir, [ids('a', 3000), ids('b', 3000), ids('c', 3000)]);
      const before = [...(await dir.list())].sort();
      const ctl = new AbortController();
      setTimeout(() => ctl.abort(), 0);
      const err = await mergePacket(dir, null, BLOCK, metas, { edges: false, indexes: INDEXES, cacheBytes: 1 << 16, signal: ctl.signal }).catch((e) => e);
      expect(err).toMatchObject({ name: 'AbortError' });
      expect([...(await dir.list())].sort()).toEqual(before);
    } finally {
      g.scheduler = saved;
    }
  });

  it('signal déjà annulé : échec avant toute écriture', async () => {
    const dir = new MemoryDir();
    const metas = await lots(dir, [ids('a', 20), ids('b', 20)]);
    const before = [...(await dir.list())].sort();
    const ctl = new AbortController();
    ctl.abort();
    const err = await mergePacket(dir, null, BLOCK, metas, { edges: false, indexes: INDEXES, cacheBytes: 1 << 16, signal: ctl.signal }).catch((e) => e);
    expect(err).toMatchObject({ name: 'AbortError' });
    expect([...(await dir.list())].sort()).toEqual(before);
  });
});

describe('TrackingDir', () => {
  it('retient les créations et les supprime, sans toucher aux autres fichiers', async () => {
    const inner = new MemoryDir();
    (await inner.open('old', true)).close();
    const t = new TrackingDir(inner);
    (await t.open('a', true)).close();
    (await t.open('b', true)).close();
    (await t.open('old', false)).close();
    await t.remove('b');
    expect(t.names).toEqual(['a']);
    await t.discardAll();
    expect(t.names).toEqual([]);
    expect(await inner.list()).toEqual(['old']);
  });
});

describe('Garde de purge et removeOrphans', () => {
  class Probe extends MemoryDir {
    busy = new Set<string>();
    onList: (() => void) | null = null;
    override async remove(name: string): Promise<void> {
      if (this.busy.has(name)) throw new Error('busy');
      await super.remove(name);
    }
    override async list(): Promise<string[]> {
      const names = await super.list();
      this.onList?.();
      return names;
    }
  }
  const orphan = async (dir: MemoryDir, name: string) => (await dir.open(name, true)).close();
  type Internals = { removeOrphans(): Promise<void>; unpublished: Set<string>; auxBusy: number; sweepWanted: boolean };
  const internals = (db: Engine) => db as unknown as Internals;

  it('un remove en échec remonte de la purge, comme avant le mode pipeline', async () => {
    const dir = new Probe();
    const db = await Engine.open(dir, { key: null });
    await orphan(dir, 'o1');
    dir.busy.add('o1');
    await expect(internals(db).removeOrphans()).rejects.toThrow('busy');
    db.close();
  });

  it('beginBulk reporte la purge, endBulk la rejoue une fois', async () => {
    const dir = new MemoryDir();
    const db = await Engine.open(dir, { key: null });
    await orphan(dir, 'o');
    db.beginBulk();
    db.beginBulk();
    await internals(db).removeOrphans();
    expect(await dir.list()).toContain('o');
    expect(internals(db).sweepWanted).toBe(true);
    await db.endBulk();
    expect(await dir.list()).toContain('o'); // encore un chargeur
    await db.endBulk();
    expect(await dir.list()).not.toContain('o');
    expect(internals(db).auxBusy).toBe(0);
    expect(internals(db).sweepWanted).toBe(false);
    await db.endBulk(); // sans effet : jamais négatif
    expect(internals(db).auxBusy).toBe(0);
    db.close();
  });

  it('close remet la garde à zéro', async () => {
    const dir = new MemoryDir();
    const db = await Engine.open(dir, { key: null });
    db.beginBulk();
    await internals(db).removeOrphans();
    db.close();
    expect(internals(db).auxBusy).toBe(0);
    expect(internals(db).sweepWanted).toBe(false);
    await db.endBulk();
  });
});
