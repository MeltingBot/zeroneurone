// Colonne des valeurs de l'index de morceaux de mots : les candidats d'une condition de texte (contient,
// commence, finit, motif) y sont vérifiés sans relire leur document, la réponse est exacte. Mêmes
// réponses que l'évaluation directe sur l'état courant (plusieurs segments, delta, retouches,
// suppressions, compaction, valeurs en liste), et qu'un index sans colonne (écrit avant la 3.0).

import { describe, expect, it, vi } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { Engine, type Doc } from '../../src/engine';
import { compileQuery, matches, type QueryExpr } from '../../src/planner/query';
import { MemoryDir } from '../../src/storage/fs';
import { NgramIndex } from '../../src/storage/ngrams';

const between = (rng: () => number, lo: number, hi: number) => lo + randInt(rng, hi - lo + 1);
const WORDS = ['Rue de la Mairie', 'place de l’Église', 'MAIRIE annexe', 'chemin', 'mai rie', 'rie mai', 'impasse Marie', 'airie', 'Maïrie', ''];

async function answer(db: Engine, expr: QueryExpr): Promise<string[]> {
  const out: string[] = [];
  for (let after: string | null = null; ; ) {
    const page = await db.query('c', expr, { limit: 500, after, indexOnly: true });
    expect(page.unplanned, JSON.stringify(expr)).toBeUndefined();
    out.push(...page.ids);
    if ((after = page.next) === null) return out;
  }
}

describe('colonne des valeurs de l\'index de morceaux de mots', () => {
  it('réponse exacte sans relire les documents, égale à l\'évaluation directe et à un index sans colonne', async () => {
    const rng = createRng('ngram-values', 'mix');
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 300, maxSegments: 4 });
    await db.ensureCollection('c');
    await db.ensureNgramIndex('c', 'label', { fold: true });
    const model = new Map<string, Doc>();
    const label = (): unknown => {
      const r = between(rng, 0, 9);
      // Des valeurs en liste, des nombres et des absences
      return r === 0 ? [WORDS[between(rng, 0, WORDS.length - 1)], WORDS[between(rng, 0, WORDS.length - 1)]] : r === 1 ? 42 : r === 2 ? undefined : WORDS[between(rng, 0, WORDS.length - 1)];
    };
    const make = (i: number): Doc => {
      const l = label();
      return { id: `d${String(i).padStart(5, '0')}`, ...(l === undefined ? {} : { label: l }) } as Doc;
    };
    for (let round = 0; round < 7; round++) {
      const batch = Array.from({ length: 400 }, (_, i) => make(round * 400 + i));
      await db.putMany('c', batch);
      batch.forEach((d) => model.set(d.id, d));
      await db.flush();
      const moved = [...model.values()].filter(() => between(rng, 0, 9) === 0).map((d) => {
        const l = label();
        const { label: _old, ...rest } = d;
        return { ...rest, ...(l === undefined ? {} : { label: l }) } as Doc;
      });
      await db.putMany('c', moved);
      moved.forEach((d) => model.set(d.id, d));
      const gone = [...model.keys()].filter(() => between(rng, 0, 19) === 0);
      await db.deleteMany('c', gone);
      gone.forEach((id) => model.delete(id));
      if (round < 6) await db.flush();
      if (round === 3) await db.compact('c'); // un segment écrit par la compaction, d'autres après
    }
    expect(db.stats().collections.c!.segments).toBeGreaterThan(1);
    const exprs: QueryExpr[] = [
      { path: 'label', op: 'contains', value: 'mairie', fold: 'all' },
      { path: 'label', op: 'contains', value: 'Mairie' },
      { path: 'label', op: 'contains', value: 'MAIRIE', fold: 'case' },
      { path: 'label', op: 'starts', value: 'rue', fold: 'all' },
      { path: 'label', op: 'ends', value: 'eglise', fold: 'all' },
      { path: 'label', op: 'regex', value: 'mai.?rie' },
      { and: [{ path: 'label', op: 'contains', value: 'mairie', fold: 'all' }, { not: { path: 'label', op: 'contains', value: 'annexe', fold: 'all' } }] },
    ];
    const reread = vi.spyOn(db as unknown as { materialize: () => Promise<Doc[]> }, 'materialize');
    const getMany = vi.spyOn(db, 'getMany');
    const want = exprs.map((e) => {
      const c = compileQuery(e);
      return [...model.values()].filter((d) => matches(d, c)).map((d) => d.id).sort();
    });
    for (const [i, e] of exprs.entries()) {
      expect(await answer(db, e)).toEqual(want[i]);
      expect(want[i]!.length).toBeGreaterThan(0);
    }
    expect(reread).not.toHaveBeenCalled();
    expect(getMany).not.toHaveBeenCalled();
    // Un index écrit sans colonne : candidats revérifiés sur les documents, mêmes réponses
    await db.putMany('c', [{ id: 'z', label: 'x' }]); // la collection change : les réponses gardées ne servent plus
    const old = vi.spyOn(NgramIndex.prototype, 'hasValues', 'get').mockReturnValue(false);
    for (const [i, e] of exprs.entries()) expect(await answer(db, e)).toEqual(want[i]);
    expect(reread).toHaveBeenCalled();
    old.mockRestore();
    db.close();
  });
});
