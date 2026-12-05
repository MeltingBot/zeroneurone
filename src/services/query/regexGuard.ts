import { searchService } from '../searchService';
import { queryRegexes } from './regexes';
import type { QueryNode } from './types';

/**
 * A MATCHES regex runs on the page, where one that backtracks without end
 * (`/(a+)+$/`) would freeze it. Before a query applies one, it is tried off the
 * page, within a delay, on the dossier's indexed text (searchService). The
 * verdict is kept per dossier: a query re-runs at each change of the data, a
 * plugin asks again and again, the regex is tried once.
 *
 * Tries run one after the other: the query panel and a plugin asking at the
 * same time do not cancel each other's.
 */

type Verdict = 'safe' | 'slow';

const verdicts = new Map<string, Verdict>();
const inFlight = new Map<string, Promise<Verdict | 'cancelled'>>();
let queue: Promise<unknown> = Promise.resolve();

const keyOf = (dossierId: string, re: RegExp) => `${dossierId}\n${re}`;

/** The first regex of the query already found too slow, as /pattern/flags; null if none */
export function knownSlowRegex(ast: QueryNode, dossierId: string): string | null {
  for (const re of queryRegexes(ast)) {
    if (verdicts.get(keyOf(dossierId, re)) === 'slow') return String(re);
  }
  return null;
}

/** Whether the query has a regex not tried yet */
export function hasUntriedRegex(ast: QueryNode, dossierId: string): boolean {
  return queryRegexes(ast).some((re) => !verdicts.has(keyOf(dossierId, re)));
}

function tryRegex(re: RegExp, dossierId: string): Promise<Verdict | 'cancelled'> {
  const key = keyOf(dossierId, re);
  const known = verdicts.get(key);
  if (known) return Promise.resolve(known);
  const running = inFlight.get(key);
  if (running) return running;
  const attempt = queue.then(() => searchService.probeRegex(re)).then((verdict) => {
    inFlight.delete(key);
    // Cancelled when the dossier closed: nothing to keep
    if (verdict !== 'cancelled') verdicts.set(key, verdict);
    return verdict;
  });
  inFlight.set(key, attempt);
  queue = attempt.catch(() => undefined);
  return attempt;
}

/**
 * Try the query's regexes not tried yet. The first one too slow, as
 * /pattern/flags; null when all can run; 'cancelled' when the dossier closed.
 */
export async function checkQueryRegexes(ast: QueryNode, dossierId: string): Promise<string | null | 'cancelled'> {
  for (const re of queryRegexes(ast)) {
    const verdict = await tryRegex(re, dossierId);
    if (verdict === 'cancelled') return 'cancelled';
    if (verdict === 'slow') return String(re);
  }
  return null;
}
