import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { withLakeBase } from '../db/storageSelect';
import { IMPORTED_ELEMENTS } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { forgetLakeFields, lakeKeys, lakeSample } from './dataLakeFields';
import { NO_BASE, storageErrorText } from '../utils/storageErrorText';
import type { Element } from '../types';
import type { QueryNode, ShareMatch } from './query/types';
import { indexNeeds, keysByCase, missingIndexes, needKey, queryElementOf, translateImported, type IndexNeed, type ImportedTranslation } from './query/ndb/imported';
import { isLinkQuery, planLinkQuery, runLinkQuery } from './query/ndb/importedLinks';
import { linkHitsOf, type ImportedLinkHit } from './importedPromotion';
import { buildQueryIndexes, hasInside, resolveInsides, idsByIndexes, noteQueryIndexesUsed, NotServed, presentIndexes, graphName, graphNodesOf, refusedVias, replaceGraphNodes, resolveGraphNodes, scanStep, startsOf, WithinTooLarge, KEPT_IDS, SCAN_STEP } from './query/ndb/importedRun';

/**
 * A ZNQuery run on the dossier's imported mass, while the DataLake is open
 * (queryStore hands it over). Typing only plans: the query is translated
 * (imported.ts) and run at once when the indexes present serve it; an index
 * to build, or a scan of the mass, waits for the user's click, as both read
 * the whole mass. A scan goes step by step (scanBudget elements read each).
 */

export type MassQueryPhase =
  /** No query on the mass */
  | 'idle'
  | 'planning'
  /** Conditions without meaning on the mass (links, WITHIN, ZN's own fields): nothing run */
  | 'refused'
  /** Indexes to build first (or the scan) */
  | 'needsIndex'
  /** No index can serve it: only the scan */
  | 'noIndex'
  /** Conditions only the scan reads (a key of no element read, a dotted key, a date as text) */
  | 'scanOnly'
  /** A condition without its field yet (being built): nothing run, nothing said */
  | 'incomplete'
  | 'building'
  | 'running'
  | 'scanning'
  | 'done'
  | 'failed';

export interface MassQueryState {
  /** What is answered: dossier and text of the query */
  key: string | null;
  dossierId: string | null;
  ast: QueryNode | null;
  /** The query as run: its graph predicates (WITHIN, PATH, SHARES CONTACT) replaced by the ids they find (null: as asked) */
  runAst: QueryNode | null;
  /** Every index the query uses (needKey): kept when indexes built for queries are collected */
  queryNeeds: string[];
  /** A graph predicate reaching too many elements (WITHIN_LIMIT), PATH with too many pairs, SHARES CONTACT with too many starts: which, how many, at most */
  withinReached: { what: string; reached: number; max: number; unit: 'reached' | 'pairs' | 'starts' } | null;
  /** SHARES CONTACT: why each element found was found (its closest matches), by id; null without one */
  shareMatches: Map<string, ShareMatch[]> | null;
  phase: MassQueryPhase;
  /** Time the last answer took, in ms: from its run to its result (the indexes built before it not counted); null before one */
  ms: number | null;
  refused: ImportedTranslation['refused'];
  scanOnly: ImportedTranslation['scanOnly'];
  missing: IndexNeed[];
  /** Indexes built so far, while building */
  built: number;
  /** Ids found, the first KEPT_IDS */
  ids: string[];
  /** Ids found in all; during a scan, so far (more may come while `scan.next` is not null) */
  total: number | null;
  served: 'indexes' | 'scan' | null;
  /** Where the scan is: next step's start (null at its end), elements read */
  scan: { next: string | null; read: number } | null;
  error: string | null;
  /** A link query (`type = "link"`, importedLinks.ts): the links found, by date, the first LINKS_SHOWN; null for an element query */
  links: ImportedLinkHit[] | null;
  /** A link query reading more links than it may (LINKS_LIMIT): the period or the place to narrow */
  linksOver: boolean;
  /** A link query with neither a place, an end nor a period: the first links found only (SCAN_MATCHES) */
  linksPartial: boolean;
  /** Elements read per step of a scan. A setting for the tests (e2e), not for the user */
  scanBudget: number;
  /** Bumped when a mass changes: what was read of its keys is read again */
  keysVersion: number;
  plan: (dossierId: string, ast: QueryNode, text: string) => void;
  buildMissing: () => Promise<void>;
  scanMore: () => Promise<void>;
  /** Stops a scan after the step it reads (scanMore goes on from there) */
  stopScan: () => void;
  /**
   * Every id the answer found, past the KEPT_IDS kept: read again through the
   * indexes when they answered it (null when a scan did, beyond what it kept).
   */
  allFoundIds: () => Promise<string[] | null>;
  /**
   * The answer `key` (still the one shown, found through the indexes) kept whole as a set of ids by the
   * base itself (idSetOfQuery): no id sent back and forth, its places known. Null otherwise.
   */
  answerSet: (base: Pick<NeuroneDBHandle, 'idSetOfQuery'>, key: string) => Promise<string | null>;
  clear: () => void;
}

