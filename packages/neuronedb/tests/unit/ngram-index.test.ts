// Index de morceaux de mots (ensureNgramIndex) : contains, starts, ends.
// - Une base avec ces index et une sans, mêmes écritures (segments, delta, retouches, suppressions,
//   compaction, réouverture) : requêtes aléatoires, mêmes ids que l'évaluation directe, page par page.
// - L'index est lu (espion), et sert seulement les pliages qu'il peut servir.
// - Trigrammes en points de code, marques de début et de fin.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRng, randInt, type Rng } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc } from '../../src/engine';
import { compileQuery, matches, type QueryExpr } from '../../src/planner/query';
import { MemoryDir } from '../../src/storage/fs';
import { NgramIndex } from '../../src/storage/ngrams';
import { fuzzyGroups, gramsNeeded, gramsOf, regexGrams } from '../../src/indexes/ngrams';
import { allowedTypos, fuzzyText } from '../../src/planner/query';
import { foldText } from '../../src/indexes/fields';

const WORDS = ['Émilie', 'emilie', 'ÉMILIE', 'Zoé', 'zoe', 'Martin', 'martin', 'Dupont', 'Ötzi', 'ab', 'a', '', '😀x😀', 'naïve', 'NAÏVE', '12', '777'];
const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[randInt(rng, xs.length)]!;

function randomDoc(rng: Rng, id: string): Doc {
  const d: Doc = { id };
  const text = () => Array.from({ length: 1 + randInt(rng, 3) }, () => pick(rng, WORDS)).join(pick(rng, [' ', '', '-']));
  if (randInt(rng, 6) > 0) d.label = randInt(rng, 8) === 0 ? (randInt(rng, 50) as never) : text();
  if (randInt(rng, 3) > 0) d.tags = Array.from({ length: randInt(rng, 3) }, text);
  if (randInt(rng, 4) === 0) d.alt = text();
  return d;
}

function randomLeaf(rng: Rng, model: Map<string, Doc>): QueryExpr {
  const fold = pick(rng, [undefined, undefined, 'case', 'all'] as const);
  const op = pick(rng, ['contains', 'contains', 'starts', 'ends', 'regex', 'fuzzy'] as const);
  // Un morceau d'une valeur présente (long ou court), ou un texte quelconque
  const docs = [...model.values()];
  const source = docs.length > 0 && randInt(rng, 3) > 0 ? String(docs[randInt(rng, docs.length)]!.label ?? pick(rng, WORDS)) : pick(rng, WORDS);
  const cps = Array.from(source);
  const a = randInt(rng, cps.length + 1);
  const b = Math.min(cps.length, a + randInt(rng, 6));
  let value = op === 'starts' ? cps.slice(0, b - a).join('') : op === 'ends' ? cps.slice(cps.length - (b - a)).join('') : cps.slice(a, b).join('');
  if (op === 'regex') {
    // Un morceau échappé, entouré de ce qui coupe ou rend facultatif
    const lit = value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    const p = pick(rng, [`${lit}`, `^${lit}`, `${lit}$`, `${lit}.*x`, `(a|b)?${lit}`, `${lit}?`, `[a-z]+${lit}\\d*`, `${lit}|zz`, `\\p{L}${lit}`, `${lit}{0,2}`]);
    const flags = randInt(rng, 4) === 0 ? pick(rng, ['i', 'm', 'u', 'su']) : undefined;
    let ok = true;
    try {
      new RegExp(p, flags);
    } catch {
      ok = false; // motif tiré invalide (quantificateur sur rien…) : le morceau seul
    }
    return { path: pick(rng, ['label', 'tags']), op, value: ok ? p : lit || 'x', ...(ok && flags ? { flags } : {}) } as QueryExpr;
  }
  if (op === 'fuzzy') {
    // Un morceau avec une faute ou deux
    const w = Array.from(value);
    if (w.length > 4 && randInt(rng, 2) === 0) w.splice(randInt(rng, w.length), 1);
    if (w.length > 4 && randInt(rng, 2) === 0) w[randInt(rng, w.length)] = 'x';
    value = w.join('') + (randInt(rng, 3) === 0 ? ' ' + pick(rng, WORDS) : '');
    return { path: pick(rng, ['label', 'tags']), op, value } as QueryExpr;
  }
  switch (randInt(rng, 4)) {
    case 0:
      return { path: 'tags', op, value, ...(fold ? { fold } : {}) };
    case 1: // l'expression de l'index : texte, repli sur alt
      return { path: 'label', fallback: ['alt'], cast: 'text', op, value, ...(fold ? { fold } : {}) };
    default:
      return { path: 'label', op, value, ...(fold ? { fold } : {}) };
  }
}

