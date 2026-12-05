/**
 * What the graph exports (and a few analyses) read the same way: the
 * direction of a link, the absolute position of an element in a group, a
 * number or a colour as a file format writes it.
 */
import type { Element, Link, LinkDirection, Position } from '../types';

/** `direction`, with a fallback on the deprecated `directed` flag of older dossiers */
export function linkDirectionOf(link: Pick<Link, 'direction' | 'directed'>): LinkDirection {
  return link.direction ?? (link.directed ? 'forward' : 'none');
}

/** Position on the canvas: children of a group hold positions relative to their parent */
export function resolveAbsolutePosition(element: Element, elementsMap: Map<string, Element>): Position {
  if (!element.parentGroupId) return element.position;
  const parent = elementsMap.get(element.parentGroupId);
  if (!parent) return element.position;
  const parentPos = resolveAbsolutePosition(parent, elementsMap);
  return { x: parentPos.x + element.position.x, y: parentPos.y + element.position.y };
}

/** A number rounded to two decimals, '0' when not finite */
export function formatNumber(n: number): string {
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '0';
}

const HEX_RE = /^#[0-9a-f]{6}$/i;
const SHORT_HEX_RE = /^#[0-9a-f]{3}$/i;

/** #rrggbb in lower case, or undefined for theme variables and other CSS colours */
export function hexColor(color: string | null | undefined): string | undefined {
  if (!color) return undefined;
  if (HEX_RE.test(color)) return color.toLowerCase();
  if (SHORT_HEX_RE.test(color)) return `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`.toLowerCase();
  return undefined;
}
