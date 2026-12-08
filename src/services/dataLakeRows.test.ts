// The DataLake's matrix read page by page from a real engine (NeuroneDB
// checkout next to this copy, test only): every row once in the order of the
// ids, the columns kept in place while pages come and go, a window of pages
// bounded both ways, the search paged by its cursor, and rows copied into the
// working graph without any link.
import { DOSSIER_LAKE } from '../utils/dataLakeTarget';
import { describe, it, expect } from 'vitest';
import { addRowsToGraph, cellText, propertiesLine, varyingKeys, emptyWindow, gridPositions, pageAbove, pageBelow, propertyKeys, readRows, rowOf, windowRows, windowStart, withPage, type DataLakeRow, type RowWindow, type RowsStore } from './dataLakeRows';
import { importedIdOf } from './importedPromotion';
import { IMPORTED_EDGES, IMPORTED_ELEMENTS, IMPORTED_LINKS, IMPORTED_TEXT } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

const pad = (i: number) => String(i).padStart(3, '0');

/** 25 subscribers (ids s000…s024), a property met from the 11th on, links between the first ones. */
async function base(): Promise<NeuroneDBHandle & { close(): void }> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<NeuroneDBHandle & { close(): void }> } }, { MemoryDir: new () => unknown }];
  const b = await Engine.open(new MemoryDir());
  await b.ensureCollection(IMPORTED_ELEMENTS);
  await b.ensureTextIndex(IMPORTED_ELEMENTS, IMPORTED_TEXT, ['label', 'properties.ville']);
  // Written out of order: the scan reads them in the order of the ids
  const docs = Array.from({ length: 25 }, (_, i) => ({
    id: `s${pad(i)}`,
    label: `Abonné ${i}`,
    kind: 'abonne',
    position: { x: i * 10, y: 0 },
    ...(i === 3 ? { geo: { lat: 48.1, lng: -1.68 } } : {}),
    properties: { ville: ['Lyon', 'Lille', 'Brest'][i % 3], n: i, ...(i >= 10 ? { operateur: 'X' } : {}) },
  })).reverse();
  await b.putMany(IMPORTED_ELEMENTS, docs);
  const ln = await b.bulkLoad(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
  await ln.add([{ id: 'c1', fromId: 's000', toId: 's001', at: 1 }, { id: 'c2', fromId: 's001', toId: 's002', at: 2 }]);
  await ln.commit();
  return b;
}

/** The dossier store's two creation actions, recorded in memory. */
function memoryStore(): RowsStore {
  const store: RowsStore = {
    elements: [],
    currentDossier: { id: 'd1' },
    pasteElements: (elements, links) => {
      expect(links).toEqual([]);
      store.elements = [...store.elements, ...elements];
    },
  };
  return store;
}

const row = (id: string, properties: Record<string, unknown> = {}): DataLakeRow => ({ id, label: id, kind: null, geo: null, properties, source: null, notes: null });

