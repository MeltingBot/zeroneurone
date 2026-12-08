// Index sur expression (repli, choix, conversions) et index par clé (`keyed`).
// - Une base avec ces index et une sans index, mêmes écritures (segments, delta, suppressions,
//   compaction, réouverture) : requêtes aléatoires, mêmes ids que l'évaluation directe, page par page.
// - Les index servent vraiment : le planificateur les lit (espion sur la lecture d'un index).
// - Déclarations refusées.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRng, randInt, type Rng } from '../../generator/rng';
import { Engine, type Doc } from '../../src/engine';
import { compileQuery, matches, type QueryExpr } from '../../src/planner/query';
import { MemoryDir } from '../../src/storage/fs';
import type { Cast } from '../../src/planner/values';

const KEYS = ['Ville', 'ville', 'VILLE', 'Score', 'score', 'Né', 'ne'];
const VALUES = ['Paris', 'paris', 'Émile', 'emile', '12', '3.5', '', 12, 3.5, -1, 0, null, true, { $date: '2024-03-05T10:00:00Z' }];
const LABELS = ['Émilie', 'emilie', 'Zoé', 'zoe', 'Bob', 12, null, true];
const DATES = ['2024-03-05', '2024-03-05T10:00:00', '2024-03-04T23:30:00+01:00', 1_709_600_000_000, { $date: '2024-03-06T00:00:00Z' }, 'pas une date', null];

function randomDoc(rng: Rng, id: string): Doc {
  const pick = <T>(xs: readonly T[]): T => xs[randInt(rng, xs.length)]!;
  const d: Doc = { id };
  if (randInt(rng, 5) > 0) d.label = pick(LABELS) as never;
  if (randInt(rng, 3) > 0) d.date = pick(DATES) as never;
  if (randInt(rng, 3) > 0) d.range = { start: pick(DATES) } as never;
  if (randInt(rng, 5) > 0)
    d.props = Array.from({ length: randInt(rng, 4) }, () => (randInt(rng, 8) === 0 ? 'pas un objet' : { key: pick(KEYS), value: pick(VALUES) })) as never;
  return d;
}

const DATE_EXPR: { fallback: string[]; cast: Cast[] } = { fallback: ['range.start'], cast: ['instant'] };
const MS = [Date.parse('2024-03-04T22:30:00Z'), Date.parse('2024-03-05T10:00:00Z'), 1_709_600_000_000, Date.parse('2024-03-06T00:00:00Z')];

/** Conditions que les index peuvent servir, et des voisines qu'ils ne servent pas (relecture). */
function randomLeaf(rng: Rng): QueryExpr {
  const pick = <T>(xs: readonly T[]): T => xs[randInt(rng, xs.length)]!;
  const fold = pick([undefined, undefined, 'case', 'all'] as const);
  const range = pick(['gt', 'gte', 'lt', 'lte'] as const);
  const scalar = () => pick(VALUES.filter((v) => typeof v !== 'object' || v === null) as (string | number | boolean | null)[]);
  switch (randInt(rng, 7)) {
    case 0: { // date avec repli, en instant
      const lo = pick(MS);
      return randInt(rng, 4) === 0
        ? { path: 'date', ...DATE_EXPR, op: 'between', value: [lo, lo + pick([1, 3_600_000, 86_400_000])] }
        : randInt(rng, 3) === 0
          ? { path: 'date', ...DATE_EXPR, op: 'eq', value: pick(MS) }
          : { path: 'date', ...DATE_EXPR, op: range, value: pick(MS) };
    }
    case 1: // date sans le repli : pas l'index
      return { path: 'date', cast: 'instant', op: range, value: pick(MS) };
    case 2: // libellé en texte, replié
      return randInt(rng, 2) === 0
        ? { path: 'label', cast: 'text', op: 'eq', value: String(pick(LABELS)), ...(fold ? { fold } : {}) }
        : { path: 'label', cast: 'text', op: 'in', value: [String(pick(LABELS)), String(pick(LABELS))], ...(fold ? { fold } : {}) };
    case 3: {
      // propriété de clé K, valeur brute
      const p = { field: 'key', equals: pick(KEYS), take: 'value' };
      const op = pick(['eq', 'in', 'gt', 'gte', 'lt', 'lte'] as const);
      const value = op === 'in' ? [scalar(), scalar()] : op === 'eq' ? scalar() : randInt(rng, 4) === 0 ? 'm' : randInt(rng, 15) - 2;
      return { path: 'props', pick: p, op, value, ...(fold ? { fold } : {}) } as QueryExpr;
    }
    case 4: {
      // propriété de clé K sans les majuscules, en nombre
      const p = { field: 'key', equals: pick(KEYS), fold: 'case' as const, take: 'value' };
      const op = pick(['eq', 'in', 'gt', 'gte', 'lt', 'lte'] as const);
      const n = () => pick([12, 3.5, -1, 0, 1_709_600_000_000]);
      if (randInt(rng, 4) === 0) {
        const a = n();
        return { path: 'props', pick: p, cast: 'number', op: 'between', value: [a, a + pick([1, 10, 1e12])] } as QueryExpr;
      }
      return { path: 'props', pick: p, cast: 'number', op, value: op === 'in' ? [n(), n()] : n() } as QueryExpr;
    }
    case 5: // le premier objet de clé K : pas d'index
      return { path: 'props', pick: { field: 'key', equals: pick(KEYS), take: 'value', first: true }, op: 'eq', value: scalar() } as QueryExpr;
    default:
      return { path: 'props', pick: { field: 'key', equals: pick(KEYS), take: 'value' }, op: 'exists' } as QueryExpr;
  }
}

