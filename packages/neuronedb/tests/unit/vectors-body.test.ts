// Vecteurs gardés par leur seule colonne (décision 29) : retirés des corps, rendus sous leur forme
// canonique (k / 127), stables d'un export à un import, remis dans les corps quand l'index est retiré,
// et protégés contre les index qui liraient le corps à leur place. Durabilité : panne pendant la fusion.

import { describe, expect, it } from 'vitest';
import { Engine, type Doc, type EngineOptions } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';

const DIMS = 24;
const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);

/** Vecteur pseudo-aléatoire fixe, en pleine précision. */
function vec(i: number): number[] {
  return Array.from({ length: DIMS }, (_, k) => Math.fround(Math.sin(i * 31 + k * 7) * 3.7));
}

/** Forme gardée par le moteur : direction normalisée, quantifiée sur 127 pas. */
function canon(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
  return v.map((x) => Math.round((127 * x) / n) / 127 || 0);
}

const docs = (n: number, from = 0): Doc[] => Array.from({ length: n }, (_, i) => ({ id: `d${String(from + i).padStart(4, '0')}`, nom: `fiche ${from + i}`, meta: { vec: vec(from + i), source: 'banc' } }));

async function exportAll(db: Engine, c: string): Promise<Doc[]> {
  const out: Doc[] = [];
  // Le chemin de lecture de exportCollection (client) : scan par pages
  let after: string | null = null;
  do {
    const page: { docs: Doc[]; next: string | null } = await db.scan(c, { limit: 100, after });
    out.push(...page.docs);
    after = page.next;
  } while (after !== null);
  return out;
}

function totalBytes(dir: MemoryDir, names: string[]): number {
  return names.reduce((n, f) => n + dir.bytes(f).length, 0);
}

