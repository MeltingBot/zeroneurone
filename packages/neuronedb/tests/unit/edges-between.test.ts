// edgesBetween : les arêtes entre deux nœuds (les deux sens), par date puis id, page par page avec un
// curseur. Toutes les pages mises bout à bout donnent chaque arête une fois, dans l'ordre, quel que soit
// le nombre d'arêtes d'une même date à la coupure, à travers segments, delta, retouches et suppressions.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Engine, type Doc as EngineDoc } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';
import { DEFAULT_EDGE_FIELDS } from '../../src/shared';
import { Manifest } from '../../src/storage/manifest';
import { createRng, randInt } from '../../generator/rng';

type Doc = EngineDoc;

describe('edgesBetween', () => {
  it('pages des arêtes entre deux nœuds par date puis id : égal au calcul direct, aucune perdue aux égalités', async () => {
    const rng = createRng('edges', 'between');
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 50, maxSegments: 3 });
    await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
    const edges = new Map<string, Doc>();
    for (let round = 0; round < 8; round++) {
      // Peu de nœuds et peu de dates : beaucoup d'arêtes par paire, beaucoup à la même date
      const docs = Array.from({ length: 60 }, () => {
        const from = `n${randInt(rng, 5)}`;
        const d: Doc = { id: `e${randInt(rng, 300)}`, from, to: randInt(rng, 10) === 0 ? from : `n${randInt(rng, 5)}` };
        if (randInt(rng, 6) > 0) d.at = randInt(rng, 12) * 1000 - 3000;
        return d;
      });
      const gone = Array.from({ length: 6 }, () => `e${randInt(rng, 300)}`);
      await db.putMany('e', docs);
      await db.deleteMany('e', gone);
      for (const d of docs) edges.set(d.id, d);
      for (const id of gone) edges.delete(id);
      for (let k = 0; k < 12; k++) {
        const a = `n${randInt(rng, 5)}`;
        const b = randInt(rng, 8) === 0 ? a : `n${randInt(rng, 5)}`;
        const window = randInt(rng, 3) === 0 ? ([randInt(rng, 4) * 1000 - 3000, 2000 + randInt(rng, 6) * 1000] as [number, number]) : undefined;
        const limit = 1 + randInt(rng, 7);
        const key = (d: Doc) => (typeof d.at === 'number' ? d.at : Number.MAX_SAFE_INTEGER);
        const want = [...edges.values()]
          .filter((d) => (d.from === a && d.to === b) || (d.from === b && d.to === a))
          .filter((d) => window === undefined || (typeof d.at === 'number' && d.at >= window[0] && d.at <= window[1]))
          .sort((x, y) => key(x) - key(y) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
          .map((d) => ({ id: d.id, at: typeof d.at === 'number' ? d.at : null }));
        const got: { id: string; at: number | null }[] = [];
        let after: { at: number | null; id: string } | undefined;
        for (let pages = 0; pages < 500; pages++) {
          const page = await db.edgesBetween('e', a, b, { limit, ...(window ? { window } : {}), ...(after ? { after } : {}) });
          expect(page.edges.length).toBeLessThanOrEqual(limit);
          got.push(...page.edges);
          if (page.next === null) break;
          after = page.next;
        }
        expect(got, `${round}/${k} ${a}-${b} limit ${limit}`).toEqual(want);
      }
    }
    expect(db.stats().collections.e!.segments).toBeGreaterThan(1);
    db.close();
  });

  it('lit un segment fusionné avant le correctif de compact.ts, où deux arêtes partagent une entrée', async () => {
    // tests/fixtures/shared-entries/clair : base écrite par le code de main 15d82d2 (format 12, sans clé) :
    // a, b, c de n1 vers n2 à 5000, d de n2 vers n1 à 4000, f de n1 vers n2 à 6000, vidées ; b supprimée,
    // vidée ; compact. a et c y ont la même entrée origine du CSR.
    const dir = new MemoryDir();
    const from = join(import.meta.dirname, '../fixtures/shared-entries/clair');
    for (const name of await readdir(from)) dir.store(name, new Uint8Array(await readFile(join(from, name))));
    const db = await Engine.open(dir, { key: null, upgrade: true }); // format 12 : migrée (numéro seul)
    expect(await db.edgesAmong('e', ['n1', 'n2'])).toEqual(['a', 'c', 'd', 'f']);
    const all = await db.edgesBetween('e', 'n1', 'n2');
    expect(all).toEqual({ edges: [{ id: 'd', at: 4000 }, { id: 'a', at: 5000 }, { id: 'c', at: 5000 }, { id: 'f', at: 6000 }], next: null });
    const first = await db.edgesBetween('e', 'n2', 'n1', { limit: 2 });
    expect(first.edges.map((e) => e.id)).toEqual(['d', 'a']);
    expect((await db.edgesBetween('e', 'n2', 'n1', { limit: 2, after: first.next! })).edges.map((e) => e.id)).toEqual(['c', 'f']);
    db.close();
  });

  it('format 13 : une base d’avant migrée, fusionnée ensuite (entrées partagées : sans index inverse), rend toujours toutes les arêtes', async () => {
    const dir = new MemoryDir();
    const from = join(import.meta.dirname, '../fixtures/shared-entries/clair');
    for (const name of await readdir(from)) dir.store(name, new Uint8Array(await readFile(join(from, name))));
    const db = await Engine.open(dir, { key: null, upgrade: true });
    await db.putMany('e', [{ id: 'g', from: 'n1', to: 'n2', at: 7000 }]);
    await db.flush();
    await db.compact('e');
    expect(await db.edgesAmong('e', ['n1', 'n2'])).toEqual(['a', 'c', 'd', 'f', 'g']);
    expect((await db.edgesBetween('e', 'n2', 'n1')).edges.map((e) => e.id)).toEqual(['d', 'a', 'c', 'f', 'g']);
    db.close();
  });

  it('format 13 : un segment neuf porte l’index inverse, et le garde à la fusion', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 10 });
    await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
    for (let r = 0; r < 3; r++) await db.putMany('e', Array.from({ length: 10 }, (_, i) => ({ id: `e${r}-${i}`, from: i % 2 ? 'a' : 'b', to: i % 2 ? 'b' : 'a', at: i })));
    const metas = () => (db as unknown as { body: { collections: Record<string, { segments: { origins?: unknown }[] }> } }).body.collections.e!.segments;
    expect(metas().length).toBeGreaterThan(0);
    expect(metas().every((m) => m.origins !== undefined)).toBe(true);
    await db.compact('e');
    expect(metas().every((m) => m.origins !== undefined)).toBe(true);
    expect((await db.edgesBetween('e', 'a', 'b')).edges).toHaveLength(30);
    db.close();
  });

  it('format 13 : une base déjà au format 13 sans index (migrée avant qu’il soit écrit) le reçoit à l’ouverture, une fois', async () => {
    const dir = new MemoryDir();
    let db = await Engine.open(dir);
    await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
    await db.putMany('e', Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, from: i % 2 ? 'a' : 'b', to: i % 2 ? 'b' : 'a', at: i })));
    await db.flush();
    db.close();
    type B = { collections: Record<string, { segments: { origins?: unknown; edges: number }[] }> };
    const opened = (await Manifest.open<B>(dir, null))!;
    for (const c of Object.values(opened.body.collections)) for (const m of c.segments) delete m.origins;
    await opened.manifest.publish(opened.body);
    db = await Engine.open(dir);
    db.close();
    const segs = (await Manifest.open<B>(dir, null))!.body.collections.e!.segments.filter((m) => m.edges > 0);
    expect(segs.length).toBeGreaterThan(0);
    expect(segs.every((m) => m.origins && typeof m.origins === 'object')).toBe(true);
    db = await Engine.open(dir);
    expect((await db.edgesBetween('e', 'a', 'b')).edges).toHaveLength(40);
    db.close();
    // Un segment aux entrées partagées : marqué sans index, plus cherché
    const shared = new MemoryDir();
    const from = join(import.meta.dirname, '../fixtures/shared-entries/clair');
    for (const name of await readdir(from)) shared.store(name, new Uint8Array(await readFile(join(from, name))));
    (await Engine.open(shared, { key: null, upgrade: true })).close();
    const marked = (await Manifest.open<B>(shared, null))!.body.collections.e!.segments.filter((m) => m.edges > 0);
    expect(marked.map((m) => m.origins)).toEqual([null]);
  });

  it('refuse des arguments invalides et une collection sans arêtes', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
    await db.ensureCollection('d');
    await expect(db.edgesBetween('e', 'a', 1 as never)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.edgesBetween('e', 'a', 'b', { limit: 0 })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.edgesBetween('e', 'a', 'b', { after: { at: 1, id: 2 as never } })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.edgesBetween('d', 'a', 'b')).rejects.toMatchObject({ code: 'INVALID' });
    expect(await db.edgesBetween('e', 'a', 'b')).toEqual({ edges: [], next: null });
    db.close();
  });
});
