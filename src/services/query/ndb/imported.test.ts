// ZNQuery on the imported mass: the translation (imported.ts) run by the engine
// against ZN's evaluator on the elements the imported ones read as, on random
// imported elements and random queries (seeded). The engine runs in-process on
// a memory directory, from the NeuroneDB checkout next to this copy (test
// only): without index (it reads every document), then with the indexes the
// translation asks for, served by them (indexOnly) when it says so; the
// conditions it leaves to the scan, by the scan.
import { describe, it, expect } from 'vitest';
import { IMPORTED_EDGES, IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../../../db/importedData';
import type { NeuroneDBHandle } from '../../../db/neuronedbStorage';
import { serializeQuery } from '../serializer';
import { parseQuery } from '../parser';
import type { QueryNode, QueryOperator, QueryValue, ShareMatch } from '../types';
import { indexNeeds, keysByCase, needKey as needKeyOf, matchingDirectly, missingIndexes, queryElementOf, servedByIndexes, translateImported, type ImportedDoc } from './imported';
import { evaluateQuery } from '../evaluator';
import { onRefusedRead } from '../../../db/refusedReads';
import { buildIndex, buildQueryIndexes, idsByIndexes, NotServed, noteQueryIndexesUsed, presentIndexes, scanStep, massKeys, SAMPLE_SPREAD, SAMPLE_SPREAD_RECORDED, graphNodesOf, replaceGraphNodes, resolveGraphNodes, startsOf, QUERY_INDEXES_KEPT, WithinTooLarge } from './importedRun';

const SOURCES = new URL('../../../../packages/neuronedb/src', import.meta.url).href;

type Base = NeuroneDBHandle & { close(): void };

async function openBase(): Promise<Base> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<Base> } }, { MemoryDir: new () => unknown }];
  const b = await Engine.open(new MemoryDir());
  await b.ensureCollection(IMPORTED_ELEMENTS);
  return b;
}

/** Small seeded generator (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]!;
  return { int, pick, chance: (p: number) => next() < p };
}
type R = ReturnType<typeof rng>;

const TEXTS = ['Dupont', 'dupont', 'DUPONT', 'Émile', 'emile', 'Zoé', 'zoe', '12', '12 rue', '3.5', '-4', '2024-03-05', '2024-03-05 10:00', 'oui', 'Paris', 'SFR', 'sfr', 'Orange 5G', 'BOUYGUES TELECOM'];
const KINDS = ['Émetteur', 'émetteur', 'Site', 'Numéro'];
/** Imported dates, as the import writes them: a local date and time, in ISO 8601 (toISOString). */
const DATES = [new Date(2024, 2, 5), new Date(2024, 2, 5, 18, 30), new Date(2023, 11, 31, 23), new Date(2024, 6, 14, 12)];
/**
 * The keys of the mass: some in two cases (two tables), one with a dot (a path of the engine
 * could not name it). Values are never '', 0 or booleans (the import writes none; with two
 * keys of the same name, ZN's EXISTS sees a falsy value as none: not reproduced, a known limit).
 */
const KEYS = ['Ville', 'ville', 'Opérateur', 'Score', 'Date mise en service', 'adm.nom', 'Hauteur'];

/**
 * A date as the import would store it. An instant at exactly 00:00 UTC outside UTC is moved a
 * minute: ZN reads such a text as a calendar day (parsePropertyDate), the engine as the instant
 * (a known limit, as for the rows of the working graph).
 */
function isoOf(d: Date): string {
  const utcMidnight = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0;
  return (utcMidnight && d.getTimezoneOffset() !== 0 ? new Date(d.getTime() + 60_000) : d).toISOString();
}

function propValue(r: R): unknown {
  switch (r.int(4)) {
    case 0:
      return r.pick(TEXTS);
    case 1:
      return r.pick([1, 2, 3.5, 12, -4, 20]);
    case 2:
      return isoOf(r.pick(DATES));
    default:
      // A key repeated in the record: the list of its values
      return [r.pick(TEXTS), r.chance(0.5) ? r.pick([12, 3.5]) : r.pick(TEXTS)];
  }
}