describe('vecteurs hors du corps', () => {
  for (const key of [null, KEY]) {
    const opts: EngineOptions = { key, deltaMaxRows: 120, maxSegments: 4 };

    it(`${key === null ? 'en clair' : 'chiffré'} : forme canonique dès l'écriture, la même après vidage, fusion et réouverture ; base plus petite`, async () => {
      const dir = new MemoryDir();
      let db = await Engine.open(dir, opts);
      await db.ensureCollection('m');
      await db.ensureVectorIndex('m', 'sens', { path: 'meta.vec', dims: DIMS });
      const input = docs(500);
      await db.putMany('m', input);
      const want = (d: Doc) => ({ ...d, meta: { ...(d.meta as object), vec: canon((d.meta as { vec: number[] }).vec) } });
      // Dans le delta, puis dans les segments, puis fusionné, puis rouvert : toujours la forme gardée
      const sample = ['d0000', 'd0123', 'd0499'];
      const expectSample = async () => {
        for (const id of sample) expect(await db.get('m', id)).toEqual(want(input.find((d) => d.id === id)!));
      };
      await expectSample();
      await db.flush();
      await expectSample();
      await db.compact('m');
      await expectSample();
      db.close();
      db = await Engine.open(dir, opts);
      await expectSample();
      // Le même ensemble, sans index de vecteurs : les vecteurs restent dans les corps
      const plain = new MemoryDir();
      const db2 = await Engine.open(plain, opts);
      await db2.ensureCollection('m');
      await db2.putMany('m', input);
      await db2.compact('m');
      db2.close();
      expect(totalBytes(dir, await dir.list())).toBeLessThan(totalBytes(plain, await plain.list()));
      db.close();
    });

    it(`${key === null ? 'en clair' : 'chiffré'} : export puis import puis export, à l'identique`, async () => {
      const db = await Engine.open(new MemoryDir(), opts);
      await db.ensureCollection('m');
      await db.ensureVectorIndex('m', 'sens', { path: 'meta.vec', dims: DIMS });
      await db.putMany('m', docs(300));
      await db.compact('m');
      const first = await exportAll(db, 'm');
      const other = await Engine.open(new MemoryDir(), opts);
      await other.ensureCollection('m');
      await other.ensureVectorIndex('m', 'sens', { path: 'meta.vec', dims: DIMS });
      await other.putMany('m', first);
      expect(await exportAll(other, 'm')).toEqual(first);
      await other.compact('m');
      expect(await exportAll(other, 'm')).toEqual(first);
      // Le chargement en masse aussi
      const bulk = await Engine.open(new MemoryDir(), { ...opts, bulkChunkDocs: 120 });
      await bulk.ensureCollection('m');
      await bulk.ensureVectorIndex('m', 'sens', { path: 'meta.vec', dims: DIMS });
      const load = await bulk.bulkLoad('m');
      await load.add(first);
      await load.commit();
      expect(await exportAll(bulk, 'm')).toEqual(first);
      const q = vec(7);
      expect((await bulk.similar('m', 'sens', q, { k: 5 })).ids).toEqual((await db.similar('m', 'sens', q, { k: 5 })).ids);
      for (const x of [db, other, bulk]) x.close();
    });
  }

  it("déclaré après coup : corps complets jusqu'à la fusion, puis retirés ; index retiré : vecteurs remis dans les corps", async () => {
    const dir = new MemoryDir();
    const opts: EngineOptions = { key: KEY, deltaMaxRows: 100, maxSegments: 100 };
    let db = await Engine.open(dir, opts);
    await db.ensureCollection('m');
    const input = docs(350);
    await db.putMany('m', input.slice(0, 300));
    await db.flush();
    await db.putMany('m', input.slice(300)); // encore dans le delta
    await db.ensureVectorIndex('m', 'sens', { path: 'meta.vec', dims: DIMS });
    // Segments d'avant la déclaration : vecteurs d'origine ; delta : forme canonique
    expect(await db.get('m', 'd0010')).toEqual(input[10]);
    expect(((await db.get('m', 'd0320'))!.meta as { vec: number[] }).vec).toEqual(canon(vec(320)));
    const q = vec(42);
    const before = (await db.similar('m', 'sens', q, { k: 8 })).ids;
    expect(before[0]).toBe('d0042');
    await db.compact('m');
    const kept = (await db.get('m', 'd0010'))!;
    expect((kept.meta as { vec: number[] }).vec).toEqual(canon(vec(10)));
    expect((await db.similar('m', 'sens', q, { k: 8 })).ids).toEqual(before);
    const all = await exportAll(db, 'm');
    // Index retiré : rien n'est perdu, les vecteurs reviennent dans les corps
    expect(await db.dropIndex('m', 'sens', { kind: 'vector' })).toBe(true);
    expect(await exportAll(db, 'm')).toEqual(all);
    db.close();
    db = await Engine.open(dir, opts);
    expect(await exportAll(db, 'm')).toEqual(all);
    await db.compact('m');
    expect(await exportAll(db, 'm')).toEqual(all);
    // Redéclaré : de nouveau servi
    await db.ensureVectorIndex('m', 'sens', { path: 'meta.vec', dims: DIMS });
    expect((await db.similar('m', 'sens', q, { k: 8 })).ids).toEqual(before);
    db.close();
  });

  it('index retiré avec discard : rien de réécrit, vecteurs des segments abandonnés, ceux du delta gardés ; redéclaré pour un autre modèle', async () => {
    const dir = new MemoryDir();
    const opts: EngineOptions = { key: KEY, deltaMaxRows: 10_000 };
    let db = await Engine.open(dir, opts);
    await db.ensureCollection('m');
    await db.ensureIndex('m', 'nom');
    await db.ensureVectorIndex('m', 'sens', { path: 'meta.vec', dims: DIMS });
    await db.putMany('m', docs(100));
    await db.flush();
    await db.putMany('m', docs(5, 100)); // encore dans le delta
    await expect(db.dropIndex('m', 'nom', { discard: true })).rejects.toMatchObject({ code: 'INVALID' });
    const files = new Set(await dir.list());
    expect(await db.dropIndex('m', 'sens', { kind: 'vector', discard: true })).toBe(true);
    // Aucun segment réécrit : seuls les fichiers de la colonne ont disparu
    const after = new Set(await dir.list());
    expect([...after].filter((f) => !files.has(f)).length).toBeLessThanOrEqual(1); // manifeste
    expect(await db.get('m', 'd0003')).toEqual({ id: 'd0003', nom: 'fiche 3', meta: { source: 'banc' } });
    expect(((await db.get('m', 'd0102'))!.meta as { vec: number[] }).vec).toEqual(canon(vec(102)));
    db.close();
    db = await Engine.open(dir, opts);
    expect(await db.get('m', 'd0003')).toEqual({ id: 'd0003', nom: 'fiche 3', meta: { source: 'banc' } });
    // Nouveau modèle, d'autres dimensions : vecteurs recalculés, rien de l'ancien ne revient
    await db.ensureVectorIndex('m', 'sens2', { path: 'meta.vec2', dims: 8 });
    await db.putMany('m', [{ id: 'd0003', nom: 'fiche 3', meta: { source: 'banc', vec2: [1, 0, 0, 0, 0, 0, 0, 0] } }]);
    await db.compact('m');
    expect((await db.similar('m', 'sens2', [1, 0, 0, 0, 0, 0, 0, 0], { k: 3 })).ids).toEqual(['d0003']);
    expect(await db.get('m', 'd0003')).toEqual({ id: 'd0003', nom: 'fiche 3', meta: { source: 'banc', vec2: [1, 0, 0, 0, 0, 0, 0, 0] } });
    db.close();
  });

  it('garde-fous : aucun autre index sur le chemin d’un vecteur, pas de vecteur sur un champ d’arête', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('m');
    await db.ensureIndex('m', 'nom');
    await db.ensureVectorIndex('m', 'sens', { path: 'meta.vec', dims: DIMS });
    await expect(db.ensureIndex('m', 'meta.vec')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureIndex('m', 'meta')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureIndex('m', 'nom', { fallback: ['meta.vec'] })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureNgramIndex('m', 'meta.vec')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureTextIndex('m', 'texte', ['nom', 'meta'])).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensurePointIndex('m', 'p', { x: 'meta.vec', y: 'nom' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureVectorIndex('m', 'autre', { path: 'meta.vec', dims: DIMS })).rejects.toMatchObject({ code: 'INVALID' });
    await db.ensureIndex('m', 'meta.source'); // un voisin du vecteur, pas le vecteur
    await db.ensureIndex('m', 'x');
    await expect(db.ensureVectorIndex('m', 'v2', { path: 'x', dims: DIMS })).rejects.toMatchObject({ code: 'INVALID' });
    await db.ensureCollection('e', { edges: { from: 'from', to: 'to' } });
    await expect(db.ensureVectorIndex('e', 'v', { path: 'from', dims: DIMS })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });

  it('vecteur invalide : gardé dans le corps, tel quel ; document sans vecteur : sans champ ajouté', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 1000 });
    await db.ensureCollection('m');
    await db.ensureVectorIndex('m', 'sens', { path: 'meta.vec', dims: DIMS });
    const odd: Doc[] = [
      { id: 'court', meta: { vec: [1, 2, 3] } },
      { id: 'nul', meta: { vec: new Array(DIMS).fill(0) } },
      { id: 'texte', meta: { vec: 'non' } },
      { id: 'sans', nom: 'x' },
      { id: 'vide', meta: {} },
    ];
    await db.putMany('m', odd);
    await db.compact('m');
    for (const d of odd) expect(await db.get('m', d.id)).toEqual(d);
    expect((await db.similar('m', 'sens', vec(1), { k: 10 })).ids).toEqual([]);
    db.close();
  });

  it('journal rejoué : forme canonique ; panne pendant la fusion qui retire les vecteurs : base intacte', async () => {
    const dir = new MemoryDir();
    const opts: EngineOptions = { key: KEY, blockBytes: 512, deltaMaxRows: 10_000, maxSegments: 100 };
    let db = await Engine.open(dir, opts);
    await db.ensureCollection('m');
    const input = docs(200);
    await db.putMany('m', input.slice(0, 120));
    await db.flush(); // corps complets : pas encore d'index
    await db.ensureVectorIndex('m', 'sens', { path: 'meta.vec', dims: DIMS });
    await db.putMany('m', input.slice(120));
    db.close(); // le delta reste dans le journal
    db = await Engine.open(dir, opts);
    expect(((await db.get('m', 'd0150'))!.meta as { vec: number[] }).vec).toEqual(canon(vec(150)));
    await db.flush();
    const all = await exportAll(db, 'm');
    const files = new Set(await dir.list());
    dir.writeBudget = 6000;
    await expect(db.compact('m')).rejects.toThrow();
    dir.writeBudget = null;
    db.close();
    db = await Engine.open(dir, opts);
    expect(new Set(await dir.list())).toEqual(files);
    expect(await exportAll(db, 'm')).toEqual(all);
    // Fusion réussie : les vecteurs des segments d'avant la déclaration passent à leur forme gardée
    await db.compact('m');
    expect(await exportAll(db, 'm')).toEqual(all.map((d) => ({ ...d, meta: { ...(d.meta as object), vec: canon((d.meta as { vec: number[] }).vec) } })));
    db.close();
  });
});
