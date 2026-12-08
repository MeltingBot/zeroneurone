import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IMPORTED_ELEMENTS } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { withLakeBase } from '../db/storageSelect';
import { PAGE_ROWS, rowOf, type DataLakeRow } from './dataLakeRows';
import { RESERVED_FIELDS, type QueryCondition, type QueryNode } from './query/types';
import { indexNeeds, keysByCase, missingIndexes, needKey, translateImported, type IndexNeed } from './query/ndb/imported';
import { buildQueryIndexes, idsByIndexes, massKeys, noteQueryIndexesUsed, NotServed, presentIndexes, scanStep, KEPT_IDS, SCAN_STEP, type MassQueryBase } from './query/ndb/importedRun';
import { NO_BASE, storageErrorText } from '../utils/storageErrorText';

/**
 * The column filters of the DataLake's matrix, run by the engine: each filter
 * a condition `field CONTAINS "text"` (as the working graph's matrix filters,
 * case aside), all of them at once (AND), as a ZNQuery on the imported mass
 * (query/ndb/imported.ts). Served by the indexes when they can: the ones it
 * lacks are built once the filters have stayed the same a moment (each reads
 * the whole mass), then kept among the indexes built for queries. When no
 * index can serve it (a text of less than 3 characters, a key the engine
 * cannot name), the mass is read step by step by ZN's evaluator, to its end
 * unless stopped. The ids found (the first KEPT_IDS), in the order of the
 * ids, are then read page by page (readFoundRows). No sort.
 */

/** A filter per column of the matrix: `label`, `kind`, or `p:<property>`. */
export type DataLakeFilters = Readonly<Record<string, string>>;

/** Settings, for the tests (e2e): wait before an index is built or the mass read, elements read per step. */
export const dataLakeFilterSettings = { stableMs: 750, scanBudget: SCAN_STEP };

/**
 * The ZNQuery field a column is filtered on: its label, its kind (the tag), a
 * property; null for one without a filter (the place on the map, a property
 * named as one of ZN's own fields, which the query would read instead).
 */
export function filterField(column: string): string | null {
  if (column === 'label') return 'label';
  if (column === 'kind') return 'tag';
  if (!column.startsWith('p:')) return null;
  const key = column.slice(2);
  const lower = key.toLowerCase();
  if (key.trim() === '' || RESERVED_FIELDS.has(lower) || lower.startsWith('event.')) return null;
  return key;
}

/** The query of the filters (null: none, the matrix reads the mass as it is). Filters in the order of their columns' keys. */
export function filtersToQuery(filters: DataLakeFilters): QueryNode | null {
  const conditions: QueryCondition[] = [];
  for (const column of Object.keys(filters).sort()) {
    const text = (filters[column] ?? '').trim();
    const field = text === '' ? null : filterField(column);
    if (field !== null) conditions.push({ type: 'condition', field, operator: 'contains', value: text });
  }
  if (conditions.length === 0) return null;
  return conditions.length === 1 ? conditions[0]! : { type: 'and', children: conditions };
}

export type FilterBase = MassQueryBase & Pick<NeuroneDBHandle, 'getMany' | 'putMany' | 'ensureCollection' | 'dropIndex'>;

/** How the engine answers the query: its indexes (`missing` to build first), or the scan. */
export type FilterPlan =
  | { by: 'indexes'; expr: ReturnType<typeof translateImported>['expr']; missing: IndexNeed[]; needs: string[] }
  | { by: 'scan' };

/** The plan of a query, `keys`: the property keys known of the mass (by keysByCase). */
export async function planFilter(base: Pick<NeuroneDBHandle, 'collections'>, ast: QueryNode, keys: Map<string, string[]>): Promise<FilterPlan> {
  const t = translateImported(ast, keys);
  if (t.refused.length > 0 || t.scanOnly.length > 0) return { by: 'scan' };
  const missing = missingIndexes(t.expr, await presentIndexes(base));
  if (missing === null) return { by: 'scan' };
  return { by: 'indexes', expr: t.expr, missing, needs: indexNeeds(t.expr).map(needKey) };
}

export type FilterPhase = 'planning' | 'indexing' | 'running' | 'scanning' | 'done' | 'failed';

