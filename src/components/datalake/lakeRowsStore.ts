import type { BrowsePage, BrowseQuery, BrowseRow } from '../../services/referentialBrowse';
import { autoWidth, nearEnd } from './tableWindow';
import { chunkAt, evict, knownOf, type Chunk } from './lakeChunks';
import { isCorrupt } from './isCorrupt';

/** Pages of the engine read in a row when a filter leaves a page empty but the end is not reached. */
export const EMPTY_HOPS = 30;
/** Rows around the view that are kept loaded (read again when dropped) */
const NEED_MARGIN = 40;
/** Rows of a first chunk looked at to fit the width of a column */
const FIT_SAMPLE = 100;

export type RowReader = (id: string, query: BrowseQuery) => Promise<BrowsePage>;

export interface RowsParams {
  id: string;
  /** Names the query: any change starts again from the top */
  key: string;
  text: string;
  /** Only the rows of these tags (none: all) */
  tags: readonly string[];
  /** The ids a query found: the rows read are these (`text` and `tags` then unused) */
  ids?: readonly string[];
  pageSize: number;
  /** False: nothing is read yet */
  enabled: boolean;
  /** A value for the eye, to fit a column's width to what is shown */
  format: (value: string) => string;
  onCorrupt: () => void;
}

export interface RowsSnapshot {
  key: string;
  /** Rows reached so far (the ones dropped from memory included: they are read again when scrolled back to) */
  known: number;
  /** All the rows of the query are reached */
  end: boolean;
  /** Property names met, in the order they were first seen */
  columns: string[];
  /** Width that fits each property column, fixed at the first chunk that had it */
  fit: ReadonlyMap<string, number>;
  capped: boolean;
  busy: boolean;
  failed: boolean;
  /** Rows held in memory */
  loaded: number;
  rowAt: (index: number) => BrowseRow | undefined;
}

interface Query {
  key: string;
  chunks: Chunk[];
  /** Where the next chunk starts; `end`: there is none */
  tail: string | null;
  end: boolean;
  columns: string[];
  met: Set<string>;
  capped: boolean;
  busy: boolean;
  failed: boolean;
  view: { first: number; last: number };
}

const freshQuery = (key: string): Query => ({ key, chunks: [], tail: null, end: false, columns: [], met: new Set(), capped: false, busy: false, failed: false, view: { first: 0, last: 0 } });

/**
 * The rows of a DataLake read by chunks of `pageSize` (cursor of the engine) as the view moves down, and read
 * again from their cursor when it comes back to a chunk dropped to bound the memory (MAX_LOADED rows, the ones
 * farthest from the view go first). The cursor of a chunk belongs to one (text, tag) pair: any change of `key`
 * starts again. One read at a time. Outside React: the hook subscribes to it (useSyncExternalStore).
 */
export class LakeRowsStore {
  private q: Query = freshQuery('');
  private params: RowsParams | null = null;
  private gen = 0;
  private attached = false;
  private fit = new Map<string, number>();
  private fitId = '';
  private listeners = new Set<() => void>();
  private snap: RowsSnapshot;

  private readonly read: RowReader;

