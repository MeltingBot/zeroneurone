// The DataLake read for the plugin API (dataLakeReads.ts), on a real
// NeuroneDB base filled by writeRows. The engine runs in-process on a memory
// directory, taken from the NeuroneDB checkout next to this copy (test only).
import { describe, it, expect } from 'vitest';
import { contactsOf, countRows, getRows, inArea, inPeriod, linkHistogram, linksBetween, searchRows } from './dataLakeReads';
import { writeRows, type LakeElementRow, type LakeLinkRow } from './dataLakeWrite';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { IMPORTED_EDGES, IMPORTED_ELEMENTS, IMPORTED_LINKS, TIME_ORDER_INDEX } from '../db/importedData';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
type TestBase = NeuroneDBHandle & { close(): void };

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

const T0 = Date.UTC(2026, 0, 1);
const MIN = 60_000;

/** `n` messages between a and b, one a minute, alternating directions, in a scrambled order; a loop on a; a link to c. */
function thread(n: number): { elements: LakeElementRow[]; links: LakeLinkRow[] } {
  const links: LakeLinkRow[] = [];
  for (let i = 0; i < n; i++) {
    const k = (i * 7919) % n;
    links.push({ id: `m${String(k).padStart(5, '0')}`, fromId: k % 2 ? 'b' : 'a', toId: k % 2 ? 'a' : 'b', at: T0 + k * MIN, type: k % 3 === 0 ? 'call' : 'im', properties: { body: `texte ${k}` } });
  }
  links.push({ id: 'loop', fromId: 'a', toId: 'a', at: T0 - MIN }, { id: 'ac', fromId: 'a', toId: 'c', at: T0 - 2 * MIN });
  return {
    elements: [
      { id: 'a', label: 'Alice', kind: 'person', geo: { lat: 45.76, lng: 4.83 }, t: T0 },
      { id: 'b', label: 'Bruno', kind: 'person', geo: { lat: 48.85, lng: 2.35 }, t: T0 + 10 * MIN },
      { id: 'c', label: 'Cara', kind: 'place', geo: { lat: 45.75, lng: 4.85 }, t: T0 + 20 * MIN, canvas: false },
    ],
    links,
  };
}

describe('linksBetween: the oldest first, in time order', () => {
  it('reads past one page by halving the window, loops and other ends left out, truncated when there are more', async () => {
    await withBase(async (base) => {
      const t = thread(2500);
      await writeRows(base, { elements: [t.elements], links: [t.links] }, { scope: 's' });
      const r = await linksBetween(base, 'a', 'b', { limit: 1200 });
      expect(r.truncated).toBe(true);
      expect(r.links).toHaveLength(1200);
      expect(r.links.map((l) => l.at)).toEqual(Array.from({ length: 1200 }, (_, i) => T0 + i * MIN));
      expect(r.links[1]).toMatchObject({ fromId: 'b', toId: 'a', type: 'im', properties: { body: 'texte 1' } });
      // Contract 2: the scope it was written in comes back
      expect(r.links[0]).toMatchObject({ scope: 's' });
      // Both ways round, the same links
      expect((await linksBetween(base, 'b', 'a', { limit: 3 })).links.map((l) => l.id)).toEqual(['m00000', 'm00001', 'm00002']);
      const all = await linksBetween(base, 'a', 'b', { limit: 5000 });
      expect(all).toMatchObject({ truncated: false });
      expect(all.links).toHaveLength(2500);
    });
  });

  it('a period and types narrow it; undated links come last, without a period only', async () => {
    await withBase(async (base) => {
      const t = thread(30);
      t.links.push({ id: 'nodate', fromId: 'a', toId: 'b', type: 'im' });
      await writeRows(base, { elements: [t.elements], links: [t.links] });
      const calls = await linksBetween(base, 'a', 'b', { limit: 100, types: ['call'] });
      expect(calls.links.map((l) => l.at)).toEqual(Array.from({ length: 10 }, (_, i) => T0 + i * 3 * MIN));
      const p = await linksBetween(base, 'a', 'b', { limit: 100, period: [T0 + 10 * MIN, T0 + 12 * MIN] });
      expect(p.links.map((l) => l.id)).toEqual(['m00010', 'm00011', 'm00012']);
      const every = await linksBetween(base, 'a', 'b', { limit: 100 });
      expect(every.links.at(-1)!.id).toBe('nodate');
      expect(every.links).toHaveLength(31);
      expect(await linksBetween(base, 'a', 'a', { limit: 10 })).toEqual({ links: [], truncated: false, next: null });
    });
  });
});