/** What the editor and the planner know of a dossier's mass: its property keys, and some of its elements as ZN reads them. */
export interface MassSample {
  keys: string[];
  byCase: Map<string, string[]>;
  elements: Element[];
}

/** Read once per dossier, again when its mass changes. */
const keysCache = new Map<string, Promise<MassSample>>();

/** A dossier's mass changed (imported again, restored): its keys read again, its query planned again. */
export function massQueryChanged(dossierId: string): void {
  keysCache.delete(dossierId);
  forgetLakeFields(dossierId);
  useMassQuery.setState((s) => ({ keysVersion: s.keysVersion + 1 }));
  const { dossierId: open, ast, key } = useMassQuery.getState();
  if (open !== dossierId || ast === null || key === null) return;
  const text = key.slice(key.indexOf('\n') + 1);
  useMassQuery.setState({ key: null });
  useMassQuery.getState().plan(dossierId, ast, text);
}

/** The property names of the dossier's DataLake (from a sample, its facets and its text index), sorted */
export async function massPropertyNames(dossierId: string): Promise<string[]> {
  return (await keysOf(dossierId)).keys;
}

/** The keys and a sample of a dossier's mass, read once (again when it changes): for a query run without the panel (api.datalake.query). */
export function massSampleOf(dossierId: string): Promise<MassSample> {
  return keysOf(dossierId);
}

function keysOf(dossierId: string): Promise<MassSample> {
  let pending = keysCache.get(dossierId);
  if (pending === undefined) {
    pending = lakeSample(dossierId).then((r) => {
      const keys = [...r.keys].sort((a, b) => a.localeCompare(b));
      return { keys, byCase: keysByCase(keys), elements: r.sample.map(queryElementOf) };
    });
    pending.catch(() => keysCache.delete(dossierId));
    keysCache.set(dossierId, pending);
  }
  return pending;
}

const EMPTY = {
  key: null,
  dossierId: null,
  ast: null,
  runAst: null,
  withinReached: null,
  shareMatches: null,
  queryNeeds: [],
  phase: 'idle' as const,
  ms: null,
  refused: [],
  scanOnly: [],
  missing: [],
  built: 0,
  ids: [],
  total: null,
  served: null,
  scan: null,
  error: null,
  links: null,
  linksOver: false,
  linksPartial: false,
};

/**
 * Whether a condition is still being built: no field yet, or no value yet for
 * an operator that compares one (the visual editor gives `field = ""` as soon
 * as a field is chosen). Nothing is run for it, no index built.
 */
function incomplete(ast: QueryNode): boolean {
  switch (ast.type) {
    case 'condition': {
      if (ast.field.trim() === '') return true;
      if (ast.operator === 'exists' || ast.operator === 'not_exists') return false;
      const v = ast.value;
      return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
    }
    case 'and':
    case 'or':
      return ast.children.some(incomplete);
    case 'not':
      return incomplete(ast.child);
    default:
      return false;
  }
}

