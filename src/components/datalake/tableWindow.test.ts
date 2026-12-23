import { describe, it, expect } from 'vitest';
import { ROW_HEIGHT, HEADER_HEIGHT, autoWidth, moveColumn, nearEnd, orderColumns, pageCount, pageOf, rowWindow, scrollToShow, visibleRows } from './tableWindow';
import { chunkAt, evict, knownOf, type Chunk } from './lakeChunks';

describe('rowWindow', () => {
  it('draws the rows of the viewport and a few around, the rest is space', () => {
    const w = rowWindow(2400, 480, 545000, 8);
    expect(w.start).toBe(100 - 8);
    expect(w.end).toBe(120 + 8);
    expect(w.before).toBe(w.start * ROW_HEIGHT);
    expect(w.after).toBe((545000 - w.end) * ROW_HEIGHT);
    expect(w.end - w.start).toBeLessThan(60);
  });
  it('clamps at both ends and for an empty list', () => {
    expect(rowWindow(0, 480, 10, 8)).toEqual({ start: 0, end: 10, before: 0, after: 0 });
    expect(rowWindow(99999, 480, 10, 8).end).toBe(10);
    expect(rowWindow(99999, 480, 10, 8).start).toBe(9);
    expect(rowWindow(0, 480, 0)).toEqual({ start: 0, end: 0, before: 0, after: 0 });
  });
});

describe('visibleRows', () => {
  it('gives the first and last rows under the sticky header', () => {
    expect(visibleRows(0, HEADER_HEIGHT + 10 * ROW_HEIGHT, 1000)).toEqual({ first: 0, last: 9 });
    expect(visibleRows(ROW_HEIGHT * 50, HEADER_HEIGHT + 10 * ROW_HEIGHT, 1000)).toEqual({ first: 50, last: 59 });
  });
  it('stays inside the rows known, none when empty', () => {
    expect(visibleRows(0, 5000, 3)).toEqual({ first: 0, last: 2 });
    expect(visibleRows(0, 500, 0)).toBeNull();
  });
});

describe('paging figures', () => {
  it('numbers the page of a row and counts the pages', () => {
    expect(pageOf(0, 100)).toBe(1);
    expect(pageOf(99, 100)).toBe(1);
    expect(pageOf(100, 100)).toBe(2);
    expect(pageCount(250, 100)).toBe(3);
    expect(pageCount(0, 100)).toBe(1);
    expect(pageCount(undefined, 100)).toBeNull();
  });
  it('asks the next chunk before the end of the reached rows', () => {
    expect(nearEnd(50)).toBe(40);
    expect(nearEnd(500)).toBe(250);
  });
});

describe('columns', () => {
  it('keeps the saved order and puts the columns met later at the end', () => {
    expect(orderColumns(['k', 'a', 'b', 'c'], ['c', 'x', 'a'])).toEqual(['c', 'a', 'k', 'b']);
    expect(orderColumns(['k', 'a'], [])).toEqual(['k', 'a']);
  });
  it('moves a column to the place of the target, both ways, keeping the columns not shown', () => {
    expect(moveColumn(['k', 'a', 'b', 'c'], [], 'k', 'b')).toEqual(['a', 'b', 'k', 'c']);
    expect(moveColumn(['k', 'a', 'b', 'c'], [], 'c', 'a')).toEqual(['k', 'c', 'a', 'b']);
    expect(moveColumn(['k', 'a'], ['z', 'a'], 'k', 'a')).toEqual(['a', 'k', 'z']);
    expect(moveColumn(['k', 'a'], [], 'k', 'k')).toEqual(['k', 'a']);
  });
  it('fits a width to the header and the values, within bounds', () => {
    expect(autoWidth('a', [])).toBeGreaterThanOrEqual(48);
    expect(autoWidth('name', ['x'.repeat(500)])).toBe(300);
    expect(autoWidth('name', ['abcdefghij'])).toBeGreaterThan(autoWidth('name', ['ab']));
  });
});

const chunk = (start: number, count: number, kept = true): Chunk => ({ cursor: `c${start}`, start, count, rows: kept ? Array.from({ length: count }, (_, i) => ({ id: `r${start + i}`, label: '', kind: null, properties: {} })) : null });

describe('chunks held in memory', () => {
  const list = [chunk(0, 100), chunk(100, 100), chunk(200, 150)];
  it('finds the chunk of a rank and counts the rows reached', () => {
    expect(chunkAt(list, 0)).toBe(0);
    expect(chunkAt(list, 199)).toBe(1);
    expect(chunkAt(list, 349)).toBe(2);
    expect(chunkAt(list, 350)).toBe(-1);
    expect(knownOf({ chunks: list })).toBe(350);
    expect(knownOf({ chunks: [] })).toBe(0);
  });
  it('drops the farthest chunks beyond the bound and keeps those under the view; they keep their place and cursor', () => {
    const chunks = Array.from({ length: 100 }, (_, i) => chunk(i * 100, 100));
    const s = { chunks, view: { first: 5000, last: 5030 } };
    evict(s, 100);
    const kept = chunks.filter((c) => c.rows !== null);
    expect(kept.length * 100).toBeLessThanOrEqual(3000);
    expect(kept.length).toBeGreaterThan(10);
    expect(chunks[50].rows).not.toBeNull();
    expect(chunks[0].rows).toBeNull();
    expect(chunks[99].rows).toBeNull();
    expect(chunks[0]).toMatchObject({ cursor: 'c0', start: 0, count: 100 });
    expect(knownOf(s)).toBe(10000);
  });
  it('keeps at least six chunks of a large page size', () => {
    const chunks = Array.from({ length: 30 }, (_, i) => chunk(i * 500, 500));
    evict({ chunks, view: { first: 0, last: 30 } }, 500);
    expect(chunks.filter((c) => c.rows !== null).length).toBe(6);
  });
});

describe('scrollToShow', () => {
  const view = HEADER_HEIGHT + 10 * ROW_HEIGHT;
  it('leaves a row already shown whole where it is', () => {
    expect(scrollToShow(0, view, 0, HEADER_HEIGHT)).toBeNull();
    expect(scrollToShow(0, view, 9, HEADER_HEIGHT)).toBeNull();
    expect(scrollToShow(ROW_HEIGHT * 50, view, 55, HEADER_HEIGHT)).toBeNull();
  });
  it('brings a row below up to the bottom, a row above down under the header', () => {
    expect(scrollToShow(0, view, 10, HEADER_HEIGHT)).toBe(ROW_HEIGHT);
    expect(scrollToShow(ROW_HEIGHT * 50, view, 49, HEADER_HEIGHT)).toBe(ROW_HEIGHT * 49);
    expect(scrollToShow(0, view, 500, HEADER_HEIGHT)).toBe(ROW_HEIGHT * 491);
  });
  it('counts a pinned row in the sticky part', () => {
    expect(scrollToShow(0, view, 9, HEADER_HEIGHT + ROW_HEIGHT)).toBe(ROW_HEIGHT);
  });
});