export interface FilterAnswer {
  phase: FilterPhase;
  /** The fields indexed, while indexing */
  fields: string[];
  /** Ids found, the first KEPT_IDS, in the order of the ids */
  ids: string[];
  /** Ids found in all (so far, while scanning) */
  total: number;
  /** Elements read by the scan (null: answered by the indexes) */
  read: number | null;
  /** The scan stopped before the end */
  stopped: boolean;
  error: string | null;
}

const START: FilterAnswer = { phase: 'planning', fields: [], ids: [], total: 0, read: null, stopped: false, error: null };

/** What runFilter is given: the base (null without one), the wait before reading the mass, whether to stop, and where to tell. */
export interface FilterRun {
  withBase: <T>(fn: (base: FilterBase) => Promise<T>) => Promise<T | null>;
  /** Waits until the filters have stayed the same a moment: false when they changed (nothing more is done). */
  settle: () => Promise<boolean>;
  /** Whether the user stopped the scan */
  stopped: () => boolean;
  /** Whether the answer is still wanted */
  alive: () => boolean;
  update: (answer: FilterAnswer) => void;
  scanBudget?: number;
}

const fieldOf = (path: string) => (path.startsWith('properties.') ? path.slice('properties.'.length) : path === 'kind' ? 'tag' : path);
const message = storageErrorText;
const noBase = () => storageErrorText(NO_BASE);

/**
 * Runs the filters' query: through the indexes (those missing built once
 * settled), or by the scan (once settled), step after step to the end of
 * the mass unless stopped. Each state told by `update`; the last one returned.
 */
export async function runFilter(ast: QueryNode, keys: Map<string, string[]>, run: FilterRun): Promise<FilterAnswer> {
  let answer = START;
  const tell = (next: Partial<FilterAnswer>) => {
    answer = { ...answer, ...next };
    if (run.alive()) run.update(answer);
    return answer;
  };
  try {
    const plan = await run.withBase((base) => planFilter(base, ast, keys));
    if (!run.alive()) return answer;
    if (plan === null) return tell({ phase: 'failed', error: noBase() });
    if (plan.by === 'indexes') {
      if (plan.missing.length > 0) {
        tell({ phase: 'indexing', fields: [...new Set(plan.missing.map((n) => fieldOf(n.path)))] });
        if (!(await run.settle())) return answer;
        const built = await run.withBase((base) => buildQueryIndexes(base, plan.missing, new Set(plan.needs)).then(() => true));
        if (!run.alive()) return answer;
        if (built === null) return tell({ phase: 'failed', error: noBase() });
      }
      tell({ phase: 'running', fields: [] });
      const found = await run.withBase(async (base) => {
        try {
          return await idsByIndexes(base, plan.expr);
        } catch (err) {
          if (err instanceof NotServed) return null;
          throw err;
        }
      });
      if (!run.alive()) return answer;
      if (found !== null) {
        if (plan.missing.length === 0) void run.withBase((base) => noteQueryIndexesUsed(base, new Set(plan.needs))).catch(() => {});
        return tell({ phase: 'done', ids: found.ids, total: found.total });
      }
      // Not served after all: the scan
    }
    tell({ phase: 'scanning', read: 0 });
    if (!(await run.settle())) return answer;
    let ids: string[] = [];
    let total = 0;
    let read = 0;
    for (let after: string | null = null; ; ) {
      if (run.stopped()) return tell({ phase: 'done', stopped: true });
      const from: string | null = after;
      const step: Awaited<ReturnType<typeof scanStep>> | null = await run.withBase((base) => scanStep(base, ast, from, run.scanBudget ?? SCAN_STEP));
      if (!run.alive()) return answer;
      if (step === null) return tell({ phase: 'failed', error: noBase() });
      if (ids.length < KEPT_IDS) ids = [...ids, ...step.ids.slice(0, KEPT_IDS - ids.length)];
      total += step.ids.length;
      read += step.read;
      after = step.next;
      if (after === null) return tell({ phase: 'done', ids, total, read });
      tell({ ids, total, read });
    }
  } catch (err) {
    return tell({ phase: 'failed', error: message(err) });
  }
}