function randomExpr(rng: Rng, model: Map<string, Doc>, depth: number): QueryExpr {
  const r = randInt(rng, 10);
  if (depth <= 0 || r < 5) return randomLeaf(rng, model);
  if (r < 7) return { and: Array.from({ length: 1 + randInt(rng, 3) }, () => randomExpr(rng, model, depth - 1)) };
  if (r < 9) return { or: Array.from({ length: 1 + randInt(rng, 3) }, () => randomExpr(rng, model, depth - 1)) };
  return { not: randomExpr(rng, model, depth - 1) };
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
  await db.ensureNgramIndex('c', 'label', { fold: 'case' });
  await db.ensureNgramIndex('c', 'tags', { fold: true });
  await db.ensureWordIndex('c', 'tags'); // texte approché sur les étiquettes : par le vocabulaire
  await db.ensureNgramIndex('c', 'label', { fallback: ['alt'], cast: ['text'] });
}

afterEach(() => vi.restoreAllMocks());

describe('index de morceaux de mots', () => {
  it('trigrammes en points de code, bornés ; ceux exigés par chaque opération', () => {
    expect([...gramsOf('ab')].sort()).toEqual(['\u0002ab', 'ab\u0003'].sort());
    expect([...gramsOf('😀x😀')]).toEqual(['\u0002😀x', '😀x😀', 'x😀\u0003']);
    expect(gramsNeeded('contains', 'ab')).toBeNull();
    expect(gramsNeeded('contains', 'abc')).toEqual(['abc']);
    expect(gramsNeeded('starts', 'ab')).toEqual(['\u0002ab']);
    expect(gramsNeeded('ends', '77')).toEqual(['77\u0003']);
    expect(gramsNeeded('starts', 'a')).toBeNull();
  });

  it('extraction des littéraux d’un motif : un texte que le motif reconnaît contient tous les trigrammes exigés', () => {
    const rng = createRng('ngram', 'regex');
    const atoms = ['a', 'b', 'é', '1', '.', '\\d', '\\u0061', '\\x62', '\\.', '[ab]', '[^a]', '(a|b)', '(?:ab)', '(?=a)', '\\b', 'ab', 'ba'];
    const quants = ['', '', '', '?', '*', '+', '{2}', '{0,1}', '{1,2}', '??', '+?'];
    let checked = 0;
    for (let n = 0; n < 80_000; n++) {
      const parts = Array.from({ length: 1 + randInt(rng, 4) }, () => pick(rng, atoms) + pick(rng, quants));
      let pattern = (randInt(rng, 3) === 0 ? '^' : '') + parts.join('') + (randInt(rng, 3) === 0 ? '$' : '');
      if (randInt(rng, 8) === 0) pattern += '|' + pick(rng, atoms);
      const flags = pick(rng, ['', '', '', 'm', 'u', 's', 'i']);
      if (flags === 'u') pattern = pattern.replace('[ab]', '\\p{L}');
      let re: RegExp;
      try {
        re = new RegExp(pattern, flags);
      } catch {
        continue;
      }
      const need = regexGrams(pattern, flags);
      if (need === null) continue;
      for (let t = 0; t < 60; t++) {
        const text = Array.from({ length: randInt(rng, 14) }, () => pick(rng, ['a', 'a', 'b', 'b', 'a', 'b', 'é', '1', '.', '\n'])).join('');
        if (!re.test(text)) continue;
        const have = gramsOf(text);
        for (const g of need) expect(have.has(g), `${pattern} /${flags} sur ${JSON.stringify(text)} : ${JSON.stringify(g)}`).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(3000);
    expect(regexGrams('abc|d')).toBeNull();
    expect(regexGrams('abc', 'i')).toBeNull();
    expect(regexGrams('^Ana .*9$')).toEqual(['\u0002An', 'Ana', 'na ']);
    expect(regexGrams('\\u0061bc')).toBeNull();
    expect(regexGrams('\\p{Script=Latin}', 'u')).toBeNull();
  });

  it('seuil du texte approché : un texte que la requête reconnaît atteint le minimum de chaque mot', () => {
    const rng = createRng('ngram', 'fuzzy');
    const letters = ['a', 'b', 'c', 'd', 'e', 'é', 'o'];
    const word = () => Array.from({ length: 2 + randInt(rng, 9) }, () => pick(rng, letters)).join('');
    let checked = 0;
    for (let n = 0; n < 20_000; n++) {
      const words = Array.from({ length: 1 + randInt(rng, 3) }, word);
      const text = words.join(pick(rng, [' ', '-', ', ']));
      // Requête : des mots du texte (ou leur début), avec des fautes (retrait, ajout, remplacement)
      const query = Array.from({ length: 1 + randInt(rng, 2) }, () => {
        const w = Array.from(pick(rng, words));
        const cut = randInt(rng, 3) === 0 ? w.slice(0, Math.max(1, w.length - randInt(rng, 3))) : w;
        for (let e = randInt(rng, 3); e > 0 && cut.length > 0; e--) {
          const at = randInt(rng, cut.length);
          const k = randInt(rng, 3);
          if (k === 0) cut.splice(at, 1);
          else if (k === 1) cut.splice(at, 0, pick(rng, letters));
          else cut[at] = pick(rng, letters);
        }
        return cut.join('');
      }).join(' ');
      if (!fuzzyText(text, query)) continue;
      const groups = fuzzyGroups(foldText(query), allowedTypos);
      if (groups === null) continue;
      const have = gramsOf(foldText(text));
      for (const g of groups) expect(g.grams.filter((x) => have.has(x)).length, `${JSON.stringify(text)} ~ ${JSON.stringify(query)}`).toBeGreaterThanOrEqual(g.min);
      checked++;
    }
    expect(checked).toBeGreaterThan(2000);
  });

  it('avec ou sans index, page par page, à travers vidages, compactions et réouverture : les ids de l’évaluation directe', async () => {
    const rng = createRng('ngram', 'planner');
    const opts = { deltaMaxRows: 60, maxSegments: 3, cacheBytes: 1 << 20 };
    const dir = new MemoryDir();
    let indexed = await Engine.open(dir, opts);
    const plain = await Engine.open(new MemoryDir(), opts);
    await indexed.ensureCollection('c');
    await plain.ensureCollection('c');
    await indexed.ensureNgramIndex('c', 'label', { fold: 'case' }); // l'autre moitié sur des segments existants
    const spy = vi.spyOn(NgramIndex.prototype, 'positions');
    const model = new Map<string, Doc>();
    let used = 0;
    for (let round = 0; round < 8; round++) {
      if (round === 2) await declare(indexed);
      if (round === 5) {
        indexed.close();
        indexed = await Engine.open(dir, opts);
      }
      const docs = Array.from({ length: 80 }, () => randomDoc(rng, `d${String(randInt(rng, 300)).padStart(3, '0')}`));
      const gone = Array.from({ length: 8 }, () => `d${String(randInt(rng, 300)).padStart(3, '0')}`);
      // Un petit lot après le vidage : des documents restent dans le delta au moment des requêtes
      const late = Array.from({ length: 6 }, () => randomDoc(rng, `d${String(randInt(rng, 300)).padStart(3, '0')}`));
      for (const db of [indexed, plain]) {
        await db.putMany('c', docs);
        await db.deleteMany('c', gone);
        await db.putMany('c', late);
      }
      for (const d of docs) model.set(d.id, d);
      for (const id of gone) model.delete(id);
      for (const d of late) model.set(d.id, d);
      for (let k = 0; k < 50; k++) {
        const e = randomExpr(rng, model, 2);
        const want = [...model.values()].filter((d) => matches(d, compileQuery(e))).map((d) => d.id).sort();
        spy.mockClear();
        expect(await all(indexed, e, 1 + randInt(rng, 40)), JSON.stringify(e)).toEqual(want);
        used += spy.mock.calls.length;
        expect(await all(plain, e, 1000)).toEqual(want);
      }
    }
    expect(used).toBeGreaterThan(100);
    expect(indexed.stats().collections.c!.segments).toBeGreaterThan(1);
    indexed.close();
    plain.close();
  });

  it('sert les pliages qu’il peut servir ; un texte trop court ou une autre expression : relecture', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 10 });
    await db.ensureCollection('c');
    await db.ensureNgramIndex('c', 'label', { fold: 'case' });
    await db.putMany('c', [{ id: 'a', label: 'Émile Martin' }, { id: 'b', label: 'emile martin' }, { id: 'c', label: 'Zoé' }]);
    await db.flush();
    const spy = vi.spyOn(NgramIndex.prototype, 'positions');
    const cases: [QueryExpr, string[], boolean][] = [
      [{ path: 'label', op: 'contains', value: 'MARTIN', fold: 'case' }, ['a', 'b'], true],
      [{ path: 'label', op: 'contains', value: 'Émile' }, ['a'], true],
      [{ path: 'label', op: 'starts', value: 'ém', fold: 'case' }, ['a'], true],
      [{ path: 'label', op: 'ends', value: 'oé' }, ['c'], true],
      [{ path: 'label', op: 'contains', value: 'emile', fold: 'all' }, ['a', 'b'], false], // pliage que l'index ne sert pas
      [{ path: 'label', op: 'contains', value: 'ma' }, ['b'], false], // trop court
      [{ path: 'label', cast: 'text', op: 'contains', value: 'martin' }, ['b'], false], // autre expression
    ];
    for (const [e, want, viaIndex] of cases) {
      spy.mockClear();
      expect((await db.query('c', e)).ids.sort(), JSON.stringify(e)).toEqual(want);
      expect(spy.mock.calls.length > 0, JSON.stringify(e)).toBe(viaIndex);
    }
    db.close();
  });

  it('le texte approché par un index sans accents ni majuscules ; dropIndex change le pliage', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 10 });
    await db.ensureCollection('c');
    await db.ensureNgramIndex('c', 'label', { fold: 'case' });
    await db.putMany('c', [{ id: 'a', label: 'Anna Martin 4242' }, { id: 'b', label: 'Ana Martín' }, { id: 'c', label: 'Zoé Dupont' }]);
    await db.flush();
    const spy = vi.spyOn(NgramIndex.prototype, 'positions');
    const e: QueryExpr = { path: 'label', op: 'fuzzy', value: 'anna martn 4242' };
    expect((await db.query('c', e)).ids).toEqual(['a']);
    expect(spy.mock.calls.length).toBe(0); // pliage 'case' : ne sert pas le texte approché
    expect(await db.dropIndex('c', 'label', { kind: 'ngram' })).toBe(true);
    await db.ensureNgramIndex('c', 'label', { fold: true });
    spy.mockClear();
    expect((await db.query('c', e)).ids).toEqual(['a']);
    expect((await db.query('c', { path: 'label', op: 'fuzzy', value: 'martin' })).ids).toEqual(['a', 'b']);
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    expect(await db.dropIndex('c', 'label', { kind: 'ngram' })).toBe(true);
    expect(db.collections().find((x) => x.name === 'c')!.indexes).toEqual([]);
    db.close();
  });

  it('texte approché par le vocabulaire : mots courts, fautes, début de mot, requête entière contenue', async () => {
    const db = await Engine.open(new MemoryDir(), { deltaMaxRows: 10 });
    await db.ensureCollection('c');
    await db.ensureNgramIndex('c', 'label', { fold: true, cast: ['text'] });
    await db.ensureWordIndex('c', 'label', { cast: ['text'] });
    const docs: Doc[] = [
      { id: 'a', label: 'Anna Martin 4242' },
      { id: 'b', label: 'Ana Martín' },
      { id: 'c', label: 'Zoé Dupont' },
      { id: 'd', label: 'Johanna Martinez 4243' },
      { id: 'e', label: 4242 as never },
    ];
    await db.putMany('c', docs);
    await db.flush();
    const terms = vi.spyOn(NgramIndex.prototype, 'terms');
    for (const value of ['anna martn 4242', 'martin', 'mart', 'nna mar', 'dupnt', 'zoe', '4242', 'xyz']) {
      const e: QueryExpr = { path: 'label', cast: 'text', op: 'fuzzy', value };
      const want = docs.filter((d) => matches(d, compileQuery(e))).map((d) => d.id);
      terms.mockClear();
      expect((await db.query('c', e)).ids, value).toEqual(want);
      expect(terms.mock.calls.length, value).toBeGreaterThan(0);
    }
    expect((await db.query('c', { path: 'label', cast: 'text', op: 'fuzzy', value: 'anna martn 4242' }, { indexOnly: true })).ids).toEqual(['a']);
    db.close();
  });

  it('refuse une déclaration mal formée', async () => {
    const db = await Engine.open(new MemoryDir());
    await db.ensureCollection('c');
    await db.ensureCollection('e', { edges: DEFAULT_EDGE_FIELDS });
    await expect(db.ensureNgramIndex('c', '')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureNgramIndex('c', 'x', { fold: 'tout' as never })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureNgramIndex('c', 'x', { keyed: 'k' } as never)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(db.ensureNgramIndex('e', 'from')).rejects.toMatchObject({ code: 'INVALID' });
    await db.ensureNgramIndex('c', 'x', { fold: true });
    await expect(db.ensureNgramIndex('c', 'x', { fold: 'case' })).rejects.toMatchObject({ code: 'INVALID' });
    db.close();
  });
});
