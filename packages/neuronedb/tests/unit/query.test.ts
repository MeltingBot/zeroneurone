// Requêtes composées (query) et parcours depuis plusieurs nœuds (reach).
// - Planificateur : une base avec index (repliés ou non) et une sans index, mêmes écritures (segments,
//   delta, suppressions) : requêtes aléatoires, mêmes ids que l'évaluation directe sur l'état courant,
//   page par page.
// - Sens de chaque opérateur, sur des documents choisis à la main.
// - reach égal à un parcours brut.

import { describe, expect, it, vi } from 'vitest';
import { createRng, randInt, type Rng } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc } from '../../src/engine';
import { compileQuery, matches, type QueryExpr } from '../../src/planner/query';
import { MemoryDir } from '../../src/storage/fs';

const NAMES = ['Émilie', 'emilie', 'EMILIE', 'Zoé', 'zoe', 'Ana', 'ana bel', 'Bob', 'bobby', ''];
const TAGS = ['Rouge', 'rouge', 'vert', 'Bleu', 'bleu clair'];

function randomDoc(rng: Rng, id: string): Doc {
  const d: Doc = { id };
  if (randInt(rng, 6) > 0) d.name = NAMES[randInt(rng, NAMES.length)]!;
  if (randInt(rng, 5) > 0) d.n = randInt(rng, 7) - 3 + (randInt(rng, 3) === 0 ? 0.5 : 0);
  if (randInt(rng, 3) > 0) d.tags = Array.from({ length: randInt(rng, 4) }, () => TAGS[randInt(rng, TAGS.length)]!);
  if (randInt(rng, 4) > 0) d.a = { b: randInt(rng, 3) === 0 ? null : randInt(rng, 2) === 0 ? 'x' : randInt(rng, 4) };
  if (randInt(rng, 4) === 0) d.flag = randInt(rng, 2) === 0;
  return d;
}

function randomLeaf(rng: Rng): QueryExpr {
  const pick = <T>(xs: readonly T[]): T => xs[randInt(rng, xs.length)]!;
  const path = pick(['name', 'n', 'tags', 'a.b', 'flag', 'absent']);
  const fold = pick([undefined, undefined, 'case', 'all'] as const);
  const text = () => pick([...NAMES, ...TAGS, 'emi', 'ROU', 'e', 'x']);
  const value = () => (randInt(rng, 2) === 0 ? text() : randInt(rng, 7) - 3);
  const op = pick(['eq', 'eq', 'neq', 'in', 'gt', 'gte', 'lt', 'lte', 'between', 'exists', 'contains', 'starts', 'ends', 'regex'] as const);
  const base = { path, ...(fold ? { fold } : {}) };
  switch (op) {
    case 'exists':
      return { path, op };
    case 'in':
      return { ...base, op, value: Array.from({ length: 1 + randInt(rng, 3) }, value) };
    case 'between': {
      const a = randInt(rng, 7) - 3;
      return randInt(rng, 2) === 0 ? { ...base, op, value: [a, a + randInt(rng, 4)] } : { ...base, op, value: [text(), text()].sort() };
    }
    case 'contains':
    case 'starts':
    case 'ends':
      return { ...base, op, value: text() };
    case 'regex':
      return { path, op, value: pick(['^e', 'ie$', '[ZB]', 'o.']), ...(randInt(rng, 2) === 0 ? { flags: 'i' } : {}) };
    default:
      return { ...base, op, value: value() };
  }
}

/** A condition the indexes can answer (eq, in, range on an indexed path, with a fold the index serves). */
function indexableLeaf(rng: Rng): QueryExpr {
  const pick = <T>(xs: readonly T[]): T => xs[randInt(rng, xs.length)]!;
  switch (randInt(rng, 4)) {
    case 0:
      return randInt(rng, 2) === 0 ? { path: 'name', op: 'eq', value: pick(NAMES), fold: 'all' } : { path: 'name', op: 'in', value: [pick(NAMES), pick(NAMES)], fold: 'all' };
    case 1: {
      const a = randInt(rng, 7) - 3;
      return randInt(rng, 3) === 0 ? { path: 'n', op: 'between', value: [a, a + 0.5 + randInt(rng, 3)] } : { path: 'n', op: pick(['eq', 'gt', 'gte', 'lt', 'lte'] as const), value: a };
    }
    case 2:
      return { path: 'tags', op: 'in', value: [pick(TAGS), pick(TAGS)] };
    default:
      return { path: 'a.b', op: 'eq', value: randInt(rng, 2) === 0 ? 'x' : randInt(rng, 4) };
  }
}