function makeDocs(r: R): ImportedDoc[] {
  const n = 15 + r.int(20);
  return Array.from({ length: n }, (_, i) => {
    const props: Record<string, unknown> = {};
    for (let k = r.int(4); k > 0; k--) props[r.pick(KEYS)] = propValue(r);
    const lat = 45 + r.int(100) / 100;
    const lng = 4 + r.int(100) / 100;
    return {
      id: `i${String(i).padStart(3, '0')}`,
      label: r.pick(TEXTS),
      position: { x: i * 10, y: 0 },
      ...(r.chance(0.6) ? { kind: r.pick(KINDS) } : {}),
      ...(r.chance(0.4) ? { source: r.pick(TEXTS) } : {}),
      ...(r.chance(0.3) ? { notes: r.pick(TEXTS) } : {}),
      ...(r.chance(0.6) ? { t: r.pick(DATES).getTime() + r.int(3) * 3_600_000 } : {}),
      ...(r.chance(0.5) ? { geo: { lat, lng } } : {}),
      ...(Object.keys(props).length > 0 ? { properties: props } : {}),
    };
  });
}

const FIELDS = [
  'label', 'LABEL', 'notes', 'source', 'tag', 'type', 'date', 'has_geo', 'geo.lat', 'geo.lng', '_id',
  'Ville', 'VILLE', 'opérateur', 'score', 'Date mise en service', 'hauteur', 'absent', 'adm.nom', 'geo',
  // Refused: fields the mass does not have, and those of links
  'confidence', 'from.label', 'event.date',
];
const OPS: QueryOperator[] = ['eq', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'starts', 'ends', 'in', 'exists', 'not_exists', 'matches', 'like', 'like', 'near'];

function value(r: R, op: QueryOperator): QueryValue | null {
  if (op === 'exists' || op === 'not_exists') return null;
  if (op === 'in') return Array.from({ length: 1 + r.int(3) }, () => r.pick(TEXTS));
  if (op === 'matches') return r.pick(['/^du/', '/É/', '/[0-9]+/', '/(/', 'pont', '/^$/', '/TELECOM$/']);
  if (op === 'like') return r.pick(['dupnt', 'emile', 'zoe', 'rue 12', 'sfr', '  ', 'pari', 'bouyges']);
  if (op === 'near') return r.pick(['45.5,4.5,30', '45.2,4.9,5', '45.9,4.1,80', '0,0,1', 'x,1,2']);
  if (op === 'contains' || op === 'starts' || op === 'ends') return r.pick([...TEXTS, 'du', 'pon', 'éle', '', '2024', 'tele']);
  switch (r.int(4)) {
    case 0:
      return r.pick(TEXTS);
    case 1:
      return r.pick([1, 3.5, 12, -4, 0, 2024, DATES[0]!.getTime()]);
    case 2:
      return new Date(r.pick(DATES).toDateString());
    default:
      return r.pick(['', 'Émetteur', 'element', 'link']);
  }
}

function query(r: R, depth: number): QueryNode {
  const k = r.int(10);
  if (depth <= 0 || k < 4) {
    const op = r.pick(OPS);
    return { type: 'condition', field: r.pick(FIELDS), operator: op, value: value(r, op) };
  }
  if (k < 6) return { type: 'and', children: Array.from({ length: 2 + r.int(2) }, () => query(r, depth - 1)) };
  if (k < 8) return { type: 'or', children: Array.from({ length: 2 + r.int(2) }, () => query(r, depth - 1)) };
  if (k < 9) return { type: 'not', child: query(r, depth - 1) };
  return { type: 'within', hops: 1, target: query(r, depth - 1) };
}

