// Rows written into the DataLake as they are (dataLakeWrite.ts, api.datalake):
// the cases a writer relies on (upsert, scopes, shared rows, re-analysis), on
// a real NeuroneDB base. The engine runs in-process on a memory directory,
// taken from the NeuroneDB checkout next to this copy (test only), as in
// massImport.test.ts.
import { describe, it, expect } from 'vitest';
import { CANVAS_INDEX, GEO_INDEX, IMPORTED_EDGES, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_TEXT, LINK_GEO_INDEX, TIME_INDEX } from '../db/importedData';
import { deleteByScope, pruneOrphans } from './dataLakeEmpty';
import { squareCell, writeRows, type LakeElementRow, type LakeLinkRow, type RowsBase } from './dataLakeWrite';
import { MASS_SPACING } from './massImport';
import { linkRowOf } from './dataLakeReads';
import { importedLinksBetween, linkDocOf } from './importedPromotion';
import { corrected, propertyField, tracesOf, type Doc } from './dataLakeEdit';
import { readTagRenames, renamedTag, withRename, writeTagRenames } from './dataLakeTagRenames';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

type TestBase = RowsBase & {
  close(): void;
  get(c: string, id: string): Promise<Record<string, unknown> | null>;
  search(c: string, index: string, text: string, q: { limit?: number }): Promise<{ docs: Record<string, unknown>[] }>;
};

async function memoryBase(): Promise<TestBase> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
  return Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 });
}

async function withBase(fn: (base: TestBase) => Promise<void>): Promise<void> {
  const base = await memoryBase();
  try {
    await fn(base);
  } finally {
    base.close();
  }
}

const docs = async (base: TestBase, c: string): Promise<number> => (await base.stats()).collections[c]?.docs ?? 0;

/** The rows of one origin: its own element, an element shared with other origins, dated links between them, points off the canvas. */
function origin(name: string, opts: { shared?: string; links?: number; points?: number } = {}) {
  const dev = `src:${name}`;
  const id = opts.shared ?? 'common:marc';
  const elements: LakeElementRow[] = [
    { id: dev, label: `Source ${name}`, kind: 'source' },
    { id, label: 'Marc', kind: 'person', shared: true, properties: { [`seenIn:${name}`]: `Source ${name}` } },
  ];
  for (let i = 0; i < (opts.points ?? 0); i++) {
    elements.push({ id: `${name}:point:${i}`, label: `Point ${i}`, kind: 'point', canvas: false, geo: { lat: 45 + i / 100, lng: 4 + i / 100 }, t: Date.UTC(2026, 0, 1, 0, i) });
  }
  const links: LakeLinkRow[] = Array.from({ length: opts.links ?? 2 }, (_, i) => ({
    id: `${name}:m:${i}`, fromId: dev, toId: id, at: Date.UTC(2026, 0, 1, 10, i), type: 'im', properties: { body: `message ${i} de ${name}` },
  }));
  return { scope: dev, elements, links };
}

