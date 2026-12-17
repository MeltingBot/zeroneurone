// A JSON file read slice by slice (JSON Lines, an array at the root, an
// object holding arrays): its structure for the mapping with big arrays cut,
// and the arrays cut read again whole, across slice boundaries as small as a
// few bytes (strings holding brackets, escaped quotes, multi-byte characters,
// CRLF, BOM, a last line without a break).
import { describe, expect, it } from 'vitest';
import { BIG_JSON, JsonFileError, jsonLayoutOf, jsonLinesAsTable, jsonLinesCount, openBigJson } from './jsonFile';
import { CANVAS_LIMIT, MASS_BATCH } from './massImport';
import type { StreamedRows } from './parquetTable';

const tricky = (i: number) => ({
  id: i,
  nom: `Élodie "${i}" ç'est {[ok]}, \\ fin`,
  emoji: '🙂'.repeat(i % 3),
  tags: ['a', `b${i}`],
  sub: { x: i % 2 === 0 ? null : true, y: [1, 2, { z: ']' }] },
});

const blob = (text: string, bom = false) => new Blob([...(bom ? [new Uint8Array([0xef, 0xbb, 0xbf])] : []), new TextEncoder().encode(text)]);

async function all(s: StreamedRows): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for await (const batch of s.rows()) {
    expect(batch.length).toBeLessThanOrEqual(MASS_BATCH);
    out.push(...batch);
  }
  return out;
}

describe('jsonLayoutOf', () => {
  it('tells JSON Lines, an array and an object', () => {
    expect(jsonLayoutOf('{"a":1}\n{"a":2}\n')).toBe('lines');
    expect(jsonLayoutOf('\uFEFF  [{"a":1}]')).toBe('array');
    expect(jsonLayoutOf('{\n  "data": [\n    {"a": 1}\n  ]\n}')).toBe('object');
    expect(jsonLayoutOf('{"data": [{"a": 1}]}')).toBe('object');
    expect(jsonLayoutOf('id;nom\n1;a')).toBeNull();
  });
});

describe('jsonLinesAsTable', () => {
  it('reads a small JSON Lines text as one table named after the file', () => {
    expect(jsonLinesAsTable('{"a":1}\r\n\r\n{"a":2}', 'x.ndjson')).toEqual({ x: [{ a: 1 }, { a: 2 }] });
    expect(jsonLinesAsTable('[{"a":1}]')).toBeNull();
  });
  it('names the line that is not JSON', () => {
    expect(() => jsonLinesAsTable('{"a":1}\n{"a":\n')).toThrow(/line 2/);
  });
});