  constructor(read: RowReader) {
    this.read = read;
    this.snap = this.snapshot();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = (): RowsSnapshot => this.snap;

  /** The store is on screen: reads may land. The returned function takes it off (reads in flight are dropped). */
  attach(): () => void {
    this.attached = true;
    this.pump();
    return () => {
      this.attached = false;
      this.gen++;
      this.q.busy = false;
    };
  }

  configure(params: RowsParams): void {
    const before = this.params;
    this.params = params;
    if (params.id !== this.fitId) {
      this.fitId = params.id;
      this.fit = new Map();
    }
    if (!before || before.key !== params.key || before.id !== params.id) {
      this.gen++;
      this.q = freshQuery(params.key);
      this.emit();
    }
    this.pump();
  }

  setView(first: number, last: number): void {
    const q = this.q;
    if (q.view.first === first && q.view.last === last) return;
    q.view = { first, last };
    q.failed = false;
    this.pump();
  }

  /** Reads again after a failed read */
  retry(): void {
    if (!this.q.failed) return;
    this.q.failed = false;
    this.emit();
    this.pump();
  }

  private rowAt = (index: number): BrowseRow | undefined => {
    const i = chunkAt(this.q.chunks, index);
    return i < 0 ? undefined : this.q.chunks[i].rows?.[index - this.q.chunks[i].start];
  };

  private snapshot(): RowsSnapshot {
    const q = this.q;
    let loaded = 0;
    for (const c of q.chunks) loaded += c.rows?.length ?? 0;
    return { key: q.key, known: knownOf(q), end: q.end, columns: q.columns, fit: this.fit, capped: q.capped, busy: q.busy, failed: q.failed, loaded, rowAt: this.rowAt };
  }

  private emit(): void {
    this.snap = this.snapshot();
    for (const l of this.listeners) l();
  }

  private async readChunk(p: RowsParams, cursor: string | null): Promise<BrowsePage> {
    let at = cursor;
    let page = await this.read(p.id, { text: p.text, tags: p.tags, after: at, limit: p.pageSize, ...(p.ids !== undefined ? { ids: p.ids } : {}) });
    for (let hop = 0; hop < EMPTY_HOPS && page.rows.length === 0 && page.next !== null; hop++) {
      at = page.next;
      page = await this.read(p.id, { text: p.text, tags: p.tags, after: at, limit: p.pageSize, ...(p.ids !== undefined ? { ids: p.ids } : {}) });
    }
    return page;
  }

  private pump(): void {
    const p = this.params;
    const q = this.q;
    if (!p || !p.enabled || !this.attached || q.busy || q.failed) return;
    const known = knownOf(q);
    const from = Math.max(0, q.view.first - NEED_MARGIN);
    const to = Math.min(known - 1, q.view.last + NEED_MARGIN);
    // 1. A chunk the view needs, dropped: read it again from its cursor
    let again = -1;
    for (let r = from; r <= to && again < 0; ) {
      const i = chunkAt(q.chunks, r);
      if (i < 0) break;
      if (q.chunks[i].rows === null) again = i;
      r = q.chunks[i].start + q.chunks[i].count;
    }
    // 2. Else, when the view nears the end of what is reached: the next chunk
    if (again < 0 && (q.end || q.view.last < known - nearEnd(p.pageSize))) return;

    q.busy = true;
    this.emit();
    const gen = this.gen;
    const cursor = again >= 0 ? q.chunks[again].cursor : q.tail;
    this.readChunk(p, cursor).then(
      (page) => {
        if (this.gen !== gen) return;
        q.busy = false;
        const fresh: string[] = [];
        for (const c of page.columns) if (!q.met.has(c)) { q.met.add(c); fresh.push(c); }
        if (fresh.length > 0) q.columns = [...q.columns, ...fresh];
        for (const c of fresh) {
          if (this.fit.has(c)) continue;
          const sample: string[] = [];
          for (const r of page.rows.slice(0, FIT_SAMPLE)) {
            const v = r.properties[c];
            if (v !== undefined) sample.push(p.format(v));
          }
          this.fit = new Map(this.fit).set(c, autoWidth(c, sample));
        }
        if (page.capped) q.capped = true;
        if (again >= 0) {
          const c = q.chunks[again];
          c.rows = page.rows;
          if (page.rows.length !== c.count) {
            // The engine answered otherwise than before: the ranks after it follow
            c.count = page.rows.length;
            for (let k = again + 1; k < q.chunks.length; k++) q.chunks[k].start = q.chunks[k - 1].start + q.chunks[k - 1].count;
          }
        } else {
          if (page.rows.length > 0) q.chunks.push({ cursor, start: knownOf(q), count: page.rows.length, rows: page.rows });
          q.tail = page.next;
          q.end = page.next === null;
        }
        evict(q, p.pageSize);
        this.emit();
        this.pump();
      },
      (err: unknown) => {
        if (this.gen !== gen) return;
        q.busy = false;
        if (isCorrupt(err)) this.params?.onCorrupt();
        else {
          console.warn('[ZN] DataLake rows not read', err);
          q.failed = true;
        }
        this.emit();
      },
    );
  }
}