describe('writeRows: ids are the caller\'s, a second write doubles nothing', () => {
  it('writes every row in bulk, then again by batches: the same rows, counted as replaced', async () => {
    await withBase(async (base) => {
      const a = origin('A', { links: 3 });
      const first = await writeRows(base, { elements: [a.elements], links: [a.links] }, { scope: a.scope });
      expect(first).toMatchObject({ elements: 2, links: 3, existing: 0, replaced: 0, skippedLinks: 0, duplicateIds: 0 });
      const again = await writeRows(base, { elements: [a.elements], links: [a.links] }, { scope: a.scope, replaceScope: true });
      expect(again).toMatchObject({ elements: 0, links: 0, existing: 2, replaced: 5, removed: { elements: 0, links: 0 } });
      expect([await docs(base, IMPORTED_ELEMENTS), await docs(base, IMPORTED_LINKS)]).toEqual([2, 3]);
      // A link's date is its `t` too: the timeline reads it
      const l = await base.get(IMPORTED_LINKS, 'A:m:0');
      expect(l).toMatchObject({ fromId: 'src:A', toId: 'common:marc', at: Date.UTC(2026, 0, 1, 10, 0), t: Date.UTC(2026, 0, 1, 10, 0), scope: 'src:A' });
      // The shared element has no scope; the origin's own has its write's
      expect(await base.get(IMPORTED_ELEMENTS, 'common:marc')).not.toHaveProperty('scope');
      expect(await base.get(IMPORTED_ELEMENTS, 'common:marc')).toMatchObject({ shared: true });
      expect(await base.get(IMPORTED_ELEMENTS, 'src:A')).toMatchObject({ scope: 'src:A' });
    });
  });

  it('keeps, replaces or merges the properties of an element already there; a replaced element keeps its place', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [[{ id: 'x', label: 'X', properties: { a: 1, b: 1 } }]] });
      const placed = (await base.get(IMPORTED_ELEMENTS, 'x'))!.position;
      expect(placed).toBeDefined();
      await writeRows(base, { elements: [[{ id: 'x', label: 'X2', properties: { b: 2 } }]] }, { onExisting: 'keep' });
      expect(await base.get(IMPORTED_ELEMENTS, 'x')).toMatchObject({ label: 'X', properties: { a: 1, b: 1 } });
      await writeRows(base, { elements: [[{ id: 'x', label: 'X3', properties: { b: 3, c: 3 } }]] }, { onExisting: 'mergeProperties' });
      expect(await base.get(IMPORTED_ELEMENTS, 'x')).toMatchObject({ label: 'X3', properties: { a: 1, b: 3, c: 3 }, position: placed });
      await writeRows(base, { elements: [[{ id: 'x', label: 'X4', properties: { d: 4 } }]] }, { onExisting: 'replace' });
      expect((await base.get(IMPORTED_ELEMENTS, 'x'))!.properties).toEqual({ d: 4 });
    });
  });
});

describe('writeRows: completeProperties (a referential merged into another)', () => {
  it('a row already there keeps its fields, place and corrections, and gets only what it lacks; its links too', async () => {
    await withBase(async (base) => {
      await writeRows(base, {
        elements: [[{ id: 'x', label: 'X', properties: { a: 1 } }, { id: 'y', label: 'Y', kind: 'k' }]],
        links: [[{ id: 'l', fromId: 'x', toId: 'y', type: 'voisin', properties: { p: 1 } }]],
      });
      const [doc] = (await base.getMany(IMPORTED_ELEMENTS, ['x'])) as Doc[];
      await base.putMany(IMPORTED_ELEMENTS, [corrected(doc!, new Map([['label', 'X corrigé']]), 10)] as never);
      const placed = (await base.get(IMPORTED_ELEMENTS, 'x'))!.position;
      const before = (await base.get(IMPORTED_ELEMENTS, 'y'))!;
      const res = await writeRows(base, {
        elements: [[
          { id: 'x', label: 'Autre', kind: 'site', properties: { a: 2, b: 2 } },
          { id: 'y', label: 'Autre Y', kind: 'k2' },
          { id: 'z', label: 'Z' },
        ]],
        links: [[
          { id: 'l', fromId: 'y', toId: 'z', type: 'autre', at: Date.UTC(2024, 0, 1), properties: { p: 2, q: 2 } },
          { id: 'm', fromId: 'x', toId: 'z' },
        ]],
      }, { onExisting: 'completeProperties' });
      expect(res).toMatchObject({ elements: 1, existing: 2, replaced: 2, links: 1 });
      const x = (await base.get(IMPORTED_ELEMENTS, 'x'))!;
      expect(x).toMatchObject({ label: 'X corrigé', kind: 'site', properties: { a: 1, b: 2 }, position: placed });
      expect(tracesOf(x as Doc)).toEqual({ label: { before: 'X', at: 10 } });
      // Lacking nothing: left as it is
      expect(await base.get(IMPORTED_ELEMENTS, 'y')).toEqual(before);
      expect(await base.get(IMPORTED_LINKS, 'l')).toMatchObject({ fromId: 'x', toId: 'y', type: 'voisin', at: Date.UTC(2024, 0, 1), properties: { p: 1, q: 2 } });
      expect(await base.get(IMPORTED_LINKS, 'm')).toMatchObject({ fromId: 'x', toId: 'z' });
      expect(await docs(base, IMPORTED_ELEMENTS)).toBe(3);
    });
  });
});

