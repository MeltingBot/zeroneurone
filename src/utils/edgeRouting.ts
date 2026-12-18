/**
 * Link routing shared by the canvas (CustomEdge) and the SVG export, so both draw the same lines.
 *
 * Links sharing a node side each leave it from their own slot along that side, ordered by the
 * position of their other end (computeHandleSlots). Edges then run apart in lanes LANE_FACTOR times
 * their slot, which keeps the slot order all along (computeEdgeRoute).
 */

import type { OrthogonalRoute } from '../types';
import { resolveRoute, routeCorners, routeFromPolyline, type RoutePositions } from './orthogonalBends';

export type EdgeCurveMode = 'straight' | 'curved' | 'orthogonal';

export interface Point {
  x: number;
  y: number;
}

export const EDGE_ARROW_LENGTH = 16;
export const EDGE_ARROW_WIDTH = 12;
/** Spacing between the slots of a node side, and the largest spread of a side */
export const HANDLE_SLOT_SPACING = 12;
export const HANDLE_SLOT_SPAN = 48;
const MAX_HANDLE_SLOT = HANDLE_SLOT_SPAN / 2;
/** Lanes sit this many times their handle slot away from the node side */
const LANE_FACTOR = 2.5;
/** Lanes of a crowded side never come closer than this: many parallel links stay readable */
export const MIN_LANE_SPACING = 8;
/** Below this lane spacing, labels of parallel edges are staggered along the run, in columns */
const LABEL_MIN_SPACING = 18;
/** Distance between two label columns along the run: about the width of a date label */
const LABEL_COLUMN_STEP = 170;
/** Minimum segment length for clean orthogonal routing */
const MIN_SEGMENT = 20;

/** Direction an edge leaves (source) or enters from (target) a handle, as a unit vector. */
export function getHandleDirection(handleId: string | null | undefined, type: 'source' | 'target'): { dx: number; dy: number } {
  const defaultDir = type === 'source' ? { dx: 1, dy: 0 } : { dx: -1, dy: 0 }; // default: horizontal
  if (!handleId) return defaultDir;

  const position = handleId.split('-')[1]; // e.g., 'source-right' -> 'right'
  switch (position) {
    case 'top': return { dx: 0, dy: -1 };
    case 'bottom': return { dx: 0, dy: 1 };
    case 'left': return { dx: -1, dy: 0 };
    case 'right': return { dx: 1, dy: 0 };
    default: return defaultDir;
  }
}

// ============================================================================
// HANDLE SLOTS
// ============================================================================

export interface HandleSlots {
  source: number;
  target: number;
  /** Lane of each end, from the handle centre along the side (LANE_FACTOR times the slot, or wider
   *  on a crowded side so lanes keep MIN_LANE_SPACING apart) */
  sourceLane?: number;
  targetLane?: number;
  /** Distance between neighbouring lanes of this link (the tighter of its two sides) */
  laneSpacing?: number;
}

export interface SlotLink {
  id: string;
  fromId: string;
  toId: string;
  sourceHandle: string;
  targetHandle: string;
  /** Rank among parallel links (same two nodes), keeps their order identical at both ends */
  tie: number;
}

/**
 * Links leaving the same node side would start from the same point (and share their first segments
 * in orthogonal mode), whatever their other end. Spread every link of a side along it, ordered by
 * the position of its other end so the lines do not cross on their way out.
 */
