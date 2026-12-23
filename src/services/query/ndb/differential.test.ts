// ZNQuery through NeuroneDB, against ZN's evaluator, on random data and random
// queries (seeded): an exact translation gives exactly the evaluator's ids, an
// inexact one a superset of them. The data mixes what makes ZN's comparisons
// subtle: case and accents, keys given several times or in another case,
// values of every type (texts that read as numbers or dates, dates, booleans),
// empty values, dates and periods, geo, groups, links between elements.
import { describe, it, expect } from 'vitest';
import { evaluateQuery } from '../evaluator';
import { serializeQuery } from '../serializer';
import type { QueryNode, QueryOperator, QueryValue } from '../types';
import type { Element, Link, Property } from '../../../types';
import { resolveStaged, type EngineQuery } from './translate';
import { translateRows } from './rows';
import { toStoredRow } from '../../../db/rowFormat';

const NDB_QUERY = new URL('../../../../packages/neuronedb/src/planner/query.ts', import.meta.url).href;
const ndb = (await import(/* @vite-ignore */ NDB_QUERY)) as {
  compileQuery(e: unknown): unknown;
  matches(doc: { id: string }, c: unknown): boolean;
};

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

const TEXTS = ['Dupont', 'dupont', 'DUPONT', 'Émile', 'emile', 'Zoé', 'zoe', '12', '12 rue', '3.5', '2024-03-05', '2024-03-05T10:00:00', 'oui', '', 'Paris', 'SFR', 'sfr'];
/** Grading codes and their parts (ZN 2.98), for the queries */
const CODES = ['B2', 'b2', 'A1', 'X-', '-3', 'B', '2', 'x', '6', 'F6'];
/**
 * Zoned times, one at exactly 00:00 UTC (ZN reads it as that calendar day): in property values only,
 * where archives put them; ZN's reading is stored beside them (rowFormat, asDate). In other text fields
 * (label, notes, tags…) the rows translation reads them as the instant: a known limit.
 */
const ZONED = ['2024-03-05T00:00:00Z', '2024-03-04T23:30:00+01:00'];
// `Ville.confidence`: a property of that very key, read before the grading of `Ville`
// `From.Ville`: a property of the item itself, not the link's end (only from.label, from.tag… are)
const KEYS = ['Téléphone', 'téléphone', 'Ville', 'ville', 'Score', 'Opérateur', 'Date naissance', 'label', 'note.x', 'Ville.confidence', 'From.Ville'];
const TAGS = ['Suspect', 'suspect', 'Témoin', 'Véhicule', 'Société'];
const DATES = [new Date('2024-03-05T00:00:00'), new Date('2024-03-05T18:30:00'), new Date('2023-12-31T23:00:00'), new Date('2024-07-14T12:00:00')];

type R = ReturnType<typeof rng>;

/** A point, or a zone (a polygon with its center), as ZN keeps them. */
function geoOf(r: R): never {
  const lat = 45 + r.int(100) / 100;
  const lng = 4 + r.int(100) / 100;
  return (r.chance(0.3)
    ? { type: 'polygon', coordinates: [[[lng, lat], [lng + 0.01, lat], [lng, lat + 0.01], [lng, lat]]], center: { lat, lng } }
    : { type: 'point', lat, lng }) as never;
}

/** A grading (ZN 2.98) as the rows hold it, sanitized: codes of its grid, one axis possibly ungraded. */
function evaluationOf(r: R): { scale: 'europol' | 'admiralty'; source: string | null; info: string | null } {
  const scale = r.chance(0.5) ? 'europol' : 'admiralty';
  const sources = scale === 'europol' ? ['A', 'B', 'C', 'X'] : ['A', 'B', 'C', 'D', 'E', 'F'];
  const infos = scale === 'europol' ? ['1', '2', '3', '4'] : ['1', '2', '3', '4', '5', '6'];
  const which = r.int(4);
  return { scale, source: which === 1 ? null : r.pick(sources), info: which === 2 ? null : r.pick(infos) };
}

/** The optional grading of a property or an event: a confidence (0 included), an evaluation, both or none. */
function gradingOf(r: R): { confidence?: number; evaluation?: ReturnType<typeof evaluationOf> } {
  return {
    ...(r.chance(0.35) ? { confidence: r.pick([0, 0, 30, 50, 80, 100]) } : {}),
    ...(r.chance(0.35) ? { evaluation: evaluationOf(r) } : {}),
  };
}