function randomExpr(rng: Rng, depth: number): QueryExpr {
  const r = randInt(rng, 10);
  if (depth <= 0 || r < 4) return randomLeaf(rng);
  if (r < 7) return { and: Array.from({ length: 1 + randInt(rng, 3) }, () => randomExpr(rng, depth - 1)) };
  if (r < 9) return { or: Array.from({ length: 1 + randInt(rng, 3) }, () => randomExpr(rng, depth - 1)) };
  return { not: randomExpr(rng, depth - 1) };
}

async function all(db: Engine, e: QueryExpr, limit: number): Promise<string[]> {
  const out: string[] = [];
  for (let after: string | null = null; ; ) {
    const page: { ids: string[]; next: string | null } = await db.query('c', e, { limit, after });
    out.push(...page.ids);
    if ((after = page.next) === null) return out;
  }
}

async function declare(db: Engine): Promise<void> {
  await db.ensureIndex('c', 'date', DATE_EXPR);
  await db.ensureIndex('c', 'label', { fold: true, cast: ['text'] });
  await db.ensureIndex('c', 'props', { pick: { take: 'value' }, keyed: 'key', fold: true });
  await db.ensureIndex('c', 'props', { pick: { fold: 'case', take: 'value' }, keyed: 'key', cast: ['number'] });
}

afterEach(() => vi.restoreAllMocks());

/** Espion sur la lecture d'un index de champ (méthode privée du moteur). */
const spyIndex = () => vi.spyOn(Engine.prototype as unknown as { findKeysBySpec: () => unknown }, 'findKeysBySpec');