export function computeHandleSlots(links: SlotLink[], nodePositions: Map<string, Point>): Map<string, HandleSlots> {
  type SlotEntry = { linkId: string; end: 'source' | 'target'; order: number; tie: number };
  const sides = new Map<string, SlotEntry[]>();
  for (const link of links) {
    const ends = [
      { end: 'source' as const, nodeId: link.fromId, handle: link.sourceHandle, otherId: link.toId },
      { end: 'target' as const, nodeId: link.toId, handle: link.targetHandle, otherId: link.fromId },
    ];
    for (const { end, nodeId, handle, otherId } of ends) {
      const side = handle.split('-')[1];
      const other = nodePositions.get(otherId);
      const order = other ? (side === 'top' || side === 'bottom' ? other.x : other.y) : 0;
      const key = `${nodeId}:${side}`;
      let entries = sides.get(key);
      if (!entries) { entries = []; sides.set(key, entries); }
      entries.push({ linkId: link.id, end, order, tie: link.tie });
    }
  }

  const slots = new Map<string, HandleSlots>();
  for (const entries of sides.values()) {
    if (entries.length < 2) continue;
    entries.sort((a, b) => a.order - b.order || a.tie - b.tie);
    // Slots stay on the node side (bounded span); lanes widen instead when the side is crowded
    const spacing = Math.min(HANDLE_SLOT_SPACING, HANDLE_SLOT_SPAN / (entries.length - 1));
    const laneSpacing = Math.max(spacing * LANE_FACTOR, MIN_LANE_SPACING);
    entries.forEach((entry, i) => {
      const slot = slots.get(entry.linkId) ?? { source: 0, target: 0 };
      const rank = i - (entries.length - 1) / 2;
      slot[entry.end] = rank * spacing;
      slot[entry.end === 'source' ? 'sourceLane' : 'targetLane'] = rank * laneSpacing;
      slot.laneSpacing = Math.min(slot.laneSpacing ?? Infinity, laneSpacing);
      slots.set(entry.linkId, slot);
    });
  }
  return slots;
}

// ============================================================================
// ROUTE
// ============================================================================

export interface EdgeRouteInput {
  /** Handle points on the node sides */
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  sourceHandleId: string | null | undefined;
  targetHandleId: string | null | undefined;
  curveMode: EdgeCurveMode;
  parallelIndex: number;
  parallelCount: number;
  sourceSlot: number;
  targetSlot: number;
  /** Lane of each end from the handle centre (HandleSlots); LANE_FACTOR times the slot when absent */
  sourceLane?: number;
  targetLane?: number;
  /** Distance between neighbouring lanes (HandleSlots): labels go in columns when it is too small */
  laneSpacing?: number;
  /** Manual offset of the current route style (curve control point, or orthogonal segments) */
  offset: Point;
  /** Right-angle route drawn by hand: replaces the automatic route and `offset` (orthogonal mode) */
  bends?: OrthogonalRoute | null;
  /** Straight mode: bend points placed by hand, from the source side, on the canvas */
  bendPoints?: Point[] | null;
  hasStartArrow: boolean;
  hasEndArrow: boolean;
}

/** Room out of a node before the first corner of a hand-drawn route: an arrowhead and some line. */
export const ORTHOGONAL_MIN_STUB = EDGE_ARROW_LENGTH + 12;

/** A straight line with bend points: source handle, bend points, target handle (straight mode). */
export interface FreeGeometry {
  points: Point[];
}

/** The point halfway along a polyline. */
function halfway(points: Point[]): Point {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
  let rest = lengths.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lengths.length; i++) {
    if (rest <= lengths[i] && lengths[i] > 0) {
      const t = rest / lengths[i];
      return { x: points[i].x + (points[i + 1].x - points[i].x) * t, y: points[i].y + (points[i + 1].y - points[i].y) * t };
    }
    rest -= lengths[i];
  }
  return points[points.length - 1];
}

/** A right-angle route as segments, for the segment handles (orthogonal mode only). */
export interface OrthogonalGeometry {
  /** Positions of all segments, end segments included */
  route: RoutePositions;
  /** Source handle, corners, target handle */
  points: Point[];
}

export interface EdgeRoute {
  path: string;
  /** Label anchor; also where the drag handle sits */
  labelX: number;
  labelY: number;
  startAngle: number;
  endAngle: number;
  /** Slot-shifted ends, where arrow tips sit */
  sourcePoint: Point;
  targetPoint: Point;
  /** Orthogonal route with a middle segment the user can drag */
  adjustable: boolean;
  /** Orthogonal mode: the route as segments */
  orthogonal?: OrthogonalGeometry;
  /** Straight mode: the line as drawn, for its handles */
  free?: FreeGeometry;
  /** Orthogonal mode: the line as drawn (ends shortened for the arrows), for line jumps */
  polyline?: Point[];
}

/**
 * Offset along the run of a parallel link's label. Lanes closer than a label is tall put their
 * labels in columns, by rank, so neighbouring labels never share a column: k columns keep labels
 * of one column k lanes apart. Centred on the middle of the run, squeezed to fit `runLength`.
 */
