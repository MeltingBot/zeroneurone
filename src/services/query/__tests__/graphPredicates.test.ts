// Graph predicates of ZNQuery (docs/znquery-graphe-v1.md): WITHIN with a direction, a range of hops and
// VIA; PATH; SHARES CONTACT. Parsing, round trip, and the in-memory evaluation on the working graph.

import { describe, expect, it } from 'vitest';
import { parseQuery } from '../parser';
import { serializeQuery } from '../serializer';
import { evaluateQuery } from '../evaluator';
import { translateRows } from '../ndb/rows';
import type { Element, Link, LinkDirection } from '../../../types';

function element(id: string, label = id): Element {
  return {
    id, dossierId: 'd', label, notes: '', tags: [], properties: [], confidence: null, source: '', date: null, dateRange: null,
    position: { x: 0, y: 0 }, isPositionLocked: false, geo: null, events: [],
    visual: { color: '#f5f5f4', shape: 'rectangle', size: 'medium', icon: null, borderColor: '#a8a29e', image: null },
    assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [],
    createdAt: new Date('2024-01-01T00:00:00'), updatedAt: new Date('2024-01-01T00:00:00'),
  } as Element;
}

function link(id: string, fromId: string, toId: string, direction: LinkDirection, extra: Partial<Link> = {}): Link {
  return {
    id, dossierId: 'd', fromId, toId, sourceHandle: null, targetHandle: null, label: '', notes: '', tags: [], properties: [],
    directed: direction !== 'none', direction, confidence: null, source: '', date: null, dateRange: null,
    visual: { color: '#6b7280', style: 'solid', thickness: 1 }, curveOffset: { x: 0, y: 0 },
    createdAt: new Date('2024-01-01T00:00:00'), updatedAt: new Date('2024-01-01T00:00:00'),
    ...extra,
  } as Link;
}

function run(text: string, elements: Element[], links: Link[]) {
  const { ast, error } = parseQuery(text);
  expect(error).toBeNull();
  const r = evaluateQuery(ast!, elements, links);
  return { elements: [...r.elementIds].sort(), links: [...r.linkIds].sort() };
}

function roundTrip(input: string, expected = input) {
  const first = parseQuery(input);
  expect(first.error).toBeNull();
  const text = serializeQuery(first.ast!);
  expect(text).toBe(expected);
  expect(parseQuery(text).ast).toEqual(first.ast);
}