describe('a JSON Lines file', () => {
  const recs = Array.from({ length: 50 }, (_, i) => tricky(i));
  const text = recs.map((r) => JSON.stringify(r)).join('\r\n') + '\n\n';

  for (const size of [5, 64, 1 << 20]) {
    it(`gives every record, sample first, across slices of ${size} bytes`, async () => {
      const big = await openBigJson(blob(text, true), 'calls.jsonl', 10, size);
      expect(big?.layout).toBe('lines');
      expect(big!.data).toEqual({ calls: recs.slice(0, 10) });
      const s = big!.streams.get('calls')!;
      expect(s.count).toBe(50);
      expect(await all(s)).toEqual(recs);
    });
  }

  it('reads a last line without a line break', async () => {
    const big = await openBigJson(blob('{"a":1}\n{"a":2}'), 'f.ndjson', 10, 3);
    expect(await all(big!.streams.get('f')!)).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('stops past what the canvas holds and counts the rest afterwards', async () => {
    const n = CANVAS_LIMIT + 50_000;
    const lines = Array.from({ length: n }, (_, i) => `{"i":${i}}`).join('\n') + '\n';
    const big = await openBigJson(blob(lines), 'big.jsonl', 100, 1 << 16);
    const s = big!.streams.get('big')!;
    expect(s.count).toBeGreaterThan(CANVAS_LIMIT);
    expect(s.count).toBeLessThan(n);
    expect(s.estimated).toBeGreaterThanOrEqual(n);
    expect(await s.counted).toBe(n);
    expect((await all(s)).length).toBe(n);
  });

  it('counts its non-blank lines', async () => {
    expect(await jsonLinesCount(blob('{"a":1}\n  \n{"a":2}'), 4)).toBe(2);
  });

  it('names the broken line', async () => {
    await expect(openBigJson(blob('{"a":1}\n{"a":2}\n{"a":\n{"a":4}\n'), 'f.jsonl', 1)).rejects.toThrow(/line 3/);
  });
});

describe('an array at the root', () => {
  const recs = Array.from({ length: 40 }, (_, i) => tricky(i));
  const text = JSON.stringify(recs, null, 2);

  for (const size of [3, 50, 1 << 20]) {
    it(`cuts the sample and reads the rest again, across slices of ${size} bytes`, async () => {
      const big = await openBigJson(blob(text, true), 'a.json', 8, size);
      expect(big?.layout).toBe('array');
      expect(big!.data).toEqual(recs.slice(0, 8));
      const s = big!.streams.get('')!;
      expect(s.count).toBe(40);
      expect(await all(s)).toEqual(recs);
    });
  }

  it('is not cut when it holds no more than the sample', async () => {
    const big = await openBigJson(blob(JSON.stringify(recs.slice(0, 5))), 'a.json', 8, 7);
    expect(big!.data).toEqual(recs.slice(0, 5));
    expect(big!.streams.size).toBe(0);
  });

  it('stops past what the canvas holds, the array closed, and counts the rest afterwards', async () => {
    const n = CANVAS_LIMIT + 50_000;
    const text = `[${Array.from({ length: n }, (_, i) => `{"i":${i},"s":"]}"}`).join(',\n')}]`;
    const big = await openBigJson(blob(text), 'big.json', 50, 1 << 16);
    expect(big!.data).toEqual(Array.from({ length: 50 }, (_, i) => ({ i, s: ']}' })));
    const s = big!.streams.get('')!;
    expect(s.count).toBeGreaterThan(CANVAS_LIMIT);
    expect(await s.counted).toBe(n);
    expect((await all(s)).length).toBe(n);
  });
});

describe('an object holding arrays', () => {
  const nodes = Array.from({ length: 30 }, (_, i) => tricky(i));
  const links = Array.from({ length: 25 }, (_, i) => ({ from: i, to: (i + 1) % 30, label: 'a "b" [c]' }));
  const meta = { name: 'export', list: [1, 2, 3], small: [{ k: 1 }, { k: 2 }] };
  const doc = { meta, nodes, graph: { links } };
  const text = JSON.stringify(doc, null, 1);

  for (const size of [2, 33, 1 << 20]) {
    it(`keeps the structure, every big array cut and read again, across slices of ${size} bytes`, async () => {
      const big = await openBigJson(blob(text), 'g.json', 6, size);
      expect(big?.layout).toBe('object');
      expect(big!.data).toEqual({ meta, nodes: nodes.slice(0, 6), graph: { links: links.slice(0, 6) } });
      expect([...big!.streams.keys()].sort()).toEqual(['graph.links', 'nodes']);
      expect(big!.streams.get('nodes')!.count).toBe(30);
      expect(await all(big!.streams.get('nodes')!)).toEqual(nodes);
      expect(await all(big!.streams.get('graph.links')!)).toEqual(links);
    });
  }

  it('decodes escaped keys', async () => {
    const big = await openBigJson(blob('{"d\\u00e9j\\u00e0": [{"a":1},{"a":2},{"a":3}]}'), 'k.json', 1, 4);
    expect(big!.data).toEqual({ 'déjà': [{ a: 1 }] });
    expect(await all(big!.streams.get('déjà')!)).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
  });

  it('refuses a file cut short or broken', async () => {
    await expect(openBigJson(blob('{"a": [{"x": 1}, {"x": 2}'), 'f.json', 1, 5)).rejects.toBeInstanceOf(JsonFileError);
    await expect(openBigJson(blob('{"a" [1]}'), 'f.json', 1)).rejects.toBeInstanceOf(JsonFileError);
  });
});

describe('BIG_JSON', () => {
  it('stays under what a browser string holds', () => {
    expect(BIG_JSON).toBeLessThan(512 << 20);
  });
});
