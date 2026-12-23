import { describe, it, expect, afterAll } from 'vitest';
import { parseQuery } from '../parser';
import { evaluateQuery, fieldValue, queryFields } from '../evaluator';
import type { Element, Link } from '../../../types';
import { translateRows } from '../ndb/rows';
import { toStoredRow } from '../../../db/rowFormat';

// ── Test data factories ──

let idCounter = 0;
function makeElement(overrides: Partial<Element> = {}): Element {
  idCounter++;
  return {
    id: `el-${idCounter}`,
    dossierId: 'dossier-1',
    label: '',
    notes: '',
    tags: [],
    properties: [],
    confidence: null,
    source: '',
    date: null,
    dateRange: null,
    position: { x: 0, y: 0 },
    isPositionLocked: false,
    geo: null,
    events: [],
    visual: { color: '#f5f5f4', shape: 'rectangle', size: 'medium', icon: null, borderColor: '#a8a29e', image: null },
    assetIds: [],
    parentGroupId: null,
    isGroup: false,
    isAnnotation: false,
    childIds: [],
    createdAt: new Date('2024-01-01T00:00:00'),
    updatedAt: new Date('2024-06-01T00:00:00'),
    ...overrides,
  } as Element;
}

function makeLink(overrides: Partial<Link> = {}): Link {
  idCounter++;
  return {
    id: `lk-${idCounter}`,
    dossierId: 'dossier-1',
    fromId: 'el-1',
    toId: 'el-2',
    sourceHandle: null,
    targetHandle: null,
    label: '',
    notes: '',
    tags: [],
    properties: [],
    directed: false,
    direction: 'none',
    confidence: null,
    source: '',
    date: null,
    dateRange: null,
    visual: { color: '#6b7280', style: 'solid', thickness: 1 },
    curveOffset: { x: 0, y: 0 },
    createdAt: new Date('2024-01-01T00:00:00'),
    updatedAt: new Date('2024-06-01T00:00:00'),
    ...overrides,
  } as Link;
}

// NeuroneDB's own evaluation of a composed query (pure module of the engine, from
// the NeuroneDB checkout next to this copy; computed path: tsc does not follow it)
const NDB_QUERY = new URL('../../../../packages/neuronedb/src/planner/query.ts', import.meta.url).href;
const ndb = (await import(/* @vite-ignore */ NDB_QUERY)) as {
  compileQuery(e: unknown): unknown;
  matches(doc: { id: string }, c: unknown): boolean;
};

/** Queries seen, by kind of translation (written out when ZN_NDB_STATS names a file). */
const ndbStats = { exact: 0, inexact: 0 };

/**
 * Every query of this file also goes through the NeuroneDB translation
 * (on the rows as the base stores them, by the engine's evaluation): an exact translation
 * gives exactly the evaluator's ids, an inexact one a superset of them (what
 * ZN's evaluator then narrows).
 */
function sameThroughNeuroneDB(ast: NonNullable<ReturnType<typeof parseQuery>['ast']>, elements: Element[], links: Link[], mem: { elementIds: Set<string>; linkIds: Set<string> }) {
  const want = { elements: [...mem.elementIds].sort(), links: [...mem.linkIds].sort() };
  // On the rows as the base stores them (no prepared copy); staged parts are covered by ndb/differential.test.ts
  const rows = translateRows(ast);
  const perKindOnly = (e: unknown, on: 'elements' | 'links'): unknown => {
    if (e === null || typeof e !== 'object') return e;
    const o = e as Record<string, unknown>;
    if ('per' in o) return perKindOnly((o.per as Record<string, unknown>)[on], on);
    if ('within' in o || 'ends' in o || 'inGroup' in o) throw new Error('staged');
    if ('and' in o) return { and: (o.and as unknown[]).map((x) => perKindOnly(x, on)) };
    if ('or' in o) return { or: (o.or as unknown[]).map((x) => perKindOnly(x, on)) };
    if ('not' in o) return { not: perKindOnly(o.not, on) };
    return o;
  };
  try {
    const onRows = (items: (Element | Link)[], on: 'elements' | 'links') => {
      if (rows.expr === 'all') return items.map((it) => it.id).sort();
      const compiledRows = ndb.compileQuery(perKindOnly(rows.expr, on));
      return items.filter((it) => ndb.matches(toStoredRow(it) as never, compiledRows)).map((it) => it.id).sort();
    };
    const gotRows = { elements: onRows(elements, 'elements'), links: onRows(links, 'links') };
    ndbStats[rows.exact ? 'exact' : 'inexact']++;
    if (rows.exact) expect(gotRows).toEqual(want);
    else {
      for (const id of want.elements) expect(gotRows.elements).toContain(id);
      for (const id of want.links) expect(gotRows.links).toContain(id);
    }
  } catch (err) {
    if (!(err instanceof Error && err.message === 'staged')) throw err;
  }
}

afterAll(async () => {
  if (!process.env.ZN_NDB_STATS) return;
  const { writeFileSync } = await import('node:fs');
  writeFileSync(process.env.ZN_NDB_STATS, JSON.stringify(ndbStats));
});

// Helper: run a query and return results
function query(input: string, elements: Element[], links: Link[] = []) {
  const { ast, error } = parseQuery(input);
  expect(error).toBeNull();
  const result = evaluateQuery(ast!, elements, links);
  sameThroughNeuroneDB(ast!, elements, links, result);
  return result;
}

// ── Basic field matching ──

