import { REGEX_LITERAL } from './types';
import type { QueryNode } from './types';
import { matchesPattern } from './evaluator';

/**
 * Why a MATCHES value cannot run, or null when it can. MATCHES runs on NeuroneDB's linear-time engine
 * (evaluator.ts, matchesPattern): it refuses back references and lookaround, which JavaScript accepts.
 * Said at parse time, so that such a query is an error instead of quietly finding nothing (on the
 * graph, on the DataLake, in a saved query or a plugin's).
 */
export function refusedMatches(value: unknown): string | null {
  let pattern = String(value ?? '');
  let flags = '';
  const literal = REGEX_LITERAL.exec(pattern);
  if (literal) {
    pattern = literal[1]!;
    flags = literal[2]!;
  }
  if (matchesPattern(pattern, flags) !== null) return null;
  try {
    new RegExp(pattern, flags);
  } catch {
    return `Invalid regular expression: /${pattern}/`;
  }
  return `MATCHES does not support back references (\\1, \\k<name>) or lookaround ((?=…), (?!…), (?<=…), (?<!…)): /${pattern}/`;
}

/** The first MATCHES condition of a query that cannot run (refusedMatches), or null. */
export function findRefusedMatches(node: QueryNode): string | null {
  const walk = (v: unknown): string | null => {
    if (Array.isArray(v)) {
      for (const item of v) {
        const found = walk(item);
        if (found) return found;
      }
      return null;
    }
    if (v === null || typeof v !== 'object' || v instanceof Date) return null;
    const o = v as Record<string, unknown>;
    if (o.type === 'condition' && o.operator === 'matches') return refusedMatches(o.value);
    for (const child of Object.values(o)) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(node);
}