/** Every id the engine answers, reading the documents when no index serves the query. */
async function engineIds(b: Base, expr: Parameters<Base['query']>[1]): Promise<string[]> {
  const out: string[] = [];
  for (let after: string | null = null; ; ) {
    const page: { ids: string[]; next: string | null } = await b.query(IMPORTED_ELEMENTS, expr, { limit: 100_000, after });
    out.push(...page.ids);
    if ((after = page.next) === null) return out.sort();
  }
}

const hasRegex = (e: unknown): boolean => JSON.stringify(e).includes('"op":"regex"');

describe('ZNQuery on the imported mass, random elements and queries', () => {
  it('the engine gives ZN’s answer: without index, through the indexes asked for, or by the scan', async () => {
    const CASES = Number(process.env.ZN_NDB_CASES ?? 250);
    const counts = { refused: 0, scan: 0, engine: 0, served: 0 };
    for (let c = 0; c < CASES; c++) {
      const r = rng(4200 + c);
      const docs = makeDocs(r);
      const ast = query(r, 3);
      const where = `case ${c}: ${serializeQuery(ast)}`;
      const want = matchingDirectly(ast, docs).sort();
      const keys = keysByCase(docs.flatMap((d) => Object.keys((d.properties as object | undefined) ?? {})));
      const t = translateImported(ast, keys);
      if (t.refused.length > 0) {
        counts.refused++;
        continue;
      }
      const b = await openBase();
      try {
        await b.putMany(IMPORTED_ELEMENTS, docs as never);
        // Half the cases from the segments, half from the delta
        if (c % 2 === 0) await b.flush();
        if (t.scanOnly.length > 0) {
          counts.scan++;
          const step = await scanStep(b, ast, null, 7);
          expect(step.read).toBeLessThanOrEqual(7);
          let ids = step.ids;
          for (let next = step.next; next !== null; ) {
            const s = await scanStep(b, ast, next, 7);
            ids = [...ids, ...s.ids];
            next = s.next;
          }
          expect(ids.sort(), where).toEqual(want);
          continue;
        }
        counts.engine++;
        expect(await engineIds(b, t.expr), where).toEqual(want);
        // Every index the conditions can use, then the indexes only
        for (const need of indexNeeds(t.expr)) await buildIndex(b, need);
        const present = await presentIndexes(b);
        expect(missingIndexes(t.expr, present) ?? [], where).toEqual([]);
        const predicted = servedByIndexes(t.expr, present);
        try {
          const got = await idsByIndexes(b, t.expr);
          counts.served++;
          expect(got.ids.slice().sort(), where).toEqual(want);
          expect(got.total).toBe(want.length);
          expect(predicted, `${where}: served, not predicted`).not.toBeNull();
        } catch (err) {
          if (!(err instanceof NotServed)) throw err;
          // A pattern without literal gives the trigrams nothing: the only prediction that may fail
          if (predicted !== null) expect(hasRegex(t.expr), `${where}: predicted, not served`).toBe(true);
        }
      } finally {
        b.close();
      }
    }
    expect(counts.engine).toBeGreaterThan(CASES / 3);
    expect(counts.served).toBeGreaterThan(CASES / 6);
    expect(counts.scan).toBeGreaterThan(0);
    expect(counts.refused).toBeGreaterThan(0);
  }, 120_000);

  it('counts an index to make again as missing (built again before the query)', async () => {
    const indexes = [
      { kind: 'ngram' as const, path: 'properties.ville', fold: true as const },
      { kind: 'field' as const, path: 'properties.code', fold: false as const },
    ];
    const base = (outdated?: number[]) => ({ collections: async () => [{ name: IMPORTED_ELEMENTS, edges: null, indexes, ...(outdated ? { outdated } : {}) }] });
    const all = await presentIndexes(base());
    expect(all.size).toBe(2);
    const left = await presentIndexes(base([0]));
    expect([...left]).toEqual([...all].filter((k) => !k.startsWith('ngram|')));
  });

  it('says what it does not translate, and what it leaves to the scan', () => {
    const keys = keysByCase(['Ville', 'ville', 'adm.nom', 'Opérateur']);
    const tr = (q: string) => translateImported(parseQuery(q).ast!, keys);
    expect(tr('confidence > 50').refused).toEqual([{ field: 'confidence', reason: 'absent' }]);
    expect(tr('from.label = "x"').refused).toEqual([{ field: 'from.label', reason: 'links' }]);
    expect(tr('WITHIN 1 HOPS OF (label = "x")').refused).toEqual([{ field: 'WITHIN', reason: 'within' }]);
    expect(tr('inconnue = "x"').scanOnly).toEqual([{ field: 'inconnue', reason: 'unknownKey' }]);
    expect(tr('"adm.nom" = "x"').scanOnly).toEqual([{ field: 'adm.nom', reason: 'dottedKey' }]);
    expect(tr('date CONTAINS "2024"').scanOnly).toEqual([{ field: 'date', reason: 'dateText' }]);
    // A key in two cases: both read, each by its own index
    const ville = tr('VILLE = "Paris"');
    expect(ville.refused.length + ville.scanOnly.length).toBe(0);
    expect(indexNeeds(ville.expr).map((n) => n.path).sort()).toEqual(['properties.Ville', 'properties.ville']);
    // = and != of a text: one field index, without capitals, served exactly (NOT by its complement)
    expect(indexNeeds(tr('opérateur != "SFR"').expr)).toEqual([{ kind: 'field', path: 'properties.Opérateur', fold: 'case', cast: ['text'] }]);
    expect(servedByIndexes(tr('NOT opérateur = "SFR"').expr, new Set(['field|properties.Opérateur|case|text']))).toEqual({ exact: true });
    // EXISTS alone: no index serves it (the scan reads it)
    expect(missingIndexes(tr('opérateur EXISTS').expr, new Set())).toBeNull();
    // NEAR: the geographic index of the points
    expect(indexNeeds(tr('geo NEAR 45.5,4.5 10km').expr)).toEqual([{ kind: 'geo', path: 'geo' }]);
  });

  it('reads the keys of the mass from a sample, its facets and its text index', async () => {
    const b = await openBase();
    try {
      await b.ensurePointIndex(IMPORTED_ELEMENTS, 'canvas', { x: 'position.x', y: 'position.y' });
      await b.putMany(IMPORTED_ELEMENTS, [
        { id: 'a', label: 'A', position: { x: 0, y: 0 }, properties: { Ville: 'Paris', Hauteur: 20 } },
        { id: 'b', label: 'B', position: { x: 10, y: 0 }, properties: { Opérateur: 'SFR' } },
      ] as never);
      await b.ensureTextIndex(IMPORTED_ELEMENTS, 'text', ['label', 'properties.Adresse']);
      const { keys, sample } = await massKeys(b);
      expect(keys.sort()).toEqual(['Adresse', 'Hauteur', 'Opérateur', 'Ville']);
      expect(sample.map((d) => d.id).sort()).toEqual(['a', 'b']);
      // Its first block refused (CORRUPT): the keys of the rest, read across the canvas; another failure still raised
      const refused = (code: string) => ({
        scan: () => Promise.reject(Object.assign(new Error('refused'), { code })),
        inBox: b.inBox.bind(b),
        getMany: b.getMany.bind(b),
        collections: b.collections.bind(b),
      });
      const told: object[] = [];
      const stop = onRefusedRead((base) => told.push(base));
      const corrupt = refused('CORRUPT');
      const damaged = await massKeys(corrupt);
      stop();
      expect(told).toEqual([corrupt]);
      expect(damaged.sample.map((d) => d.id).sort()).toEqual(['a', 'b']);
      expect(damaged.keys.sort()).toEqual(['Adresse', 'Hauteur', 'Opérateur', 'Ville']);
      await expect(massKeys(refused('BUSY'))).rejects.toMatchObject({ code: 'BUSY' });
      // Keys recorded (here the text index's paths): only a few elements read across the canvas, each a block of its own
      const limits: number[] = [];
      const spy = {
        scan: b.scan.bind(b),
        inBox: (c: string, n: string, r: never, q: { limit?: number }) => {
          limits.push(q.limit ?? -1);
          return b.inBox(c, n, r, q);
        },
        getMany: b.getMany.bind(b),
        collections: b.collections.bind(b),
      };
      await massKeys(spy as never);
      expect(limits).toEqual([SAMPLE_SPREAD_RECORDED]);
      // None recorded (no text index, no facets): the wider spread, the keys found in it
      const bare = { ...spy, collections: async () => (await b.collections()).map((c) => ({ ...c, indexes: c.indexes.filter((x) => x.kind !== 'text') })) };
      expect((await massKeys(bare as never)).keys.sort()).toEqual(['Hauteur', 'Opérateur', 'Ville']);
      expect(limits).toEqual([SAMPLE_SPREAD_RECORDED, SAMPLE_SPREAD]);
    } finally {
      b.close();
    }
  });
});

