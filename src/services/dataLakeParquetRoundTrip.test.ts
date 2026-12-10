// The DataLake exported as Parquet and imported again: a row flagged
// `date_only` is a calendar day again (YYYY-MM-DD + its marker), an instant
// stays one, the flag itself is no property. Run under several TZ.
import { describe, it, expect } from 'vitest';
import { dataLakeToParquet } from './dataLakeParquet';
import { parquetAsTable } from './parquetTable';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../db/importedData';
import { elementBatches, linkBatches, massContext, type MassBatch, type MassOptions, type MassTable } from './massImport';
import { guessTarget, type FieldMapping } from '../utils/jsonMapping';

type Doc = { id: string } & Record<string, unknown>;

function baseOf(collections: Record<string, Doc[]>) {
  return {
    collections: async () => Object.keys(collections).map((name) => ({ name })) as never,
    stats: async () => ({ collections: Object.fromEntries(Object.entries(collections).map(([name, docs]) => [name, { docs: docs.length }])) }) as never,
    async *exportCollection(name: string) {
      yield collections[name] ?? [];
    },
  };
}

const opts = (key: string): MassOptions => {
  let n = 0;
  return { origin: { x: 0, y: 0 }, cols: 10, noLabel: '(sans nom)', included: new Set([key]), newId: () => `uuid-${++n}` };
};

/** The default mapping of a file's columns, as the mapping dialog proposes it */
function defaultMapping(rows: Record<string, unknown>[], skip: string[] = []): Record<string, FieldMapping> {
  const out: Record<string, FieldMapping> = {};
  for (const key of Object.keys(rows[0]!)) {
    const target = guessTarget(key);
    out[key] = { enabled: !skip.includes(key) && target !== 'ignore', target: skip.includes(key) ? 'property' : target, propKey: '' };
  }
  return out;
}

async function all(gen: AsyncGenerator<MassBatch>): Promise<MassBatch[]> {
  const out: MassBatch[] = [];
  for await (const b of gen) out.push(b);
  return out;
}

const INSTANT = Date.UTC(2024, 2, 13, 8, 30, 0);
const MIDNIGHT_INSTANT = Date.UTC(2024, 5, 1);

describe(`DataLake Parquet round trip (TZ ${process.env.TZ ?? 'default'})`, () => {
  it('elements: date_only rows are days again, instants unchanged, no date_only property', async () => {
    const elements: Doc[] = [
      { id: 'a', label: 'Jour', t: Date.UTC(1987, 10, 19), tDay: true },
      { id: 'b', label: 'Instant', t: INSTANT },
      // An instant at exactly 00:00:00 UTC: no marker, stays an instant
      { id: 'c', label: 'Minuit', t: MIDNIGHT_INSTANT },
      { id: 'd', label: 'Sans date' },
    ];
    const out = await dataLakeToParquet(baseOf({ [IMPORTED_ELEMENTS]: elements }));
    const [records] = Object.values(await parquetAsTable(out.elements!, 'els.parquet'));
    const table: MassTable = { key: 'els', records: records!, mapping: defaultMapping(records!, ['source', 'notes', 'scope']), labelTemplate: '{label}' };
    expect(table.mapping.date_only!.enabled).toBe(false);

    const batches = await all(elementBatches([table], massContext(opts('els')), async () => new Set()));
    const els = batches.flatMap((b) => b.elements);
    const byLabel = (l: string) => els.find((e) => e.label === l)!;
    expect(byLabel('Jour').t).toBe(Date.UTC(1987, 10, 19));
    expect(byLabel('Jour').tDay).toBe(true);
    expect(byLabel('Jour').properties).toMatchObject({ date: '1987-11-19' });
    expect(byLabel('Instant').t).toBe(INSTANT);
    expect(byLabel('Instant').tDay).toBeUndefined();
    expect(byLabel('Instant').properties).toMatchObject({ date: new Date(INSTANT).toISOString() });
    expect(byLabel('Minuit').t).toBe(MIDNIGHT_INSTANT);
    expect(byLabel('Minuit').tDay).toBeUndefined();
    expect(byLabel('Sans date').t).toBeUndefined();
    for (const e of els) expect(Object.keys(e.properties ?? {})).not.toContain('date_only');
  });

  it('links: a date_only link is dated by its day, an instant link keeps its instant', async () => {
    const links: Doc[] = [
      { id: 'l1', fromId: 'a', toId: 'b', at: Date.UTC(2020, 0, 31), t: Date.UTC(2020, 0, 31), atDay: true },
      { id: 'l2', fromId: 'a', toId: 'c', at: INSTANT, t: INSTANT },
    ];
    const out = await dataLakeToParquet(baseOf({ [IMPORTED_LINKS]: links }));
    const [records] = Object.values(await parquetAsTable(out.links!, 'lks.parquet'));
    const mapping = defaultMapping(records!, ['from', 'to', 'type', 'source', 'notes', 'scope']);
    const table: MassTable = { key: 'lks', records: records!, mapping, labelTemplate: '', links: { fromField: 'from', toField: 'to', dateField: 'date' } };
    const batches = await all(linkBatches([table], massContext(opts('lks')), async () => new Set()));
    const ls = batches.flatMap((b) => b.links);
    const to = (id: string) => ls.find((l) => l.toId === id)!;
    expect(to('b').at).toBe(Date.UTC(2020, 0, 31));
    expect(to('b').atDay).toBe(true);
    expect(to('c').at).toBe(INSTANT);
    expect(to('c').atDay).toBeUndefined();
    for (const l of ls) expect(Object.keys(l.properties ?? {})).not.toContain('date_only');
  });
});