describe('graph predicates: parsing', () => {
  it('round-trips WITHIN with a direction, a range and VIA', () => {
    roundTrip('WITHIN 2..3 HOPS FROM tag = "s" VIA (label = "appel" AND date >= 2024-03-01)');
    roundTrip('WITHIN 1 HOPS TO label = "A"');
    roundTrip('WITHIN 2 HOPS OF tag = "s" VIA label = "appel"');
    // 0..n is n
    roundTrip('WITHIN 0..2 HOP OF label = "A"', 'WITHIN 2 HOPS OF label = "A"');
    expect(parseQuery('WITHIN 2 HOPS OF label = "A"').ast).toEqual({ type: 'within', hops: 2, target: { type: 'condition', field: 'label', operator: 'eq', value: 'A' } });
  });

  it('round-trips PATH', () => {
    roundTrip('PATH BETWEEN label = "A" AND label = "B"');
    roundTrip('PATH FROM label = "A" TO (tag = "x" OR tag = "y") MAX 6 HOPS VIA label = "x"');
    // The default MAX is not written back
    roundTrip('PATH BETWEEN label = "A" AND label = "B" MAX 4 HOPS', 'PATH BETWEEN label = "A" AND label = "B"');
    roundTrip('type = "element" AND PATH BETWEEN label = "A" AND label = "B"');
  });

  it('round-trips SHARES CONTACT, its duration in the largest whole unit', () => {
    roundTrip('SHARES CONTACT FROM label = "A" WITHIN 1h');
    roundTrip('SHARES CONTACT WITH tag = "s" WITHIN 90min');
    roundTrip('SHARES CONTACT TO tag = "s" WITHIN 1.5h', 'SHARES CONTACT TO tag = "s" WITHIN 90min');
    roundTrip('SHARES CONTACT WITH tag = "s" WITHIN 2d');
    roundTrip('SHARES CONTACT WITH tag = "s" WITHIN 48h', 'SHARES CONTACT WITH tag = "s" WITHIN 2d');
    roundTrip('tag = "Personne" AND SHARES CONTACT WITH label = "A" WITHIN 30mn', 'tag = "Personne" AND SHARES CONTACT WITH label = "A" WITHIN 30min');
  });

  it('keeps PATH and SHARES as property names when not followed by their words', () => {
    expect(parseQuery('PATH = "x"').ast).toEqual({ type: 'condition', field: 'PATH', operator: 'eq', value: 'x' });
    expect(parseQuery('SHARES > 10').ast).toEqual({ type: 'condition', field: 'SHARES', operator: 'gt', value: 10 });
  });

  it('refuses malformed predicates', () => {
    for (const text of [
      'WITHIN 3..2 HOPS OF label = "A"',
      'WITHIN 2 HOPS NEAR label = "A"',
      'PATH BETWEEN label = "A" TO label = "B"',
      'PATH FROM label = "A" AND label = "B"',
      'PATH BETWEEN label = "A" AND label = "B" MAX 0 HOPS',
      'PATH BETWEEN label = "A" AND label = "B" MAX 21 HOPS',
      'SHARES CONTACT OF label = "A" WITHIN 1h',
      'SHARES CONTACT WITH label = "A"',
      'SHARES CONTACT WITH label = "A" WITHIN 1y',
    ]) {
      expect(parseQuery(text).error, text).not.toBeNull();
    }
  });

  it('leaves the new predicates to ZN\'s evaluator on the dossier\'s base', () => {
    for (const text of ['WITHIN 1 HOPS FROM label = "A"', 'WITHIN 1..2 HOPS OF label = "A"', 'WITHIN 1 HOPS OF label = "A" VIA label = "x"', 'PATH BETWEEN label = "A" AND label = "B"', 'SHARES CONTACT WITH label = "A" WITHIN 1h', 'label = "A" AND SHARES CONTACT WITH label = "A" WITHIN 1h']) {
      expect(translateRows(parseQuery(text).ast!).exact, text).toBe(false);
    }
    expect(translateRows(parseQuery('WITHIN 1 HOPS OF label = "A"').ast!).expr).not.toBe('all');
  });
});

describe('WITHIN with a direction, a range of hops, VIA', () => {
  // A → B → C, C — D (no direction), E → D written as a backward link from D, A ⇄ F (both)
  const els = ['A', 'B', 'C', 'D', 'E', 'F'].map((x) => element(x));
  const lks = [
    link('ab', 'A', 'B', 'forward', { label: 'appel' }),
    link('bc', 'B', 'C', 'forward', { label: 'sms' }),
    link('cd', 'C', 'D', 'none', { label: 'appel' }),
    link('de', 'D', 'E', 'backward', { label: 'appel' }),
    link('af', 'A', 'F', 'both', { label: 'appel' }),
  ];

  it('FROM follows the links\' direction, none and both going both ways', () => {
    expect(run('WITHIN 3 HOPS FROM label = "A"', els, lks).elements).toEqual(['A', 'B', 'C', 'D', 'F']);
    // From E: E → D (backward link written D–E), then D — C (none)
    expect(run('WITHIN 2 HOPS FROM label = "E"', els, lks).elements).toEqual(['C', 'D', 'E']);
    // From C along the links: C — D only (B → C cannot be walked back)
    expect(run('WITHIN 1 HOPS FROM label = "C"', els, lks).elements).toEqual(['C', 'D']);
  });

  it('TO walks back to the target', () => {
    // Who reaches C in at most 2 links: B → C, A → B → C, D — C, E → D — C
    expect(run('WITHIN 2 HOPS TO label = "C"', els, lks).elements).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(run('WITHIN 1 HOPS TO label = "A"', els, lks).elements).toEqual(['A', 'F']);
  });

  it('m..n keeps the shortest distances in range', () => {
    expect(run('WITHIN 2..2 HOPS OF label = "A"', els, lks).elements).toEqual(['C']);
    // With a shortcut A — C, C is at 1: no longer at 2; D comes to 2 by it
    const shortcut = [...lks, link('ac', 'A', 'C', 'none')];
    expect(run('WITHIN 2..2 HOPS OF label = "A"', els, shortcut).elements).toEqual(['D']);
    expect(run('WITHIN 1..3 HOPS FROM label = "A"', els, lks).elements).toEqual(['B', 'C', 'D', 'F']);
  });

  it('VIA keeps only the links it accepts, for the walk and for the links found', () => {
    expect(run('WITHIN 3 HOPS OF label = "A" VIA label = "appel"', els, lks).elements).toEqual(['A', 'B', 'F']);
    expect(run('type = "link" AND WITHIN 3 HOPS OF label = "A" VIA label = "appel"', els, lks).links).toEqual(['ab', 'af']);
    expect(run('type = "link" AND WITHIN 3 HOPS OF label = "A"', els, lks).links).toEqual(['ab', 'af', 'bc', 'cd']);
  });

  it('VIA on dates', () => {
    const dated = [
      link('x1', 'A', 'B', 'forward', { date: new Date('2024-03-10') }),
      link('x2', 'B', 'C', 'forward', { date: new Date('2024-05-10') }),
      link('x3', 'B', 'D', 'forward', { dateRange: { start: new Date('2024-03-20'), end: new Date('2024-04-02') } }),
    ];
    expect(run('WITHIN 2 HOPS FROM label = "A" VIA (date >= 2024-03-01 AND date < 2024-04-01)', els, dated).elements).toEqual(['A', 'B', 'D']);
  });
});

