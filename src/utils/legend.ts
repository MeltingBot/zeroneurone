import type { Element, ElementShape, LegendEntry, LegendKind, Link, LinkStyle, TagSet } from '../types';

export const LEGEND_MAX_ENTRIES = 50;
export const LEGEND_MAX_LABEL = 80;

const KINDS: readonly LegendKind[] = ['elementColor', 'elementShape', 'linkColor', 'linkStyle'];
const SHAPES: readonly ElementShape[] = ['circle', 'square', 'diamond', 'rectangle', 'hexagon'];
const LINK_STYLES: readonly LinkStyle[] = ['solid', 'dashed', 'dotted'];

/** Identity of a legend entry: one line per visual */
export function legendKey(entry: Pick<LegendEntry, 'kind' | 'value'>): string {
  return `${entry.kind}:${entry.value}`;
}

function isLegendEntry(value: unknown): value is LegendEntry {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (!KINDS.includes(v.kind as LegendKind)) return false;
  if (typeof v.value !== 'string' || v.value.length === 0 || v.value.length > 200) return false;
  if (typeof v.label !== 'string' || v.label.length > LEGEND_MAX_LABEL) return false;
  if (v.kind === 'elementShape') return SHAPES.includes(v.value as ElementShape);
  if (v.kind === 'linkStyle') return LINK_STYLES.includes(v.value as LinkStyle);
  return true;
}

/** A legend as read from the Y.Doc meta map or an imported archive (untrusted shape) */
export function isLegend(value: unknown): value is LegendEntry[] {
  if (!Array.isArray(value) || value.length > LEGEND_MAX_ENTRIES) return false;
  if (!value.every(isLegendEntry)) return false;
  return new Set(value.map(legendKey)).size === value.length;
}

/** A visual used in the dossier, with how many elements or links carry it */
export interface LegendCandidate {
  kind: LegendKind;
  value: string;
  count: number;
  /** Name of the tag whose default visual this is, on the elements that carry it */
  tagLabel?: string;
}

const tagKey = (name: string) => name.trim().toLowerCase();
const sameValue = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Visuals used in the dossier, most used first within each kind. Groups and
 * annotations are left out: their colour frames or notes, it does not code
 * anything. Solid links are left out too, being the usual line.
 */
export function collectLegendCandidates(elements: Element[], links: Link[], tagSets: Iterable<TagSet> = []): LegendCandidate[] {
  const counts = new Map<string, LegendCandidate>();
  const families = new Map<string, TagSet>();
  for (const ts of tagSets) families.set(tagKey(ts.name), ts);
  // Per visual, how many elements carry a tag whose default visual it is
  const votes = new Map<string, Map<string, number>>();
  const vote = (kind: LegendKind, value: string, name: string) => {
    const key = legendKey({ kind, value });
    const byName = votes.get(key) ?? new Map<string, number>();
    byName.set(name, (byName.get(name) ?? 0) + 1);
    votes.set(key, byName);
  };
  const add = (kind: LegendKind, value: string | null | undefined) => {
    if (!value) return;
    const key = legendKey({ kind, value });
    const found = counts.get(key);
    if (found) found.count++;
    else counts.set(key, { kind, value, count: 1 });
  };
  for (const el of elements) {
    if (el.isGroup || el.isAnnotation) continue;
    add('elementColor', el.visual?.color);
    add('elementShape', el.visual?.shape);
    for (const tag of el.tags ?? []) {
      const ts = families.get(tagKey(tag));
      if (!ts) continue;
      if (sameValue(ts.defaultVisual.color, el.visual?.color)) vote('elementColor', el.visual.color, ts.name);
      if (sameValue(ts.defaultVisual.shape, el.visual?.shape)) vote('elementShape', el.visual.shape, ts.name);
    }
  }
  for (const [key, byName] of votes) {
    const best = [...byName].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const candidate = counts.get(key);
    if (candidate && best) candidate.tagLabel = best[0].slice(0, LEGEND_MAX_LABEL);
  }
  for (const link of links) {
    add('linkColor', link.visual?.color);
    if (link.visual?.style && link.visual.style !== 'solid') add('linkStyle', link.visual.style);
  }
  return [...counts.values()].sort((a, b) =>
    KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.count - a.count);
}

/** Entries of `incoming` whose visual `current` does not have yet, appended within the limit */
export function mergeLegend(current: LegendEntry[], incoming: LegendEntry[]): LegendEntry[] {
  const known = new Set(current.map(legendKey));
  const added = incoming.filter((e) => !known.has(legendKey(e)));
  return [...current, ...added].slice(0, LEGEND_MAX_ENTRIES);
}
