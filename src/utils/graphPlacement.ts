import type { Element, Position } from '../types';

/** Within this distance of the graph's box, a place is in the graph */
const NEAR_GRAPH = 600;
/** Gap between the graph, or the elements an add goes with, and what is added */
const BESIDE = 250;

/**
 * Where to put what is added to the graph from elsewhere (the DataLake):
 * `wanted` (the centre of the view) when it is in or by the graph, else just
 * right of the graph: a view left on other content (the DataLake's layout,
 * a map) does not send the new elements far from the others.
 */
export function placeInGraph(elements: readonly Element[], wanted: Position): Position {
  const top = elements.filter((el) => !el.parentGroupId);
  if (top.length === 0) return wanted;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const el of top) {
    const w = el.visual?.customWidth ?? 120;
    const h = el.visual?.customHeight ?? 60;
    minX = Math.min(minX, el.position.x);
    minY = Math.min(minY, el.position.y);
    maxX = Math.max(maxX, el.position.x + w);
    maxY = Math.max(maxY, el.position.y + h);
  }
  const inside = wanted.x >= minX - NEAR_GRAPH && wanted.x <= maxX + NEAR_GRAPH
    && wanted.y >= minY - NEAR_GRAPH && wanted.y <= maxY + NEAR_GRAPH;
  return inside ? wanted : { x: Math.round(maxX + BESIDE), y: Math.round((minY + maxY) / 2) };
}

/** An element's place on the canvas, its groups' positions added (kept free of the stores) */
function absolute(el: Element, byId: ReadonlyMap<string, Element>): Position {
  let { x, y } = el.position;
  const seen = new Set([el.id]);
  for (let parent = el.parentGroupId ? byId.get(el.parentGroupId) : undefined; parent && !seen.has(parent.id); parent = parent.parentGroupId ? byId.get(parent.parentGroupId) : undefined) {
    seen.add(parent.id);
    x += parent.position.x;
    y += parent.position.y;
  }
  return { x, y };
}

/** Just right of these elements of the graph (their middle): an element added to go with them */
export function besideElements(near: readonly Element[], elements: readonly Element[]): Position | null {
  if (near.length === 0) return null;
  const byId = new Map(elements.map((el) => [el.id, el]));
  const points = near.map((el) => absolute(el, byId));
  const x = Math.max(...points.map((p) => p.x));
  const y = points.reduce((n, p) => n + p.y, 0) / points.length;
  return { x: Math.round(x + BESIDE), y: Math.round(y) };
}
