/**
 * Which elements and links the canvas draws: pure functions of the dossier
 * and the view state, without React. The canvas computes them from the store
 * today; a view driven by the storage engine must give the same ids (its
 * differential test compares with these).
 */

import type { Element, Link } from '../../types';

/** Elements outside the open tab linked to one of its members (and not excluded from it): its ghosts. */
export function tabGhostIds(links: readonly Link[], activeTabId: string | null, members: ReadonlySet<string>, excluded: ReadonlySet<string>): Set<string> {
  if (activeTabId === null || members.size === 0) return new Set<string>();
  const ghosts = new Set<string>();
  for (const link of links) {
    if (members.has(link.fromId) && !members.has(link.toId)) {
      if (!excluded.has(link.toId)) ghosts.add(link.toId);
    }
    if (members.has(link.toId) && !members.has(link.fromId)) {
      if (!excluded.has(link.fromId)) ghosts.add(link.fromId);
    }
  }
  return ghosts;
}

export interface ElementFilter {
  viewHiddenIds: ReadonlySet<string>;
  temporalHiddenElementIds: ReadonlySet<string>;
  activeTabId: string | null;
  tabMemberSet: ReadonlySet<string>;
  ghostIds: ReadonlySet<string>;
}

/** Whether an element is drawn: not hidden by the view or the time filter, and in the tab (member or ghost). */
export function elementShown(el: Element, f: ElementFilter): boolean {
  if (f.viewHiddenIds.has(el.id)) return false;
  if (f.temporalHiddenElementIds.has(el.id)) return false;
  if (f.activeTabId !== null && !f.tabMemberSet.has(el.id) && !f.ghostIds.has(el.id)) return false;
  return true;
}

/** The elements drawn, in the store's order (canonical: creation date, then id). */
export function shownElements(elements: readonly Element[], f: ElementFilter): Element[] {
  return elements.filter((el) => elementShown(el, f));
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The links drawn for a view, before bundling and the cap: not hidden by the
 * time filter or the view, both ends drawn (`positions` holds the drawn
 * elements), one end at least in the rectangle. In the order of `links`.
 */
export function linksInView(
  links: readonly Link[],
  positions: ReadonlyMap<string, { x: number; y: number }>,
  f: { temporalHiddenLinkIds: ReadonlySet<string>; viewHiddenIds: ReadonlySet<string> },
  r: Rect,
): Link[] {
  const inside = (p: { x: number; y: number }) => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
  return links.filter((link) => {
    if (f.temporalHiddenLinkIds.has(link.id)) return false;
    if (f.viewHiddenIds.has(link.fromId) || f.viewHiddenIds.has(link.toId)) return false;
    const fromPos = positions.get(link.fromId);
    const toPos = positions.get(link.toId);
    // An endpoint with no position is not displayed (outside the active
    // tab, filtered, hidden): the edge cannot be drawn. Letting it through
    // would also take a place under the edge cap from a drawable one.
    if (!fromPos || !toPos) return false;
    return inside(fromPos) || inside(toPos);
  });
}
