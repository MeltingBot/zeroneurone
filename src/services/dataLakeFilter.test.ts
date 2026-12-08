// The DataLake matrix's column filters: the query they make (CONTAINS per
// column, AND between them), and their answer from a real engine (NeuroneDB
// checkout next to this copy, test only) on a small DataLake, through the
// indexes built for it or by the scan, the same as ZN's evaluator on every
// element (matchingDirectly).
import { describe, it, expect } from 'vitest';
import { IMPORTED_ELEMENTS } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { filterField, filtersToQuery, readFoundRows, runFilter, type FilterAnswer, type FilterRun } from './dataLakeFilter';
import { keysByCase, matchingDirectly, type ImportedDoc } from './query/ndb/imported';
import { presentIndexes } from './query/ndb/importedRun';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

type Base = NeuroneDBHandle & { close(): void };

const VILLES = ['Lyon', 'Lille', 'Brest', 'lyonnais', 'Saint-Étienne'];
const pad = (i: number) => String(i).padStart(3, '0');

/** 90 subscribers (ids s000…s089): a city, a phone number, a kind of two, an operator on some. */
function docs(): ImportedDoc[] {
  return Array.from({ length: 90 }, (_, i) => ({
    id: `s${pad(i)}`,
    label: `Abonné ${i}`,
    kind: i % 4 === 0 ? 'Entreprise' : 'Particulier',
    properties: { ville: VILLES[i % VILLES.length], telephone: `+3360${String(i).padStart(7, '0')}`, ...(i % 7 === 0 ? { Operateur: 'SFR' } : {}) },
  }));
}

async function base(): Promise<Base> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<Base> } }, { MemoryDir: new () => unknown }];
  const b = await Engine.open(new MemoryDir());
  await b.ensureCollection(IMPORTED_ELEMENTS);
  await b.putMany(IMPORTED_ELEMENTS, [...docs()].reverse() as never);
  return b;
}

const KEYS = keysByCase(['ville', 'telephone', 'Operateur']);

/** Runs the filters' query on `b`, every state told kept. */
async function run(b: Base, filters: Record<string, string>, extra: Partial<FilterRun> = {}): Promise<{ last: FilterAnswer; phases: string[] }> {
  const ast = filtersToQuery(filters);
  if (ast === null) throw new Error('no query');
  const phases: string[] = [];
  const last = await runFilter(ast, KEYS, {
    withBase: (fn) => fn(b as never),
    settle: async () => true,
    stopped: () => false,
    alive: () => true,
    update: (a) => {
      if (phases[phases.length - 1] !== a.phase) phases.push(a.phase);
    },
    ...extra,
  });
  return { last, phases };
}

describe('the DataLake matrix filters, as a query', () => {
  it('a column, its field: the label, the kind as the tag, a property; none for the place, nor a property named as a field of ZN', () => {
    expect(filterField('label')).toBe('label');
    expect(filterField('kind')).toBe('tag');
    expect(filterField('p:ville')).toBe('ville');
    expect(filterField('p:Ville')).toBe('Ville');
    expect(filterField('geo')).toBeNull();
    expect(filterField('p:date')).toBeNull();
    expect(filterField('p:Label')).toBeNull();
    expect(filterField('p:event.label')).toBeNull();
  });

  it('a CONTAINS per filter set, AND between them; an empty filter is no condition', () => {
    expect(filtersToQuery({})).toBeNull();
    expect(filtersToQuery({ 'p:ville': '  ', label: '' })).toBeNull();
    expect(filtersToQuery({ 'p:ville': ' Lyon ' })).toEqual({ type: 'condition', field: 'ville', operator: 'contains', value: 'Lyon' });
    expect(filtersToQuery({ 'p:ville': 'Lyon', kind: 'entre', geo: '48', 'p:date': '2024', label: '' })).toEqual({
      type: 'and',
      children: [
        { type: 'condition', field: 'tag', operator: 'contains', value: 'entre' },
        { type: 'condition', field: 'ville', operator: 'contains', value: 'Lyon' },
      ],
    });
    // The same filters typed in another order: the same query
    expect(JSON.stringify(filtersToQuery({ kind: 'a', label: 'b' }))).toBe(JSON.stringify(filtersToQuery({ label: 'b', kind: 'a' })));
  });
});

describe('the DataLake matrix filters, run by the engine', () => {
  const CASES: Record<string, string>[] = [
    { 'p:ville': 'Lyon' },
    { 'p:ville': 'lyon' },
    { 'p:ville': 'Ly' },
    { 'p:ville': 'étienne' },
    { label: 'Abonné 1' },
    { kind: 'entre' },
    { 'p:ville': 'Lyon', kind: 'Particulier' },
    { 'p:ville': 'lle', 'p:telephone': '+33600000' },
    { 'p:Operateur': 'sfr', label: 'né 4' },
    { 'p:ville': 'Paris' },
  ];

  it('finds what ZN finds on every element, through the indexes or by the scan', async () => {
    const b = await base();
    const all = docs();
    for (const filters of CASES) {
      const { last } = await run(b, filters);
      const expected = matchingDirectly(filtersToQuery(filters)!, all);
      expect({ filters, phase: last.phase, ids: last.ids, total: last.total }).toEqual({ filters, phase: 'done', ids: expected, total: expected.length });
    }
    b.close();
  });

  it('builds the indexes it lacks once, then is served by them; a text too short for them is read by the scan', async () => {
    const b = await base();
    const first = await run(b, { 'p:ville': 'Lyon' });
    expect(first.phases).toEqual(['indexing', 'running', 'done']);
    expect(first.last.read).toBeNull();
    expect([...(await presentIndexes(b))].some((k) => k.startsWith('ngram|properties.ville|'))).toBe(true);
    // The same index serves another text of the column
    const again = await run(b, { 'p:ville': 'Brest' });
    expect(again.phases).toEqual(['running', 'done']);
    // Two characters: no trigram to narrow by, the scan
    const short = await run(b, { 'p:ville': 'Br' });
    expect(short.phases).toEqual(['scanning', 'done']);
    expect(short.last.read).toBe(90);
    expect(short.last.total).toBe(18);
    b.close();
  });

  it('a scan stopped keeps what it found so far; one not settled reads nothing', async () => {
    const b = await base();
    let steps = 0;
    const stopped = await run(b, { 'p:ville': 'Ly' }, { scanBudget: 20, stopped: () => steps > 0, update: (a) => { if (a.read !== null && a.read > 0) steps++; } });
    expect(stopped.last).toMatchObject({ phase: 'done', stopped: true, read: 20 });
    expect(stopped.last.ids).toEqual(matchingDirectly(filtersToQuery({ 'p:ville': 'Ly' })!, docs().slice(0, 20)));
    const unsettled = await run(b, { 'p:ville': 'Ly' }, { settle: async () => false });
    expect(unsettled.last).toMatchObject({ phase: 'scanning', read: 0, total: 0 });
    b.close();
  });

  it('the rows found, read page by page from their offset', async () => {
    const b = await base();
    const { last } = await run(b, { 'p:ville': 'Lille' });
    const seen: string[] = [];
    let after: string | null = null;
    let pages = 0;
    do {
      const page: { rows: { id: string }[]; next: string | null } = await readFoundRows(b, last.ids, after, 5);
      seen.push(...page.rows.map((r) => r.id));
      after = page.next;
      pages++;
    } while (after !== null && pages < 10);
    expect(seen).toEqual(last.ids);
    expect(pages).toBe(Math.ceil(last.ids.length / 5));
    expect(await readFoundRows(b, [], null)).toEqual({ rows: [], next: null });
    b.close();
  });
});
