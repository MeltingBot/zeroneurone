/**
 * Groups inside groups, at any depth, as React Flow wants them. Pure, no store.
 */

import type { Node } from '@xyflow/react';

/** Whether a group above `id`, at any level, is in `ids`. `parentOf` gives the group an item sits in. */
export function hasAncestorIn(
  id: string,
  ids: ReadonlySet<string>,
  parentOf: (id: string) => string | null | undefined,
): boolean {
  const seen = new Set([id]);
  for (let parent = parentOf(id); parent && !seen.has(parent); parent = parentOf(parent)) {
    if (ids.has(parent)) return true;
    seen.add(parent);
  }
  return false;
}

/**
 * Every parent before its children, the order kept otherwise: React Flow
 * places a child from its parent, and leaves it at its relative position when
 * the parent comes later. Groups in a loop (damaged data) are cut from it:
 * React Flow walks up the parents without a guard. The same array when it is
 * already in order.
 */
export function parentsFirst(nodes: Node[]): Node[] {
  const placed = new Set<string>();
  let ordered = true;
  for (const n of nodes) {
    if (n.parentId && !placed.has(n.parentId)) { ordered = false; break; }
    placed.add(n.id);
  }
  if (ordered) return nodes;

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: Node[] = [];
  const done = new Set<string>();
  for (const start of nodes) {
    // From the node up to the first ancestor already placed, then back down
    const chain: Node[] = [];
    const inChain = new Set<string>();
    let n: Node | undefined = start;
    while (n && !done.has(n.id) && !inChain.has(n.id)) {
      chain.push(n);
      inChain.add(n.id);
      n = n.parentId ? byId.get(n.parentId) : undefined;
    }
    // Back on a node of this chain: a loop, opened at its last node
    const loops = n !== undefined && inChain.has(n.id);
    for (let i = chain.length - 1; i >= 0; i--) {
      let item = chain[i];
      if (loops && i === chain.length - 1) {
        const { parentId: _parent, ...rest } = item;
        item = rest;
      }
      done.add(item.id);
      out.push(item);
    }
  }
  return out;
}