export function labelColumnOffset(
  parallelIndex: number, parallelCount: number, laneSpacing: number | undefined, runLength: number,
): number {
  if (!laneSpacing || laneSpacing >= LABEL_MIN_SPACING || runLength <= 0 || parallelCount < 2) return 0;
  const columns = Math.min(parallelCount, Math.ceil(LABEL_MIN_SPACING / laneSpacing));
  const step = Math.min(LABEL_COLUMN_STEP, runLength / columns);
  return ((parallelIndex % columns) - (columns - 1) / 2) * step;
}

export function computeEdgeRoute(input: EdgeRouteInput): EdgeRoute {
  const {
    sourceHandleId, targetHandleId, curveMode, parallelIndex, parallelCount,
    sourceSlot, targetSlot, offset, hasStartArrow, hasEndArrow,
  } = input;
  const arrowLength = EDGE_ARROW_LENGTH;

  // Ends shifted along the node side the handle sits on
  const slotSourceDir = getHandleDirection(sourceHandleId, 'source');
  const slotTargetDir = getHandleDirection(targetHandleId, 'target');
  const sourceSpread = slotSourceDir.dx !== 0 ? { x: 0, y: sourceSlot } : { x: sourceSlot, y: 0 };
  const targetSpread = slotTargetDir.dx !== 0 ? { x: 0, y: targetSlot } : { x: targetSlot, y: 0 };
  const sourceX = input.sourceX + sourceSpread.x;
  const sourceY = input.sourceY + sourceSpread.y;
  const targetX = input.targetX + targetSpread.x;
  const targetY = input.targetY + targetSpread.y;
  // Straight and curved edges only need lanes between the same two nodes (parallel edges); other
  // links go straight from their slot. Shifts are relative to the slot-shifted ends.
  const isParallel = parallelCount > 1;
  // How far each lane sits beyond its slot, along the node side
  const sourceLaneExtra = (input.sourceLane ?? sourceSlot * LANE_FACTOR) - sourceSlot;
  const targetLaneExtra = (input.targetLane ?? targetSlot * LANE_FACTOR) - targetSlot;
  const sourceLane = isParallel
    ? (slotSourceDir.dx !== 0 ? { x: 0, y: sourceLaneExtra } : { x: sourceLaneExtra, y: 0 })
    : { x: 0, y: 0 };
  const targetLane = isParallel
    ? (slotTargetDir.dx !== 0 ? { x: 0, y: targetLaneExtra } : { x: targetLaneExtra, y: 0 })
    : { x: 0, y: 0 };

  const edgeDx = targetX - sourceX;
  const edgeDy = targetY - sourceY;
  const edgeLength = Math.sqrt(edgeDx * edgeDx + edgeDy * edgeDy);

  let path: string;
  let labelX: number;
  let labelY: number;
  let startAngle: number;
  let endAngle: number;
  let adjustable = false;
  let orthogonal: OrthogonalGeometry | undefined;
  let free: FreeGeometry | undefined;
  let polyline: Point[] | undefined;

  if (curveMode === 'straight' && input.bendPoints && input.bendPoints.length > 0) {
    // Bend points placed by hand: a line through them, arrows on the end segments
    const bends = input.bendPoints;
    const points = [{ x: sourceX, y: sourceY }, ...bends, { x: targetX, y: targetY }];
    const angle = (from: Point, to: Point) =>
      Math.hypot(to.x - from.x, to.y - from.y) < 0.5 ? Math.atan2(edgeDy, edgeDx) : Math.atan2(to.y - from.y, to.x - from.x);
    startAngle = angle(points[0], points[1]);
    endAngle = angle(points[points.length - 2], points[points.length - 1]);

    const adjustedSourceX = sourceX + (hasStartArrow ? arrowLength * Math.cos(startAngle) : 0);
    const adjustedSourceY = sourceY + (hasStartArrow ? arrowLength * Math.sin(startAngle) : 0);
    const adjustedTargetX = targetX - (hasEndArrow ? arrowLength * Math.cos(endAngle) : 0);
    const adjustedTargetY = targetY - (hasEndArrow ? arrowLength * Math.sin(endAngle) : 0);
    path = [
      `M ${adjustedSourceX} ${adjustedSourceY}`,
      ...bends.map((p) => `L ${p.x} ${p.y}`),
      `L ${adjustedTargetX} ${adjustedTargetY}`,
    ].join(' ');
    ({ x: labelX, y: labelY } = halfway(points));
    free = { points };
  } else if (curveMode === 'straight' && isParallel && edgeLength > 0) {
    // Parallel edge: leave the handle, run alongside the others, come back to the target handle,
    // so every edge stays attached and keeps its own arrow
    const ux = edgeDx / edgeLength;
    const uy = edgeDy / edgeLength;
    const fan = Math.min(30, edgeLength / 4);
    const p1 = { x: sourceX + ux * fan + sourceLane.x, y: sourceY + uy * fan + sourceLane.y };
    const p2 = { x: targetX - ux * fan + targetLane.x, y: targetY - uy * fan + targetLane.y };

    // Middle of the run, or its column when the lanes are too close for the labels
    const run = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const shift = labelColumnOffset(parallelIndex, parallelCount, input.laneSpacing, run);
    labelX = (p1.x + p2.x) / 2 + (run > 0 ? (p2.x - p1.x) / run * shift : 0);
    labelY = (p1.y + p2.y) / 2 + (run > 0 ? (p2.y - p1.y) / run * shift : 0);
    startAngle = Math.atan2(p1.y - sourceY, p1.x - sourceX);
    endAngle = Math.atan2(targetY - p2.y, targetX - p2.x);

    const adjustedSourceX = sourceX + (hasStartArrow ? arrowLength * Math.cos(startAngle) : 0);
    const adjustedSourceY = sourceY + (hasStartArrow ? arrowLength * Math.sin(startAngle) : 0);
    const adjustedTargetX = targetX - (hasEndArrow ? arrowLength * Math.cos(endAngle) : 0);
    const adjustedTargetY = targetY - (hasEndArrow ? arrowLength * Math.sin(endAngle) : 0);

    path = `M ${adjustedSourceX} ${adjustedSourceY} L ${p1.x} ${p1.y} L ${p2.x} ${p2.y} L ${adjustedTargetX} ${adjustedTargetY}`;
    // The lane points become bend points on the first drag (no jump)
    free = { points: [{ x: sourceX, y: sourceY }, p1, p2, { x: targetX, y: targetY }] };
  } else if (curveMode === 'straight') {
    labelX = (sourceX + targetX) / 2;
    labelY = (sourceY + targetY) / 2;
    startAngle = Math.atan2(edgeDy, edgeDx);
    endAngle = startAngle;

    const adjustedSourceX = sourceX + (hasStartArrow ? arrowLength * Math.cos(startAngle) : 0);
    const adjustedSourceY = sourceY + (hasStartArrow ? arrowLength * Math.sin(startAngle) : 0);
    const adjustedTargetX = targetX - (hasEndArrow ? arrowLength * Math.cos(endAngle) : 0);
    const adjustedTargetY = targetY - (hasEndArrow ? arrowLength * Math.sin(endAngle) : 0);

    path = `M ${adjustedSourceX} ${adjustedSourceY} L ${adjustedTargetX} ${adjustedTargetY}`;
    free = { points: [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }] };
  } else if (curveMode === 'orthogonal') {
    const sourceDir = getHandleDirection(sourceHandleId, 'source');
    const targetDir = getHandleDirection(targetHandleId, 'target');
    const srcHorizontal = sourceDir.dx !== 0;
    const tgtHorizontal = targetDir.dx !== 0;
    let waypoints: Point[] = [];

    // Links sharing a node side leave it from their slot through a short stub, then run in their own
    // lane on fixed axes (edges drawn in opposite directions stay apart too). The stub always has
    // room for a whole arrowhead on a straight part (so all stubs of a side line up), then 12 px of
    // line before the corner. Lanes further from the handle centre turn closer to the node, so the
    // connectors of a side nest instead of overlapping.
    const nesting = (slot: number) => (slot === 0 ? 0 : (MAX_HANDLE_SLOT - Math.abs(slot)) * 1.5);

    // Facing handles (both horizontal or both vertical, target ahead): when the gap is shorter than
    // the room stubs, nesting and lanes need, shrink them all by the same factor (arrowheads keep
    // their room). At 0, each link goes straight from its slot to its target slot.
    let laneScale = 1;
    const facingGap = srcHorizontal && tgtHorizontal
      ? (targetX - sourceX) * sourceDir.dx
      : !srcHorizontal && !tgtHorizontal
        ? (targetY - sourceY) * sourceDir.dy
        : 0;
    if (facingGap > 0) {
      const flexibleRoom = 24 + nesting(sourceSlot) + nesting(targetSlot) + 2 * MIN_SEGMENT;
      const room = facingGap - 2 * arrowLength;
      if (room < flexibleRoom) laneScale = Math.max(0, room / flexibleRoom);
    }

    const sourceStubLength = arrowLength + (12 + nesting(sourceSlot)) * laneScale;
    const targetStubLength = arrowLength + (12 + nesting(targetSlot)) * laneScale;
    const sourceStub = { x: sourceX + sourceDir.dx * sourceStubLength, y: sourceY + sourceDir.dy * sourceStubLength };
    const targetStub = { x: targetX + targetDir.dx * targetStubLength, y: targetY + targetDir.dy * targetStubLength };

    // Each end runs in its own lane, LANE_FACTOR times its slot away from the handle (values
    // relative to the slot-shifted ends, along the node side)
    const sourceRun = sourceLaneExtra * laneScale;
    const targetRun = targetLaneExtra * laneScale;

    // Parallel edges whose lanes are too close for their labels get them staggered along the run,
    // by rank, within the gap between the nodes
    const laneSpacing = (input.laneSpacing ?? HANDLE_SLOT_SPACING * LANE_FACTOR) * laneScale;
    const labelStagger = isParallel && facingGap > 0
      ? labelColumnOffset(parallelIndex, parallelCount, laneSpacing, facingGap)
      : 0;
    let labelOverride: Point | null = null;
    let manual: RoutePositions | null = null;

    if (input.bends) {
      // Drawn by hand: through the stored segments, whatever the automatic route would be
      adjustable = true;
      manual = resolveRoute(
        input.bends,
        { x: sourceX, y: sourceY }, { x: sourceDir.dx, y: sourceDir.dy },
        { x: targetX, y: targetY }, { x: targetDir.dx, y: targetDir.dy },
        ORTHOGONAL_MIN_STUB,
      );
      waypoints = routeCorners(manual);
    } else if (srcHorizontal && tgtHorizontal) {
      // Both horizontal: route via vertical middle segment. Dragging moves that segment sideways
      // and the horizontal runs up or down.
      adjustable = true;
      const midX = (sourceX + targetX) / 2 + offset.x;
      const sourceRunY = sourceY + sourceRun + offset.y;
      const targetRunY = targetY + targetRun + offset.y;
      if (labelStagger !== 0) {
        // On the source run before the middle segment, on the target run after it
        const x = midX + labelStagger;
        labelOverride = { x, y: (x - midX) * sourceDir.dx < 0 ? sourceRunY : targetRunY };
      }
      waypoints = sourceRunY === sourceY && targetRunY === targetY
        ? [{ x: midX, y: sourceY }, { x: midX, y: targetY }]
        : [
          sourceStub,
          { x: sourceStub.x, y: sourceRunY },
          { x: midX, y: sourceRunY },
          { x: midX, y: targetRunY },
          { x: targetStub.x, y: targetRunY },
          targetStub,
        ];
    } else if (!srcHorizontal && !tgtHorizontal) {
      // Both vertical: route via horizontal middle segment. Dragging moves that segment up or down
      // and the vertical runs sideways.
      adjustable = true;
      const midY = (sourceY + targetY) / 2 + offset.y;
      const sourceRunX = sourceX + sourceRun + offset.x;
      const targetRunX = targetX + targetRun + offset.x;
      if (labelStagger !== 0) {
        const y = midY + labelStagger;
        labelOverride = { x: (y - midY) * sourceDir.dy < 0 ? sourceRunX : targetRunX, y };
      }
      waypoints = sourceRunX === sourceX && targetRunX === targetX
        ? [{ x: sourceX, y: midY }, { x: targetX, y: midY }]
        : [
          sourceStub,
          { x: sourceRunX, y: sourceStub.y },
          { x: sourceRunX, y: midY },
          { x: targetRunX, y: midY },
          { x: targetRunX, y: targetStub.y },
          targetStub,
        ];
    } else if (srcHorizontal && !tgtHorizontal) {
      // Source horizontal, target vertical: single corner, horizontal first
      const goingRight = sourceDir.dx > 0;
      const targetLeft = targetX < sourceX;
      if ((goingRight && !targetLeft) || (!goingRight && targetLeft)) {
        waypoints = sourceRun === 0 && targetRun === 0
          ? [{ x: targetX, y: sourceY }]
          : [
            sourceStub,
            { x: sourceStub.x, y: sourceY + sourceRun },
            { x: targetX + targetRun, y: sourceY + sourceRun },
            { x: targetX + targetRun, y: targetStub.y },
            targetStub,
          ];
      } else {
        // Route around with an extra segment (its horizontal middle is draggable)
        adjustable = true;
        const detourX = sourceX + sourceDir.dx * MIN_SEGMENT;
        const midY = (sourceY + targetY) / 2 + sourceRun + offset.y;
        waypoints = [{ x: detourX, y: sourceY }, { x: detourX, y: midY }, { x: targetX, y: midY }];
      }
    } else {
      // Source vertical, target horizontal: single corner, vertical first
      const goingDown = sourceDir.dy > 0;
      const targetBelow = targetY > sourceY;
      if ((goingDown && targetBelow) || (!goingDown && !targetBelow)) {
        waypoints = sourceRun === 0 && targetRun === 0
          ? [{ x: sourceX, y: targetY }]
          : [
            sourceStub,
            { x: sourceX + sourceRun, y: sourceStub.y },
            { x: sourceX + sourceRun, y: targetY + targetRun },
            { x: targetStub.x, y: targetY + targetRun },
            targetStub,
          ];
      } else {
        // Route around with an extra segment (its vertical middle is draggable)
        adjustable = true;
        const detourY = sourceY + sourceDir.dy * MIN_SEGMENT;
        const midX = (sourceX + targetX) / 2 + sourceRun + offset.x;
        waypoints = [{ x: sourceX, y: detourY }, { x: midX, y: detourY }, { x: midX, y: targetY }];
      }
    }

    // The arrows follow the end segments; an end segment of no length follows its handle
    const along = (from: Point, to: Point, fallback: number) =>
      Math.hypot(to.x - from.x, to.y - from.y) < 0.5 ? fallback : Math.atan2(to.y - from.y, to.x - from.x);
    if (waypoints.length > 0) {
      startAngle = along({ x: sourceX, y: sourceY }, waypoints[0], Math.atan2(sourceDir.dy, sourceDir.dx));
      const lastWp = waypoints[waypoints.length - 1];
      endAngle = along(lastWp, { x: targetX, y: targetY }, Math.atan2(-targetDir.dy, -targetDir.dx));
    } else {
      startAngle = Math.atan2(edgeDy, edgeDx);
      endAngle = startAngle;
    }

    const adjustedSourceX = sourceX + (hasStartArrow ? arrowLength * Math.cos(startAngle) : 0);
    const adjustedSourceY = sourceY + (hasStartArrow ? arrowLength * Math.sin(startAngle) : 0);
    const adjustedTargetX = targetX - (hasEndArrow ? arrowLength * Math.cos(endAngle) : 0);
    const adjustedTargetY = targetY - (hasEndArrow ? arrowLength * Math.sin(endAngle) : 0);
    polyline = [
      { x: adjustedSourceX, y: adjustedSourceY },
      ...waypoints,
      { x: adjustedTargetX, y: adjustedTargetY },
    ];
    path = lineJumpPath(polyline, []);

    // The route as segments, for its handles: as stored when drawn by hand, else read from the line
    const points = [{ x: sourceX, y: sourceY }, ...waypoints, { x: targetX, y: targetY }];
    const segments = manual ?? routeFromPolyline(points);
    if (segments) {
      orthogonal = {
        route: segments,
        points: manual ? points : [points[0], ...routeCorners(segments), points[points.length - 1]],
      };
    }

    if (labelOverride) {
      labelX = labelOverride.x;
      labelY = labelOverride.y;
    } else if (waypoints.length >= 2) {
      // Middle of the middle segment of the whole route (source, waypoints, target)
      const points = [{ x: sourceX, y: sourceY }, ...waypoints, { x: targetX, y: targetY }];
      const segment = Math.floor((points.length - 1) / 2);
      labelX = (points[segment].x + points[segment + 1].x) / 2;
      labelY = (points[segment].y + points[segment + 1].y) / 2;
    } else if (waypoints.length === 1) {
      // Single corner: between source and corner
      labelX = (sourceX + waypoints[0].x) / 2;
      labelY = (sourceY + waypoints[0].y) / 2;
    } else {
      labelX = (sourceX + targetX) / 2;
      labelY = (sourceY + targetY) / 2;
    }
  } else {
    // CURVED MODE
    const hasCustomOffset = offset.x !== 0 || offset.y !== 0;
    const sourceDir = getHandleDirection(sourceHandleId, 'source');
    const targetDir = getHandleDirection(targetHandleId, 'target');
    // Curve factor: minimum 40px for short edges, scales with length, capped at 80px
    const curveFactor = Math.max(40, Math.min(edgeLength * 0.3, 80));

    let cp1x: number, cp1y: number, cp2x: number, cp2y: number;
    if (hasCustomOffset) {
      // Dragged control point: quadratic bezier through that point, converted to cubic
      const controlX = (sourceX + targetX) / 2 + offset.x + (sourceLane.x + targetLane.x) / 2;
      const controlY = (sourceY + targetY) / 2 + offset.y + (sourceLane.y + targetLane.y) / 2;
      cp1x = sourceX + (2 / 3) * (controlX - sourceX);
      cp1y = sourceY + (2 / 3) * (controlY - sourceY);
      cp2x = targetX + (2 / 3) * (controlX - targetX);
      cp2y = targetY + (2 / 3) * (controlY - targetY);
    } else {
      // Natural S-curve using handle directions; parallel edges bend through their own lane
      cp1x = sourceX + sourceDir.dx * curveFactor + sourceLane.x;
      cp1y = sourceY + sourceDir.dy * curveFactor + sourceLane.y;
      cp2x = targetX + targetDir.dx * curveFactor + targetLane.x;
      cp2y = targetY + targetDir.dy * curveFactor + targetLane.y;
    }

    // Midpoint of cubic bezier at t=0.5
    labelX = 0.125 * sourceX + 0.375 * cp1x + 0.375 * cp2x + 0.125 * targetX;
    labelY = 0.125 * sourceY + 0.375 * cp1y + 0.375 * cp2y + 0.125 * targetY;
    startAngle = Math.atan2(cp1y - sourceY, cp1x - sourceX);
    endAngle = Math.atan2(targetY - cp2y, targetX - cp2x);

    const endOffsetX = hasEndArrow ? arrowLength * Math.cos(endAngle) : 0;
    const endOffsetY = hasEndArrow ? arrowLength * Math.sin(endAngle) : 0;
    const startOffsetX = hasStartArrow ? arrowLength * Math.cos(startAngle) : 0;
    const startOffsetY = hasStartArrow ? arrowLength * Math.sin(startAngle) : 0;
    const adjustedCp1x = hasStartArrow ? cp1x + startOffsetX * 0.5 : cp1x;
    const adjustedCp1y = hasStartArrow ? cp1y + startOffsetY * 0.5 : cp1y;
    const adjustedCp2x = hasEndArrow ? cp2x - endOffsetX * 0.5 : cp2x;
    const adjustedCp2y = hasEndArrow ? cp2y - endOffsetY * 0.5 : cp2y;

    path = `M ${sourceX + startOffsetX} ${sourceY + startOffsetY} C ${adjustedCp1x} ${adjustedCp1y} ${adjustedCp2x} ${adjustedCp2y} ${targetX - endOffsetX} ${targetY - endOffsetY}`;
  }

  return {
    path,
    labelX,
    labelY,
    startAngle,
    endAngle,
    sourcePoint: { x: sourceX, y: sourceY },
    targetPoint: { x: targetX, y: targetY },
    adjustable,
    orthogonal,
    free,
    polyline,
  };
}

