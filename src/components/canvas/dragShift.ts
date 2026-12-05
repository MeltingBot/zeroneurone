/**
 * The selection being dragged on the canvas, for the links to draw their
 * hand-drawn route (right-angle route, bend points) along: a link whose two
 * ends move together carries its corners with it while dragged, as the store
 * moves them on drop (utils/routeFollow). Without this, the corners stay put
 * during the drag and jump on release.
 */
import type { Position } from '../../types';

interface DragShift {
  /** Elements moving: those dragged and everything inside a dragged group */
  moving: ReadonlySet<string>;
  /** How far the dragged selection moved, on the canvas */
  delta: Position;
}

let state: DragShift | null = null;
const listeners = new Set<() => void>();

export function subscribeDragShift(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Set by the canvas during a drag, null once dropped */
export function setDragShift(next: DragShift | null): void {
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
}

/** How far the route of a link moves: the drag when its two ends move together, else null */
export function dragShiftOf(fromId: string, toId: string): Position | null {
  if (!state || !state.moving.has(fromId) || !state.moving.has(toId)) return null;
  return state.delta;
}
