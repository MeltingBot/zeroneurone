import type { Position } from '../types';

/** Room an element takes, with a margin: a new one is not put closer than this */
const STEP_X = 180;
const STEP_Y = 90;
const MAX_RINGS = 20;

/**
 * The first place around `center` where no element stands, ring by ring on a
 * grid (elements made from the map, which has no canvas position to give):
 * the centre itself when it is free.
 */
export function freeCanvasSpot(center: Position, taken: Iterable<Position>): Position {
  const positions = Array.from(taken);
  const free = (p: Position) => positions.every((q) => Math.abs(q.x - p.x) >= STEP_X || Math.abs(q.y - p.y) >= STEP_Y);
  for (let ring = 0; ring <= MAX_RINGS; ring++) {
    for (let j = -ring; j <= ring; j++) {
      for (let i = -ring; i <= ring; i++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const p = { x: center.x + i * STEP_X, y: center.y + j * STEP_Y };
        if (free(p)) return p;
      }
    }
  }
  return center;
}