function propValue(r: R): Property['value'] {
  switch (r.int(5)) {
    case 0:
      return r.pick([...TEXTS, ...ZONED]);
    case 1:
      return r.int(20) - 5;
    case 2:
      return r.pick(DATES);
    case 3:
      return r.chance(0.5);
    default:
      return null;
  }
}

function makeItems(r: R): { elements: Element[]; links: Link[] } {
  const elements: Element[] = [];
  const n = 12 + r.int(12);
  for (let i = 0; i < n; i++) {
    const props: Property[] = Array.from({ length: r.int(4) }, () => ({ key: r.pick(KEYS), value: propValue(r), ...(r.chance(0.15) ? { type: 'country' as const } : {}), ...gradingOf(r) }));
    elements.push({
      id: `e${i}`,
      dossierId: 'd',
      label: r.pick(TEXTS),
      notes: r.chance(0.5) ? r.pick(TEXTS) : '',
      tags: Array.from({ length: r.int(3) }, () => r.pick(TAGS)),
      properties: props,
      confidence: r.chance(0.6) ? r.int(101) : null,
      evaluation: r.chance(0.4) ? evaluationOf(r) : null,
      source: r.chance(0.3) ? r.pick(TEXTS) : '',
      date: r.chance(0.4) ? r.pick(DATES) : null,
      dateRange: r.chance(0.3) ? { start: r.pick(DATES), end: r.chance(0.5) ? r.pick(DATES) : null } : null,
      position: { x: 0, y: 0 },
      isPositionLocked: false,
      geo: r.chance(0.3) ? geoOf(r) : null,
      events: Array.from({ length: r.chance(0.4) ? 1 + r.int(3) : 0 }, (_, k) => ({
        id: `ev${i}-${k}`,
        label: r.pick(TEXTS),
        date: r.pick(DATES),
        ...(r.chance(0.4) ? { source: r.pick(TEXTS) } : {}),
        ...(r.chance(0.3) ? { properties: [{ key: r.pick(['Lieu', 'lieu', 'Montant']), value: propValue(r) }] } : {}),
        ...(r.chance(0.3) ? { geo: geoOf(r) } : {}),
        ...gradingOf(r),
      })),
      visual: { color: '#fff', shape: 'rectangle', size: 'medium', icon: null, borderColor: '#000', image: null },
      assetIds: [],
      // Groups at several levels: any earlier element may hold this one
      parentGroupId: i > 0 && r.chance(0.3) ? `e${r.int(i)}` : null,
      isGroup: i === 0,
      isAnnotation: false,
      childIds: [],
      createdAt: r.pick(DATES),
      updatedAt: r.pick(DATES),
    } as unknown as Element);
  }
  const links: Link[] = Array.from({ length: 6 + r.int(10) }, (_, i) => ({
    id: `l${i}`,
    dossierId: 'd',
    fromId: `e${r.int(n)}`,
    toId: `e${r.int(n)}`,
    label: r.pick(TEXTS),
    notes: '',
    tags: Array.from({ length: r.int(2) }, () => r.pick(TAGS)),
    properties: Array.from({ length: r.int(3) }, () => ({ key: r.pick(KEYS), value: propValue(r), ...gradingOf(r) })),
    directed: r.chance(0.5),
    direction: 'none',
    confidence: r.chance(0.5) ? r.int(101) : null,
    evaluation: r.chance(0.4) ? evaluationOf(r) : null,
    source: '',
    date: r.chance(0.4) ? r.pick(DATES) : null,
    dateRange: null,
    createdAt: r.pick(DATES),
    updatedAt: r.pick(DATES),
  }) as unknown as Link);
  return { elements, links };
}

const FIELDS = [
  'label', 'LABEL', 'notes', 'tag', 'confidence', 'source', 'date', 'date.start', 'date.end', 'created', 'type', 'has_geo', 'geo.lat',
  'group', 'directed', 'country', '_id', 'Téléphone', 'VILLE', 'score', 'opérateur', 'Date naissance', 'note.x', 'absent', 'in_group',
  'from.label', 'from.tag', 'TO.label', 'to.tag', 'from.ville', 'to.ville', 'from.label.confidence', 'event.label', 'event.date', 'event.source', 'event.lieu', 'EVENT.montant', 'event.geo', 'geo',
  // Grading (ZN 2.98): of the item, of a property (`Ville.confidence`: a property of that key first), of an event
  'evaluation', 'EVALUATION', 'evaluation.source', 'evaluation.info', 'evaluation.scale', 'Téléphone.evaluation', 'ville.confidence',
  'Score.evaluation.source', 'opérateur.evaluation.info', 'note.x.confidence', 'absent.evaluation', 'event.evaluation', 'event.confidence',
  'event.evaluation.source', 'Event.evaluation.info', 'event.lieu.confidence',
];
const OPS: QueryOperator[] = ['eq', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'starts', 'ends', 'in', 'exists', 'not_exists', 'matches', 'like', 'like', 'near'];