// ============================================================================
// LINE JUMPS
// ============================================================================

/** Radius of the small arc a horizontal segment draws over a vertical one it crosses. */
export const LINE_JUMP_RADIUS = 5;

/** A vertical segment of a right-angle line, top to bottom. */
export interface VerticalSegment {
  x: number;
  y1: number;
  y2: number;
}

/** The vertical segments of a right-angle line (those other lines jump over). */
export function verticalSegments(points: Point[]): VerticalSegment[] {
  const segments: VerticalSegment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) >= 0.01) {
      segments.push({ x: a.x, y1: Math.min(a.y, b.y), y2: Math.max(a.y, b.y) });
    }
  }
  return segments;
}

/**
 * SVG path of a right-angle line whose horizontal segments jump over the vertical segments of
 * other lines they cross: a small arc above the crossing. Crossings closer than an arc merge into
 * one wider arc; a line ending on the other one (T junction) or a crossing too close to a corner
 * gets none. Without crossings, the plain polyline.
 */
export function lineJumpPath(line: Point[], crossed: VerticalSegment[], radius = LINE_JUMP_RADIUS): string {
  if (line.length === 0) return '';
  // Corners on a straight run (an automatic route whose steps have no length) would cut a
  // crossing in two: one segment per run
  const points = crossed.length > 0 ? straightRuns(line) : line;
  const parts = [`M ${points[0].x} ${points[0].y}`];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (crossed.length > 0 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.x - b.x) > 2 * radius) {
      const dir = b.x > a.x ? 1 : -1;
      const lo = Math.min(a.x, b.x) + radius;
      const hi = Math.max(a.x, b.x) - radius;
      const xs = [...new Set(
        crossed.filter((v) => v.x > lo && v.x < hi && v.y1 < a.y - 0.5 && v.y2 > a.y + 0.5).map((v) => v.x),
      )].sort((p, q) => dir * (p - q));
      const spans: { start: number; end: number }[] = [];
      for (const x of xs) {
        const start = x - dir * radius;
        const end = x + dir * radius;
        const last = spans[spans.length - 1];
        if (last && dir * (start - last.end) < 2) last.end = end;
        else spans.push({ start, end });
      }
      // From left to right the arc goes over the top clockwise, from right to left anticlockwise
      const sweep = dir > 0 ? 1 : 0;
      for (const { start, end } of spans) {
        parts.push(`L ${start} ${a.y}`, `A ${Math.abs(end - start) / 2} ${radius} 0 0 ${sweep} ${end} ${a.y}`);
      }
    }
    parts.push(`L ${b.x} ${b.y}`);
  }
  return parts.join(' ');
}