describe('writeRows: corrections by hand', () => {
  it('a new reading of an element corrected by hand keeps the corrections, in every mode that writes it again', async () => {
    for (const onExisting of ['replace', 'mergeProperties'] as const) {
      await withBase(async (base) => {
        await writeRows(base, { elements: [[{ id: 'p', label: 'Dupont', properties: { ville: 'Lyon', age: 40 } }]] }, { scope: 's' });
        const [doc] = (await base.getMany(IMPORTED_ELEMENTS, ['p'])) as Doc[];
        await base.putMany(IMPORTED_ELEMENTS, [corrected(doc!, new Map([['label', 'Dupond'], [propertyField('ville'), 'Lille']]), 10)] as never);
        // The writer reads its source again (re-analysis), replacing its scope
        const again = await writeRows(base, { elements: [[{ id: 'p', label: 'Dupont', properties: { ville: 'Lyon 3e', age: 41 } }]] }, { scope: 's', replaceScope: true, onExisting });
        expect(again).toMatchObject({ existing: 1, removed: { elements: 0, links: 0 } });
        const row = (await base.get(IMPORTED_ELEMENTS, 'p'))!;
        expect(row).toMatchObject({ label: 'Dupond', properties: { ville: 'Lille', age: 41 }, scope: 's' });
        expect(tracesOf(row as Doc)).toEqual({ label: { before: 'Dupont', at: 10 }, 'properties.ville': { before: 'Lyon 3e', at: 10 } });
      });
    }
  });
});

describe('writeRows: a correction made while a writer rewrites', () => {
  it('a correction written between the writer\'s read and its write is kept (written again, read again)', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [[{ id: 'p', label: 'Dupont', properties: { ville: 'Lyon' } }]] }, { scope: 's' });
      // The analyst corrects the row right after the writer read it back
      let once = true;
      const racing = new Proxy(base, {
        get(target, key, receiver) {
          if (key !== 'getMany') return Reflect.get(target, key, receiver);
          return async (c: string, ids: string[]) => {
            const docs = await target.getMany(c, ids);
            if (once && c === IMPORTED_ELEMENTS && ids.includes('p')) {
              once = false;
              await target.putMany(IMPORTED_ELEMENTS, [corrected(docs[ids.indexOf('p')] as Doc, new Map([['label', 'Dupond']]), 10)] as never);
            }
            return docs;
          };
        },
      });
      await writeRows(racing, { elements: [[{ id: 'p', label: 'DUPONT', properties: { ville: 'Lyon 3e' } }]] }, { scope: 's', replaceScope: true });
      const row = (await base.get(IMPORTED_ELEMENTS, 'p'))!;
      expect(row).toMatchObject({ label: 'Dupond', properties: { ville: 'Lyon 3e' } });
      expect(tracesOf(row as Doc)).toEqual({ label: { before: 'DUPONT', at: 10 } });
    });
  });
});