/** And and or of indexable conditions only: the planner answers alone (union, intersection). */
function indexableExpr(rng: Rng, depth: number): QueryExpr {
  if (depth <= 0 || randInt(rng, 3) === 0) return indexableLeaf(rng);
  const children = Array.from({ length: 2 + randInt(rng, 2) }, () => indexableExpr(rng, depth - 1));
  return randInt(rng, 2) === 0 ? { and: children } : { or: children };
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

describe('query', () => {
  it('avec ou sans index, page par page : les ids de l’évaluation directe sur l’état courant', async () => {
    const rng = createRng('query', 'planner');
    const opts = { deltaMaxRows: 60, maxSegments: 8, cacheBytes: 1 << 20 };
    const indexed = await Engine.open(new MemoryDir(), opts);
    const plain = await Engine.open(new MemoryDir(), opts);
    // Pliage sans les majuscules seulement (accents gardés) : sert les comparaisons 'case' sans relecture
    const cased = await Engine.open(new MemoryDir(), opts);
    await indexed.ensureCollection('c');
    await plain.ensureCollection('c');
    await cased.ensureCollection('c');
    await indexed.ensureIndex('c', 'name', { fold: true });
    await indexed.ensureIndex('c', 'n');
    await indexed.ensureIndex('c', 'tags');
    await indexed.ensureIndex('c', 'a.b');
    await cased.ensureIndex('c', 'name', { fold: 'case' });
    await cased.ensureIndex('c', 'tags', { fold: 'case' });
    const model = new Map<string, Doc>();
    for (let round = 0; round < 6; round++) {
      const docs = Array.from({ length: 100 }, () => randomDoc(rng, `d${String(randInt(rng, 400)).padStart(3, '0')}`));
      const gone = Array.from({ length: 10 }, () => `d${String(randInt(rng, 400)).padStart(3, '0')}`);
      for (const db of [indexed, plain, cased]) {
        await db.putMany('c', docs);
        await db.deleteMany('c', gone);
      }
      for (const d of docs) model.set(d.id, d);
      for (const id of gone) model.delete(id);
      for (let k = 0; k < 60; k++) {
        // Un tiers servi par les index seuls, un sixième leur complément (non d'une réponse exacte)
        const e = k % 6 === 0 ? indexableExpr(rng, 3) : k % 6 === 3 ? { not: indexableExpr(rng, 2) } : k % 6 === 5 ? { and: [{ not: indexableExpr(rng, 1) }, indexableLeaf(rng)] } : randomExpr(rng, 3);
        const want = [...model.values()].filter((d) => matches(d, compileQuery(e))).map((d) => d.id).sort();
        expect(await all(indexed, e, 1 + randInt(rng, 50))).toEqual(want);
        expect(await all(plain, e, 1000)).toEqual(want);
        expect(await all(cased, e, 1 + randInt(rng, 50))).toEqual(want);
      }
    }
    expect(indexed.stats().collections.c!.segments).toBeGreaterThan(1);
    indexed.close();
    plain.close();
    cased.close();
  });

  it('petites écritures et requêtes alternées, sans vidage : le delta lu par l’index suit chaque écriture', async () => {
    const rng = createRng('query', 'delta');
    const indexed = await Engine.open(new MemoryDir(), { deltaMaxRows: 100_000 });
    await indexed.ensureCollection('c');
    await indexed.ensureIndex('c', 'name', { fold: true });
    await indexed.ensureIndex('c', 'n');
    await indexed.ensureIndex('c', 'tags');
    const model = new Map<string, Doc>();
    for (let k = 0; k < 300; k++) {
      const id = `d${String(randInt(rng, 120)).padStart(3, '0')}`;
      if (randInt(rng, 4) === 0) {
        await indexed.deleteMany('c', [id]);
        model.delete(id);
      } else {
        const d = randomDoc(rng, id);
        await indexed.putMany('c', [d]);
        model.set(id, d);
      }
      // Aussi par l'id lui-même (ids présents, absents, supprimés), seul ou avec une condition indexée
      const byId: QueryExpr = { path: 'id', op: 'in', value: Array.from({ length: 1 + randInt(rng, 6) }, () => `d${String(randInt(rng, 130)).padStart(3, '0')}`) };
      const e = k % 4 === 0 ? indexableExpr(rng, 2) : k % 4 === 1 ? { not: indexableExpr(rng, 2) } : k % 4 === 2 ? byId : { and: [byId, indexableLeaf(rng)] };
      const want = [...model.values()].filter((d) => matches(d, compileQuery(e))).map((d) => d.id).sort();
      expect(await all(indexed, e, 1 + randInt(rng, 30))).toEqual(want);
    }
    expect(indexed.stats().collections.c!.segments).toBe(0);
    indexed.close();
  });

  it('un « et » d’une branche étroite et de branches larges : les larges ne sont pas lues, mêmes réponses ; leur négation reste servie par les index', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 2000 });
    await db.ensureCollection('c');
    for (const p of ['op', 'st', 'commune']) await db.ensureIndex('c', p);
    const docOf = (i: number): Doc => ({ id: `d${String(i).padStart(5, '0')}`, op: `o${i % 4}`, st: i % 10 === 0 ? 'projet' : 'service', commune: `c${Math.floor(i / 20)}` });
    const model = new Map<string, Doc>();
    // Segments puis delta : 6 000 en segments, 500 dans le delta
    for (let start = 0; start < 6500; start += 500) {
      const docs = Array.from({ length: 500 }, (_, k) => docOf(start + k));
      await db.putMany('c', docs);
      for (const d of docs) model.set(d.id, d);
    }
    await db.deleteMany('c', ['d00041', 'd06402']);
    model.delete('d00041');
    model.delete('d06402');
    const read = vi.spyOn(db as unknown as { findKeysBySpec: (...a: unknown[]) => unknown }, 'findKeysBySpec');
    const want = (e: QueryExpr) => [...model.values()].filter((d) => matches(d, compileQuery(e))).map((d) => d.id).sort();
    for (const commune of ['c2', 'c320', 'c999']) {
      const e: QueryExpr = { and: [{ path: 'op', op: 'eq', value: 'o1' }, { path: 'st', op: 'eq', value: 'service' }, { path: 'commune', op: 'eq', value: commune }] };
      read.mockClear();
      expect(await all(db, e, 1000)).toEqual(want(e));
      // La commune seule est lue dans l'index ; opérateur et statut, larges, sont revérifiés sur les documents
      expect(read.mock.calls.map((c) => (c[2] as { path: string }).path)).toEqual(['commune']);
      const not = { not: e };
      const r = await db.query('c', not, { limit: 100_000, indexOnly: true });
      expect(r.unplanned).toBeUndefined();
      expect(r.ids).toEqual(want(not));
    }
    read.mockRestore();
    db.close();
  });

  it('une requête lue page par page garde son plan, mais le refait après une écriture', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'k');
    const docs = Array.from({ length: 300 }, (_, i) => ({ id: `d${String(i).padStart(3, '0')}`, k: i % 3 }));
    await db.putMany('c', docs);
    const e: QueryExpr = { path: 'k', op: 'eq', value: 1 };
    const plan = vi.spyOn(db as unknown as { planQuery: (...a: unknown[]) => unknown }, 'planQuery');
    const first = await db.query('c', e, { limit: 40 });
    const second = await db.query('c', e, { limit: 40, after: first.next });
    expect(second.ids[0]).toBe('d121');
    expect(plan).toHaveBeenCalledTimes(1);
    // Une écriture entre deux pages : un document en sort, un autre y entre, la page suivante le voit
    await db.putMany('c', [{ id: 'd163', k: 0 }, { id: 'd164', k: 1 }]);
    const third = await db.query('c', e, { limit: 40, after: second.next });
    expect(plan).toHaveBeenCalledTimes(2);
    expect(third.ids.slice(0, 4)).toEqual(['d241', 'd244', 'd247', 'd250']);
    expect(second.ids.at(-1)).toBe('d238');
    const rest = await all(db, e, 1000);
    expect(rest).toContain('d164');
    expect(rest).not.toContain('d163');
    // Une autre requête entre deux pages : le plan de la première n'est pas repris pour la seconde
    const a = await db.query('c', e, { limit: 10 });
    await db.query('c', { path: 'k', op: 'eq', value: 2 }, { limit: 10 });
    const b = await db.query('c', e, { limit: 10, after: a.next });
    expect(b.ids.every((id) => docs.find((d) => d.id === id)?.k === 1 || id === 'd164')).toBe(true);
    plan.mockRestore();
    db.close();
  });

  it('le sens de chaque opérateur', () => {
    const docs: Doc[] = [
      { id: 'a', name: 'Émilie', tags: ['Rouge', 'vert'], n: 2, a: { b: null } },
      { id: 'b', name: 'emilie', tags: [], n: -1 },
      { id: 'c', name: 'Zoé', n: 2.5, a: { b: 'x' } },
      { id: 'd' },
    ];
    const ids = (e: QueryExpr) => docs.filter((d) => matches(d, compileQuery(e))).map((d) => d.id);
    expect(ids({ path: 'name', op: 'eq', value: 'emilie' })).toEqual(['b']);
    expect(ids({ path: 'name', op: 'eq', value: 'EMILIE', fold: 'case' })).toEqual(['b']); // la casse, pas l'accent
    expect(ids({ path: 'name', op: 'eq', value: 'EMILIE', fold: 'all' })).toEqual(['a', 'b']);
    expect(ids({ path: 'name', op: 'neq', value: 'emilie' })).toEqual(['a', 'c', 'd']); // absent : jamais égal
    expect(ids({ path: 'tags', op: 'eq', value: 'vert' })).toEqual(['a']); // une valeur du tableau suffit
    expect(ids({ path: 'tags', op: 'neq', value: 'vert' })).toEqual(['b', 'c', 'd']); // aucune n'est égale
    expect(ids({ path: 'tags', op: 'in', value: ['rouge', 'bleu'], fold: 'case' })).toEqual(['a']);
    expect(ids({ path: 'n', op: 'gte', value: 2 })).toEqual(['a', 'c']);
    expect(ids({ path: 'n', op: 'lt', value: '3' })).toEqual([]); // pas de comparaison entre types
    expect(ids({ path: 'a.b', op: 'exists' })).toEqual(['c']); // null : absent
    expect(ids({ path: 'name', op: 'contains', value: 'MIL', fold: 'case' })).toEqual(['a', 'b']);
    expect(ids({ path: 'name', op: 'starts', value: 'em' })).toEqual(['b']);
    expect(ids({ path: 'name', op: 'ends', value: 'e', fold: 'all' })).toEqual(['a', 'b', 'c']);
    expect(ids({ path: 'name', op: 'regex', value: '^É' })).toEqual(['a']);
    expect(ids({ path: 'name', op: 'regex', value: '^z', flags: 'i' })).toEqual(['c']);
    expect(ids({ and: [{ path: 'n', op: 'gt', value: 0 }, { not: { path: 'a.b', op: 'exists' } }] })).toEqual(['a']);
    expect(ids({ or: [{ path: 'n', op: 'lt', value: 0 }, { path: 'name', op: 'eq', value: 'Zoé' }] })).toEqual(['b', 'c']);
    // Texte approché : sans casse ni accents, mots proches
    const people: Doc[] = [{ id: 'p', who: 'Jean-Martin Dupont' }, { id: 'q', who: 'Société Générale' }, { id: 'r', who: ['x', 'Ana'] }];
    const fz = (value: string) => people.filter((d) => matches(d, compileQuery({ path: 'who', op: 'fuzzy', value }))).map((d) => d.id);
    expect(fz('jean martn')).toEqual(['p']); // une faute sur cinq lettres
    expect(fz('societe generale')).toEqual(['q']);
    expect(fz('dup')).toEqual(['p']); // début d'un mot
    expect(fz('ane')).toEqual([]); // trois lettres : exact
    expect(fz('ana')).toEqual(['r']); // une valeur du tableau suffit
    expect(fz('  ')).toEqual([]);
    // Distance : un point, ou une liste de points
    const places: Doc[] = [{ id: 'm', at: { lat: 43.2965, lng: 5.3698 } }, { id: 'l', at: [{ lat: 45.764, lng: 4.8357 }, { lat: 0, lng: 0 }] }, { id: 'z', at: { lat: 'x' } }];
    const nr = (lat: number, lng: number, km: number) => places.filter((d) => matches(d, compileQuery({ path: 'at', op: 'near', value: [lat, lng, km] }))).map((d) => d.id);
    expect(nr(43.3, 5.4, 10)).toEqual(['m']);
    expect(nr(45.75, 4.85, 5)).toEqual(['l']);
    expect(nr(43.3, 5.4, 300)).toEqual(['m', 'l']); // Marseille–Lyon : 277 km
    expect(nr(43.3, 5.4, 0.5)).toEqual([]);
  });

  it('l’id lui-même : une liste d’ids restreint la requête, ids absents écartés', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 3 });
    await db.ensureCollection('c');
    await db.putMany('c', [{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'c', n: 3 }, { id: 'd', n: 4 }]);
    await db.deleteMany('c', ['c']);
    expect((await db.query('c', { path: 'id', op: 'in', value: ['a', 'c', 'd', 'zz'] })).ids).toEqual(['a', 'd']);
    expect((await db.query('c', { and: [{ path: 'id', op: 'in', value: ['a', 'b', 'd'] }, { path: 'n', op: 'gte', value: 2 }] })).ids).toEqual(['b', 'd']);
    expect((await db.query('c', { not: { path: 'id', op: 'eq', value: 'a' } })).ids).toEqual(['b', 'd']);
    db.close();
  });

  it('between : une même valeur entre les bornes (pas deux valeurs différentes) ; id exists : tous les ids, sans relire', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'd');
    // a : deux valeurs, l'une avant, l'autre après l'intervalle ; b : une valeur dedans ; c : sur la borne haute
    await db.putMany('c', [{ id: 'a', d: [1, 10] }, { id: 'b', d: [5] }, { id: 'c', d: 6 }, { id: 'e', d: 'x' }]);
    const e: QueryExpr = { path: 'd', op: 'between', value: [4, 6] };
    expect((await db.query('c', e)).ids).toEqual(['b']);
    expect((await db.query('c', { and: [{ path: 'd', op: 'gte', value: 4 }, { path: 'd', op: 'lt', value: 6 }] })).ids).toEqual(['a', 'b']);
    expect((await db.query('c', e, { indexOnly: true })).ids).toEqual(['b']);
    await db.flush();
    await db.deleteMany('c', ['c']);
    const reads = vi.spyOn(Engine.prototype, 'getMany');
    expect(await db.query('c', { path: 'id', op: 'exists' }, { indexOnly: true })).toEqual({ ids: ['a', 'b', 'e'], next: null });
    expect(reads).not.toHaveBeenCalled();
    await expect(db.query('c', { path: 'd', op: 'between', value: [1, 'x'] } as never)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.query('c', { path: 'd', op: 'between', value: [1] } as never)).rejects.toMatchObject({ code: 'INVALID' });
    vi.restoreAllMocks();
    db.close();
  });

  it('indexOnly : sans candidats des index, rien n’est relu et la réponse le dit', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await db.ensureIndex('c', 'n');
    await db.putMany('c', [{ id: 'a', n: 1, t: 'x' }, { id: 'b', n: 2, t: 'y' }]);
    const scans = vi.spyOn(Engine.prototype, 'scan');
    expect(await db.query('c', { path: 't', op: 'eq', value: 'x' }, { indexOnly: true })).toEqual({ ids: [], next: null, unplanned: true });
    expect(await db.query('c', { or: [{ path: 'n', op: 'eq', value: 1 }, { path: 't', op: 'eq', value: 'y' }] }, { indexOnly: true })).toMatchObject({ unplanned: true });
    expect(scans).not.toHaveBeenCalled();
    expect(await db.query('c', { and: [{ path: 'n', op: 'gte', value: 1 }, { path: 't', op: 'eq', value: 'y' }] }, { indexOnly: true })).toEqual({ ids: ['b'], next: null });
    expect(await db.query('c', { path: 't', op: 'eq', value: 'x' })).toEqual({ ids: ['a'], next: null });
    vi.restoreAllMocks();
    db.close();
  });

  it('refuse une requête mal formée', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    for (const bad of [
      {},
      { and: [] },
      { not: { path: 'x', op: 'eq', value: 1 }, and: [] },
      { path: 'x', op: 'like', value: 'a' },
      { path: 'x', op: 'in', value: [] },
      { path: 'x', op: 'contains', value: 3 },
      { path: 'x', op: 'regex', value: '(' },
      { path: 'x', op: 'regex', value: 'a', flags: 'g' },
      { path: 'x', op: 'eq', value: 1, fold: 'tout' },
      { path: 'x', op: 'exists', value: 1 },
      { path: 'x', op: 'near', value: [1, 2] },
      { path: 'x', op: 'near', value: [1, 2, -1] },
      { path: 'x', op: 'fuzzy', value: 3 },
      { path: '', op: 'eq', value: 1 },
    ]) {
      await expect(db.query('c', bad as never)).rejects.toMatchObject({ code: 'INVALID' });
    }
    db.close();
  });
});

