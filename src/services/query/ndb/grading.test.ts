// The grading (ZN 2.98) translated for the rows: the formatted code of an item exact, by its two axes; the
// grading of a property (a property of that very key read first) and of an event; the formatted code
// among several gradings a superset. Each against ZN's evaluator, on the rows as the base stores them.
import { describe, it, expect } from 'vitest';
import { evaluateQuery } from '../evaluator';
import { parseQuery } from '../parser';
import type { Element, Link } from '../../../types';
import { resolveStaged, type EngineQuery } from './translate';
import { translateRows } from './rows';
import { toStoredRow } from '../../../db/rowFormat';

const NDB_QUERY = new URL('../../../../packages/neuronedb/src/planner/query.ts', import.meta.url).href;
const ndb = (await import(/* @vite-ignore */ NDB_QUERY)) as {
  compileQuery(e: unknown): unknown;
  matches(doc: { id: string }, c: unknown): boolean;
};

const europol = (source: string | null, info: string | null) => ({ scale: 'europol' as const, source, info });

function element(id: string, extra: Partial<Element>): Element {
  return {
    id, dossierId: 'd', label: id, notes: '', tags: [], properties: [], confidence: null, source: '', date: null, dateRange: null,
    position: { x: 0, y: 0 }, geo: null, events: [], isGroup: false, parentGroupId: null, childIds: [], assetIds: [],
    createdAt: new Date(0), updatedAt: new Date(0), ...extra,
  } as unknown as Element;
}

const elements: Element[] = [
  element('e1', {
    evaluation: europol('B', '2'),
    properties: [{ key: 'Tel', value: '01', type: 'text', evaluation: europol('A', '1'), confidence: 0 }],
    events: [{ id: 'v1', label: 'Vu', date: new Date(0), evaluation: europol('C', '3'), confidence: 80 }],
  } as Partial<Element>),
  // A property of the very key `Tel.confidence`: read before the grading of `Tel`
  element('e2', { properties: [{ key: 'Tel', value: '02', type: 'text' }, { key: 'tel.confidence', value: 'x', type: 'text' }] } as Partial<Element>),
  // Two gradings of Tel, A- and -2: their axes meet "A2", no grading does
  element('e3', {
    evaluation: europol('B', null),
    properties: [{ key: 'Tel', value: '03', type: 'text', evaluation: europol('A', null) }, { key: 'TEL', value: '04', type: 'text', evaluation: europol(null, '2') }],
    events: [{ id: 'v2', label: 'A', date: new Date(0), evaluation: europol('C', null) }, { id: 'v3', label: 'B', date: new Date(0), evaluation: europol(null, '3') }],
  } as Partial<Element>),
  // Two confidences of 0: ZN reads a list with no value present
  element('e4', { properties: [{ key: 'Tel', value: '05', type: 'text', confidence: 0 }, { key: 'Tel', value: '06', type: 'text', confidence: 0 }] } as Partial<Element>),
];
const links: Link[] = [
  { id: 'l1', dossierId: 'd', fromId: 'e1', toId: 'e2', label: '', notes: '', tags: [], properties: [], confidence: null, source: '', date: null, dateRange: null, directed: false, direction: 'none', evaluation: europol('B', '2'), createdAt: new Date(0), updatedAt: new Date(0) } as unknown as Link,
];
const rowOf = new Map([...elements, ...links].map((it) => [it.id, toStoredRow(it) as { id: string }]));

/** The ids the engine gives for a query (elements and links), whether it said exact, and ZN's ids. */
async function run(text: string) {
  const { ast } = parseQuery(text);
  if (!ast) throw new Error(`not parsed: ${text}`);
  const t = translateRows(ast);
  const none = async () => [] as string[];
  const lookup = { anchors: none, reach: none, children: none, among: none };
  const ids = async (items: (Element | Link)[], on: 'elements' | 'links') => {
    if (t.expr === 'all') return items.map((it) => it.id);
    const compiled = ndb.compileQuery((await resolveStaged(t.expr, on, lookup)) as EngineQuery);
    return items.filter((it) => ndb.matches(rowOf.get(it.id) as never, compiled)).map((it) => it.id);
  };
  const zn = evaluateQuery(ast, elements, links);
  return {
    engine: [...(await ids(elements, 'elements')), ...(await ids(links, 'links'))],
    exact: t.exact && t.expr !== 'all',
    zn: [...zn.elementIds, ...zn.linkIds],
  };
}

describe('Grading in the rows translation (ZN 2.98)', () => {
  it.each([
    ['evaluation = "b2"', ['e1', 'l1']],
    ['evaluation != "B2"', ['e2', 'e3', 'e4']],
    ['evaluation STARTS "B"', ['e1', 'e3', 'l1']],
    ['evaluation = "B-"', ['e3']],
    ['evaluation NOT EXISTS', ['e2', 'e4']],
    ['evaluation.info = 2', ['e1', 'l1']],
    ['tel.evaluation.source = "A"', ['e1', 'e3']],
    ['tel.evaluation.info != "2"', ['e1', 'e2', 'e4', 'l1']],
    ['Tel.evaluation EXISTS', ['e1', 'e3']],
    ['Tel.evaluation NOT EXISTS', ['e2', 'e4', 'l1']],
    ['tel.confidence = "x"', ['e2']],
    ['tel.confidence >= 0', ['e1', 'e4']],
    ['event.confidence > 50', ['e1']],
    ['event.evaluation.source = "C"', ['e1', 'e3']],
    ['event.evaluation EXISTS', ['e1', 'e3']],
    // A link has no event: no event condition holds on it, NOT EXISTS included (ZN)
    ['event.evaluation NOT EXISTS', ['e2', 'e4']],
  ])('exact: %s', async (text, want) => {
    const r = await run(text);
    expect(r.zn.sort()).toEqual([...want].sort());
    expect(r.exact).toBe(true);
    expect(r.engine.sort()).toEqual([...want].sort());
  });

  it.each([
    // The axes of two gradings meet the code: e3 given, ZN's evaluator narrows
    ['Tel.evaluation = "A2"', [], ['e3']],
    ['event.evaluation = "C3"', ['e1'], ['e1', 'e3']],
    // ZN: one confidence of 0 is there; two are a list with none present (e4)
    ['tel.confidence EXISTS', ['e1', 'e2'], ['e1', 'e2', 'e4']],
    ['tel.confidence NOT EXISTS', ['e3', 'e4', 'l1'], ['e1', 'e3', 'e4', 'l1']],
  ])('superset: %s', async (text, want, engine) => {
    const r = await run(text);
    expect(r.zn.sort()).toEqual([...want].sort());
    expect(r.exact).toBe(false);
    expect(r.engine.sort()).toEqual([...engine].sort());
  });

  it('NOT = on a formatted code among gradings: left to ZN', async () => {
    const { ast } = parseQuery('Tel.evaluation != "A1"');
    expect(translateRows(ast!).expr).toBe('all');
  });
});