describe('writeRows: scopes', () => {
  it('replaceScope removes the scope\'s rows the new write no longer has, and nothing of another scope', async () => {
    await withBase(async (base) => {
      const a = origin('A', { links: 3 });
      const b = origin('B', { links: 2 });
      await writeRows(base, { elements: [a.elements], links: [a.links] }, { scope: a.scope, onExisting: 'mergeProperties' });
      await writeRows(base, { elements: [b.elements], links: [b.links] }, { scope: b.scope, onExisting: 'mergeProperties' });
      const extra: LakeElementRow = { id: 'A:extra:x', label: 'x', kind: 'extra' };
      await writeRows(base, { elements: [[extra]] }, { scope: a.scope });
      // Re-analysis of A: one link gone, the extra element gone
      const res = await writeRows(base, { elements: [a.elements], links: [a.links.slice(0, 2)] }, { scope: a.scope, replaceScope: true, onExisting: 'mergeProperties' });
      expect(res.removed).toEqual({ elements: 1, links: 1 });
      expect(await base.get(IMPORTED_LINKS, 'A:m:2')).toBeNull();
      expect(await base.get(IMPORTED_ELEMENTS, 'A:extra:x')).toBeNull();
      expect(await docs(base, IMPORTED_LINKS)).toBe(4);
    });
  });

  it('an element shared by two scopes: properties merged, kept while one scope links to it, removed by pruneOrphans after', async () => {
    await withBase(async (base) => {
      const a = origin('A');
      const b = origin('B');
      await writeRows(base, { elements: [a.elements], links: [a.links] }, { scope: a.scope, onExisting: 'mergeProperties' });
      await writeRows(base, { elements: [b.elements], links: [b.links] }, { scope: b.scope, onExisting: 'mergeProperties' });
      const marc = await base.get(IMPORTED_ELEMENTS, 'common:marc');
      expect(marc!.properties).toEqual({ 'seenIn:A': 'Source A', 'seenIn:B': 'Source B' });
      expect(marc).not.toHaveProperty('scope');

      expect(await deleteByScope(base, a.scope)).toEqual({ elements: 1, links: 2 });
      expect(await pruneOrphans(base)).toBe(0);
      expect(await base.get(IMPORTED_ELEMENTS, 'common:marc')).not.toBeNull();
      expect(await base.get(IMPORTED_ELEMENTS, 'src:B')).not.toBeNull();

      expect(await deleteByScope(base, b.scope)).toEqual({ elements: 1, links: 2 });
      expect(await pruneOrphans(base)).toBe(1);
      expect([await docs(base, IMPORTED_ELEMENTS), await docs(base, IMPORTED_LINKS)]).toEqual([0, 0]);
    });
  });

  it('an element of a scope removed takes the links of other scopes that touch it', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [[{ id: 'p', label: 'P' }]] }, { scope: 'one' });
      await writeRows(base, { elements: [[{ id: 'q', label: 'Q' }]], links: [[{ id: 'q>p', fromId: 'q', toId: 'p' }]] }, { scope: 'two' });
      expect(await deleteByScope(base, 'one')).toEqual({ elements: 1, links: 1 });
      expect(await base.get(IMPORTED_ELEMENTS, 'q')).not.toBeNull();
    });
  });
});

describe('writeRows: rows left out', () => {
  it('counts an id written twice in one write and keeps the first', async () => {
    await withBase(async (base) => {
      const res = await writeRows(base, {
        elements: [[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], [{ id: 'a', label: 'A bis' }]],
        links: [[{ id: 'l', fromId: 'a', toId: 'b' }, { id: 'l', fromId: 'b', toId: 'a' }, { id: 'a', fromId: 'a', toId: 'b' }]],
      });
      expect(res).toMatchObject({ elements: 2, links: 1, duplicateIds: 3 });
      expect(await base.get(IMPORTED_ELEMENTS, 'a')).toMatchObject({ label: 'A' });
      expect(await base.get(IMPORTED_LINKS, 'l')).toMatchObject({ fromId: 'a', toId: 'b' });
    });
  });

  it('skips a link whose end the DataLake lacks, or makes the end with missingEnds: create', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [[{ id: 'a', label: 'A' }]] });
      // An end already in the DataLake, written by an earlier write, is found there
      const skip = await writeRows(base, { elements: [[{ id: 'b', label: 'B' }]], links: [[{ id: 'ab', fromId: 'a', toId: 'b' }, { id: 'az', fromId: 'a', toId: 'z' }]] });
      expect(skip).toMatchObject({ links: 1, skippedLinks: 1 });
      const made = await writeRows(base, { links: [[{ id: 'az', fromId: 'a', toId: 'z' }]] }, { scope: 's', missingEnds: 'create' });
      expect(made).toMatchObject({ elements: 1, links: 1, skippedLinks: 0 });
      expect(await base.get(IMPORTED_ELEMENTS, 'z')).toMatchObject({ label: 'z', scope: 's' });
    });
  });
});