function value(r: R, op: QueryOperator): QueryValue | null {
  if (op === 'exists' || op === 'not_exists') return null;
  if (op === 'in') return Array.from({ length: 1 + r.int(3) }, () => r.pick([...TEXTS.filter((t) => t !== ''), ...CODES]));
  if (op === 'matches') return r.pick(['/^du/', '/É/', '/[0-9]+/', '/(/', 'pont', '/^b/i', '/-$/']);
  if (op === 'like') return r.pick(['dupnt', 'emile', 'zoe', 'société', 'rue 12', 'sfr', '  ', 'pari']);
  if (op === 'near') return r.pick(['45.5,4.5,30', '45.2,4.9,5', '45.9,4.1,80', '0,0,1', 'x,1,2']);
  switch (r.int(5)) {
    case 4:
      return r.pick(CODES);
    case 0:
      return r.pick(TEXTS);
    case 1:
      return r.int(20) - 5;
    case 2:
      return new Date(r.pick(DATES).toDateString());
    default:
      return r.chance(0.5);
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
  return { type: 'within', hops: r.int(3), target: query(r, depth - 1) };
}

describe('Queries on the rows (no prepared copy), random data and queries', () => {
  it('exact translations give the evaluator’s ids, inexact ones a superset', async () => {
    const CASES = Number(process.env.ZN_NDB_CASES ?? 300);
    let exactCount = 0;
    for (let c = 0; c < CASES; c++) {
      const r = rng(9000 + c);
      const { elements, links } = makeItems(r);
      // Queries built around WITHIN for a part, joined fields (FIELDS holds in_group and from.label) elsewhere
      const ast: QueryNode = r.chance(0.2)
        ? { type: 'within', hops: r.int(3), target: query(r, 2) }
        : r.chance(0.2)
          ? { type: r.chance(0.5) ? 'and' : 'or', children: [{ type: 'within', hops: r.int(3), target: query(r, 1) }, query(r, 2)] }
          : query(r, 3);
      const mem = evaluateQuery(ast, elements, links);
      const t = translateRows(ast);
      // The rows as the base stores them
      const rowOf = new Map<string, { id: string }>([...elements, ...links].map((it) => [it.id, toStoredRow(it) as { id: string }]));
      const matching = (items: (Element | Link)[], q: EngineQuery | 'all') => {
        const compiled = q === 'all' ? null : ndb.compileQuery(q);
        return items.filter((it) => compiled === null || ndb.matches(rowOf.get(it.id) as never, compiled)).map((it) => it.id);
      };
      const lookup = {
        anchors: async (q: EngineQuery | 'all') => matching(elements, q),
        reach: async (ids: string[], hops: number) => {
          const seen = new Set(ids);
          let frontier = [...ids];
          for (let h = 0; h < hops; h++) {
            const next: string[] = [];
            for (const l of links) {
              for (const [a, b] of [[l.fromId, l.toId], [l.toId, l.fromId]]) {
                if (frontier.includes(a) && !seen.has(b)) {
                  seen.add(b);
                  next.push(b);
                }
              }
            }
            frontier = next;
          }
          return [...seen];
        },
        children: async (ids: string[]) => elements.filter((e) => e.parentGroupId && ids.includes(e.parentGroupId)).map((e) => e.id),
        among: async (ids: string[]) => links.filter((l) => ids.includes(l.fromId) && ids.includes(l.toId)).map((l) => l.id),
      };
      const pick = async (items: (Element | Link)[], on: 'elements' | 'links') =>
        (t.expr === 'all' ? items.map((it) => it.id) : matching(items, await resolveStaged(t.expr, on, lookup))).sort();
      const got = { elements: await pick(elements, 'elements'), links: await pick(links, 'links') };
      const want = { elements: [...mem.elementIds].sort(), links: [...mem.linkIds].sort() };
      const where = `case ${c}: ${serializeQuery(ast)}`;
      if (t.exact) {
        exactCount++;
        expect(got, where).toEqual(want);
      } else {
        expect(want.elements.filter((id) => !got.elements.includes(id)), where).toEqual([]);
        expect(want.links.filter((id) => !got.links.includes(id)), where).toEqual([]);
      }
    }
    expect(exactCount).toBeGreaterThan(CASES / 2);
  });
});