describe('WITHIN on the imported mass, random elements, links and queries', () => {
  it('gives ZN’s answer: the targets found through the indexes, the imported links followed both ways', async () => {
    const CASES = Number(process.env.ZN_NDB_CASES ?? 120);
    let checked = 0;
    for (let c = 0; c < CASES; c++) {
      const r = rng(9100 + c);
      const docs = makeDocs(r);
      // Links among them, some twice, some in both directions
      const links = Array.from({ length: docs.length + r.int(docs.length) }, (_, i) => ({ id: `l${i}`, fromId: r.pick(docs).id, toId: r.pick(docs).id, at: 1000 + i }));
      const within: QueryNode = { type: 'within', hops: 1 + r.int(2), target: query(r, 2) };
      const ast: QueryNode = r.chance(0.5) ? within : { type: r.chance(0.5) ? 'and' : 'or', children: [query(r, 1), r.chance(0.3) ? { type: 'not', child: within } : within] };
      const where = `case ${c}: ${serializeQuery(ast)}`;
      const znLinks = links.map((l) => ({ ...l, label: '', properties: [], directed: true })) as never[];
      const want = [...evaluateQuery(ast, docs.map(queryElementOf), znLinks).elementIds].sort();
      const keys = keysByCase(docs.flatMap((d) => Object.keys((d.properties as object | undefined) ?? {})));
      const parts = [...graphNodesOf(ast).flatMap(startsOf).map((q) => translateImported(replaceGraphNodes(q), keys)), translateImported(replaceGraphNodes(ast), keys)];
      if (parts.some((t) => t.refused.length > 0) || parts.slice(0, -1).some((t) => t.scanOnly.length > 0)) continue;
      const b = await openBase();
      try {
        await b.putMany(IMPORTED_ELEMENTS, docs as never);
        await b.ensureCollection(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
        await b.putMany(IMPORTED_LINKS, links as never);
        if (c % 2 === 0) await b.flush();
        for (const t of parts) for (const need of indexNeeds(t.expr)) await buildIndex(b, need);
        let run: QueryNode;
        try {
          run = await resolveGraphNodes(b, ast, keys);
        } catch (err) {
          // A pattern without literal gives the trigrams nothing: the only target the indexes may not serve
          if (err instanceof NotServed) continue;
          throw err;
        }
        const t = translateImported(run, keys);
        let got: string[];
        if (t.scanOnly.length > 0) {
          got = [];
          for (let next: string | null = null, first = true; first || next !== null; first = false) {
            const step = await scanStep(b, run, next, 50);
            got.push(...step.ids);
            next = step.next;
          }
        } else {
          for (const need of indexNeeds(t.expr)) await buildIndex(b, need);
          try {
            got = (await idsByIndexes(b, t.expr)).ids;
          } catch (err) {
            if (err instanceof NotServed) continue;
            throw err;
          }
        }
        expect(got.sort(), where).toEqual(want);
        checked++;
      } finally {
        b.close();
      }
    }
    // Random targets often name a field of the graph only (refused): a sixth at least checked
    expect(checked).toBeGreaterThan(CASES / 6);
  }, 120_000);
});

/** An element by its id (exact, as a resolved graph predicate is). */
const byId = (id: string): QueryNode => ({ type: 'condition', field: '_id', operator: 'in', value: [id], exactIds: true }) as QueryNode;

describe('WITHIN FROM/TO, m..n, VIA; PATH; SHARES CONTACT on the imported mass', () => {
  it('give ZN’s answer on random elements and dated links (docs/znquery-graphe-v1.md)', async () => {
    const CASES = Number(process.env.ZN_NDB_CASES ?? 120);
    const checked = { within: 0, path: 0, shares: 0 };
    for (let c = 0; c < CASES; c++) {
      const r = rng(9700 + c);
      const docs = makeDocs(r);
      // Dated links among them (a few at the same date), some twice, some both ways
      // A link in six without date: followed without VIA, never under a condition on dates
      const links: { id: string; fromId: string; toId: string; at?: number }[] = Array.from({ length: docs.length + r.int(docs.length) }, (_, i) => ({ id: `l${i}`, fromId: r.pick(docs).id, toId: r.pick(docs).id, ...(r.chance(1 / 6) ? {} : { at: 1000 + i - (i % 3) }) }));
      // The working graph's view of them: along fromId → toId, as the mass
      const znLinks = links.map((l) => ({ ...l, label: '', properties: [], directed: true, direction: 'forward', date: l.at === undefined ? null : new Date(l.at) })) as never[];
      // VIA on dates: both bounds, or one only (open on the other side)
      const window = (): QueryNode | undefined => {
        if (!r.chance(0.5)) return undefined;
        const lo = 1000 + r.int(links.length);
        const from: QueryNode = { type: 'condition', field: 'date', operator: 'gte', value: new Date(lo) };
        const until: QueryNode = { type: 'condition', field: 'date', operator: 'lt', value: new Date(lo + 1 + r.int(links.length)) };
        const k = r.int(3);
        return k === 0 ? from : k === 1 ? until : { type: 'and', children: [from, until] };
      };
      const kind = c % 3;
      let ast: QueryNode;
      if (kind === 0) {
        const hops = 1 + r.int(3);
        // Half from an element of the mass (a random query often finds none: nothing to compare)
        const w: QueryNode = { type: 'within', hops, target: r.chance(0.5) ? byId(r.pick(docs).id) : query(r, 2) };
        const min = r.int(hops + 1);
        if (min > 0) w.minHops = min;
        if (r.chance(0.66)) w.direction = r.chance(0.5) ? 'from' : 'to';
        const via = window();
        if (via) w.via = via;
        ast = w;
      } else if (kind === 1) {
        // Every shortest path of each pair: the same answer whatever the order of the walk
        const directed = r.chance(0.5);
        const maxHops = 1 + r.int(4);
        const via = window();
        const ends = (): QueryNode => (r.chance(0.7) ? byId(r.pick(docs).id) : query(r, 2));
        const p: QueryNode = { type: 'path', directed, from: ends(), to: ends(), maxHops };
        if (via) p.via = via;
        ast = p;
      } else {
        const s: QueryNode = { type: 'shares', target: r.chance(0.5) ? byId(r.pick(docs).id) : query(r, 2), marginMs: r.pick([0, 1, 3, 10]) };
        if (r.chance(0.66)) s.direction = r.chance(0.5) ? 'from' : 'to';
        ast = s;
      }
      if (r.chance(0.3)) ast = { type: 'and', children: [query(r, 1), ast] };
      const where = `case ${c}: ${serializeQuery(ast)}`;
      const want = [...evaluateQuery(ast, docs.map(queryElementOf), znLinks).elementIds].sort();
      const keys = keysByCase(docs.flatMap((d) => Object.keys((d.properties as object | undefined) ?? {})));
      const parts = [...graphNodesOf(ast).flatMap(startsOf).map((q) => translateImported(replaceGraphNodes(q), keys)), translateImported(replaceGraphNodes(ast), keys)];
      if (parts.some((t) => t.refused.length > 0 || t.scanOnly.length > 0)) continue;
      const b = await openBase();
      try {
        await b.putMany(IMPORTED_ELEMENTS, docs as never);
        await b.ensureCollection(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
        await b.putMany(IMPORTED_LINKS, links as never);
        if (c % 2 === 0) await b.flush();
        for (const t of parts) for (const need of indexNeeds(t.expr)) await buildIndex(b, need);
        let run: QueryNode;
        const matches = new Map<string, ShareMatch[]>();
        try {
          run = await resolveGraphNodes(b, ast, keys, matches);
        } catch (err) {
          if (err instanceof NotServed || err instanceof WithinTooLarge) continue;
          throw err;
        }
        const t = translateImported(run, keys);
        for (const need of indexNeeds(t.expr)) await buildIndex(b, need);
        let got: string[];
        try {
          got = (await idsByIndexes(b, t.expr)).ids;
        } catch (err) {
          if (err instanceof NotServed) continue;
          throw err;
        }
        expect(got.sort(), where).toEqual(want);
        // SHARES CONTACT: the same reasons, for the elements found
        if (kind === 2) {
          const zn = evaluateQuery(ast, docs.map(queryElementOf), znLinks).matches ?? new Map();
          const mine = new Map([...matches].filter(([id]) => got.includes(id)));
          expect(Object.fromEntries(mine), where).toEqual(Object.fromEntries(zn));
        }
        checked[kind === 0 ? 'within' : kind === 1 ? 'path' : 'shares']++;
      } finally {
        b.close();
      }
    }
    // Each predicate checked on a fair share of the cases
    expect(Math.min(checked.within, checked.path, checked.shares), JSON.stringify(checked)).toBeGreaterThan(CASES / 20);
  }, 180_000);
});

describe('indexes built for queries', () => {
  it('keeps the ones used last, never those of the query asked nor those the import declared', async () => {
    const b = await openBase();
    try {
      await b.putMany(IMPORTED_ELEMENTS, [{ id: 'a', label: 'A', properties: { k0: 'x', k1: 'y' } }] as never);
      // Declared by the import: never dropped
      await b.ensureIndex(IMPORTED_ELEMENTS, 'properties.k0');
      const need = (i: number) => ({ kind: 'field' as const, path: `properties.q${i}` });
      for (let i = 0; i < 8; i++) await buildQueryIndexes(b, [need(i)], new Set([needKeyOf(need(i))]), () => {}, 1000 + i);
      // q3 to q7 kept (the last five); q3 used again lately: kept over newer ones
      await noteQueryIndexesUsed(b, new Set([needKeyOf(need(3))]), 5000);
      await buildQueryIndexes(b, [need(8)], new Set([needKeyOf(need(8))]), () => {}, 6000);
      const present = await presentIndexes(b);
      const queried = [...present].filter((k) => k.includes('properties.q')).sort();
      expect(queried).toHaveLength(QUERY_INDEXES_KEPT);
      expect(queried).toEqual(['q3', 'q5', 'q6', 'q7', 'q8'].map((q) => needKeyOf({ kind: 'field', path: `properties.${q}` })).sort());
      expect(present.has(needKeyOf({ kind: 'field', path: 'properties.k0' }))).toBe(true);
    } finally {
      b.close();
    }
  });
});