describe('writeRows: properties a plugin reads badly', () => {
  /** The base, every document written checked as NeuroneDB's client checks it before sending it (validate.ts). */
  async function checked(base: TestBase): Promise<TestBase> {
    const { checkDocs, checkWriteOps } = (await import(/* @vite-ignore */ `${SOURCES}/client/validate.ts`)) as {
      checkDocs(d: readonly unknown[]): void;
      checkWriteOps(o: readonly unknown[]): void;
    };
    const b = base as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    return new Proxy(base, {
      get(target, key, receiver) {
        if (key === 'putMany') return (c: string, d: unknown[]) => (checkDocs(d), b.putMany!.call(target, c, d));
        if (key === 'writeMany') return (o: unknown[]) => (checkWriteOps(o), b.writeMany!.call(target, o));
        if (key === 'bulkLoad') {
          return async (...a: unknown[]) => {
            const load = (await b.bulkLoad!.apply(target, a)) as { add(d: unknown[], ...r: unknown[]): Promise<void> };
            const add = load.add.bind(load);
            load.add = (d: unknown[], ...r: unknown[]) => (checkDocs(d), add(d, ...r));
            return load;
          };
        }
        return Reflect.get(target, key, receiver);
      },
    });
  }

  it('are stored as JSON, as before NeuroneDB checked documents: NaN and undefined in a list as null, a Date as text', async () => {
    await withBase(async (raw) => {
      const base = await checked(raw);
      const props = { altitude: Number.NaN, speed: Infinity, l: [1, undefined], d: new Date(0), f: () => 1, u: undefined, ok: { n: 1, s: 'x' } };
      const elements: LakeElementRow[] = [{ id: 'a', label: 'A', properties: props }, { id: 'b', label: 'B', properties: { plain: [1, 2] } }];
      const links: LakeLinkRow[] = [{ id: 'l', fromId: 'a', toId: 'b', properties: { size: Number.NaN, participants: ['x', undefined] } }];
      // Twice: in bulk (a new DataLake), then by batches (rows already there)
      for (let k = 0; k < 2; k++) await writeRows(base, { elements: [elements], links: [links] });
      expect((await raw.get(IMPORTED_ELEMENTS, 'a'))?.properties).toEqual({ altitude: null, speed: null, l: [1, null], d: '1970-01-01T00:00:00.000Z', ok: { n: 1, s: 'x' } });
      expect((await raw.get(IMPORTED_ELEMENTS, 'b'))?.properties).toEqual({ plain: [1, 2] });
      expect((await raw.get(IMPORTED_LINKS, 'l'))?.properties).toEqual({ size: null, participants: ['x', null] });
      // Not JSON at all: the write is refused, naming the row
      await expect(writeRows(base, { elements: [[{ id: 'g', label: 'G', properties: { big: 1n } }]] })).rejects.toThrow(/properties of g/);
    });
  });
});

describe('writeRows: replaceScope without a scope', () => {
  it('removes nothing, as a write without scope owns no row', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]] });
      const res = await writeRows(base, { elements: [[{ id: 'a', label: 'A' }]] }, { replaceScope: true });
      expect(res.removed).toEqual({ elements: 0, links: 0 });
      expect(await docs(base, IMPORTED_ELEMENTS)).toBe(2);
    });
  });
});

describe('writeRows: cancelled', () => {
  it('a bulk load cancelled between two batches writes nothing, and rejects with an AbortError', async () => {
    await withBase(async (base) => {
      const ctl = new AbortController();
      async function* batches(): AsyncGenerator<LakeElementRow[]> {
        yield [{ id: 'a', label: 'A' }];
        ctl.abort();
        yield [{ id: 'b', label: 'B' }];
      }
      await expect(writeRows(base, { elements: batches() }, { signal: ctl.signal })).rejects.toMatchObject({ name: 'AbortError' });
      expect(await docs(base, IMPORTED_ELEMENTS)).toBe(0);
    });
  });
});