describe('PATH', () => {
  // A → B → C → D, and A — X — D (no direction), two parallel links B → C
  const els = ['A', 'B', 'C', 'D', 'X', 'Z'].map((x) => element(x));
  const lks = [
    link('ab', 'A', 'B', 'forward'),
    link('bc1', 'B', 'C', 'forward', { label: 'appel' }),
    link('bc2', 'B', 'C', 'forward', { label: 'sms' }),
    link('cd', 'C', 'D', 'forward'),
    link('ax', 'A', 'X', 'forward'),
    link('xd', 'D', 'X', 'forward'),
  ];

  it('BETWEEN: a shortest path both ways, its elements and links', () => {
    // A → X ← D: two links, shorter than A → B → C → D
    expect(run('PATH BETWEEN label = "A" AND label = "D"', els, lks)).toEqual({ elements: ['A', 'D', 'X'], links: ['ax', 'xd'] });
  });

  it('FROM … TO: along the links; every link of a step', () => {
    expect(run('PATH FROM label = "A" TO label = "D"', els, lks)).toEqual({ elements: ['A', 'B', 'C', 'D'], links: ['ab', 'bc1', 'bc2', 'cd'] });
    // D → A along the links: none
    expect(run('PATH FROM label = "D" TO label = "A"', els, lks)).toEqual({ elements: [], links: [] });
  });

  it('MAX bounds the length; VIA the links', () => {
    expect(run('PATH FROM label = "A" TO label = "D" MAX 2 HOPS', els, lks).elements).toEqual([]);
    expect(run('PATH FROM label = "A" TO label = "D" VIA (label != "sms")', els, lks).links).toEqual(['ab', 'bc1', 'cd']);
  });

  it('every shortest path of a pair: two intermediates as short are both found, whatever the links\' order', () => {
    const two = [link('ap', 'A', 'B', 'none'), link('pz', 'B', 'D', 'none'), link('aq', 'A', 'C', 'none'), link('qz', 'C', 'D', 'none'), link('ax2', 'A', 'X', 'none'), link('xy', 'X', 'Z', 'none'), link('yd', 'Z', 'D', 'none')];
    const want = { elements: ['A', 'B', 'C', 'D'], links: ['ap', 'aq', 'pz', 'qz'] };
    expect(run('PATH BETWEEN label = "A" AND label = "D"', els, two)).toEqual(want);
    expect(run('PATH BETWEEN label = "A" AND label = "D"', els, [...two].reverse())).toEqual(want);
  });

  it('more than 1 000 pairs: nothing found, and said', () => {
    const many = Array.from({ length: 40 }, (_, i) => element(`n${i}`, `n${i}`));
    const { ast } = parseQuery('PATH BETWEEN label STARTS "n" AND label STARTS "n"');
    const r = evaluateQuery(ast!, many, [link('l', 'n0', 'n1', 'none')]);
    expect(r.elementIds.size).toBe(0);
    expect(r.refused).toEqual({ what: 'PATH', reached: 40 * 39, max: 1000 });
  });

  it('one path per pair of the two sub-queries; an element without a path finds nothing', () => {
    expect(run('PATH BETWEEN label = "A" AND label IN ("C", "Z")', els, lks).elements).toEqual(['A', 'B', 'C']);
    expect(run('type = "element" AND PATH BETWEEN label = "B" AND label = "D"', els, lks).elements).toEqual(['B', 'C', 'D']);
  });
});