describe('contract 5: pages by a cursor', () => {
  it('linksBetween pages past links of one millisecond, each once, in date then id order, types filtered', async () => {
    await withBase(async (base) => {
      // A source dated to the second: seven messages and two calls at T0, then two after
      const links: LakeLinkRow[] = [
        ...Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, fromId: i % 2 ? 'b' : 'a', toId: i % 2 ? 'a' : 'b', at: T0, type: i < 7 ? 'im' : 'call' })),
        { id: 'later', fromId: 'a', toId: 'b', at: T0 + 1000, type: 'im' },
        { id: 'nodate', fromId: 'b', toId: 'a', type: 'im' },
      ];
      await writeRows(base, { elements: [thread(0).elements], links: [links] });
      for (const types of [undefined, ['im']]) {
        const read: string[] = [];
        let after: { at: number | null; id: string } | undefined;
        for (let pages = 0; pages < 20; pages++) {
          const page = await linksBetween(base, 'a', 'b', { limit: 2, ...(types ? { types } : {}), ...(after ? { after } : {}) });
          read.push(...page.links.map((l) => l.id));
          expect(page.truncated).toBe(page.next !== null);
          if (page.next === null) break;
          after = page.next;
        }
        const ims = ['s0', 's1', 's2', 's3', 's4', 's5', 's6'];
        expect(read).toEqual(types ? [...ims, 'later', 'nodate'] : [...ims, 's7', 's8', 'later', 'nodate']);
      }
    });
  });

  it('inPeriod gives the oldest first, then the next page from its cursor', async () => {
    await withBase(async (base) => {
      const t = thread(10);
      await writeRows(base, { elements: [t.elements], links: [t.links] });
      const span: [number, number] = [T0 - 5 * MIN, T0 + 9 * MIN];
      const first = await inPeriod(base, 'links', span, { limit: 4 });
      expect(first.docs.map((d) => d.id)).toEqual(['ac', 'loop', 'm00000', 'm00001']);
      expect(first).toMatchObject({ truncated: true, next: expect.any(String) });
      const rest = await inPeriod(base, 'links', span, { limit: 100, after: first.next });
      expect(rest.docs.map((d) => d.id)).toEqual(['m00002', 'm00003', 'm00004', 'm00005', 'm00006', 'm00007', 'm00008', 'm00009']);
      expect(rest).toMatchObject({ truncated: false, next: null });
      // Elements too, by their date
      expect((await inPeriod(base, 'elements', [T0 - 5 * MIN, T0 + 30 * MIN], { limit: 2 })).docs.map((d) => d.id)).toEqual(['a', 'b']);
    });
  });

  it('inPeriod on a DataLake made before its date index: built once, then read in order', async () => {
    await withBase(async (base) => {
      // Rows written straight into the engine, as a DataLake of before contract 5 (no TIME_ORDER_INDEX)
      await base.ensureCollection(IMPORTED_ELEMENTS);
      await base.ensureCollection(IMPORTED_LINKS, { edges: IMPORTED_EDGES });
      await base.putMany(IMPORTED_ELEMENTS, [{ id: 'y', label: 'Y', t: T0 + 2 * MIN }, { id: 'x', label: 'X', t: T0 + MIN }, { id: 'z', label: 'Z', t: T0 + 3 * MIN }] as never);
      await base.putMany(IMPORTED_LINKS, [{ id: 'l2', fromId: 'x', toId: 'y', at: T0 + 2 * MIN, t: T0 + 2 * MIN }, { id: 'l1', fromId: 'x', toId: 'z', at: T0 + MIN, t: T0 + MIN }] as never);
      await base.flush();
      const declared = async () => (await base.collections()).filter((c) => c.indexes.some((x) => x.kind === 'interval' && x.name === TIME_ORDER_INDEX)).map((c) => c.name).sort();
      expect(await declared()).toEqual([]);
      const span: [number, number] = [T0, T0 + 10 * MIN];
      expect((await inPeriod(base, 'elements', span, { limit: 2 })).docs.map((d) => d.id)).toEqual(['x', 'y']);
      expect((await inPeriod(base, 'links', span, { limit: 10 })).docs.map((d) => d.id)).toEqual(['l1', 'l2']);
      expect(await declared()).toEqual([IMPORTED_ELEMENTS, IMPORTED_LINKS].sort());
    });
  });
});