describe('writeRows: canvas, map, timeline, search', () => {
  it('a row marked canvas: false is on the map and the timeline, never on the canvas', async () => {
    await withBase(async (base) => {
      const a = origin('A', { points: 5 });
      await writeRows(base, { elements: [a.elements] }, { scope: a.scope });
      const all = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
      expect((await base.gridCount(IMPORTED_ELEMENTS, CANVAS_INDEX, all, { cols: 1, rows: 1 })).total).toBe(2);
      const world = { minX: -180, minY: -90, maxX: 180, maxY: 90 };
      expect((await base.gridCount(IMPORTED_ELEMENTS, GEO_INDEX, world, { cols: 1, rows: 1 })).total).toBe(5);
      const time = { minX: -8.64e15, minY: -8.64e15, maxX: 8.64e15, maxY: 8.64e15 };
      expect((await base.gridCount(IMPORTED_ELEMENTS, TIME_INDEX, time, { cols: 1, rows: 1 })).total).toBe(5);
      expect(await base.get(IMPORTED_ELEMENTS, 'A:point:0')).not.toHaveProperty('position');
      expect(await base.get(IMPORTED_ELEMENTS, 'A:point:0')).not.toHaveProperty('canvas');
    });
  });

  it('fills the grid square by square: n cells hold in ceil(sqrt(n)) a side', () => {
    expect(Array.from({ length: 9 }, (_, n) => squareCell(n))).toEqual([
      { col: 0, row: 0 }, { col: 1, row: 0 }, { col: 0, row: 1 }, { col: 1, row: 1 },
      { col: 2, row: 0 }, { col: 2, row: 1 }, { col: 0, row: 2 }, { col: 1, row: 2 }, { col: 2, row: 2 },
    ]);
    for (const n of [1, 2, 10, 300, 10_001]) {
      const side = Math.ceil(Math.sqrt(n));
      const cells = Array.from({ length: n }, (_, i) => squareCell(i));
      expect(Math.max(...cells.map((c) => c.col)) + 1).toBeLessThanOrEqual(side);
      expect(Math.max(...cells.map((c) => c.row)) + 1).toBeLessThanOrEqual(side);
      expect(new Set(cells.map((c) => `${c.col},${c.row}`)).size).toBe(n);
    }
  });

  it('10 rows placed among 1 000 kept off the canvas: a block of 4 by 4 cells, with counts or without', async () => {
    for (const counts of [{ elements: 1010 }, undefined]) {
      await withBase(async (base) => {
        const rows: LakeElementRow[] = [
          ...Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, label: `P${i}` })),
          ...Array.from({ length: 1000 }, (_, i) => ({ id: `g${i}`, label: `G${i}`, canvas: false as const, geo: { lat: 45, lng: 4 } })),
        ];
        await writeRows(base, { elements: [rows], ...(counts ? { counts } : {}) });
        // One read at a time: the engine serves one request at once
        const pos: { x: number; y: number }[] = [];
        for (let i = 0; i < 10; i++) pos.push((await base.get(IMPORTED_ELEMENTS, `p${i}`))!.position as { x: number; y: number });
        const xs = new Set(pos.map((p) => p.x));
        const ys = new Set(pos.map((p) => p.y));
        expect(xs.size).toBe(4);
        expect(ys.size).toBe(3);
        expect(Math.max(...pos.map((p) => p.x)) - Math.min(...pos.map((p) => p.x))).toBe(3 * MASS_SPACING);
      });
    }
  });

  it('canvas: none places no row', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]] }, { canvas: 'none' });
      const all = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
      expect((await base.gridCount(IMPORTED_ELEMENTS, CANVAS_INDEX, all, { cols: 1, rows: 1 })).total).toBe(0);
    });
  });

  it('searchable paths go into the text indexes of the elements and of the links', async () => {
    await withBase(async (base) => {
      const a = origin('A');
      a.elements[1]!.properties!.alias = 'mkz';
      await writeRows(base, { elements: [a.elements], links: [a.links] }, { scope: a.scope, searchable: { elements: ['properties.alias'], links: ['properties.body'] } });
      expect((await base.search(IMPORTED_ELEMENTS, IMPORTED_TEXT, 'mkz', { limit: 5 })).docs.map((d) => d.id)).toEqual(['common:marc']);
      expect((await base.search(IMPORTED_LINKS, IMPORTED_TEXT, 'message 1', { limit: 5 })).docs.map((d) => d.id)).toContain('A:m:1');
      await expect(writeRows(base, {}, { searchable: { links: ['body'] } })).rejects.toThrow(/properties\.<name>/);
    });
  });
  it('contract 2: a link keeps its label when read back; one without reads as in contract 1', async () => {
    await withBase(async (base) => {
      await writeRows(base, {
        elements: [[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]],
        links: [[
          { id: 'ab', fromId: 'a', toId: 'b', at: 1, type: 'im', label: 'Canal · reçu · « On se voit à 18h ? »' },
          { id: 'ba', fromId: 'b', toId: 'a', at: 2, type: 'im' },
          { id: 'blank', fromId: 'b', toId: 'a', at: 3, type: 'im', label: '  ' },
        ]],
      });
      const ab = (await base.get(IMPORTED_LINKS, 'ab'))!;
      expect(ab.label).toBe('Canal · reçu · « On se voit à 18h ? »');
      expect(linkRowOf(ab as { id: string })).toMatchObject({ id: 'ab', type: 'im', label: 'Canal · reçu · « On se voit à 18h ? »' });
      expect(linkDocOf(ab)).toMatchObject({ type: 'im', label: 'Canal · reçu · « On se voit à 18h ? »' });
      for (const id of ['ba', 'blank']) {
        const d = (await base.get(IMPORTED_LINKS, id))!;
        expect('label' in d).toBe(false);
        expect('label' in linkRowOf(d as { id: string })).toBe(false);
        expect(linkDocOf(d)).toMatchObject({ type: 'im', label: null });
      }
    });
  });

  it('the links\' text index reads their label too, and is rebuilt once for it over an index made before', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]] });
      // An index of contract 1: the body only
      await base.ensureCollection(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
      await base.ensureTextIndex(IMPORTED_LINKS, IMPORTED_TEXT, ['properties.body']);
      const phases: string[] = [];
      await writeRows(base, { links: [[{ id: 'ab', fromId: 'a', toId: 'b', at: 1, label: 'rendez-vous gare', properties: { body: 'texte' } }]] }, {
        searchable: { links: ['properties.body'] },
        onProgress: (p) => phases.push(p.phase),
      });
      expect(phases).toContain('index');
      expect((await base.search(IMPORTED_LINKS, IMPORTED_TEXT, 'gare', { limit: 5 })).docs.map((d) => d.id)).toEqual(['ab']);
      expect((await base.search(IMPORTED_LINKS, IMPORTED_TEXT, 'texte', { limit: 5 })).docs.map((d) => d.id)).toEqual(['ab']);
    });
  });
});

