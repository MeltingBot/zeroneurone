/**
 * What the canvas needs for one area of the view: the elements in it and the
 * links drawn from them, by ids. Two ways that must agree exactly:
 * - `gatherMemory`, from the store's arrays (the reference);
 * - `gatherEngine`, from the dossier's NeuroneDB base, reading the area only.
 *
 * "In the area" is defined on the stored data alone (no measured size, no
 * degree count), wide enough to cover what React Flow draws:
 * - an element's box is its size (custom, or estimated from its visual and
 *   label) grown three times around its center (sizing by number of links
 *   draws a node up to three times larger, centered);
 * - a group's box is its own size;
 * - positions of children are relative to their group (chained through
 *   nested groups): a child counts when its own box meets the area and every
 *   group above it is within REACH of the area (a child drawn far outside
 *   its group is missed);
 * - the groups above an element taken are taken too (React Flow places a
 *   child in its parent), when they are shown;
 * - a link is taken when both ends are shown and one of them is taken; its
 *   other end is then taken too (an edge needs both nodes).
 *
 * Not covered: the time filter (it classifies with the whole dossier); the
 * caller falls back to the store while it is active.
 */

import type { Element, Link } from '../../types';
import { computeElementDimensions } from '../../utils/elementDimensions';
import { compareCanonical } from '../../utils/canonicalOrder';
import type { NeuroneDBHandle } from '../../db/neuronedbStorage';