describe('evaluator — label', () => {
  it('eq matches case-insensitively', () => {
    const els = [
      makeElement({ label: 'Alice' }),
      makeElement({ label: 'Bob' }),
    ];
    const r = query('label = "alice"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('neq excludes matching elements', () => {
    const els = [
      makeElement({ label: 'Alice' }),
      makeElement({ label: 'Bob' }),
    ];
    const r = query('label != "alice"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[1].id)).toBe(true);
  });

  it('CONTAINS', () => {
    const els = [
      makeElement({ label: 'Jean-Pierre' }),
      makeElement({ label: 'Marie' }),
    ];
    const r = query('label CONTAINS "pierre"', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('LIKE: approximate, every word, case and accents ignored', () => {
    const els = [
      makeElement({ label: 'Jean Martin' }),
      makeElement({ label: 'Jean Dupont' }),
      makeElement({ label: 'Société Générale' }),
    ];
    expect(query('label LIKE "jean martn"', els).elementIds.has(els[0].id)).toBe(true);
    expect(query('label LIKE "jean martn"', els).elementIds.size).toBe(1);
    expect(query('label LIKE "societe generale"', els).elementIds.has(els[2].id)).toBe(true);
  });

  it('STARTS', () => {
    const els = [
      makeElement({ label: 'Jean-Pierre' }),
      makeElement({ label: 'Marie' }),
    ];
    const r = query('label STARTS "jean"', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('ENDS', () => {
    const els = [
      makeElement({ label: 'Dupont SA' }),
      makeElement({ label: 'Marie' }),
    ];
    const r = query('label ENDS "sa"', els);
    expect(r.elementIds.size).toBe(1);
  });
});

describe('evaluator — tags', () => {
  it('eq matches any tag', () => {
    const els = [
      makeElement({ tags: ['personne', 'suspect'] }),
      makeElement({ tags: ['entreprise'] }),
    ];
    const r = query('tag = "personne"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('EXISTS checks non-empty tags', () => {
    const els = [
      makeElement({ tags: ['personne'] }),
      makeElement({ tags: [] }),
    ];
    const r = query('tag EXISTS', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('NOT EXISTS checks empty tags', () => {
    const els = [
      makeElement({ tags: ['personne'] }),
      makeElement({ tags: [] }),
    ];
    const r = query('tag NOT EXISTS', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[1].id)).toBe(true);
  });
});

describe('evaluator — evaluation', () => {
  const graded = () => [
    makeElement({ evaluation: { scale: 'europol', source: 'B', info: '2' } }),
    makeElement({ evaluation: { scale: 'admiralty', source: 'A', info: '1' } }),
    makeElement(),
  ];

  it('matches a source code (case-insensitive)', () => {
    const els = graded();
    const r = query('evaluation.source = "b"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('matches the full grading and its scale', () => {
    const els = graded();
    expect(query('evaluation = "A1"', els).elementIds.has(els[1].id)).toBe(true);
    expect(query('evaluation.scale = "europol"', els).elementIds.size).toBe(1);
  });

  it('IN on information codes, links included', () => {
    const els = graded();
    const lk = makeLink({ evaluation: { scale: 'europol', source: 'X', info: '3' } });
    const r = query('evaluation.info IN ("2", "3")', els, [lk]);
    expect(r.elementIds.has(els[0].id)).toBe(true);
    expect(r.linkIds.has(lk.id)).toBe(true);
  });

  it('EXISTS finds graded items only', () => {
    const els = graded();
    expect(query('evaluation EXISTS', els).elementIds.size).toBe(2);
  });
});

describe('evaluator — confidence', () => {
  it('> number', () => {
    const els = [
      makeElement({ confidence: 80 }),
      makeElement({ confidence: 40 }),
      makeElement({ confidence: null }),
    ];
    const r = query('confidence > 60', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('>= number', () => {
    const els = [
      makeElement({ confidence: 60 }),
      makeElement({ confidence: 40 }),
    ];
    const r = query('confidence >= 60', els);
    expect(r.elementIds.size).toBe(1);
  });
});

describe('evaluator — dates', () => {
  it('date = specific date', () => {
    const els = [
      makeElement({ date: new Date('2024-03-15T00:00:00') }),
      makeElement({ date: new Date('2024-06-01T00:00:00') }),
    ];
    const r = query('date = 2024-03-15', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('reads a date property stored as YYYY-MM-DD as that calendar day, in any time zone', () => {
    const els = [
      makeElement({ properties: [{ key: 'naissance', value: '2024-03-15', type: 'date' }] }),
      makeElement({ properties: [{ key: 'naissance', value: '2024-03-16', type: 'date' }] }),
    ];
    expect([...query('naissance = 2024-03-15', els).elementIds]).toEqual([els[0].id]);
    expect([...query('naissance >= 2024-03-16', els).elementIds]).toEqual([els[1].id]);
    expect([...query('naissance < 2024-03-16', els).elementIds]).toEqual([els[0].id]);
  });

  it('date >= range start', () => {
    const els = [
      makeElement({ date: new Date('2024-06-01T00:00:00') }),
      makeElement({ date: new Date('2023-12-01T00:00:00') }),
    ];
    const r = query('date >= 2024-01-01', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('date.start and date.end', () => {
    const els = [
      makeElement({ dateRange: { start: new Date('2024-01-01T00:00:00'), end: new Date('2024-06-30T00:00:00') } }),
      makeElement({ dateRange: { start: new Date('2023-01-01T00:00:00'), end: new Date('2023-06-30T00:00:00') } }),
    ];
    const r = query('date.start >= 2024-01-01', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('created date', () => {
    const els = [
      makeElement({ createdAt: new Date('2024-01-01T00:00:00') }),
      makeElement({ createdAt: new Date('2023-01-01T00:00:00') }),
    ];
    const r = query('created >= 2024-01-01', els);
    expect(r.elementIds.size).toBe(1);
  });
});

describe('evaluator — notes', () => {
  it('CONTAINS in notes', () => {
    const els = [
      makeElement({ notes: 'Soupçon de blanchiment de capitaux' }),
      makeElement({ notes: 'Rien de suspect' }),
    ];
    const r = query('notes CONTAINS "blanchiment"', els);
    expect(r.elementIds.size).toBe(1);
  });
});

describe('evaluator — _id', () => {
  it('matches the element or link id, not an "id" property', () => {
    const a = makeElement({ label: 'Jean', properties: [{ key: 'id', value: 'x1', type: 'text' }] });
    const b = makeElement({ label: 'Jean' });
    const r = query(`_id = "${b.id}"`, [a, b]);
    expect([...r.elementIds]).toEqual([b.id]);
    expect(query('id = "x1"', [a, b]).elementIds.has(a.id)).toBe(true);
    const l = makeLink({ fromId: a.id, toId: b.id });
    expect(query(`_id = "${l.id}"`, [a, b], [l]).linkIds.has(l.id)).toBe(true);
  });

  it('narrows WITHIN to one of two elements sharing a label', () => {
    const a = makeElement({ label: 'Jean' });
    const b = makeElement({ label: 'Jean' });
    const c = makeElement({ label: 'Voisin' });
    const l = makeLink({ fromId: a.id, toId: c.id });
    const r = query(`WITHIN 1 HOPS OF _id = "${b.id}"`, [a, b, c], [l]);
    expect([...r.elementIds]).toEqual([b.id]);
  });
});

describe('evaluator — type', () => {
  it('type = "element"', () => {
    const els = [makeElement()];
    const links = [makeLink()];
    const r = query('type = "element"', els, links);
    expect(r.elementIds.size).toBe(1);
    expect(r.linkIds.size).toBe(0);
  });

  it('type = "link"', () => {
    const els = [makeElement()];
    const links = [makeLink()];
    const r = query('type = "link"', els, links);
    expect(r.elementIds.size).toBe(0);
    expect(r.linkIds.size).toBe(1);
  });
});

describe('evaluator — boolean fields', () => {
  it('has_geo = true', () => {
    const els = [
      makeElement({ geo: { type: 'point', lat: 48.8, lng: 2.3 } as any }),
      makeElement({ geo: null }),
    ];
    const r = query('has_geo = true', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('group = true', () => {
    const els = [
      makeElement({ isGroup: true }),
      makeElement({ isGroup: false }),
    ];
    const r = query('group = true', els);
    expect(r.elementIds.size).toBe(1);
  });

  describe('in_group', () => {
    const outer = makeElement({ id: 'g-outer', label: 'Réseau', isGroup: true });
    const inner = makeElement({ id: 'g-inner', label: 'Équipe A', isGroup: true, parentGroupId: 'g-outer' });
    const member = makeElement({ id: 'm-1', label: 'Alice', parentGroupId: 'g-inner' });
    const loose = makeElement({ id: 'm-2', label: 'Bob' });
    const els = [outer, inner, member, loose];

    it('matches the direct group, case-insensitive', () => {
      const r = query('in_group = "équipe a"', els);
      expect([...r.elementIds]).toEqual(['m-1']);
    });

    it('matches an enclosing group', () => {
      const r = query('in_group = "Réseau"', els);
      expect([...r.elementIds].sort()).toEqual(['g-inner', 'm-1']);
    });

    it('EXISTS / NOT EXISTS', () => {
      expect([...query('in_group EXISTS', els).elementIds].sort()).toEqual(['g-inner', 'm-1']);
      expect([...query('in_group NOT EXISTS', els).elementIds].sort()).toEqual(['g-outer', 'm-2']);
    });

    it('combines with other fields', () => {
      const r = query('in_group = "Équipe A" AND label = "Alice"', els);
      expect([...r.elementIds]).toEqual(['m-1']);
    });
  });
});

// ── Free properties ──

describe('evaluator — free properties', () => {
  it('string property eq', () => {
    const els = [
      makeElement({ properties: [{ key: 'ville', value: 'Paris' }] }),
      makeElement({ properties: [{ key: 'ville', value: 'Lyon' }] }),
    ];
    const r = query('ville = "Paris"', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('number property comparison', () => {
    const els = [
      makeElement({ properties: [{ key: 'age', value: 35, type: 'number' }] }),
      makeElement({ properties: [{ key: 'age', value: 20, type: 'number' }] }),
    ];
    const r = query('age > 30', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('property EXISTS', () => {
    const els = [
      makeElement({ properties: [{ key: 'email', value: 'test@mail.com' }] }),
      makeElement({ properties: [] }),
    ];
    const r = query('email EXISTS', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('property NOT EXISTS', () => {
    const els = [
      makeElement({ properties: [{ key: 'email', value: 'test@mail.com' }] }),
      makeElement({ properties: [] }),
    ];
    const r = query('email NOT EXISTS', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[1].id)).toBe(true);
  });

  it('MATCHES regex on property', () => {
    const els = [
      makeElement({ properties: [{ key: 'siren', value: '123456789' }] }),
      makeElement({ properties: [{ key: 'siren', value: 'invalid' }] }),
    ];
    const r = query('siren MATCHES /^[0-9]{9}$/', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('MATCHES in linear time: a backtracking pattern answers at once; back references and lookaround are parse errors', () => {
    const els = Array.from({ length: 2000 }, () => makeElement({ properties: [{ key: 'txt', value: 'a'.repeat(60) + 'z' }] }));
    const t0 = performance.now();
    expect(query('txt MATCHES /(a+)+$/', els).elementIds.size).toBe(0);
    expect(performance.now() - t0).toBeLessThan(5_000);
    expect(query('txt MATCHES /a{60}z$/', els).elementIds.size).toBe(2000);
    const pair = [makeElement({ properties: [{ key: 'txt', value: 'aa' }] })];
    expect(query('txt MATCHES /(a)a/', pair).elementIds.size).toBe(1);
    expect(parseQuery('txt MATCHES /(a)\\1/').error?.message).toContain('back references');
    expect(parseQuery('txt MATCHES /a(?=a)/').error?.message).toContain('lookaround');
    // Built without the parser (visual builder, saved query): still nothing found, never a throw
    const backRef = { type: 'condition', field: 'txt', operator: 'matches', value: '/(a)\\1/' } as const;
    expect(evaluateQuery(backRef, pair, []).elementIds.size).toBe(0);
  });

  it('MATCHES regex: case-sensitive, unless the i flag is set', () => {
    const els = [makeElement({ label: 'Jean Dupont' }), makeElement({ label: 'jean martin' })];
    expect(query('label MATCHES /^Jean/', els).elementIds.size).toBe(1);
    expect(query('label MATCHES /^JEAN/i', els).elementIds.size).toBe(2);
  });

  it('case-insensitive property key match', () => {
    const els = [
      makeElement({ properties: [{ key: 'Ville', value: 'Paris' }] }),
    ];
    const r = query('ville = "Paris"', els);
    expect(r.elementIds.size).toBe(1);
  });
});

// ── Link-specific fields ──

describe('evaluator — link fields', () => {
  it('from.label', () => {
    const alice = makeElement({ label: 'Alice' });
    const bob = makeElement({ label: 'Bob' });
    const link = makeLink({ fromId: alice.id, toId: bob.id });
    const r = query('from.label = "Alice"', [alice, bob], [link]);
    expect(r.linkIds.size).toBe(1);
  });

  it('from.tag', () => {
    const alice = makeElement({ tags: ['personne'] });
    const bob = makeElement({ tags: ['entreprise'] });
    const link = makeLink({ fromId: alice.id, toId: bob.id });
    const r = query('from.tag = "personne"', [alice, bob], [link]);
    expect(r.linkIds.size).toBe(1);
  });

  it('to.tag', () => {
    const alice = makeElement({ tags: ['personne'] });
    const bob = makeElement({ tags: ['entreprise'] });
    const link = makeLink({ fromId: alice.id, toId: bob.id });
    const r = query('to.tag = "entreprise"', [alice, bob], [link]);
    expect(r.linkIds.size).toBe(1);
  });

  it('directed = true', () => {
    const link1 = makeLink({ directed: true });
    const link2 = makeLink({ directed: false });
    const r = query('directed = true', [], [link1, link2]);
    expect(r.linkIds.size).toBe(1);
    expect(r.linkIds.has(link1.id)).toBe(true);
  });
});

// ── Logical operators ──

describe('evaluator — AND', () => {
  it('both conditions must match', () => {
    const els = [
      makeElement({ tags: ['personne'], properties: [{ key: 'ville', value: 'Paris' }] }),
      makeElement({ tags: ['personne'], properties: [{ key: 'ville', value: 'Lyon' }] }),
      makeElement({ tags: ['entreprise'], properties: [{ key: 'ville', value: 'Paris' }] }),
    ];
    const r = query('tag = "personne" AND ville = "Paris"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });
});

describe('evaluator — OR', () => {
  it('either condition matches', () => {
    const els = [
      makeElement({ tags: ['personne'] }),
      makeElement({ tags: ['entreprise'] }),
      makeElement({ tags: ['lieu'] }),
    ];
    const r = query('tag = "personne" OR tag = "entreprise"', els);
    expect(r.elementIds.size).toBe(2);
  });
});

describe('evaluator — NOT', () => {
  it('negates condition', () => {
    const els = [
      makeElement({ tags: ['personne'] }),
      makeElement({ tags: ['entreprise'] }),
    ];
    const r = query('NOT tag = "personne"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[1].id)).toBe(true);
  });
});

// ── Complex queries from spec ──

describe('evaluator — spec examples', () => {
  it('personnes à Paris', () => {
    const els = [
      makeElement({ tags: ['personne'], properties: [{ key: 'ville', value: 'Paris' }] }),
      makeElement({ tags: ['personne'], properties: [{ key: 'ville', value: 'Lyon' }] }),
      makeElement({ tags: ['entreprise'], properties: [{ key: 'ville', value: 'Paris' }] }),
    ];
    const r = query('tag = "personne" AND ville = "Paris"', els);
    expect(r.elementIds.size).toBe(1);
  });

  it('liens personne → entreprise', () => {
    const alice = makeElement({ tags: ['personne'] });
    const acme = makeElement({ tags: ['entreprise'] });
    const paris = makeElement({ tags: ['lieu'] });
    const link1 = makeLink({ fromId: alice.id, toId: acme.id });
    const link2 = makeLink({ fromId: alice.id, toId: paris.id });

    const r = query(
      'type = "link" AND from.tag = "personne" AND to.tag = "entreprise"',
      [alice, acme, paris],
      [link1, link2],
    );
    expect(r.linkIds.size).toBe(1);
    expect(r.linkIds.has(link1.id)).toBe(true);
    expect(r.elementIds.size).toBe(0); // type = "link" excludes elements
  });

  it('combined with parentheses: (personne OR entreprise) AND Paris AND confidence >= 50', () => {
    const els = [
      makeElement({ tags: ['personne'], confidence: 80, properties: [{ key: 'ville', value: 'Paris' }] }),
      makeElement({ tags: ['entreprise'], confidence: 60, properties: [{ key: 'ville', value: 'Paris' }] }),
      makeElement({ tags: ['personne'], confidence: 30, properties: [{ key: 'ville', value: 'Paris' }] }),
      makeElement({ tags: ['lieu'], confidence: 90, properties: [{ key: 'ville', value: 'Paris' }] }),
    ];
    const r = query(
      '(tag = "personne" OR tag = "entreprise") AND ville = "Paris" AND confidence >= 50',
      els,
    );
    expect(r.elementIds.size).toBe(2);
    expect(r.elementIds.has(els[0].id)).toBe(true);
    expect(r.elementIds.has(els[1].id)).toBe(true);
  });
});

// ── Event fields ──

describe('evaluator — event fields', () => {
  it('event.label matches if any event has matching label', () => {
    const els = [
      makeElement({
        events: [
          { id: 'ev1', date: new Date('2024-03-01T00:00:00'), label: 'Escale Marseille' },
          { id: 'ev2', date: new Date('2024-04-01T00:00:00'), label: 'Escale Toulon' },
        ],
      }),
      makeElement({
        events: [
          { id: 'ev3', date: new Date('2024-05-01T00:00:00'), label: 'Départ Paris' },
        ],
      }),
      makeElement({ events: [] }),
    ];
    const r = query('event.label CONTAINS "Marseille"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('event.date with range query', () => {
    const els = [
      makeElement({
        events: [
          { id: 'ev1', date: new Date('2024-01-15T00:00:00'), label: 'Janvier' },
        ],
      }),
      makeElement({
        events: [
          { id: 'ev2', date: new Date('2024-06-15T00:00:00'), label: 'Juin' },
        ],
      }),
      makeElement({
        events: [
          { id: 'ev3', date: new Date('2023-12-01T00:00:00'), label: 'Décembre 2023' },
        ],
      }),
    ];
    const r = query('event.date >= 2024-01-01 AND event.date <= 2024-03-31', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('event.date.end checks end date of event', () => {
    const els = [
      makeElement({
        events: [
          { id: 'ev1', date: new Date('2024-01-01T00:00:00'), dateEnd: new Date('2024-03-01T00:00:00'), label: 'Long event' },
        ],
      }),
      makeElement({
        events: [
          { id: 'ev2', date: new Date('2024-01-01T00:00:00'), label: 'Ponctuel' },
        ],
      }),
    ];
    const r = query('event.date.end EXISTS', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('event.source filters by event source', () => {
    const els = [
      makeElement({
        events: [
          { id: 'ev1', date: new Date('2024-01-01T00:00:00'), label: 'A', source: 'douanes' },
        ],
      }),
      makeElement({
        events: [
          { id: 'ev2', date: new Date('2024-01-01T00:00:00'), label: 'B', source: 'police' },
        ],
      }),
    ];
    const r = query('event.source = "douanes"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('event.geo checks if event has geo data', () => {
    const els = [
      makeElement({
        events: [
          { id: 'ev1', date: new Date('2024-01-01T00:00:00'), label: 'A', geo: { type: 'point', lat: 43.3, lng: 5.4 } },
        ],
      }),
      makeElement({
        events: [
          { id: 'ev2', date: new Date('2024-01-01T00:00:00'), label: 'B' },
        ],
      }),
    ];
    const r = query('event.geo = true', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('event.description CONTAINS', () => {
    const els = [
      makeElement({
        events: [
          { id: 'ev1', date: new Date('2024-01-01T00:00:00'), label: 'A', description: 'Suspect vu au port de Marseille' },
        ],
      }),
      makeElement({
        events: [
          { id: 'ev2', date: new Date('2024-01-01T00:00:00'), label: 'B', description: 'RAS' },
        ],
      }),
    ];
    const r = query('event.description CONTAINS "Marseille"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('event.* NOT EXISTS on element without events', () => {
    const els = [
      makeElement({ events: [] }),
      makeElement({
        events: [
          { id: 'ev1', date: new Date('2024-01-01T00:00:00'), label: 'A' },
        ],
      }),
    ];
    const r = query('event.label NOT EXISTS', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('event.* never matches on links', () => {
    const el = makeElement({
      events: [{ id: 'ev1', date: new Date('2024-01-01T00:00:00'), label: 'Event' }],
    });
    const link = makeLink({ fromId: el.id, toId: el.id });
    const r = query('event.label = "Event"', [el], [link]);
    expect(r.elementIds.size).toBe(1);
    expect(r.linkIds.size).toBe(0);
  });

  it('combined: tag + event.date range', () => {
    const els = [
      makeElement({
        tags: ['navire'],
        events: [
          { id: 'ev1', date: new Date('2024-02-15T00:00:00'), label: 'Escale' },
        ],
      }),
      makeElement({
        tags: ['navire'],
        events: [
          { id: 'ev2', date: new Date('2024-08-15T00:00:00'), label: 'Escale' },
        ],
      }),
      makeElement({
        tags: ['personne'],
        events: [
          { id: 'ev3', date: new Date('2024-02-15T00:00:00'), label: 'Observation' },
        ],
      }),
    ];
    const r = query('tag = "navire" AND event.date >= 2024-01-01 AND event.date <= 2024-06-30', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });
});

// ── Geo fields and NEAR ──

describe('evaluator — geo fields', () => {
  it('geo.lat and geo.lng for bounding box', () => {
    const els = [
      makeElement({ geo: { type: 'point', lat: 43.3, lng: 5.4 } }),  // Marseille
      makeElement({ geo: { type: 'point', lat: 48.85, lng: 2.35 } }), // Paris
      makeElement({ geo: null }),
    ];
    const r = query('geo.lat >= 43.0 AND geo.lat <= 44.0 AND geo.lng >= 5.0 AND geo.lng <= 6.0', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('geo NEAR with radius', () => {
    const els = [
      makeElement({ geo: { type: 'point', lat: 43.3, lng: 5.4 } }),   // Marseille
      makeElement({ geo: { type: 'point', lat: 43.7, lng: 7.27 } }),  // Nice (~160km)
      makeElement({ geo: { type: 'point', lat: 48.85, lng: 2.35 } }), // Paris (~660km)
    ];
    const r = query('geo NEAR 43.3,5.4 200km', els);
    expect(r.elementIds.size).toBe(2); // Marseille + Nice
    expect(r.elementIds.has(els[0].id)).toBe(true);
    expect(r.elementIds.has(els[1].id)).toBe(true);
  });

  it('geo NEAR small radius in meters', () => {
    const els = [
      makeElement({ geo: { type: 'point', lat: 43.2965, lng: 5.3698 } }), // Vieux-Port
      makeElement({ geo: { type: 'point', lat: 43.3, lng: 5.4 } }),       // ~2.5km away
    ];
    const r = query('geo NEAR 43.2965,5.3698 500m', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('geo NEAR on element without geo returns no match', () => {
    const els = [makeElement({ geo: null })];
    const r = query('geo NEAR 43.3,5.4 100km', els);
    expect(r.elementIds.size).toBe(0);
  });

  it('geo NEAR ignores links', () => {
    const el = makeElement({ geo: { type: 'point', lat: 43.3, lng: 5.4 } });
    const link = makeLink({ fromId: el.id, toId: el.id });
    const r = query('geo NEAR 43.3,5.4 100km', [el], [link]);
    expect(r.elementIds.size).toBe(1);
    expect(r.linkIds.size).toBe(0);
  });

  it('event.geo NEAR matches events within radius', () => {
    const els = [
      makeElement({
        events: [
          { id: 'ev1', date: new Date('2024-01-01T00:00:00'), label: 'Escale Marseille', geo: { type: 'point', lat: 43.3, lng: 5.4 } },
        ],
      }),
      makeElement({
        events: [
          { id: 'ev2', date: new Date('2024-01-01T00:00:00'), label: 'Escale Paris', geo: { type: 'point', lat: 48.85, lng: 2.35 } },
        ],
      }),
      makeElement({ events: [] }),
    ];
    const r = query('event.geo NEAR 43.3,5.4 50km', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('combined: tag + geo NEAR', () => {
    const els = [
      makeElement({ tags: ['navire'], geo: { type: 'point', lat: 43.3, lng: 5.4 } }),
      makeElement({ tags: ['personne'], geo: { type: 'point', lat: 43.3, lng: 5.4 } }),
    ];
    const r = query('tag = "navire" AND geo NEAR 43.3,5.4 10km', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('geo.lat/geo.lng works with polygon center', () => {
    const els = [
      makeElement({
        geo: {
          type: 'polygon',
          coordinates: [[5.3, 43.2], [5.5, 43.2], [5.5, 43.4], [5.3, 43.4]],
          center: { lat: 43.3, lng: 5.4 },
        },
      }),
    ];
    const r = query('geo.lat >= 43.0 AND geo.lat <= 44.0', els);
    expect(r.elementIds.size).toBe(1);
  });
});

// ── Country field ──

describe('evaluator — country field', () => {
  it('country = "FR" matches element with country property', () => {
    const els = [
      makeElement({ properties: [{ key: 'Pays', value: 'FR', type: 'country' }] }),
      makeElement({ properties: [{ key: 'Pays', value: 'US', type: 'country' }] }),
      makeElement({ properties: [{ key: 'ville', value: 'Paris' }] }),
    ];
    const r = query('country = "FR"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[0].id)).toBe(true);
  });

  it('country multi-value: matches if ANY country property matches', () => {
    const els = [
      makeElement({
        properties: [
          { key: 'Nationalité', value: 'FR', type: 'country' },
          { key: 'Résidence', value: 'CH', type: 'country' },
        ],
      }),
    ];
    const r1 = query('country = "FR"', els);
    expect(r1.elementIds.size).toBe(1);
    const r2 = query('country = "CH"', els);
    expect(r2.elementIds.size).toBe(1);
    const r3 = query('country = "US"', els);
    expect(r3.elementIds.size).toBe(0);
  });

  it('country EXISTS / NOT EXISTS', () => {
    const els = [
      makeElement({ properties: [{ key: 'Pays', value: 'FR', type: 'country' }] }),
      makeElement({ properties: [{ key: 'ville', value: 'Paris' }] }),
    ];
    const rExists = query('country EXISTS', els);
    expect(rExists.elementIds.size).toBe(1);
    expect(rExists.elementIds.has(els[0].id)).toBe(true);

    const rNotExists = query('country NOT EXISTS', els);
    expect(rNotExists.elementIds.size).toBe(1);
    expect(rNotExists.elementIds.has(els[1].id)).toBe(true);
  });

  it('country != excludes specific country', () => {
    const els = [
      makeElement({ properties: [{ key: 'Pays', value: 'FR', type: 'country' }] }),
      makeElement({ properties: [{ key: 'Pays', value: 'US', type: 'country' }] }),
    ];
    const r = query('country != "FR"', els);
    expect(r.elementIds.size).toBe(1);
    expect(r.elementIds.has(els[1].id)).toBe(true);
  });

  it('country works on links too', () => {
    const el = makeElement();
    const link = makeLink({
      fromId: el.id, toId: el.id,
      properties: [{ key: 'Juridiction', value: 'DE', type: 'country' }],
    });
    const r = query('country = "DE"', [el], [link]);
    expect(r.linkIds.size).toBe(1);
    expect(r.linkIds.has(link.id)).toBe(true);
    expect(r.elementIds.size).toBe(0);
  });
});

// ── Performance ──

describe('evaluator — performance', () => {
  it('handles 10000 elements within reasonable time', () => {
    const elements: Element[] = [];
    for (let i = 0; i < 10000; i++) {
      elements.push(makeElement({
        tags: [i % 3 === 0 ? 'personne' : 'entreprise'],
        confidence: (i % 10) * 10 as any,
        properties: [{ key: 'ville', value: i % 2 === 0 ? 'Paris' : 'Lyon' }],
      }));
    }
    const r = query('tag = "personne" AND ville = "Paris" AND confidence >= 50', elements);
    expect(r.executionTime).toBeLessThan(500); // Should be well under 500ms
    expect(r.elementIds.size).toBeGreaterThan(0);
  });
});

// ── WITHIN n HOPS OF (graph reachability) ──

describe('WITHIN n HOPS OF', () => {
  // Chain: A — B — C — D  (A tagged "suspect")
  function chain() {
    const a = makeElement({ id: 'A', label: 'A', tags: ['suspect'] });
    const b = makeElement({ id: 'B', label: 'B' });
    const c = makeElement({ id: 'C', label: 'C' });
    const d = makeElement({ id: 'D', label: 'D' });
    const links = [
      makeLink({ id: 'AB', fromId: 'A', toId: 'B' }),
      makeLink({ id: 'BC', fromId: 'B', toId: 'C' }),
      makeLink({ id: 'CD', fromId: 'C', toId: 'D' }),
    ];
    return { elements: [a, b, c, d], links };
  }

  it('0 hops = the target set only', () => {
    const { elements, links } = chain();
    const r = query('WITHIN 0 HOPS OF tag = "suspect"', elements, links);
    expect([...r.elementIds].sort()).toEqual(['A']);
  });

  it('1 hop = target + direct neighbors', () => {
    const { elements, links } = chain();
    const r = query('WITHIN 1 HOPS OF tag = "suspect"', elements, links);
    expect([...r.elementIds].sort()).toEqual(['A', 'B']);
  });

  it('2 hops reaches two levels out', () => {
    const { elements, links } = chain();
    const r = query('WITHIN 2 HOPS OF tag = "suspect"', elements, links);
    expect([...r.elementIds].sort()).toEqual(['A', 'B', 'C']);
  });

  it('undirected traversal (ignores link direction)', () => {
    const a = makeElement({ id: 'A', label: 'A', tags: ['suspect'] });
    const b = makeElement({ id: 'B', label: 'B' });
    // Link points B → A, but reachability is undirected
    const links = [makeLink({ id: 'BA', fromId: 'B', toId: 'A', direction: 'forward' })];
    const r = query('WITHIN 1 HOPS OF tag = "suspect"', [a, b], links);
    expect([...r.elementIds].sort()).toEqual(['A', 'B']);
  });

  it('links match when both endpoints are in range', () => {
    const { elements, links } = chain();
    const r = query('WITHIN 1 HOPS OF tag = "suspect"', elements, links);
    // A,B in range → link AB matches; BC/CD do not (C,D out of range)
    expect([...r.linkIds].sort()).toEqual(['AB']);
  });

  it('combines with AND to restrict the reachable set', () => {
    const { elements, links } = chain();
    // Within 2 hops of suspect, keep only C
    const r = query('WITHIN 2 HOPS OF tag = "suspect" AND label = "C"', elements, links);
    expect([...r.elementIds].sort()).toEqual(['C']);
  });

  it('NOT WITHIN excludes the reachable set', () => {
    const { elements, links } = chain();
    const r = query('NOT WITHIN 1 HOPS OF tag = "suspect"', elements, links);
    expect([...r.elementIds].sort()).toEqual(['C', 'D']);
  });

  it('parenthesized compound target', () => {
    const a = makeElement({ id: 'A', label: 'A', tags: ['suspect'], properties: [{ key: 'city', value: 'Paris', type: 'text' }] as any });
    const x = makeElement({ id: 'X', label: 'X', tags: ['suspect'] });
    const b = makeElement({ id: 'B', label: 'B' });
    const links = [
      makeLink({ id: 'AB', fromId: 'A', toId: 'B' }),
      makeLink({ id: 'XB', fromId: 'X', toId: 'B' }),
    ];
    // Anchor only A (suspect AND city=Paris), so 1 hop = A, B (not X)
    const r = query('WITHIN 1 HOPS OF (tag = "suspect" AND city = "Paris")', [a, x, b], links);
    expect([...r.elementIds].sort()).toEqual(['A', 'B']);
  });

  it('empty target set yields nothing', () => {
    const { elements, links } = chain();
    const r = query('WITHIN 3 HOPS OF tag = "nobody"', elements, links);
    expect(r.elementIds.size).toBe(0);
  });
});

// ── Several rows of the same key (after a merge) ──

describe('evaluator — a key with several values', () => {
  const merged = makeElement({
    label: 'SFR',
    properties: [
      { key: 'Identité', value: 'SFR SOCIETE FRANCAISE DU RADIOTELEPHONE', type: 'text' },
      { key: 'Sensibilité', value: 'Sans objet', type: 'text' },
      { key: 'Identité', value: 'SOCIETE FRANCAISE SU RADIOTELEPHONE', type: 'text' },
      { key: 'Identité', value: 'SOCIETE FRANCAISE DU RADIOTELEPHONE', type: 'text' },
    ],
  });
  const other = makeElement({ label: 'Autre', properties: [{ key: 'Identité', value: 'ORANGE', type: 'text' }] });

  it('matches a value held by any of the rows, not only the first', () => {
    const r = query('Identité = "SOCIETE FRANCAISE DU RADIOTELEPHONE"', [merged, other]);
    expect([...r.elementIds]).toEqual([merged.id]);
  });

  it('works with LIKE and CONTAINS too', () => {
    expect([...query('Identité LIKE "societe francaise su radiotelephone"', [merged, other]).elementIds]).toEqual([merged.id]);
    expect([...query('Identité CONTAINS "SU RADIO"', [merged, other]).elementIds]).toEqual([merged.id]);
  });
});

describe('evaluator — "different from" on several values', () => {
  const both = makeElement({ properties: [{ key: 'Identité', value: 'SFR', type: 'text' }, { key: 'Identité', value: 'SOCIETE DU RADIOTELEPHONE', type: 'text' }] });
  const other = makeElement({ properties: [{ key: 'Identité', value: 'ORANGE', type: 'text' }] });
  const tagged = makeElement({ tags: ['Victime', 'Témoin'] });

  it('keeps out an element holding the value among others', () => {
    expect([...query('Identité != "SFR"', [both, other]).elementIds]).toEqual([other.id]);
  });

  it('reads tag != as "has not this tag"', () => {
    expect(query('tag != "Victime"', [tagged]).elementIds.size).toBe(0);
  });
});

describe('parser — accented field names', () => {
  it('reads `Société` and `Identité` without quotes', () => {
    const el = makeElement({ properties: [{ key: 'Société', value: 'Bosch', type: 'text' }] });
    expect(query('Société = "bosch"', [el]).elementIds.size).toBe(1);
  });
});

// ── Fields shown in the results table ──

describe('queryFields', () => {
  const fields = (q: string) => queryFields(parseQuery(q).ast);

  it('lists the tested fields in order, once, case ignored', () => {
    expect(fields('tag = "a" AND (ville = "Paris" OR Ville = "Lyon") AND NOT confidence > 50'))
      .toEqual(['tag', 'ville', 'confidence']);
  });

  it('leaves out the fields of a WITHIN target', () => {
    expect(fields('label CONTAINS "x" AND WITHIN 1 HOPS OF tag = "suspect"')).toEqual(['label']);
  });

  it('is empty without a query', () => {
    expect(queryFields(null)).toEqual([]);
  });
});

describe('fieldValue', () => {
  it('reads reserved fields, properties and event values', () => {
    const el = makeElement({
      tags: ['personne'],
      properties: [{ key: 'Ville', value: 'Paris' }],
      events: [
        { id: 'e1', label: 'Rencontre', date: new Date('2024-02-01'), properties: [] },
        { id: 'e2', label: '', date: new Date('2024-03-01'), properties: [] },
      ],
    } as Partial<Element>);
    const map = new Map([[el.id, el]]);
    expect(fieldValue(el, 'tag', map)).toEqual(['personne']);
    expect(fieldValue(el, 'ville', map)).toBe('Paris');
    expect(fieldValue(el, 'event.label', map)).toEqual(['Rencontre']);
    expect(fieldValue(el, 'event.date', map)).toHaveLength(2);
  });
});

// ── Grading of properties and events ──

describe('evaluator — property grading', () => {
  const ev = (source: string | null, info: string | null) => ({ scale: 'europol' as const, source, info });
  const mk = () => [
    makeElement({ properties: [{ key: 'Téléphone', value: '0102', evaluation: ev('A', '1'), confidence: 90 }] }),
    makeElement({ properties: [{ key: 'Téléphone', value: '0304', evaluation: ev('C', null), confidence: 40 }] }),
    makeElement({ properties: [{ key: 'Téléphone', value: '0506' }] }),
    makeElement({ properties: [{ key: 'Adresse', value: 'Paris', evaluation: ev('A', '1') }] }),
  ];

  it('<Key>.evaluation.source, case-insensitive', () => {
    const els = mk();
    const r = query('Téléphone.evaluation.source = "a"', els);
    expect([...r.elementIds]).toEqual([els[0].id]);
  });

  it('<Key>.evaluation is the code, .info the second axis', () => {
    const els = mk();
    expect([...query('Téléphone.evaluation = "A1"', els).elementIds]).toEqual([els[0].id]);
    expect([...query('Téléphone.evaluation.info = "1"', els).elementIds]).toEqual([els[0].id]);
    expect([...query('Téléphone.evaluation = "C-"', els).elementIds]).toEqual([els[1].id]);
  });

  it('<Key>.confidence compares numerically', () => {
    const els = mk();
    expect([...query('Téléphone.confidence >= 70', els).elementIds]).toEqual([els[0].id]);
  });

  it('quoted key with spaces', () => {
    const els = [makeElement({ properties: [{ key: 'Numéro de téléphone', value: '1', confidence: 80 }] })];
    expect(query('"Numéro de téléphone.confidence" > 50', els).elementIds.size).toBe(1);
  });

  it('ungraded or missing property: no match, EXISTS / != like element fields', () => {
    const els = mk();
    expect(query('Téléphone.evaluation EXISTS', els).elementIds.size).toBe(2);
    expect(query('Téléphone.confidence > 0', els).elementIds.has(els[2].id)).toBe(false);
    // Ungraded property and absent property both count as "not equal"
    const neq = query('Téléphone.evaluation != "A1"', els).elementIds;
    expect(neq.has(els[2].id)).toBe(true);
    expect(neq.has(els[0].id)).toBe(false);
    expect(query('Téléphone.evaluation NOT EXISTS', els).elementIds.has(els[3].id)).toBe(true);
  });

  it('an exact property key wins over the suffix', () => {
    const els = [
      makeElement({
        properties: [
          { key: 'Téléphone', value: 'x', confidence: 10 },
          { key: 'Téléphone.confidence', value: 99 },
        ],
      }),
    ];
    expect(query('Téléphone.confidence = 99', els).elementIds.size).toBe(1);
    expect(query('Téléphone.confidence = 10', els).elementIds.size).toBe(0);
  });

  it('works on links', () => {
    const lk = makeLink({ properties: [{ key: 'Canal', value: 'sms', confidence: 75 }] });
    expect(query('Canal.confidence > 70', [], [lk]).linkIds.has(lk.id)).toBe(true);
  });

  it('does not change element-level fields', () => {
    const els = [makeElement({ confidence: 80, properties: [{ key: 'k', value: 1, confidence: 5 }] })];
    expect(query('confidence = 80', els).elementIds.size).toBe(1);
  });
});

describe('evaluator — event grading', () => {
  const date = new Date('2024-03-01T00:00:00');
  const mk = () => [
    makeElement({
      events: [
        { id: 'a', date, label: 'e1', evaluation: { scale: 'admiralty', source: 'B', info: '2' }, confidence: 30 },
        { id: 'b', date, label: 'e2' },
      ],
    }),
    makeElement({ events: [{ id: 'c', date, label: 'e3' }] }),
    makeElement({ events: [] }),
  ];

  it('event.evaluation, .source, .info and event.confidence', () => {
    const els = mk();
    expect([...query('event.evaluation = "B2"', els).elementIds]).toEqual([els[0].id]);
    expect([...query('event.evaluation.source = "b"', els).elementIds]).toEqual([els[0].id]);
    expect([...query('event.evaluation.info IN ("2", "3")', els).elementIds]).toEqual([els[0].id]);
    expect([...query('event.confidence < 50', els).elementIds]).toEqual([els[0].id]);
  });

  it('ungraded events: EXISTS / NOT EXISTS', () => {
    const els = mk();
    expect(query('event.evaluation EXISTS', els).elementIds.size).toBe(1);
    expect(query('event.confidence NOT EXISTS', els).elementIds.has(els[1].id)).toBe(true);
    expect(query('event.confidence NOT EXISTS', els).elementIds.has(els[0].id)).toBe(false);
  });

  it('event grading wins over an event property of the same name', () => {
    const els = [
      makeElement({
        events: [{
          id: 'p', date, label: 'x', confidence: 20,
          properties: [{ key: 'confidence', value: 99 }],
        }],
      }),
    ];
    expect(query('event.confidence = 20', els).elementIds.size).toBe(1);
    expect(query('event.confidence = 99', els).elementIds.size).toBe(0);
  });

  it('fieldValue exposes the graded events only', () => {
    const els = mk();
    const map = new Map(els.map((e) => [e.id, e]));
    expect(fieldValue(els[0], 'event.evaluation', map)).toEqual(['B2']);
  });
});