describe('writeRows: contract 3 (an element\'s `of`, a link\'s `geo`)', () => {
  it('writes and reads back the device of a position and the place of a link, the links with a place on their own index', async () => {
    await withBase(async (base) => {
      const elements: LakeElementRow[] = [
        { id: 'dev', label: 'Téléphone' },
        { id: 'p', label: 'Correspondant' },
        { id: 'fix', label: 'GPS', canvas: false, geo: { lat: 48.85, lng: 2.35 }, t: 1000, of: 'dev' },
      ];
      const links: LakeLinkRow[] = [
        { id: 'm1', fromId: 'dev', toId: 'p', at: 1000, type: 'message', geo: { lat: 48.851, lng: 2.351 } },
        { id: 'm2', fromId: 'dev', toId: 'p', at: 2000, type: 'message' },
      ];
      await writeRows(base, { elements: [elements], links: [links] }, { scope: 's' });
      expect(await base.get(IMPORTED_ELEMENTS, 'fix')).toMatchObject({ of: 'dev' });
      expect(linkRowOf((await base.get(IMPORTED_LINKS, 'm1')) as never)).toMatchObject({ geo: { lat: 48.851, lng: 2.351 } });
      expect(linkRowOf((await base.get(IMPORTED_LINKS, 'm2')) as never)).not.toHaveProperty('geo');
      const world = { minX: -180, minY: -90, maxX: 180, maxY: 90 };
      expect((await base.gridCount(IMPORTED_LINKS, LINK_GEO_INDEX, world, { cols: 1, rows: 1 })).total).toBe(1);
    });
  });

  it('a link that lasted (contract 12): its end written and read back, never before its start; its other end read over that period, both bounds included', async () => {
    await withBase(async (base) => {
      const at = Date.UTC(2026, 10, 15, 3, 26, 16);
      const end = Date.UTC(2026, 10, 15, 3, 29, 0);
      await writeRows(base, {
        elements: [[{ id: 'tel', label: 'Ligne' }, { id: 'cell', label: 'Cellule', canvas: false }, { id: 'p', label: 'Correspondant' }]],
        links: [[
          { id: 'pass', fromId: 'tel', toId: 'cell', at, end, type: 'cell' },
          { id: 'odd', fromId: 'tel', toId: 'cell', at, end: at - 1, type: 'cell' },
          // Calls: at the start, at the end, just before, the same day hours later
          { id: 'c1', fromId: 'tel', toId: 'p', at, type: 'call' },
          { id: 'c2', fromId: 'p', toId: 'tel', at: end, type: 'call' },
          { id: 'c0', fromId: 'tel', toId: 'p', at: at - 1, type: 'call' },
          { id: 'c3', fromId: 'tel', toId: 'p', at: end + 3 * 3_600_000, type: 'call' },
        ]],
      });
      const [pass, odd] = await base.getMany(IMPORTED_LINKS, ['pass', 'odd']);
      expect(linkRowOf(pass as never)).toMatchObject({ at, end });
      expect(linkRowOf(odd as never)).not.toHaveProperty('end');
      expect(linkDocOf(pass as never).end?.getTime()).toBe(end);
      const over = await importedLinksBetween(base as never, 'tel', 'p', 50, null, [at, end]);
      expect(over.map((l) => l.id)).toEqual(['c1', 'c2']);
      expect(await importedLinksBetween(base as never, 'tel', 'p', 50)).toHaveLength(4);
    });
  });
});