describe('counts, periods, areas, search', () => {
  it('counts by scope and kind', async () => {
    await withBase(async (base) => {
      const t = thread(10);
      await writeRows(base, { elements: [t.elements.slice(0, 2)], links: [t.links.slice(0, 4)] }, { scope: 'one' });
      await writeRows(base, { elements: [t.elements.slice(2)] }, { scope: 'two' });
      expect(await countRows(base)).toEqual({ elements: 3, links: 4 });
      expect(await countRows(base, { scope: 'one' })).toEqual({ elements: 2, links: 4 });
      expect(await countRows(base, { scope: 'two' })).toEqual({ elements: 1, links: 0 });
      expect(await countRows(base, { kind: 'person' })).toEqual({ elements: 2, links: 4 });
      expect(await countRows(base, { scope: 'one', kind: 'place' })).toEqual({ elements: 0, links: 4 });
    });
  });

  it('reads a period, an area (kind and period filtered) and the histogram of an element', async () => {
    await withBase(async (base) => {
      const t = thread(10);
      await writeRows(base, { elements: [t.elements], links: [t.links] });
      const items = await inPeriod(base, 'links', [T0, T0 + 4 * MIN], { limit: 3 });
      expect(items.truncated).toBe(true);
      expect(items.docs).toHaveLength(3);
      const lyon = { minLng: 4.7, minLat: 45.7, maxLng: 4.9, maxLat: 45.8 };
      expect((await inArea(base, lyon, { limit: 10 })).docs.map((d) => d.id).sort()).toEqual(['a', 'c']);
      const place = await inArea(base, lyon, { limit: 10, kind: 'place' });
      expect(place.docs).toEqual([expect.objectContaining({ id: 'c', canvas: false })]);
      expect((await inArea(base, lyon, { limit: 10, period: [T0 + 15 * MIN, T0 + 30 * MIN] })).docs.map((d) => d.id)).toEqual(['c']);
      const h = await linkHistogram(base, 'b', 2);
      expect(h!.counts.reduce((x, y) => x + y, 0)).toBe(10);
      expect(await linkHistogram(base, 'nobody', 2)).toBeNull();
    });
  });

  it('searches elements, and links once a writer made their properties searchable', async () => {
    await withBase(async (base) => {
      const t = thread(5);
      await writeRows(base, { elements: [t.elements], links: [t.links] });
      expect((await searchRows(base, 'bruno')).hits.map((h) => h.id)).toEqual(['b']);
      expect(await searchRows(base, 'texte', { in: 'links' })).toEqual({ hits: [], next: null });
      await writeRows(base, { links: [t.links] }, { searchable: { links: ['properties.body'] } });
      const page = await searchRows(base, 'texte 3', { in: 'links', limit: 5 });
      expect(page.hits[0]).toMatchObject({ id: 'm00003', fromId: 'b', toId: 'a' });
    });
  });
});

describe('contract 6: rows by id, contacts', () => {
  it('get gives elements or links in the order asked, null for one not there', async () => {
    await withBase(async (base) => {
      expect(await getRows(base, ['a'])).toEqual([null]);
      const t = thread(4);
      await writeRows(base, { elements: [t.elements], links: [t.links] }, { scope: 's' });
      const rows = await getRows(base, ['c', 'nope', 'a']);
      expect(rows.map((r) => r?.id ?? null)).toEqual(['c', null, 'a']);
      expect(rows[2]).toMatchObject({ label: 'Alice', kind: 'person', geo: { lat: 45.76, lng: 4.83 }, scope: 's' });
      const links = await getRows(base, ['ac', 'm00001'], { in: 'links' });
      expect(links[0]).toMatchObject({ fromId: 'a', toId: 'c' });
      expect(links[1]).toMatchObject({ fromId: 'b', toId: 'a', type: 'im' });
      expect(await getRows(base, [])).toEqual([]);
    });
  });

  it('contacts: most links first, both directions then each, a period narrows them', async () => {
    await withBase(async (base) => {
      expect(await contactsOf(base, 'a', { limit: 10 })).toEqual({ contacts: [], total: 0 });
      const t = thread(6);
      await writeRows(base, { elements: [t.elements], links: [t.links] });
      const r = await contactsOf(base, 'a', { limit: 10 });
      // A loop makes the element its own contact, as in the DataLake panel
      expect(r.total).toBe(3);
      expect(r.contacts.map((c) => c.id)).toEqual(['b', 'a', 'c']);
      // m0, m2, m4 from a; m1, m3, m5 to a
      expect(r.contacts[0]).toMatchObject({ label: 'Bruno', kind: 'person', count: 6, first: T0, last: T0 + 5 * MIN, out: { count: 3, first: T0, last: T0 + 4 * MIN }, in: { count: 3, first: T0 + MIN, last: T0 + 5 * MIN } });
      expect(r.contacts[2]).toMatchObject({ label: 'Cara', count: 1, out: { count: 1 }, in: { count: 0, first: null, last: null } });
      const first = await contactsOf(base, 'a', { limit: 1 });
      expect(first).toMatchObject({ total: 3, contacts: [{ id: 'b' }] });
      const p = await contactsOf(base, 'a', { limit: 10, period: [T0, T0 + 2 * MIN] });
      expect(p.contacts).toHaveLength(1);
      expect(p.contacts[0]).toMatchObject({ id: 'b', count: 3 });
    });
  });
});