/** The keys and a sample of a dossier's mass, for the query editor (null while read, or without mass): the keys first, the sample's elements after. */
export function useMassSample(dossierId: string | undefined): MassSample | null {
  const version = useMassQuery((s) => s.keysVersion);
  const [found, setFound] = useState<{ dossierId: string; version: number; sample: MassSample } | null>(null);
  useEffect(() => {
    if (!dossierId) return;
    let cancelled = false;
    // The keys recorded by the imports first (no element read); the sample, for the values and dates, once read
    lakeKeys(dossierId)
      .then((recorded) => {
        const keys = [...recorded].sort((a, b) => a.localeCompare(b));
        if (!cancelled) setFound((prev) => (prev?.dossierId === dossierId && prev.version === version ? prev : { dossierId, version, sample: { keys, byCase: keysByCase(keys), elements: [] } }));
        return keysOf(dossierId);
      })
      .then((sample) => {
        if (!cancelled) setFound({ dossierId, version, sample });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dossierId, version]);
  return found !== null && found.dossierId === dossierId && found.version === version ? found.sample : null;
}

/** Links of a link query's answer listed at most (the count says them all). */
export const LINKS_SHOWN = 2000;

const PLAN_DELAY_MS = 250;
/** Wait, after a query is planned, before the indexes it lacks are built (its text still the same). */
const AUTO_BUILD_MS = 750;
let autoTimer: ReturnType<typeof setTimeout> | null = null;
/** A scan asked to stop after its current step. */
let stopRequested = false;

/** Indexes built for queries, used now: noted at most once a minute each (a write to the base). */
const notedAt = new Map<string, number>();
function noteUsed(dossierId: string, keys: readonly string[]): void {
  const now = Date.now();
  const due = keys.filter((k) => now - (notedAt.get(`${dossierId}|${k}`) ?? 0) > 60_000);
  if (due.length === 0) return;
  for (const k of due) notedAt.set(`${dossierId}|${k}`, now);
  void withLakeBase(dossierId, (base) => noteQueryIndexesUsed(base, new Set(due))).catch(() => {});
}
let planTimer: ReturnType<typeof setTimeout> | null = null;
/** A number per query asked: an answer for an older one is dropped */
let seq = 0;

const message = storageErrorText;

export const useMassQuery = create<MassQueryState>((rawSet, get) => {
  // The time of an answer: from the phase `running` to the phase `done`
  let startedAt = -1;
  const set = (patch: Partial<MassQueryState>) => {
    if (patch.phase === 'running') {
      startedAt = performance.now();
      patch = { ...patch, ms: null };
    } else if (patch.phase === 'done' && startedAt >= 0) {
      patch = { ...patch, ms: Math.round(performance.now() - startedAt) };
      startedAt = -1;
    } else if (patch.phase !== undefined) startedAt = -1;
    rawSet(patch);
  };
  /** Whether the query `mine` was asked for is still the one shown */
  const current = (mine: number) => mine === seq;

  /** The engine's answer through its indexes; a query they turn out not to serve goes to the scan */
  const runIndexes = async (mine: number, dossierId: string, expr: ImportedTranslation['expr']) => {
    set({ phase: 'running', error: null });
    try {
      const r = await withLakeBase(dossierId, async (base) => {
        try {
          return await idsByIndexes(base, expr);
        } catch (err) {
          if (err instanceof NotServed) return 'notServed' as const;
          throw err;
        }
      });
      if (!current(mine)) return;
      if (r === null) set({ phase: 'failed', error: storageErrorText(NO_BASE) });
      else if (r === 'notServed') set({ phase: 'noIndex' });
      else {
        set({ phase: 'done', ids: r.ids, total: r.total, served: 'indexes' });
        noteUsed(dossierId, get().queryNeeds);
      }
    } catch (err) {
      if (current(mine)) set({ phase: 'failed', error: message(err) });
    }
  };

  /** A link query: read from the indexes it names (a period, a NEAR), its other conditions checked on what is read */
  const planLinks = async (mine: number, dossierId: string, ast: QueryNode) => {
    // A graph predicate of docs/znquery-graphe-v1.md in a query of links: not resolved on that path (a plain WITHIN as before)
    const graph = graphNodesOf(ast).filter((n) => n.type !== 'within' || n.direction !== undefined || n.minHops !== undefined || n.via !== undefined);
    if (graph.length > 0) return set({ phase: 'refused', refused: graph.map((n) => ({ field: graphName(n), reason: 'absent' as const })) });
    const plan = planLinkQuery(ast);
    if (!plan) return set({ phase: 'refused', refused: [{ field: 'type = "link"', reason: 'links' }] });
    set({ phase: 'running', error: null });
    try {
      const r = await withLakeBase(dossierId, async (base) => {
        const found = await runLinkQuery(base, plan);
        if (found.over) return { over: true as const };
        return { over: false as const, partial: found.partial, total: found.docs.length, hits: await linkHitsOf(base, found.docs.slice(0, LINKS_SHOWN)) };
      });
      if (!current(mine)) return;
      if (r === null) set({ phase: 'failed', error: storageErrorText(NO_BASE) });
      else if (r.over) set({ phase: 'refused', linksOver: true });
      else set({ phase: 'done', links: r.hits, total: r.total, served: 'indexes', linksPartial: r.partial });
    } catch (err) {
      if (current(mine)) set({ phase: 'failed', error: message(err) });
    }
  };

  /** Translated, then run when the indexes present serve it */
  /**
   * Translated, then run when the indexes present serve it. Each graph
   * predicate (WITHIN, PATH, SHARES CONTACT) is first resolved, the innermost
   * first: its starting elements found through the indexes, the imported
   * links walked from there, the node replaced by the ids it finds; what
   * follows reads the query so rewritten.
   */
  const planNow = async (mine: number, dossierId: string, asked: QueryNode) => {
    if (isLinkQuery(asked)) return planLinks(mine, dossierId, asked);
    let ast = asked;
    try {
      // Each INSIDE: the ids of the elements in its zone, read first
      if (hasInside(ast)) {
        set({ phase: 'running', error: null });
        const resolved = await withLakeBase(dossierId, (base) => resolveInsides(base, ast));
        if (!current(mine)) return;
        if (resolved === null) return set({ phase: 'failed', error: storageErrorText(NO_BASE) });
        ast = resolved;
        set({ runAst: ast });
      }
      const { byCase } = await keysOf(dossierId);
      const graph = graphNodesOf(ast);
      // The graph predicates' starting sub-queries, and the rest of the query (a predicate in it standing for ids)
      const targets = graph.flatMap(startsOf).map((q) => translateImported(replaceGraphNodes(q), byCase));
      const outer = translateImported(replaceGraphNodes(ast), byCase);
      if (!current(mine)) return;
      const refused = [...targets.flatMap((t) => t.refused), ...outer.refused];
      // A start only a scan reads: the predicate would start from the whole mass read
      for (const t of targets) for (const x of t.scanOnly) refused.push({ field: x.field, reason: 'within' });
      // VIA on the mass: link dates only (docs/znquery-graphe-v1.md §5)
      for (const n of refusedVias(ast)) refused.push({ field: graphName(n), reason: 'via' });
      set({ refused, scanOnly: outer.scanOnly });
      if (refused.length > 0) return set({ phase: 'refused' });
      const present = await withLakeBase(dossierId, (base) => presentIndexes(base));
      if (!current(mine)) return;
      if (present === null) return set({ phase: 'failed', error: storageErrorText(NO_BASE) });
      const needs = new Map<string, IndexNeed>();
      for (const t of targets) {
        const m = missingIndexes(t.expr, present);
        if (m === null) return set({ phase: 'refused', refused: graph.map((n) => ({ field: graphName(n), reason: 'within' as const })) });
        for (const n of m) needs.set(needKey(n), n);
      }
      const outerMissing = outer.scanOnly.length > 0 ? [] : missingIndexes(outer.expr, present);
      for (const n of outerMissing ?? []) needs.set(needKey(n), n);
      // Every index the query uses (kept by the collection of query indexes)
      set({ queryNeeds: [...new Set([...targets, outer].flatMap((t) => indexNeeds(t.expr).map(needKey)))] });
      if (needs.size > 0) {
        set({ phase: 'needsIndex', missing: [...needs.values()] });
        // Built without asking once the query has stayed the same a moment (each reads the whole DataLake)
        autoTimer = setTimeout(() => {
          if (current(mine) && get().phase === 'needsIndex') void get().buildMissing();
        }, AUTO_BUILD_MS);
        return;
      }
      let run = ast;
      if (graph.length > 0) {
        set({ phase: 'running', error: null });
        const matches = new Map<string, ShareMatch[]>();
        const resolved = await withLakeBase(dossierId, (base) => resolveGraphNodes(base, ast, byCase, matches));
        if (!current(mine)) return;
        if (resolved === null) return set({ phase: 'failed', error: storageErrorText(NO_BASE) });
        run = resolved;
        set({ runAst: run, shareMatches: graph.some((n) => n.type === 'shares') ? matches : null });
      }
      if (outer.scanOnly.length > 0) return set({ phase: 'scanOnly' });
      if (outerMissing === null) return set({ phase: 'noIndex' });
      await runIndexes(mine, dossierId, graph.length > 0 ? translateImported(run, byCase).expr : outer.expr);
    } catch (err) {
      if (!current(mine)) return;
      if (err instanceof NotServed) set({ phase: 'refused', refused: graphNodesOf(ast).map((n) => ({ field: graphName(n), reason: 'within' as const })) });
      else if (err instanceof WithinTooLarge) set({ phase: 'refused', refused: [], withinReached: { what: err.what, reached: err.reached, max: err.max, unit: err.unit } });
      else set({ phase: 'failed', error: message(err) });
    }
  };

  return {
    ...EMPTY,
    scanBudget: SCAN_STEP,
    keysVersion: 0,

    plan: (dossierId, ast, text) => {
      const key = `${dossierId}\n${text.trim()}`;
      const state = get();
      // The same query again (data or tab changed): its answer stands
      if (state.key === key && state.phase !== 'failed') return;
      const mine = ++seq;
      if (autoTimer) clearTimeout(autoTimer);
      autoTimer = null;
      if (incomplete(ast)) {
        if (planTimer) clearTimeout(planTimer);
        planTimer = null;
        set({ ...EMPTY, key, dossierId, ast, phase: 'incomplete' });
        return;
      }
      set({ ...EMPTY, key, dossierId, ast, phase: 'planning' });
      if (planTimer) clearTimeout(planTimer);
      planTimer = setTimeout(() => {
        planTimer = null;
        if (current(mine)) void planNow(mine, dossierId, ast);
      }, PLAN_DELAY_MS);
    },

    buildMissing: async () => {
      const { dossierId, ast, missing, phase } = get();
      if (!dossierId || !ast || phase !== 'needsIndex' || missing.length === 0) return;
      const mine = seq;
      set({ phase: 'building', built: 0, error: null });
      try {
        // Recorded as built for a query; the oldest ones so built dropped beyond the few kept
        const keep = new Set(get().queryNeeds);
        const done = await withLakeBase(dossierId, (base) =>
          buildQueryIndexes(base, missing, keep, (n) => {
            if (current(mine)) set({ built: n });
          }).then(() => true));
        if (done === null) throw NO_BASE;
        if (!current(mine)) return;
        set({ missing: [] });
        await planNow(mine, dossierId, ast);
      } catch (err) {
        if (current(mine)) set({ phase: 'failed', error: message(err) });
      }
    },

    scanMore: async () => {
      const { dossierId, ast: asked, runAst, phase, scan, ids, scanBudget } = get();
      const ast = runAst ?? asked;
      if (!dossierId || !ast || phase === 'scanning' || phase === 'building' || phase === 'running' || phase === 'refused') return;
      // Ended, or answered by the indexes: nothing more to read
      if (scan !== null && scan.next === null) return;
      if (phase === 'done' && scan === null) return;
      const mine = seq;
      stopRequested = false;
      set({ phase: 'scanning', served: 'scan', error: null });
      // Step after step to the end of the DataLake, unless stopped (« Continue » goes on from there)
      let at = scan;
      let found = ids;
      let counted = scan === null ? 0 : (get().total ?? 0);
      try {
        for (;;) {
          const step = await withLakeBase(dossierId, (base) => scanStep(base, ast, at?.next ?? null, scanBudget));
          if (!current(mine)) return;
          if (step === null) return set({ phase: 'failed', error: storageErrorText(NO_BASE) });
          if (found.length < KEPT_IDS) found = [...found, ...step.ids.slice(0, KEPT_IDS - found.length)];
          counted += step.ids.length;
          at = { next: step.next, read: (at?.read ?? 0) + step.read };
          const last = step.next === null || stopRequested;
          set({ phase: last ? 'done' : 'scanning', ids: found, scan: at, total: counted });
          if (last) return;
        }
      } catch (err) {
        if (current(mine)) set({ phase: 'failed', error: message(err) });
      }
    },

    stopScan: () => {
      stopRequested = true;
    },

    allFoundIds: async () => {
      const { dossierId, ast, runAst, ids, total, served } = get();
      if (!dossierId || !ast || total === null) return null;
      if (total <= ids.length) return ids;
      if (served !== 'indexes') return null;
      const { byCase } = await keysOf(dossierId);
      const expr = translateImported(runAst ?? ast, byCase).expr;
      const r = await withLakeBase(dossierId, (base) => idsByIndexes(base, expr, Infinity));
      return r?.ids ?? null;
    },

    answerSet: async (base, key) => {
      const { dossierId, ast, runAst, served, phase, links, key: shown } = get();
      if (!dossierId || !ast || shown !== key || served !== 'indexes' || phase !== 'done' || links) return null;
      const { byCase } = await keysOf(dossierId);
      const expr = translateImported(runAst ?? ast, byCase).expr;
      try {
        return (await base.idSetOfQuery(IMPORTED_ELEMENTS, expr)).set;
      } catch (err) {
        console.warn('[ZN] Answer not kept by the base, its ids sent instead', err);
        return null;
      }
    },

    clear: () => {
      seq++;
      if (autoTimer) clearTimeout(autoTimer);
      autoTimer = null;
      if (planTimer) clearTimeout(planTimer);
      planTimer = null;
      set({ ...EMPTY });
    },
  };
});
