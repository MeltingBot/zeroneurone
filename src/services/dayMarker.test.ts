// Calendar days and instants of a DataLake, told by the marker stored beside the
// time field (utils/dayStamp.ts), never by its value: written by the plugins'
// API, read back, completed, corrected, re-dated, listed on the timeline and
// read by the query. Run in several time zones (the TZ of the test run).
import { describe, it, expect } from 'vitest';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../db/importedData';
import { writeRows, completed, type LakeElementRow, type LakeLinkRow, type RowsBase } from './dataLakeWrite';
import { elementRowOf, linkRowOf } from './dataLakeReads';
import { corrected, keepCorrections, type Doc } from './dataLakeEdit';
import { dateDataLake } from './dataLakeDating';
import { timeItems } from './dataLakeTime';
import { actionRowOfLink } from './dataLakeRowActions';
import { linkDocOf } from './importedPromotion';
import { queryElementOf } from './query/ndb/imported';
import { queryLinkOf } from './query/ndb/importedLinks';
import { dateOfTime, formatTime } from '../utils/dayStamp';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;
type TestBase = RowsBase & { close(): void; get(c: string, id: string): Promise<Record<string, unknown> | null> };

async function withBase(fn: (base: TestBase) => Promise<void>): Promise<void> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<never> } }, { MemoryDir: new () => unknown }];
  const base = (await Engine.open(new MemoryDir(), { key: null, deltaMaxRows: 5000 })) as TestBase;
  try {
    await fn(base);
  } finally {
    base.close();
  }
}

const MIDNIGHT = Date.UTC(1987, 10, 19);
const elements: LakeElementRow[] = [
  { id: 'jour', label: 'Jour', t: MIDNIGHT, tDay: true },
  { id: 'instant', label: 'Instant a minuit UTC', t: MIDNIGHT },
  { id: 'heure', label: 'Instant', t: MIDNIGHT + 3_600_000 },
];
const links: LakeLinkRow[] = [
  { id: 'lj', fromId: 'jour', toId: 'instant', at: MIDNIGHT, atDay: true },
  { id: 'li', fromId: 'instant', toId: 'heure', at: MIDNIGHT },
];

describe('rows written with the marker, read back, listed', () => {
  it('stores a marker only when given, with its date, and gives it back; an instant at 00:00:00.000 UTC stays an instant', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [elements], links: [links] });
      const jour = (await base.get(IMPORTED_ELEMENTS, 'jour'))!;
      const instant = (await base.get(IMPORTED_ELEMENTS, 'instant'))!;
      expect(jour).toMatchObject({ t: MIDNIGHT, tDay: true });
      expect(instant.t).toBe(MIDNIGHT);
      expect(instant).not.toHaveProperty('tDay');
      expect(elementRowOf(jour as never)).toMatchObject({ t: MIDNIGHT, tDay: true });
      expect(elementRowOf(instant as never)).not.toHaveProperty('tDay');
      const lj = (await base.get(IMPORTED_LINKS, 'lj'))!;
      const li = (await base.get(IMPORTED_LINKS, 'li'))!;
      expect(lj).toMatchObject({ at: MIDNIGHT, t: MIDNIGHT, atDay: true });
      expect(li).not.toHaveProperty('atDay');
      expect(linkRowOf(lj as never)).toMatchObject({ at: MIDNIGHT, atDay: true });
      expect(linkRowOf(li as never)).not.toHaveProperty('atDay');
      // A marker without a date is not written
      await writeRows(base, { elements: [[{ id: 'sans', label: 'Sans date', tDay: true }]] });
      expect(await base.get(IMPORTED_ELEMENTS, 'sans')).not.toHaveProperty('tDay');
    });
  });

  it('the timeline lists each item with its kind of date', async () => {
    await withBase(async (base) => {
      await writeRows(base, { elements: [elements], links: [links] });
      const span: [number, number] = [MIDNIGHT - 1000, MIDNIGHT + 10_000_000];
      const { items } = await timeItems(base as never, 'elements', span, 10);
      expect(Object.fromEntries(items.map((i) => [i.id, i.day]))).toEqual({ jour: true, instant: false, heure: false });
      const { items: ls } = await timeItems(base as never, 'links', span, 10);
      expect(Object.fromEntries(ls.map((i) => [i.id, i.day]))).toEqual({ lj: true, li: false });
    });
  });
});

