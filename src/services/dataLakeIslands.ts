import { LAYOUT_SPACING, layoutByLinks, type LayoutGraph, type LayoutResult } from './dataLakeLinksLayout';

/**
 * The DataLake laid out in islands (the « islands » layout of its canvas):
 * its communities, elements more linked among themselves than with the rest
 * (Louvain's method, modularity), each one an island laid out by its links
 * as the « links » layout lays out the whole (layoutByLinks: its most linked
 * elements in the middle, the others in rings around them); the islands set
 * in rows, the largest first, a strait between them; the elements linked to
 * nothing in a block under them. Generic: it reads the links only.
 * Deterministic: the same graph gives the same islands and places.
 */

/** An island, for its caption: its middle and top, its number of elements, its most linked element. */
export interface Island {
  x: number;
  top: number;
  /** Half its width (canvas units) */
  half: number;
  size: number;
  hub: number;
}

export interface IslandsResult extends LayoutResult {
  /** The islands of two elements or more, the largest first */
  islands: Island[];
}

/** Passes of local moves at most per level, levels at most. */
const PASSES = 12;
const LEVELS = 4;

/**
 * Communities of a graph (Louvain: local moves, then the communities as the
 * nodes of the next level). Returns the community of each node, numbered
 * from 0 in the order of their first node; a node linked to nothing is alone.
 */
export function communities(g: LayoutGraph): Int32Array {
  const { n, offsets, targets } = g;
  // Level graph: weighted adjacency, node weights (sum of the degrees of the nodes they hold)
  let ln = n;
  let lOffsets: Uint32Array = offsets;
  let lTargets: Uint32Array = targets;
  let lWeights: Float64Array = new Float64Array(targets.length).fill(1);
  let lDegree = new Float64Array(n);
  for (let i = 0; i < n; i++) lDegree[i] = offsets[i + 1]! - offsets[i]!;
  const m2 = lDegree.reduce((a, b) => a + b, 0);
  /** Community of each original node, as the levels merge them */
  const of = Int32Array.from({ length: n }, (_, i) => i);
  if (m2 === 0) return of;

  for (let level = 0; level < LEVELS; level++) {
    const comm = Int32Array.from({ length: ln }, (_, i) => i);
    const tot = Float64Array.from(lDegree);
    const order = Array.from({ length: ln }, (_, i) => i).sort((a, b) => lDegree[b]! - lDegree[a]! || a - b);
    const w = new Float64Array(ln);
    const seen: number[] = [];
    let movedAny = false;
    for (let pass = 0; pass < PASSES; pass++) {
      let moved = 0;
      for (const i of order) {
        const k = lDegree[i]!;
        if (k === 0) continue;
        const ci = comm[i]!;
        for (let e = lOffsets[i]!; e < lOffsets[i + 1]!; e++) {
          const j = lTargets[e]!;
          if (j === i) continue;
          const c = comm[j]!;
          if (w[c] === 0) seen.push(c);
          w[c]! += lWeights[e]!;
        }
        tot[ci]! -= k;
        let best = ci;
        let bestGain = w[ci]! - (tot[ci]! * k) / m2;
        for (const c of seen) {
          const gain = w[c]! - (tot[c]! * k) / m2;
          if (gain > bestGain + 1e-12) {
            best = c;
            bestGain = gain;
          }
        }
        tot[best]! += k;
        if (best !== ci) {
          comm[i] = best;
          moved++;
        }
        for (const c of seen) w[c] = 0;
        seen.length = 0;
      }
      if (moved === 0) break;
      movedAny = true;
    }
    if (!movedAny) break;
    // The communities, numbered in the order of their first node
    const renum = new Int32Array(ln).fill(-1);
    let count = 0;
    for (let i = 0; i < ln; i++) if (renum[comm[i]!] === -1) renum[comm[i]!] = count++;
    for (let i = 0; i < n; i++) of[i] = renum[comm[of[i]!]!]!;
    if (count === ln) break;
    // The next level: one node per community, the links between communities summed
    const nextDegree = new Float64Array(count);
    for (let i = 0; i < ln; i++) nextDegree[renum[comm[i]!]!]! += lDegree[i]!;
    const rows: Map<number, number>[] = Array.from({ length: count }, () => new Map());
    for (let i = 0; i < ln; i++) {
      const a = renum[comm[i]!]!;
      for (let e = lOffsets[i]!; e < lOffsets[i + 1]!; e++) {
        const b = renum[comm[lTargets[e]!]!]!;
        if (a !== b) rows[a]!.set(b, (rows[a]!.get(b) ?? 0) + lWeights[e]!);
      }
    }
    const nOffsets = new Uint32Array(count + 1);
    for (let a = 0; a < count; a++) nOffsets[a + 1] = nOffsets[a]! + rows[a]!.size;
    const nTargets = new Uint32Array(nOffsets[count]!);
    const nWeights = new Float64Array(nOffsets[count]!);
    for (let a = 0; a < count; a++) {
      let e = nOffsets[a]!;
      for (const [b, wt] of [...rows[a]!].sort((p, q) => p[0] - q[0])) {
        nTargets[e] = b;
        nWeights[e++] = wt;
      }
    }
    ln = count;
    lOffsets = nOffsets;
    lTargets = nTargets;
    lWeights = nWeights;
    lDegree = nextDegree;
  }
  // Final numbering, in the order of their first node
  const renum = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    if (!renum.has(of[i]!)) renum.set(of[i]!, renum.size);
    of[i] = renum.get(of[i]!)!;
  }
  return of;
}