/** One page of the rows found, from `after` (an offset in `ids`; null: the first one), as readRows gives it. */
export async function readFoundRows(base: Pick<NeuroneDBHandle, 'getMany'>, ids: readonly string[], after: string | null, limit = PAGE_ROWS): Promise<{ rows: DataLakeRow[]; next: string | null }> {
  const from = after === null ? 0 : Number(after);
  const to = Math.min(ids.length, from + limit);
  const docs = to > from ? await base.getMany(IMPORTED_ELEMENTS, ids.slice(from, to)) : [];
  return { rows: docs.filter((d): d is NonNullable<typeof d> => d !== null).map(rowOf), next: to < ids.length ? String(to) : null };
}

/** The property keys of a dossier's mass, read once per size of the mass. */
const keysRead = new Map<string, Promise<string[]>>();
function massKeysOf(dossierId: string, size: number): Promise<string[]> {
  const k = `${dossierId}|${size}`;
  let pending = keysRead.get(k);
  if (pending === undefined) {
    pending = withLakeBase(dossierId, (base) => massKeys(base)).then((r) => r?.keys ?? []);
    pending.catch(() => keysRead.delete(k));
    keysRead.set(k, pending);
  }
  return pending;
}

export interface DataLakeFilterState extends FilterAnswer {
  /** The answer's identity: changes with the filters, the mass, and when the answer is complete */
  key: string;
  stop: () => void;
}

/**
 * The answer of the filters' query on a dossier's mass (`ast` null: none),
 * run again when the filters or the size of the mass change. `columns`: the
 * property keys the matrix shows (known to exist, whatever the sample read).
 */
export function useDataLakeFilter(dossierId: string, ast: QueryNode | null, columns: readonly string[], massSize: number | null): DataLakeFilterState | null {
  const astKey = ast === null ? '' : JSON.stringify(ast);
  const runKey = ast === null || massSize === null ? '' : `${dossierId}\u0000${massSize}\u0000${astKey}`;
  const [answer, setAnswer] = useState<{ key: string; answer: FilterAnswer }>({ key: '', answer: START });
  const astRef = useRef(ast);
  const columnsRef = useRef(columns);
  // The latest filters and columns, kept after each render for the run below (a layout effect
  // runs before it), not written during the render
  useLayoutEffect(() => {
    astRef.current = ast;
    columnsRef.current = columns;
  });
  const stopRef = useRef(false);

  useEffect(() => {
    const query = astRef.current;
    if (runKey === '' || query === null || massSize === null) return;
    let alive = true;
    const waits = new Set<(ok: boolean) => void>();
    stopRef.current = false;
    setAnswer({ key: runKey, answer: START });
    const settle = () =>
      new Promise<boolean>((resolve) => {
        const done = (ok: boolean) => {
          waits.delete(done);
          clearTimeout(timer);
          resolve(ok && alive);
        };
        // Stopped while waiting: nothing read
        const timer = setTimeout(() => done(true), dataLakeFilterSettings.stableMs);
        waits.add(done);
      });
    void (async () => {
      try {
        const keys = keysByCase([...(await massKeysOf(dossierId, massSize)), ...columnsRef.current]);
        if (!alive) return;
        await runFilter(query, keys, {
          withBase: (fn) => withLakeBase(dossierId, (base) => fn(base)),
          settle,
          stopped: () => stopRef.current,
          alive: () => alive,
          update: (a) => setAnswer({ key: runKey, answer: a }),
          scanBudget: dataLakeFilterSettings.scanBudget,
        });
      } catch (err) {
        if (alive) setAnswer({ key: runKey, answer: { ...START, phase: 'failed', error: message(err) } });
      }
    })();
    return () => {
      alive = false;
      for (const w of [...waits]) w(false);
    };
  }, [dossierId, runKey, massSize]);

  const stop = useCallback(() => {
    stopRef.current = true;
  }, []);
  const a = answer.key === runKey ? answer.answer : START;
  return useMemo(() => (runKey === '' ? null : { ...a, key: `${runKey}\u0000${a.phase === 'done' ? 'done' : 'pending'}`, stop }), [runKey, a, stop]);
}