describe('index sur expression et par clé', () => {
  it('avec ou sans index, page par page, à travers vidages, compactions et réouverture : les ids de l’évaluation directe', async () => {
    const rng = createRng('expr-index', 'planner');
    const opts = { deltaMaxRows: 60, maxSegments: 4, cacheBytes: 1 << 20 };
    const dir = new MemoryDir();
    let indexed = await Engine.open(dir, opts);
    const plain = await Engine.open(new MemoryDir(), opts);
    await indexed.ensureCollection('c');
    await plain.ensureCollection('c');
    // La moitié des index déclarés avant les écritures, l'autre sur des segments existants
    await indexed.ensureIndex('c', 'date', DATE_EXPR);
    await indexed.ensureIndex('c', 'props', { pick: { take: 'value' }, keyed: 'key', fold: true });
    const spy = spyIndex();
    const model = new Map<string, Doc>();
    let used = 0;
    for (let round = 0; round < 8; round++) {
      if (round === 2) await declare(indexed); // déjà déclarés : sans effet
      if (round === 5) {
        indexed.close();
        indexed = await Engine.open(dir, opts);
      }
      const docs = Array.from({ length: 100 }, () => randomDoc(rng, `d${String(randInt(rng, 400)).padStart(3, '0')}`));
      const gone = Array.from({ length: 10 }, () => `d${String(randInt(rng, 400)).padStart(3, '0')}`);
      // Un petit lot après le vidage : des documents restent dans le delta au moment des requêtes
      const late = Array.from({ length: 6 }, () => randomDoc(rng, `d${String(randInt(rng, 400)).padStart(3, '0')}`));
      for (const db of [indexed, plain]) {
        await db.putMany('c', docs);
        await db.deleteMany('c', gone);
        await db.putMany('c', late);
      }
      for (const d of docs) model.set(d.id, d);
      for (const id of gone) model.delete(id);
      for (const d of late) model.set(d.id, d);
      for (let k = 0; k < 60; k++) {
        const e = randomExpr(rng, 3);
        const want = [...model.values()].filter((d) => matches(d, compileQuery(e))).map((d) => d.id).sort();
        spy.mockClear();
        expect(await all(indexed, e, 1 + randInt(rng, 50))).toEqual(want);
        used += spy.mock.calls.length;
        expect(await all(plain, e, 1000)).toEqual(want);
      }
    }
    expect(used).toBeGreaterThan(100);
    expect(indexed.stats().collections.c!.segments).toBeGreaterThan(1);
    indexed.close();
    plain.close();
  });

  it('chaque forme de condition passe par son index', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 10 });
    await db.ensureCollection('c');
    await declare(db);
    const docs: Doc[] = [
      { id: 'a', label: 'Émilie', date: '2024-03-05T10:00:00Z', props: [{ key: 'Ville', value: 'Paris' }, { key: 'Score', value: 12 }] },
      { id: 'b', label: 12, range: { start: { $date: '2024-03-06T00:00:00Z' } }, props: [{ key: 'ville', value: 'PARIS' }, { key: 'SCORE', value: '3.5' }] },
      { id: 'c', label: 'zoe', date: null, range: { start: 1_709_600_000_000 }, props: [{ key: 'Ville', value: 'Lyon' }, { key: 'Score', value: -1 }] },
    ] as never;
    await db.putMany('c', docs);
    await db.flush();
    const spy = spyIndex();
    const cases: [QueryExpr, string[]][] = [
      [{ path: 'date', ...DATE_EXPR, op: 'gte', value: Date.parse('2024-03-06T00:00:00Z') }, ['b']],
      [{ path: 'date', ...DATE_EXPR, op: 'lt', value: Date.parse('2024-03-05T06:00:00Z') }, ['c']],
      [{ path: 'label', cast: 'text', op: 'eq', value: 'emilie', fold: 'all' }, ['a']],
      [{ path: 'label', cast: 'text', op: 'in', value: ['12', 'ZOE'], fold: 'all' }, ['b', 'c']],
      [{ path: 'props', pick: { field: 'key', equals: 'Ville', take: 'value' }, op: 'eq', value: 'paris', fold: 'all' }, ['a']],
      [{ path: 'props', pick: { field: 'key', equals: 'Ville', take: 'value' }, op: 'eq', value: 'Paris' }, ['a']],
      [{ path: 'props', pick: { field: 'key', equals: 'Ville', take: 'value' }, op: 'in', value: ['Lyon', 'Paris'] }, ['a', 'c']],
      [{ path: 'props', pick: { field: 'key', equals: 'Score', take: 'value' }, op: 'gt', value: 0 }, ['a']],
      [{ path: 'props', pick: { field: 'key', equals: 'Score', take: 'value' }, op: 'lte', value: 12 }, ['a', 'c']],
      [{ path: 'props', pick: { field: 'key', equals: 'score', fold: 'case', take: 'value' }, cast: 'number', op: 'lt', value: 5 }, ['b', 'c']],
      [{ path: 'props', pick: { field: 'key', equals: 'SCORE', fold: 'case', take: 'value' }, cast: 'number', op: 'eq', value: 3.5 }, ['b']],
    ];
    for (const [e, want] of cases) {
      spy.mockClear();
      const got = (await db.query('c', e, { limit: 100 })).ids.sort();
      expect(got, JSON.stringify(e)).toEqual(want);
      expect(spy.mock.calls.length, JSON.stringify(e)).toBeGreaterThan(0);
    }
    // Un intervalle de textes sur un index par clé, le premier objet seulement : relecture
    for (const e of [
      { path: 'props', pick: { field: 'key', equals: 'Ville', take: 'value' }, op: 'gt', value: 'M' },
      { path: 'props', pick: { field: 'key', equals: 'Ville', take: 'value', first: true }, op: 'eq', value: 'Paris' },
    ] as QueryExpr[]) {
      spy.mockClear();
      const want = docs.filter((d) => matches(d, compileQuery(e))).map((d) => d.id);
      expect((await db.query('c', e, { limit: 100 })).ids.sort()).toEqual(want);
      expect(spy.mock.calls.length).toBe(0);
    }
    db.close();
  });

  it('un index plié sans les majuscules répond à une condition au même pliage par les ids seuls', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 10 });
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'label', { fold: 'case', cast: ['text'] });
    await db.ensureIndex('c', 'props', { pick: { fold: 'case', take: 'value' }, keyed: 'key', fold: 'case', cast: ['text'] });
    const docs: Doc[] = [
      { id: 'a', label: 'Émile', props: [{ key: 'Ville', value: 'Paris' }] },
      { id: 'b', label: 'émile', props: [{ key: 'ville', value: 'PARIS' }] },
      { id: 'c', label: 'Emile', props: [{ key: 'Ville', value: 'Pàris' }] },
    ] as never;
    await db.putMany('c', docs.slice(0, 2));
    await db.flush();
    await db.putMany('c', docs.slice(2)); // une partie dans le delta
    const reads = vi.spyOn(Engine.prototype, 'getMany');
    const cases: [QueryExpr, string[], boolean][] = [
      [{ path: 'label', cast: 'text', op: 'eq', value: 'ÉMILE', fold: 'case' }, ['a', 'b'], true],
      [{ path: 'label', cast: 'text', op: 'in', value: ['emile', 'x'], fold: 'case' }, ['c'], true],
      [{ path: 'props', pick: { field: 'key', equals: 'VILLE', fold: 'case', take: 'value' }, cast: 'text', op: 'eq', value: 'paris', fold: 'case' }, ['a', 'b'], true],
      // Sans pliage : candidats revérifiés ; sans accents : l'index ne sert pas
      [{ path: 'label', cast: 'text', op: 'eq', value: 'Émile' }, ['a'], false],
      [{ path: 'label', cast: 'text', op: 'eq', value: 'emile', fold: 'all' }, ['a', 'b', 'c'], false],
    ];
    for (const [e, want, idsOnly] of cases) {
      reads.mockClear();
      expect((await db.query('c', e, { limit: 100 })).ids.sort(), JSON.stringify(e)).toEqual(want);
      if (idsOnly) expect(reads.mock.calls.length, JSON.stringify(e)).toBe(0);
    }
    await expect(db.ensureIndex('c', 'x', { fold: 'tout' as never })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });

  it('dropIndex retire un index et ses fichiers ; redéclaré avec un autre pliage, il répond juste, delta compris, après réouverture', async () => {
    const dir = new MemoryDir();
    let db = await Engine.open(dir, { deltaMaxRows: 1000 });
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'label', { fold: true, cast: ['text'] });
    // x dans le delta : sa clé change avec le pliage (« emile » replié en entier, « émile » sans les majuscules)
    const docs: Doc[] = [{ id: 'a', label: 'Émile' }, { id: 'b', label: 'émile' }, { id: 'c', label: 'Emile' }, { id: 'x', label: 'Émile' }];
    await db.putMany('c', docs.slice(0, 2));
    await db.flush();
    await db.putMany('c', docs.slice(2));
    const e: QueryExpr = { path: 'label', cast: 'text', op: 'eq', value: 'ÉMILE', fold: 'case' };
    expect((await db.query('c', e)).ids).toEqual(['a', 'b', 'x']); // clés du delta triées gardées
    const before = (await dir.list()).length;
    await expect(db.ensureIndex('c', 'label', { fold: 'case', cast: ['text'] })).rejects.toMatchObject({ code: 'INVALID' });
    expect(await db.dropIndex('c', 'label', { cast: ['text'] })).toBe(true);
    expect(await db.dropIndex('c', 'label', { cast: ['text'] })).toBe(false);
    expect((await dir.list()).length).toBeLessThan(before);
    expect(db.collections().find((x) => x.name === 'c')!.indexes).toEqual([]);
    await db.ensureIndex('c', 'label', { fold: 'case', cast: ['text'] });
    const reads = vi.spyOn(Engine.prototype, 'getMany');
    expect((await db.query('c', e)).ids).toEqual(['a', 'b', 'x']); // avant toute écriture
    await db.putMany('c', [{ id: 'd', label: 'ÉMILE' }]);
    expect((await db.query('c', e)).ids).toEqual(['a', 'b', 'd', 'x']);
    expect(reads.mock.calls.length).toBe(0); // servi par le nouvel index, sans relecture
    db.close();
    db = await Engine.open(dir);
    expect(db.collections().find((x) => x.name === 'c')!.indexes).toEqual([{ kind: 'field', path: 'label', fold: 'case', expr: { cast: ['text'] } }]);
    expect((await db.query('c', e)).ids).toEqual(['a', 'b', 'd', 'x']);
    db.close();
  });

  it('refuse une déclaration mal formée', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await expect(db.ensureIndex('c', 'props', { keyed: 'key' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureIndex('c', 'props', { pick: { field: 'key', equals: 'K', take: 'value' }, keyed: 'key' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureIndex('c', 'props', { cast: ['inconnue' as never] })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureIndex('c', 'props', { pick: { take: 'value' }, keyed: '' })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
