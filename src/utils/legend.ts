import type { Element, ElementShape, LegendEntry, Link, LinkStyle, TagSet } from '../types';
import { isGeoPolygon } from './geo';

export const LEGEND_MAX_ENTRIES = 50;
export const LEGEND_MAX_LABEL = 80;

const SHAPES: readonly ElementShape[] = ['circle', 'square', 'diamond', 'rectangle', 'hexagon'];
const LINK_STYLES: readonly LinkStyle[] = ['solid', 'dashed', 'dotted'];

/** Identity of a legend entry: one line per visual (combination) */
export function legendKey(entry: Pick<LegendEntry, 'target' | 'color' | 'shape' | 'style'>): string {
  return `${entry.target}|${entry.color ?? ''}|${entry.shape ?? entry.style ?? ''}`;
}

function isLegendEntry(value: unknown): value is LegendEntry {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.target !== 'element' && v.target !== 'zone' && v.target !== 'link') return false;
  if (typeof v.label !== 'string' || v.label.length > LEGEND_MAX_LABEL) return false;
  if (v.color !== undefined && (typeof v.color !== 'string' || v.color.length === 0 || v.color.length > 200)) return false;
  if (v.target === 'zone') return v.color !== undefined && v.shape === undefined && v.style === undefined;
  if (v.target === 'element') {
    if (v.style !== undefined) return false;
    if (v.shape !== undefined && !SHAPES.includes(v.shape as ElementShape)) return false;
    return v.color !== undefined || v.shape !== undefined;
  }
  if (v.shape !== undefined) return false;
  if (v.style !== undefined && !LINK_STYLES.includes(v.style as LinkStyle)) return false;
  return v.color !== undefined || v.style !== undefined;
}

/** A legend as read from the Y.Doc meta map or an imported archive (untrusted shape) */
export function isLegend(value: unknown): value is LegendEntry[] {
  if (!Array.isArray(value) || value.length > LEGEND_MAX_ENTRIES) return false;
  if (!value.every(isLegendEntry)) return false;
  return new Set(value.map(legendKey)).size === value.length;
}

/** The same entry without one of its visuals; null when nothing would be left */
export function withoutPart(entry: LegendEntry, part: 'color' | 'shape' | 'style'): LegendEntry | null {
  const { [part]: _, ...rest } = entry;
  const next = rest as LegendEntry;
  return next.color !== undefined || next.shape !== undefined || next.style !== undefined ? next : null;
}

/** A visual (combination) in use, with how many elements or links carry it */
export interface LegendCandidate {
  target: LegendEntry['target'];
  color?: string;
  shape?: ElementShape;
  style?: LinkStyle;
  count: number;
  /** Name of the tag whose default visual this is */
  tagLabel?: string;
}

const tagKey = (name: string) => name.trim().toLowerCase();
const sameValue = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Visuals in use, most used first, elements, then map zones, then links: each
 * element's colour + shape, each zone's colour, each link's colour + style (a solid line, the usual one,
 * leaves the style out). Groups and annotations are left out: their colour
 * frames or notes, it does not code anything.
 *
 * Tags with a default visual carried by elements that show it add their own
 * line, with only the parts the tag sets (a colour alone if it sets no shape),
 * named after the tag.
 */
export function collectLegendCandidates(elements: Element[], links: Link[], tagSets: Iterable<TagSet> = []): LegendCandidate[] {
  const found = new Map<string, LegendCandidate>();
  const add = (entry: Omit<LegendCandidate, 'count'>) => {
    const key = legendKey(entry);
    const known = found.get(key);
    if (known) known.count++;
    else found.set(key, { ...entry, count: 1 });
  };
  const families = new Map<string, TagSet>();
  for (const ts of tagSets) {
    if (ts.defaultVisual.color || ts.defaultVisual.shape) families.set(tagKey(ts.name), ts);
  }
  const fromTags = new Map<string, LegendCandidate>();

  for (const el of elements) {
    if (el.isGroup || el.isAnnotation) continue;
    const color = el.visual?.color || undefined;
    const shape = el.visual?.shape || undefined;
    if (color || shape) add({ target: 'element', color, shape });
    // A zone on the map shows its colour only
    const zone = !!color && isGeoPolygon(el.geo);
    if (zone) add({ target: 'zone', color });
    for (const tag of el.tags ?? []) {
      const ts = families.get(tagKey(tag));
      if (!ts) continue;
      if (zone && sameValue(ts.defaultVisual.color, color)) {
        const zoneKey = legendKey({ target: 'zone', color });
        const known = fromTags.get(zoneKey);
        if (known) known.count++;
        else fromTags.set(zoneKey, { target: 'zone', color, count: 1, tagLabel: ts.name.slice(0, LEGEND_MAX_LABEL) });
      }
      const { color: tsColor, shape: tsShape } = ts.defaultVisual;
      if (tsColor && !sameValue(tsColor, color)) continue;
      if (tsShape && tsShape !== shape) continue;
      const entry = { target: 'element' as const, color: tsColor ? color : undefined, shape: tsShape ?? undefined };
      const key = legendKey(entry);
      const known = fromTags.get(key);
      if (known) known.count++;
      else fromTags.set(key, { ...entry, count: 1, tagLabel: ts.name.slice(0, LEGEND_MAX_LABEL) });
    }
  }
  for (const link of links) {
    const color = link.visual?.color || undefined;
    const style = link.visual?.style && link.visual.style !== 'solid' ? link.visual.style : undefined;
    if (color || style) add({ target: 'link', color, style });
  }

  // A tag line that is also a combination in use names it
  for (const [key, tagged] of fromTags) {
    const known = found.get(key);
    if (known) known.tagLabel = tagged.tagLabel;
    else found.set(key, tagged);
  }
  const order = { element: 0, zone: 1, link: 2 };
  return [...found.values()].sort((a, b) => order[a.target] - order[b.target] || b.count - a.count);
}

/** Entries of `incoming` whose visual `current` does not have yet, appended within the limit */
export function mergeLegend(current: LegendEntry[], incoming: LegendEntry[]): LegendEntry[] {
  const known = new Set(current.map(legendKey));
  const added = incoming.filter((e) => !known.has(legendKey(e)));
  return [...current, ...added].slice(0, LEGEND_MAX_ENTRIES);
}