describe('reach', () => {
  it('depuis plusieurs nœuds, sans le sens, départs compris : égal au parcours brut', async () => {
    const rng = createRng('query', 'reach');
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 50, maxSegments: 3 });
    await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
    const edges = new Map<string, Doc>();
    for (let round = 0; round < 5; round++) {
      const docs = Array.from({ length: 40 }, () => ({ id: `e${randInt(rng, 120)}`, from: `n${randInt(rng, 60)}`, to: `n${randInt(rng, 60)}`, at: randInt(rng, 1000) }));
      await db.putMany('e', docs);
      for (const d of docs) edges.set(d.id, d);
      for (const [starts, depth] of [[['n0'], 1], [['n1', 'n2', 'absent'], 2], [['n3'], 0], [['n4', 'n5'], 3]] as [string[], number][]) {
        const seen = new Set(starts);
        let frontier = [...starts];
        for (let k = 0; k < depth; k++) {
          const next: string[] = [];
          for (const d of edges.values()) {
            for (const [x, y] of [[d.from, d.to], [d.to, d.from]] as [string, string][]) {
              if (frontier.includes(x) && !seen.has(y)) {
                seen.add(y);
                next.push(y);
              }
            }
          }
          frontier = next;
        }
        expect(await db.reach('e', starts, { depth })).toEqual([...seen].sort());
      }
    }
    db.close();
  });
});