describe('the DataLake matrix, read page by page', () => {
  it('reads every element once, in the order of the ids, from cursor to cursor', async () => {
    const b = await base();
    const seen: string[] = [];
    let after: string | null = null;
    let pages = 0;
    do {
      const page: { rows: DataLakeRow[]; next: string | null } = await readRows(b, '', after, 10);
      seen.push(...page.rows.map((r) => r.id));
      after = page.next;
      pages++;
    } while (after !== null && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(Array.from({ length: 25 }, (_, i) => `s${pad(i)}`));
    b.close();
  });

  it('a row: label, kind, place on the map, properties', async () => {
    const b = await base();
    const { rows } = await readRows(b, '', null, 5);
    expect(rows[3]).toEqual({ id: 's003', label: 'Abonné 3', kind: 'abonne', geo: { lat: 48.1, lng: -1.68 }, properties: { ville: 'Lyon', n: 3 }, source: null, notes: null });
    expect(rows[0]!.geo).toBeNull();
    expect(rowOf({ id: 'x' })).toEqual({ id: 'x', label: 'x', kind: null, geo: null, properties: {}, source: null, notes: null });
    b.close();
  });

  it('searches the text index, the last word as a beginning, paged by its cursor', async () => {
    const b = await base();
    expect((await readRows(b, 'Abonné 12', null)).rows.map((r) => r.label)).toEqual(['Abonné 12']);
    // Lille: 8 subscribers (1, 4, … 22), read 3 by 3
    const ids: string[] = [];
    let after: string | null = null;
    let n = 0;
    do {
      const page: { rows: DataLakeRow[]; next: string | null } = await readRows(b, 'lil', after, 3);
      ids.push(...page.rows.map((r) => r.id));
      after = page.next;
      n++;
    } while (after !== null && n < 10);
    expect(ids.sort()).toEqual([1, 4, 7, 10, 13, 16, 19, 22].map((i) => `s${pad(i)}`));
    expect(n).toBeGreaterThanOrEqual(3);
    expect((await readRows(b, 'personne', null)).rows).toEqual([]);
    b.close();
  });

  it('keeps the columns in place: the keys met first stay first, a new one comes last', async () => {
    const b = await base();
    const first = await readRows(b, '', null, 10);
    const k1 = propertyKeys([], first.rows);
    expect(k1).toEqual(['ville', 'n']);
    expect(propertyKeys(k1, first.rows)).toBe(k1);
    const second = await readRows(b, '', first.next, 10);
    expect(propertyKeys(k1, second.rows)).toEqual(['ville', 'n', 'operateur']);
    // The origin's key is never a column; past the cap, nothing more
    expect(propertyKeys([], [row('a', { DataLake: 'x', b: 1 })])).toEqual(['b']);
    expect(propertyKeys(['a'], [row('a', { b: 1 })], 1)).toEqual(['a']);
    b.close();
  });

  it('shows a value as text', () => {
    expect([cellText(null), cellText(undefined), cellText(3), cellText('x'), cellText([1, 'a']), cellText({ a: 1 })]).toEqual(['', '', '3', 'x', '1, a', '{"a":1}']);
  });
});

describe('the window of pages kept', () => {
  const page = (k: number, last = false) => ({ rows: [row(`p${k}a`), row(`p${k}b`)], next: last ? null : `after-p${k}` });

  it('adds pages below, drops those above past the bound, and reads them again from their cursor', () => {
    let w: RowWindow = emptyWindow();
    const shifts: number[] = [];
    for (let k = 0; k < 4; k++) {
      expect(pageBelow(w)).toBe(k);
      const r = withPage(w, k, page(k), 3);
      w = r.window;
      shifts.push(r.shift);
    }
    // Three pages kept: page 0 dropped when page 3 came, the scroll moved up by its two rows
    expect(shifts).toEqual([0, 0, 0, -2]);
    expect([w.first, windowStart(w), windowRows(w).map((r) => r.id)]).toEqual([1, 2, ['p1a', 'p1b', 'p2a', 'p2b', 'p3a', 'p3b']]);
    expect(w.cursors).toEqual([null, 'after-p0', 'after-p1', 'after-p2', 'after-p3']);
    // Back up: page 0 read again from its cursor (null), the last page dropped
    expect(pageAbove(w)).toBe(0);
    const up = withPage(w, 0, page(0), 3);
    expect([up.shift, windowStart(up.window)]).toEqual([2, 0]);
    expect(windowRows(up.window).map((r) => r.id)).toEqual(['p0a', 'p0b', 'p1a', 'p1b', 'p2a', 'p2b']);
    expect(pageAbove(up.window)).toBeNull();
    // Below again: page 3, whose cursor is known
    expect(pageBelow(up.window)).toBe(3);
    expect(up.window.cursors[3]).toBe('after-p2');
  });

  it('stops at the last page, and ignores a page read for a window since moved', () => {
    let w = withPage(emptyWindow(), 0, page(0)).window;
    w = withPage(w, 1, page(1, true)).window;
    expect(w.lastPage).toBe(1);
    expect(pageBelow(w)).toBeNull();
    expect(withPage(w, 5, page(5))).toEqual({ window: w, shift: 0 });
  });
});

describe('rows added to the working graph', () => {
  it('copies the elements only, with properties, place and origin, once each; no link although the mass has some', async () => {
    const b = await base();
    const store = memoryStore();
    const { rows } = await readRows(b, '', null, 4);
    const made = addRowsToGraph(store, DOSSIER_LAKE, [rows[0]!, rows[1]!, rows[3]!, rows[1]!], { x: 0, y: 0 }, (tag) => (tag === 'abonne' ? { color: '#123456' } : {}));
    expect(made.map((e) => [e.label, importedIdOf(e, DOSSIER_LAKE)])).toEqual([['Abonné 0', 's000'], ['Abonné 1', 's001'], ['Abonné 3', 's003']]);
    expect(made[2]!.geo).toEqual({ type: 'point', lat: 48.1, lng: -1.68 });
    expect(made[2]!.properties).toEqual([
      { key: 'DataLake', value: 's003', type: 'text' },
      { key: 'ville', value: 'Lyon', type: 'text' },
      { key: 'n', value: 3, type: 'number' },
    ]);
    // Their tag in the DataLake, with its look
    expect(made[2]!.tags).toEqual(['abonne']);
    expect(made[2]!.visual.color).toBe('#123456');
    // Already there: not copied again
    const again = addRowsToGraph(store, DOSSIER_LAKE, rows, { x: 0, y: 0 });
    expect(again.map((e) => importedIdOf(e, DOSSIER_LAKE))).toEqual(['s002']);
    expect(store.elements).toHaveLength(4);
    b.close();
  });

  it("keeps a referential's copies apart from the dossier's: same row id, two copies, each naming its DataLake", async () => {
    const b = await base();
    const store = memoryStore();
    const { rows } = await readRows(b, '', null, 2);
    const ref = { kind: 'referential' as const, id: 'r1' };
    addRowsToGraph(store, DOSSIER_LAKE, [rows[0]!], { x: 0, y: 0 });
    // The dossier's copy of s000 is no copy of the referential's s000
    const fromRef = addRowsToGraph(store, ref, rows, { x: 0, y: 0 });
    expect(fromRef.map((e) => importedIdOf(e, ref))).toEqual(['s000', 's001']);
    expect(fromRef[0]!.properties.slice(0, 2)).toEqual([
      { key: 'DataLake', value: 's000', type: 'text' },
      { key: 'DataLakeRef', value: 'r1', type: 'text' },
    ]);
    expect(fromRef.map((e) => importedIdOf(e, DOSSIER_LAKE))).toEqual([null, null]);
    expect(importedIdOf(fromRef[0]!, { kind: 'referential', id: 'r2' })).toBeNull();
    // Each DataLake's copy reused, not copied again
    expect(addRowsToGraph(store, ref, rows, { x: 0, y: 0 })).toEqual([]);
    expect(addRowsToGraph(store, DOSSIER_LAKE, rows, { x: 0, y: 0 }).map((e) => importedIdOf(e, DOSSIER_LAKE))).toEqual(['s001']);
    b.close();
  });

  it('lays them on a grid centred on the point, without two at the same place', () => {
    const at = gridPositions({ x: 100, y: 100 }, 5);
    expect(new Set(at.map((p) => `${p.x},${p.y}`)).size).toBe(5);
    const xs = at.map((p) => p.x);
    expect(Math.min(...xs) + Math.max(...xs)).toBe(200);
    expect(gridPositions({ x: 0, y: 0 }, 1)).toEqual([{ x: 0, y: 0 }]);
  });
});

const stackRow = (id: string, properties: Record<string, unknown>): DataLakeRow => ({ id, label: 'Support 1', kind: null, geo: { lat: 47, lng: -1 }, properties, source: null, notes: null });

describe('rows stacked at one place, told apart', () => {
  it('shows what differs between them, not what they share', () => {
    const rows = [
      stackRow('a', { support: 'S1', operateur: 'ORANGE', systeme: 'LTE 800', commune: 'Nantes' }),
      stackRow('b', { support: 'S1', operateur: 'SFR', systeme: 'LTE 800', commune: 'Nantes' }),
      stackRow('c', { support: 'S1', operateur: 'SFR', systeme: 'GSM 900', commune: 'Nantes', azimut: 120 }),
    ];
    const keys = varyingKeys(rows);
    expect(keys).toEqual(['operateur', 'systeme', 'azimut']);
    expect(rows.map((r) => propertiesLine(r, keys))).toEqual(['ORANGE · LTE 800', 'SFR · LTE 800', 'SFR · GSM 900 · 120']);
  });

  it('one row: all of its properties, four at most', () => {
    const one = stackRow('a', { a: 1, b: 2, c: 3, d: 4, e: 5 });
    expect(propertiesLine(one, varyingKeys([one]))).toBe('1 · 2 · 3 · 4');
  });
});