/** The polyline without its repeated points and the corners on a straight run. */
function straightRuns(line: Point[]): Point[] {
  const points: Point[] = [];
  const same = (p: number, q: number) => Math.abs(p - q) < 0.01;
  for (const p of line) {
    const last = points[points.length - 1];
    if (last && same(last.x, p.x) && same(last.y, p.y)) continue;
    const before = points[points.length - 2];
    // Same line, same way (a route turning back on itself keeps its corner)
    const onRun = before && (
      (same(before.x, last.x) && same(last.x, p.x) && (last.y - before.y) * (p.y - last.y) > 0)
      || (same(before.y, last.y) && same(last.y, p.y) && (last.x - before.x) * (p.x - last.x) > 0));
    if (onRun) {
      points[points.length - 1] = p;
    } else {
      points.push(p);
    }
  }
  return points;
}

/** Gives the orthogonal routes their line jumps: horizontal segments jump over vertical ones. */
export function withLineJumps<T extends { route: EdgeRoute }>(routed: T[]): T[] {
  const verticals = routed.flatMap(({ route }, owner) =>
    (route.polyline ? verticalSegments(route.polyline) : []).map((segment) => ({ segment, owner })));
  return routed.map((item, index) => {
    const { polyline } = item.route;
    if (!polyline) return item;
    const crossed = verticals.filter((v) => v.owner !== index).map((v) => v.segment);
    const path = lineJumpPath(polyline, crossed);
    return path === item.route.path ? item : { ...item, route: { ...item.route, path } };
  });
}

/** Arrowhead triangle with its tip at (tipX, tipY), pointing along `angle`. */
export function arrowPolygon(tipX: number, tipY: number, angle: number): string {
  const baseX = tipX - EDGE_ARROW_LENGTH * Math.cos(angle);
  const baseY = tipY - EDGE_ARROW_LENGTH * Math.sin(angle);
  const leftX = baseX - (EDGE_ARROW_WIDTH / 2) * Math.sin(angle);
  const leftY = baseY + (EDGE_ARROW_WIDTH / 2) * Math.cos(angle);
  const rightX = baseX + (EDGE_ARROW_WIDTH / 2) * Math.sin(angle);
  const rightY = baseY - (EDGE_ARROW_WIDTH / 2) * Math.cos(angle);
  return `${tipX},${tipY} ${leftX},${leftY} ${rightX},${rightY}`;
}