describe('edgesAmong', () => {
  it('arêtes entre des nœuds, à travers segments, delta, retouches, suppressions, boucles et fenêtres : égal au calcul direct', async () => {
    const rng = createRng('query', 'among');
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 50, maxSegments: 3 });
    await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
    const edges = new Map<string, Doc>();
    for (let round = 0; round < 8; round++) {
      const docs = Array.from({ length: 40 }, () => {
        const from = `n${randInt(rng, 40)}`;
        const d: Doc = { id: `e${randInt(rng, 150)}`, from, to: randInt(rng, 12) === 0 ? from : `n${randInt(rng, 40)}` };
        if (randInt(rng, 5) > 0) d.at = randInt(rng, 1000) - 200;
        return d;
      });
      const gone = Array.from({ length: 5 }, () => `e${randInt(rng, 150)}`);
      await db.putMany('e', docs);
      await db.deleteMany('e', gone);
      for (const d of docs) edges.set(d.id, d);
      for (const id of gone) edges.delete(id);
      for (let k = 0; k < 10; k++) {
        const nodes = [...Array.from({ length: 1 + randInt(rng, 25) }, () => `n${randInt(rng, 40)}`), 'absent'];
        const window = randInt(rng, 3) === 0 ? ([randInt(rng, 400), 400 + randInt(rng, 600)] as [number, number]) : undefined;
        const set = new Set(nodes);
        const want = [...edges.values()]
          .filter((d) => set.has(d.from as string) && set.has(d.to as string))
          .filter((d) => window === undefined || (typeof d.at === 'number' && d.at >= window[0] && d.at <= window[1]))
          .map((d) => d.id)
          .sort();
        expect(await db.edgesAmong('e', nodes, window ? { window } : {}), `${round}/${k}`).toEqual(want);
      }
    }
    expect(db.stats().collections.e!.segments).toBeGreaterThan(1);
    await expect(db.edgesAmong('e', [1 as never])).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