describe('a tag renamed in the DataLake, as a rule', () => {
  it('a row written after under the old name takes the new one; a rename back drops the rule', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [[{ id: 'a', label: 'A', kind: 'handle' }]] }, { scope: 's1' });
      await writeTagRenames(base, withRename({}, 'handle', 'Compte'));
      expect(await readTagRenames(base)).toEqual({ handle: 'Compte' });
      // Another device, then a re-analysis of the first: the old name in, the new one written
      await writeRows(base, { elements: [[{ id: 'b', label: 'B', kind: 'handle' }, { id: 'c', label: 'C', kind: 'app' }]] }, { scope: 's2' });
      expect((await base.get(IMPORTED_ELEMENTS, 'b'))?.kind).toBe('Compte');
      expect((await base.get(IMPORTED_ELEMENTS, 'c'))?.kind).toBe('app');
      // Renamed again: the old name follows to the last one
      const twice = withRename(await readTagRenames(base), 'Compte', 'Identifiant');
      expect(twice).toEqual({ handle: 'Identifiant', Compte: 'Identifiant' });
      // Renamed back to its first name: no loop, the writer's name kept
      expect(withRename(twice, 'Identifiant', 'handle')).toEqual({ Compte: 'handle', Identifiant: 'handle' });
      await writeTagRenames(base, {});
      expect(await readTagRenames(base)).toEqual({});
      expect(renamedTag({}, 'handle')).toBe('handle');
    });
  });
});