export interface Area {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Largest estimated element side, and the size above which an element is
 * looked up by its custom size instead of by its position.
 */
export const REACH = 400;
/** Default size of a group without custom dimensions (GroupNode's minimum). */
const GROUP_W = 150;
const GROUP_H = 100;

/** What decides whether an element is shown, apart from the area. */
export interface Shown {
  /** Hidden by the view (filters, hidden ids, query filter). */
  hidden: (el: Element) => boolean;
  /** The open tab (null: none), its members and the elements excluded from it. */
  activeTabId: string | null;
  members: ReadonlySet<string>;
  excluded: ReadonlySet<string>;
}

export interface Gathered {
  /** Ids in canonical order (creation date, then id). */
  elementIds: string[];
  linkIds: string[];
}

type Box = Area;

const meets = (a: Box, b: Box) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
const grow = (a: Area, by: number): Area => ({ minX: a.minX - by, minY: a.minY - by, maxX: a.maxX + by, maxY: a.maxY + by });

/** Absolute position: relative positions added up through the groups above. */
function absolute(el: Element, byId: (id: string) => Element | undefined): { x: number; y: number } {
  let x = el.position.x;
  let y = el.position.y;
  const seen = new Set<string>([el.id]);
  for (let p = el.parentGroupId ? byId(el.parentGroupId) : undefined; p && !seen.has(p.id); p = p.parentGroupId ? byId(p.parentGroupId) : undefined) {
    seen.add(p.id);
    x += p.position.x;
    y += p.position.y;
  }
  return { x, y };
}

function size(el: Element): { w: number; h: number } {
  if (el.isGroup) return { w: el.visual.customWidth ?? GROUP_W, h: el.visual.customHeight ?? GROUP_H };
  const hasImage = (el.assetIds?.length ?? 0) > 0 && el.visual.hideMedia !== true;
  const d = computeElementDimensions(el.visual, el.label || '', hasImage);
  return { w: d.width, h: d.height };
}

/** The box an element may be drawn in (see the header). */
export function drawnBox(el: Element, byId: (id: string) => Element | undefined): Box {
  const p = absolute(el, byId);
  const { w, h } = size(el);
  if (el.isGroup) return { minX: p.x, minY: p.y, maxX: p.x + w, maxY: p.y + h };
  const cx = p.x + w / 2;
  const cy = p.y + h / 2;
  return { minX: cx - 1.5 * w, minY: cy - 1.5 * h, maxX: cx + 1.5 * w, maxY: cy + 1.5 * h };
}

/** Groups above an element, nearest first (a cycle stops the walk). */
function ancestors(el: Element, byId: (id: string) => Element | undefined): Element[] {
  const out: Element[] = [];
  const seen = new Set<string>([el.id]);
  for (let p = el.parentGroupId ? byId(el.parentGroupId) : undefined; p && !seen.has(p.id); p = p.parentGroupId ? byId(p.parentGroupId) : undefined) {
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

/** Elements of the open tab's members' links outside it, not excluded (as tabGhostIds). */
function ghostsOf(pairs: Iterable<[string, string]>, s: Shown): Set<string> {
  const ghosts = new Set<string>();
  if (s.activeTabId === null || s.members.size === 0) return ghosts;
  for (const [a, b] of pairs) {
    if (s.members.has(a) && !s.members.has(b) && !s.excluded.has(b)) ghosts.add(b);
    if (s.members.has(b) && !s.members.has(a) && !s.excluded.has(a)) ghosts.add(a);
  }
  return ghosts;
}

function isShown(el: Element, s: Shown, ghosts: ReadonlySet<string>): boolean {
  if (s.hidden(el)) return false;
  return s.activeTabId === null || s.members.has(el.id) || ghosts.has(el.id);
}

/** Whether an element is in the area by itself (its box, and its groups within REACH). */
function inArea(el: Element, area: Area, byId: (id: string) => Element | undefined): boolean {
  if (!meets(drawnBox(el, byId), area)) return false;
  const near = grow(area, REACH);
  return ancestors(el, byId).every((g) => meets(drawnBox(g, byId), near));
}

/** The rest of the rules (groups above, links, far ends), shared by both ways. */
function close(
  taken0: Element[],
  links: readonly Link[],
  byId: (id: string) => Element | undefined,
  shown: (el: Element) => boolean,
): Gathered {
  const taken = new Map<string, Element>();
  const take = (el: Element) => {
    if (taken.has(el.id)) return;
    taken.set(el.id, el);
    for (const g of ancestors(el, byId)) if (shown(g)) taken.set(g.id, g);
  };
  for (const el of taken0) take(el);
  const first = new Set(taken.keys());
  const kept: Link[] = [];
  for (const l of links) {
    if (!first.has(l.fromId) && !first.has(l.toId)) continue;
    const a = byId(l.fromId);
    const b = byId(l.toId);
    if (!a || !b || !shown(a) || !shown(b)) continue;
    kept.push(l);
    take(a);
    take(b);
  }
  return {
    elementIds: [...taken.values()].sort(compareCanonical).map((e) => e.id),
    linkIds: kept.sort(compareCanonical).map((l) => l.id),
  };
}

/** The reference: from the store's arrays. */
export function gatherMemory(elements: readonly Element[], links: readonly Link[], s: Shown, area: Area): Gathered {
  const byIdMap = new Map(elements.map((e) => [e.id as string, e]));
  const byId = (id: string) => byIdMap.get(id);
  const ghosts = ghostsOf(links.map((l) => [l.fromId, l.toId] as [string, string]), s);
  const shown = (el: Element) => isShown(el, s, ghosts);
  const first = elements.filter((el) => shown(el) && inArea(el, area, byId));
  return close(first, links, byId, shown);
}

type Base = Pick<NeuroneDBHandle, 'inBox' | 'find' | 'getMany' | 'adjacent'>;

const ELEMENTS = 'elements';
const LINKS = 'links';
/** Values per `in` condition (the engine's own limit). */
const IN_CHUNK = 10_000;
/** Elements read at most from the area; beyond, null (the caller shows a density instead). */
export const GATHER_LIMIT = 20_000;

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

async function findAll(base: Base, collection: string, where: Record<string, unknown>): Promise<Element[]> {
  const out: Element[] = [];
  for (let after: string | null = null; ; ) {
    const page: { docs: { id: string }[]; next: string | null } = await base.find(collection, { where, limit: 10_000, after });
    out.push(...(page.docs as unknown as Element[]));
    if ((after = page.next) === null) return out;
  }
}

/**
 * From the base, reading the area only: elements by the canvas point index,
 * groups and large elements by their fields, children by their group, links
 * by their ends. Null when the area holds more than GATHER_LIMIT elements.
 * `read` turns a stored row into an element (rowFormat).
 */
type Row = Record<string, unknown>;

export async function gatherEngine(base: Base, s: Shown, area: Area, readRow: (row: Row) => Row = (r) => r): Promise<Gathered | null> {
  const read = <T>(row: T): T => readRow(row as unknown as Row) as unknown as T;
  const docs = new Map<string, Element>();
  const keep = (rows: Element[]) => {
    for (const r of rows) if (!docs.has(r.id)) docs.set(r.id, read(r));
  };
  // Groups: all of them (few); their boxes need the whole chain above
  keep(await findAll(base, ELEMENTS, { isGroup: true }));
  const byId = (id: string) => docs.get(id);
  // Top-level elements near the area (a child's position is relative: dropped here, found by its group)
  const box = await base.inBox(ELEMENTS, 'canvas', grow(area, 2 * REACH), { limit: GATHER_LIMIT + 1 });
  if (box.truncated || box.docs.length > GATHER_LIMIT) return null;
  keep((box.docs as unknown as Element[]).filter((d) => !d.parentGroupId));
  // Elements drawn larger than REACH, wherever their corner is
  for (const field of ['visual.customWidth', 'visual.customHeight']) keep(await findAll(base, ELEMENTS, { [field]: { gte: REACH } }));
  // Children of the groups near the area (every group above them near too)
  const near = grow(area, REACH);
  const groups = [...docs.values()].filter((g) => g.isGroup && meets(drawnBox(g, byId), near) && ancestors(g, byId).every((a) => meets(drawnBox(a, byId), near)));
  for (const part of chunks(groups.map((g) => g.id as string), IN_CHUNK)) keep(await findAll(base, ELEMENTS, { parentGroupId: { in: part } }));

  // Ghosts of the open tab: neighbours of its members
  let ghosts = new Set<string>();
  if (s.activeTabId !== null && s.members.size > 0) {
    const pairs: [string, string][] = [];
    for (const part of chunks([...s.members], IN_CHUNK)) pairs.push(...(await base.adjacent(LINKS, part)));
    ghosts = ghostsOf(pairs, s);
  }
  const shown = (el: Element) => isShown(el, s, ghosts);
  const first = [...docs.values()].filter((el) => shown(el) && inArea(el, area, byId));

  // Links touching what is taken (the groups above included), and their other ends
  const ends = new Set<string>();
  for (const el of first) {
    ends.add(el.id);
    for (const g of ancestors(el, byId)) if (shown(g)) ends.add(g.id);
  }
  const links = new Map<string, Link>();
  for (const part of chunks([...ends], IN_CHUNK)) {
    for (const end of ['fromId', 'toId']) for (const l of (await findAll(base, LINKS, { [end]: { in: part } })) as unknown as Link[]) links.set(l.id, read(l));
  }
  const missing = [...new Set([...links.values()].flatMap((l) => [l.fromId, l.toId]))].filter((id) => !docs.has(id));
  for (const part of chunks(missing, IN_CHUNK)) keep(((await base.getMany(ELEMENTS, part)) as unknown as (Element | null)[]).filter((d): d is Element => d !== null));
  // Groups above the far ends are among the groups read first
  return close(first, [...links.values()], byId, shown);
}