describe('SHARES CONTACT', () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2024, 2, 12, h, m));
  // A, B, C, D around a contact X; E around Y; dates on 2024-03-12 (UTC)
  const els = ['A', 'B', 'C', 'D', 'E', 'X', 'Y'].map((x) => element(x));
  const lks = [
    link('ax', 'A', 'X', 'forward', { date: at(10) }),
    link('bx', 'B', 'X', 'forward', { date: at(10, 30) }),
    link('cx', 'C', 'X', 'forward', { date: at(13) }),
    link('xd', 'X', 'D', 'forward', { date: at(10, 10) }),
    link('ex', 'E', 'X', 'none', { date: null }),
    link('ay', 'A', 'Y', 'forward', { date: at(9) }),
    link('ey', 'E', 'Y', 'none', { dateRange: { start: at(9, 45), end: at(11) } }),
  ];

  it('FROM: both called the contact within the margin', () => {
    expect(run('SHARES CONTACT FROM label = "A" WITHIN 1h', els, lks)).toEqual({ elements: ['B', 'E'], links: ['ax', 'ay', 'bx', 'ey'] });
  });

  it('WITH: whatever the direction; TO: the contact called both', () => {
    expect(run('SHARES CONTACT WITH label = "A" WITHIN 1h', els, lks).elements).toEqual(['B', 'D', 'E']);
    expect(run('SHARES CONTACT TO label = "D" WITHIN 1h', els, lks).elements).toEqual([]);
    const called = [link('xa', 'X', 'A', 'forward', { date: at(10) }), link('xb', 'X', 'B', 'forward', { date: at(10, 20) })];
    expect(run('SHARES CONTACT TO label = "A" WITHIN 30min', els, called)).toEqual({ elements: ['B'], links: ['xa', 'xb'] });
  });

  it('the margin, the start of a period, undated links ignored; neither A nor the contact found', () => {
    expect(run('SHARES CONTACT FROM label = "A" WITHIN 3h', els, lks).elements).toEqual(['B', 'C', 'E']);
    expect(run('SHARES CONTACT FROM label = "A" WITHIN 10min', els, lks).elements).toEqual([]);
    expect(run('SHARES CONTACT WITH label = "E" WITHIN 1h', els, lks).elements).toEqual(['A']);
  });

  it('says why: the contact, the anchor, their two dates (the closest), kept for the elements found only', () => {
    const { ast } = parseQuery('SHARES CONTACT FROM label = "A" WITHIN 1h');
    const r = evaluateQuery(ast!, els, lks);
    expect([...r.matches!.keys()].sort()).toEqual(['B', 'E']);
    expect(r.matches!.get('B')).toEqual([{ contact: 'X', anchor: 'A', anchorAt: at(10).getTime(), at: at(10, 30).getTime() }]);
    expect(r.matches!.get('E')).toEqual([{ contact: 'Y', anchor: 'A', anchorAt: at(9).getTime(), at: at(9, 45).getTime() }]);
    const narrowed = evaluateQuery(parseQuery('label = "B" AND SHARES CONTACT FROM label = "A" WITHIN 1h').ast!, els, lks);
    expect([...narrowed.matches!.keys()]).toEqual(['B']);
    expect(evaluateQuery(parseQuery('label = "A"').ast!, els, lks).matches).toBeUndefined();
  });

  it('combines with the other conditions', () => {
    const tagged = els.map((e) => (e.id === 'B' ? { ...e, tags: ['Personne'] } : e));
    expect(run('tag = "Personne" AND SHARES CONTACT WITH label = "A" WITHIN 1h', tagged, lks).elements).toEqual(['B']);
  });
});