describe('a date filled in comes with its marker, never a marker alone', () => {
  it('completes an element lacking a date with the date and its marker; one with a date keeps both', () => {
    const lacking = { id: 'a', label: 'A' };
    expect(completed(lacking, { id: 'a', label: 'A', t: MIDNIGHT, tDay: true }, ['t'])).toMatchObject({ t: MIDNIGHT, tDay: true });
    expect(completed(lacking, { id: 'a', label: 'A', t: MIDNIGHT }, ['t'])).not.toHaveProperty('tDay');
    // An instant already there is never given the marker of the written day
    const had = { id: 'a', label: 'A', t: MIDNIGHT };
    expect(completed(had, { id: 'a', label: 'A', t: MIDNIGHT, tDay: true }, ['t'])).toBeNull();
    const link = completed({ id: 'l' }, { id: 'l', at: MIDNIGHT, t: MIDNIGHT, atDay: true }, ['at', 't']);
    expect(link).toMatchObject({ at: MIDNIGHT, t: MIDNIGHT, atDay: true });
  });

  it('a corrected date keeps its own marker over a re-analysis, and the writer\'s date is the value of origin', () => {
    const old: Doc = { id: 'a', label: 'A', t: MIDNIGHT, tDay: true };
    // The analyst typed an instant: t changes and the marker goes with it
    const edited = corrected(old, new Map<string, unknown>([['t', MIDNIGHT + 5_000], ['tDay', undefined]]), 1);
    expect(edited.t).toBe(MIDNIGHT + 5_000);
    expect(edited).not.toHaveProperty('tDay');
    // The writer sends the day again: the corrected instant stays, unmarked
    const next = keepCorrections(edited, { id: 'a', label: 'A', t: MIDNIGHT, tDay: true }, { id: 'a', label: 'A', t: MIDNIGHT, tDay: true }, false);
    expect(next.t).toBe(MIDNIGHT + 5_000);
    expect(next).not.toHaveProperty('tDay');
    // An instant corrected while the writer sends a day, with no trace on the marker: still unmarked
    const instant: Doc = { id: 'b', label: 'B', t: MIDNIGHT };
    const typed = corrected(instant, new Map<string, unknown>([['t', MIDNIGHT + 9_000], ['tDay', undefined]]), 1);
    const again = keepCorrections(typed, { id: 'b', label: 'B', t: MIDNIGHT, tDay: true }, { id: 'b', label: 'B', t: MIDNIGHT, tDay: true }, false);
    expect(again).not.toHaveProperty('tDay');
  });
});

describe('dating from a property', () => {
  it('writes the marker with the date, and gives it to a row dated before the markers', async () => {
    await withBase(async (base) => {
      await base.ensureCollection(IMPORTED_ELEMENTS);
      await base.putMany(IMPORTED_ELEMENTS, [
        { id: 'j', label: 'J', position: { x: 0, y: 0 }, properties: { d: '19/11/1987' } },
        { id: 'i', label: 'I', position: { x: 1, y: 0 }, properties: { d: '1987-11-19T00:00:00Z' } },
        // Dated before the markers: the same day, no marker
        { id: 'old', label: 'O', position: { x: 2, y: 0 }, t: MIDNIGHT, properties: { d: '19/11/1987' } },
      ] as never);
      expect(await dateDataLake(base as never, 'd')).toBe(3);
      expect(await base.get(IMPORTED_ELEMENTS, 'j')).toMatchObject({ t: MIDNIGHT, tDay: true });
      const i = (await base.get(IMPORTED_ELEMENTS, 'i'))!;
      expect(i.t).toBe(MIDNIGHT);
      expect(i).not.toHaveProperty('tDay');
      expect(await base.get(IMPORTED_ELEMENTS, 'old')).toMatchObject({ t: MIDNIGHT, tDay: true });
      // Again: nothing to write
      expect(await dateDataLake(base as never, 'd')).toBe(0);
    });
  });
});

describe('readers: a day at local midnight and an instant as itself, by the marker', () => {
  it('queries and panels read the marker', () => {
    const dayEl = queryElementOf({ id: 'a', t: MIDNIGHT, tDay: true });
    expect([dayEl.date!.getFullYear(), dayEl.date!.getMonth(), dayEl.date!.getDate(), dayEl.date!.getHours()]).toEqual([1987, 10, 19, 0]);
    expect(queryElementOf({ id: 'a', t: MIDNIGHT }).date!.getTime()).toBe(MIDNIGHT);
    const dayLink = queryLinkOf({ id: 'l', fromId: 'a', toId: 'b', at: MIDNIGHT, atDay: true });
    expect([dayLink.date!.getFullYear(), dayLink.date!.getMonth(), dayLink.date!.getDate()]).toEqual([1987, 10, 19]);
    expect(queryLinkOf({ id: 'l', fromId: 'a', toId: 'b', at: MIDNIGHT }).date!.getTime()).toBe(MIDNIGHT);
    // The action row of a link keeps its marker, and an instant none
    expect(actionRowOfLink(linkDocOf({ id: 'l', fromId: 'a', toId: 'b', at: MIDNIGHT, atDay: true }))).toMatchObject({ at: MIDNIGHT, atDay: true });
    expect(actionRowOfLink(linkDocOf({ id: 'l', fromId: 'a', toId: 'b', at: MIDNIGHT }))).not.toHaveProperty('atDay');
    // The shared functions
    expect(dateOfTime(MIDNIGHT, true).getDate()).toBe(19);
    expect(dateOfTime(MIDNIGHT, false).getTime()).toBe(MIDNIGHT);
    expect(formatTime(MIDNIGHT, true, 'fr')).toBe('19/11/1987');
    expect(formatTime(MIDNIGHT, false, 'fr')).toContain(':');
  });
});
