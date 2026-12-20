import type { Element, Link, Property } from '../types';
import { parseRegexQuery } from '../utils/textMatcher';
import { IMPORTED_ID_PROPERTY, REFERENTIAL_ID_PROPERTY } from '../db/importedData';
import { LINK_COUNT_PROPERTY } from './importedPromotion';

/**
 * Replace text across the graph: element and link labels, notes, and text
 * property values. Plain text is found with case ignored and put back as
 * typed; a regex (regex mode, or /pattern/ and /pattern/i) may use $1, $2…
 */

/** Property types whose value is free text a replacement may rewrite (a 'link' is an address, left as is) */
const TEXT_PROPERTY_TYPES = new Set<Property['type']>([undefined, 'text', 'choice']);

/**
 * Keys whose value is a reference, not text: the DataLake row a copy comes
 * from, and the key plugins find a device's node by. Rewriting them would
 * cut the element from what it stands for.
 */
const REFERENCE_PROPERTY_KEYS = new Set([IMPORTED_ID_PROPERTY, REFERENTIAL_ID_PROPERTY, LINK_COUNT_PROPERTY, 'device_key']);

export interface ReplaceChange<T> {
  id: string;
  /** Previous values of the fields changed, for undo */
  before: Partial<T>;
  after: Partial<T>;
  /** Occurrences replaced in this item */
  count: number;
}

export interface ReplacePlan {
  elements: ReplaceChange<Element>[];
  links: ReplaceChange<Link>[];
  /** Occurrences replaced in all */
  total: number;
}

export interface ReplaceOptions {
  /** Plain text only: not inside a longer word (« Marc » leaves « Marcel ») */
  wholeWord?: boolean;
  /** Plain text only: capitals as typed */
  matchCase?: boolean;
}

/** A letter, digit or underscore of any script: what a whole word must not touch */
const WORD_CHAR = '[\\p{L}\\p{N}_]';

/**
 * The pattern a search stands for, every occurrence: null when it finds
 * nothing to look for. The options are for plain text; a regex says it itself.
 */
export function replacePattern(query: string, regexMode = false, options: ReplaceOptions = {}): { re: RegExp; literal: boolean } | null {
  const regex = parseRegexQuery(query, regexMode);
  if (regex) {
    if (regex.kind !== 'regex') return null;
    const flags = regex.re.flags.includes('g') ? regex.re.flags : regex.re.flags + 'g';
    return { re: new RegExp(regex.re.source, flags), literal: false };
  }
  const needle = query.trim();
  if (!needle) return null;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const source = options.wholeWord ? `(?<!${WORD_CHAR})${escaped}(?!${WORD_CHAR})` : escaped;
  return { re: new RegExp(source, options.matchCase ? 'gu' : 'giu'), literal: true };
}

/** A regex replacement with $$, $&, $1… and $<name> read as String.replace reads them */
function expandReplacement(replacement: string, found: string, groups: (string | undefined)[], named?: Record<string, string | undefined>): string {
  return replacement.replace(/\$(\$|&|<[^>]*>|\d{1,2})/g, (token, key: string) => {
    if (key === '$') return '$';
    if (key === '&') return found;
    if (key.startsWith('<')) return named ? named[key.slice(1, -1)] ?? '' : token;
    const n = Number(key);
    if (n >= 1 && n <= groups.length) return groups[n - 1] ?? '';
    // $12 with fewer groups: $1 then a literal 2, as String.replace does
    if (key.length === 2 && Number(key[0]) >= 1 && Number(key[0]) <= groups.length) return (groups[Number(key[0]) - 1] ?? '') + key[1];
    return token;
  });
}

/** `text` with every occurrence replaced, and how many; an empty match is left alone */
function replaceIn(text: string, re: RegExp, replacement: string, literal: boolean): { text: string; count: number } {
  let count = 0;
  re.lastIndex = 0;
  const out = text.replace(re, (...args: unknown[]) => {
    const found = args[0] as string;
    if (!found) return found;
    count++;
    if (literal) return replacement;
    // Arguments: match, groups…, offset, string, then named groups when the regex has some
    const named = typeof args[args.length - 1] === 'object' ? args[args.length - 1] as Record<string, string | undefined> : undefined;
    const groups = args.slice(1, named ? -3 : -2) as (string | undefined)[];
    return expandReplacement(replacement, found, groups, named);
  });
  return { text: count ? out : text, count };
}

function planItem<T extends { id: string; label: string; notes?: string; properties?: Property[] }>(
  item: T, re: RegExp, replacement: string, literal: boolean,
): ReplaceChange<T> | null {
  const before: Partial<T> = {};
  const after: Partial<T> = {};
  let count = 0;
  const label = replaceIn(item.label ?? '', re, replacement, literal);
  if (label.count) {
    before.label = item.label;
    after.label = label.text;
    count += label.count;
  }
  if (item.notes) {
    const notes = replaceIn(item.notes, re, replacement, literal);
    if (notes.count) {
      before.notes = item.notes;
      after.notes = notes.text;
      count += notes.count;
    }
  }
  if (item.properties?.length) {
    let changed = false;
    const properties = item.properties.map((p) => {
      if (typeof p.value !== 'string' || !TEXT_PROPERTY_TYPES.has(p.type) || REFERENCE_PROPERTY_KEYS.has(p.key)) return p;
      const value = replaceIn(p.value, re, replacement, literal);
      if (!value.count) return p;
      changed = true;
      count += value.count;
      return { ...p, value: value.text };
    });
    if (changed) {
      before.properties = item.properties;
      after.properties = properties;
    }
  }
  return count ? { id: item.id, before, after, count } : null;
}

/**
 * What replacing `query` by `replacement` would change. `scope`, when given,
 * keeps only the elements and links it names (the selection).
 */
export function planReplace(
  elements: readonly Element[],
  links: readonly Link[],
  query: string,
  replacement: string,
  regexMode = false,
  scope?: { elementIds: ReadonlySet<string>; linkIds: ReadonlySet<string> },
  options: ReplaceOptions = {},
): ReplacePlan | null {
  const pattern = replacePattern(query, regexMode, options);
  if (!pattern) return null;
  const { re, literal } = pattern;
  const plan: ReplacePlan = { elements: [], links: [], total: 0 };
  for (const el of elements) {
    if (scope && !scope.elementIds.has(el.id)) continue;
    const change = planItem(el, re, replacement, literal);
    if (change) { plan.elements.push(change); plan.total += change.count; }
  }
  for (const lk of links) {
    if (scope && !scope.linkIds.has(lk.id)) continue;
    const change = planItem(lk, re, replacement, literal);
    if (change) { plan.links.push(change); plan.total += change.count; }
  }
  return plan;
}
