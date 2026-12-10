import { describe, it, expect } from 'vitest';
import { LakeRowsStore, type RowReader, type RowsParams } from './lakeRowsStore';
import type { BrowsePage, BrowseQuery } from '../../services/referentialBrowse';

/** A reader over `n` rows, the cursor is the rank of the next row; `empty`: cursors that answer an empty page first */
function reader(n: number, opts: { empty?: Set<number>; calls?: BrowseQuery[]; fail?: () => boolean } = {}): RowReader {
  return async (_id, q): Promise<BrowsePage> => {
    opts.calls?.push(q);
    if (opts.fail?.()) throw new Error('boom');
    const at = q.after === null ? 0 : Number(q.after);
    const limit = q.limit ?? 100;
    if (opts.empty?.has(at)) return { rows: [], next: String(at + limit), columns: [], capped: false };
    const end = Math.min(n, at + limit);
    const rows = Array.from({ length: end - at }, (_, i) => ({ id: `r${at + i}`, label: `L${at + i}`, kind: null, properties: { p: `v${at + i}`, ...(at + i >= 150 ? { late: 'x' } : {}) } }));
    return { rows, next: end >= n ? null : String(end), columns: Object.keys(rows[0]?.properties ?? {}), capped: false };
  };
}

const params = (over: Partial<RowsParams> = {}): RowsParams => ({ id: 'a', key: 'k', text: '', tag: null, pageSize: 100, enabled: true, format: (v) => v, onCorrupt: () => {}, ...over });
const settle = async (store: LakeRowsStore) => {
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 0));
    if (!store.getSnapshot().busy) {
      await new Promise((r) => setTimeout(r, 0));
      if (!store.getSnapshot().busy) return;
    }
  }
};

describe('LakeRowsStore', () => {
  it('reads the first chunk, the next ones only as the view nears the bottom, and stops at the end', async () => {
    const calls: BrowseQuery[] = [];
    const store = new LakeRowsStore(reader(250, { calls }));
    store.attach();
    store.configure(params());
    await settle(store);
    expect(store.getSnapshot().known).toBe(100);
    expect(calls).toHaveLength(1);
    store.setView(0, 30);
    await settle(store);
    expect(calls).toHaveLength(1);
    store.setView(60, 90);
    await settle(store);
    expect(store.getSnapshot().known).toBe(200);
    store.setView(170, 199);
    await settle(store);
    const snap = store.getSnapshot();
    expect(snap.known).toBe(250);
    expect(snap.end).toBe(true);
    expect(snap.rowAt(249)?.id).toBe('r249');
    expect(calls.map((c) => c.after)).toEqual([null, '100', '200']);
    expect(snap.columns).toEqual(['p', 'late']);
    expect(snap.fit.has('late')).toBe(true);
  });

  it('waits until enabled, and starts again from the top when the key changes', async () => {
    const calls: BrowseQuery[] = [];
    const store = new LakeRowsStore(reader(250, { calls }));
    store.attach();
    store.configure(params({ enabled: false }));
    await settle(store);
    expect(calls).toHaveLength(0);
    store.configure(params());
    await settle(store);
    store.setView(60, 90);
    await settle(store);
    expect(store.getSnapshot().known).toBe(200);
    store.configure(params({ key: 'k2', text: 'x', pageSize: 50 }));
    expect(store.getSnapshot().key).toBe('k2');
    expect(store.getSnapshot().known).toBe(0);
    await settle(store);
    expect(store.getSnapshot().known).toBe(50);
    expect(calls[calls.length - 1]).toMatchObject({ after: null, text: 'x', limit: 50 });
  });

  it('hands the ids of a query to the reader with each read', async () => {
    const calls: BrowseQuery[] = [];
    const store = new LakeRowsStore(reader(50, { calls }));
    store.attach();
    const ids = ['a', 'b', 'c'];
    store.configure(params({ key: 'q', ids }));
    await settle(store);
    expect(calls[0]).toMatchObject({ after: null, ids });
  });

  it('bounds the rows in memory and reads a dropped chunk again from its cursor', async () => {
    const calls: BrowseQuery[] = [];
    const store = new LakeRowsStore(reader(10000, { calls }));
    store.attach();
    store.configure(params({ pageSize: 250 }));
    await settle(store);
    for (let first = 0; first < 9000; first += 150) {
      store.setView(first, first + 30);
      await settle(store);
      expect(store.getSnapshot().loaded).toBeLessThanOrEqual(3000);
    }
    const far = store.getSnapshot();
    expect(far.known).toBeGreaterThan(8000);
    expect(far.rowAt(0)).toBeUndefined();
    // Back to the top: the first chunk is read again from its (null) cursor
    const before = calls.length;
    store.setView(0, 30);
    await settle(store);
    expect(store.getSnapshot().rowAt(0)?.id).toBe('r0');
    expect(calls.length).toBeGreaterThan(before);
    expect(calls[before].after).toBeNull();
    expect(store.getSnapshot().loaded).toBeLessThanOrEqual(3000);
  });

  it('goes through empty pages while a next cursor remains, and does not keep an empty chunk', async () => {
    const store = new LakeRowsStore(reader(300, { empty: new Set([0, 100]) }));
    store.attach();
    store.configure(params());
    await settle(store);
    const snap = store.getSnapshot();
    expect(snap.rowAt(0)?.id).toBe('r200');
    expect(snap.known).toBe(100);
  });

  it('reports a damaged base, and stops on another failure until the view moves', async () => {
    let corrupt = 0;
    let failing = true;
    const store = new LakeRowsStore(reader(300, { fail: () => failing }));
    store.attach();
    store.configure(params({ onCorrupt: () => corrupt++ }));
    await settle(store);
    expect(store.getSnapshot().failed).toBe(true);
    expect(corrupt).toBe(0);
    failing = false;
    store.setView(1, 20);
    await settle(store);
    expect(store.getSnapshot().failed).toBe(false);
    expect(store.getSnapshot().known).toBe(100);
    const bad = new LakeRowsStore(async () => { throw Object.assign(new Error('x'), { code: 'CORRUPT' }); });
    bad.attach();
    bad.configure(params({ onCorrupt: () => corrupt++ }));
    await settle(bad);
    expect(corrupt).toBe(1);
  });

  it('reads again on retry after a failed read', async () => {
    let failing = true;
    const store = new LakeRowsStore(reader(300, { fail: () => failing }));
    store.attach();
    store.configure(params());
    await settle(store);
    expect(store.getSnapshot().failed).toBe(true);
    failing = false;
    store.retry();
    await settle(store);
    expect(store.getSnapshot().failed).toBe(false);
    expect(store.getSnapshot().known).toBe(100);
  });
});