/** The layout in islands of a graph (see the top of this file). */
export function layoutByIslands(g: LayoutGraph, spacing = LAYOUT_SPACING): IslandsResult {
  const { n, offsets, targets } = g;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const comm = communities(g);
  const members = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const c = comm[i]!;
    (members.get(c) ?? members.set(c, []).get(c)!).push(i);
  }
  const groups = [...members.values()];
  const isolated = groups.filter((m) => m.length === 1).flat().sort((a, b) => a - b);
  const islands = groups.filter((m) => m.length > 1).sort((a, b) => b.length - a.length || a[0]! - b[0]!);

  // Each island laid out alone, then its box
  const local = new Int32Array(n).fill(-1);
  const laid = islands.map((m) => {
    m.forEach((v, k) => (local[v] = k));
    const subOffsets = new Uint32Array(m.length + 1);
    const subTargets: number[] = [];
    let hub = m[0]!;
    m.forEach((v, k) => {
      for (let e = offsets[v]!; e < offsets[v + 1]!; e++) {
        const t = local[targets[e]!]!;
        if (t >= 0 && targets[e] !== v) subTargets.push(t);
      }
      subOffsets[k + 1] = subTargets.length;
      if (offsets[v + 1]! - offsets[v]! > offsets[hub + 1]! - offsets[hub]!) hub = v;
    });
    const r = layoutByLinks({ n: m.length, offsets: subOffsets, targets: Uint32Array.from(subTargets) }, spacing);
    m.forEach((v) => (local[v] = -1));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let k = 0; k < m.length; k++) {
      minX = Math.min(minX, r.x[k]!);
      maxX = Math.max(maxX, r.x[k]!);
      minY = Math.min(minY, r.y[k]!);
      maxY = Math.max(maxY, r.y[k]!);
    }
    return { m, r, hub, minX, minY, w: maxX - minX, h: maxY - minY, centres: r.centres };
  });

  // In rows, the largest first, a strait between them: rows about as wide as the whole is high
  const gap = 4 * spacing;
  const area = laid.reduce((a, l) => a + (l.w + gap) * (l.h + gap), 0);
  const rowWidth = laid.reduce((a, l) => Math.max(a, l.w + gap), Math.max(Math.sqrt(area) * 1.2, spacing));
  const out: Island[] = [];
  let cx = 0;
  let cy = 0;
  let rowH = 0;
  let centres = 0;
  for (const l of laid) {
    if (cx > 0 && cx + l.w > rowWidth) {
      cx = 0;
      cy += rowH + gap;
      rowH = 0;
    }
    l.m.forEach((v, k) => {
      x[v] = cx + (l.r.x[k]! - l.minX);
      y[v] = cy + (l.r.y[k]! - l.minY);
    });
    out.push({ x: cx + l.w / 2, top: cy, half: l.w / 2, size: l.m.length, hub: l.hub });
    centres += l.centres;
    cx += l.w + gap;
    rowH = Math.max(rowH, l.h);
  }
  // The elements linked to nothing: a block under the islands
  const top = laid.length > 0 ? cy + rowH + gap : 0;
  const cols = Math.max(1, Math.floor(rowWidth / spacing));
  isolated.forEach((v, k) => {
    x[v] = (k % cols) * spacing;
    y[v] = top + Math.floor(k / cols) * spacing;
  });
  return { x, y, centres, islands: out };
}
