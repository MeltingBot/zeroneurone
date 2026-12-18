import { describe, it, expect } from 'vitest';
import { computeEdgeRoute, computeHandleSlots, HANDLE_SLOT_SPAN, MIN_LANE_SPACING, labelColumnOffset, lineJumpPath, verticalSegments, withLineJumps, type EdgeCurveMode, type EdgeRouteInput } from './edgeRouting';

const ZERO = { x: 0, y: 0 };

function route(overrides: Partial<EdgeRouteInput> = {}) {
  return computeEdgeRoute({
    sourceX: 0, sourceY: 0, targetX: 400, targetY: 0,
    sourceHandleId: 'source-right', targetHandleId: 'target-left',
    curveMode: 'orthogonal', parallelIndex: 0, parallelCount: 1,
    sourceSlot: 0, targetSlot: 0, offset: ZERO,
    hasStartArrow: false, hasEndArrow: true,
    ...overrides,
  });
}

/** Points of a polyline path (M/L commands) */
function pathPoints(path: string) {
  return [...path.matchAll(/[ML] (-?[\d.]+) (-?[\d.]+)/g)].map(m => ({ x: Number(m[1]), y: Number(m[2]) }));
}

describe('computeHandleSlots', () => {
  const positions = new Map([
    ['hub', { x: 0, y: 0 }],
    ['above', { x: 300, y: -200 }],
    ['level', { x: 300, y: 0 }],
    ['below', { x: 300, y: 200 }],
  ]);
  const link = (id: string, toId: string, tie = 0) =>
    ({ id, fromId: 'hub', toId, sourceHandle: 'source-right', targetHandle: 'target-left', tie });

  it('spreads links sharing a side in the order of their other end', () => {
    const slots = computeHandleSlots([link('b', 'below'), link('a', 'above'), link('l', 'level')], positions);
    expect([slots.get('a')!.source, slots.get('l')!.source, slots.get('b')!.source]).toEqual([-12, 0, 12]);
  });

  it('keeps parallel links in their rank order at both ends', () => {
    const slots = computeHandleSlots([link('p1', 'level', 1), link('p0', 'level', 0)], positions);
    expect(slots.get('p0')!.source).toBeLessThan(slots.get('p1')!.source);
    expect(slots.get('p0')!.target).toBeLessThan(slots.get('p1')!.target);
  });

  it('keeps the slots of a crowded side on the node, and its lanes apart', () => {
    const many = Array.from({ length: 30 }, (_, i) => link(`p${i}`, 'level', i));
    const slots = computeHandleSlots(many, positions);
    const sources = many.map(l => slots.get(l.id)!.source);
    const lanes = many.map(l => slots.get(l.id)!.sourceLane!);
    expect(Math.max(...sources.map(Math.abs))).toBeLessThanOrEqual(HANDLE_SLOT_SPAN / 2);
    for (let i = 1; i < lanes.length; i++) expect(lanes[i]! - lanes[i - 1]!).toBeCloseTo(MIN_LANE_SPACING);
  });

  it('puts the lanes of an uncrowded side LANE_FACTOR times their slot away', () => {
    const slots = computeHandleSlots([link('b', 'below'), link('a', 'above')], positions);
    expect(slots.get('a')!.sourceLane).toBeCloseTo(slots.get('a')!.source * 2.5);
  });

  it('leaves a link alone on its side at the handle centre', () => {
    expect(computeHandleSlots([link('a', 'above')], positions).get('a')).toBeUndefined();
  });
});

describe('computeEdgeRoute', () => {
  it('ends every mode on the slot-shifted handle, along the node side', () => {
    for (const curveMode of ['straight', 'curved', 'orthogonal'] as EdgeCurveMode[]) {
      const r = route({ curveMode, sourceSlot: -12, targetSlot: 6 });
      expect(r.sourcePoint).toEqual({ x: 0, y: -12 });
      expect(r.targetPoint).toEqual({ x: 400, y: 6 });
    }
  });

  it('runs orthogonal lanes in slot order, wider than the slots', () => {
    const lanes = [-12, 0, 12].map((slot, i) => {
      const points = pathPoints(route({ sourceSlot: slot, targetSlot: slot, parallelIndex: i, parallelCount: 3 }).path);
      return points[2].y; // run after the source stub
    });
    expect(lanes).toEqual([-30, 0, 30]);
  });

  it('shrinks lanes when the nodes are close, keeping their order', () => {
    const far = pathPoints(route({ sourceSlot: 12, targetSlot: 12 }).path)[2].y;
    const close = pathPoints(route({ targetX: 70, sourceSlot: 12, targetSlot: 12 }).path);
    const closeRun = close.length > 3 ? close[2].y : 12;
    expect(closeRun).toBeGreaterThanOrEqual(12);
    expect(closeRun).toBeLessThan(far);
  });

  it('moves the middle segment and the runs of an orthogonal route by its offset', () => {
    const base = pathPoints(route().path);
    const moved = pathPoints(route({ offset: { x: 40, y: -50 } }).path);
    expect(base.every(p => p.y === 0)).toBe(true);
    expect(moved.some(p => p.y === -50)).toBe(true);
    expect(route({ offset: { x: 40, y: -50 } }).adjustable).toBe(true);
  });

  it('keeps the whole arrowhead on a straight part before the corner', () => {
    const points = pathPoints(route({ sourceSlot: 12, targetSlot: 12 }).path);
    const end = points[points.length - 1]; // line end, where the arrowhead starts
    const corner = points[points.length - 2];
    expect(end).toEqual({ x: 384, y: 12 }); // 16 px arrow before the target handle
    expect(corner.y).toBe(end.y);
    expect(400 - corner.x).toBeGreaterThanOrEqual(28); // arrow + 12 px of line
  });
});

describe('line jumps', () => {
  const horizontal = [{ x: 0, y: 50 }, { x: 100, y: 50 }];

  it('keeps the plain polyline without crossings', () => {
    expect(lineJumpPath(horizontal, [])).toBe('M 0 50 L 100 50');
  });

  it('draws an arc over a crossing vertical segment, above the line', () => {
    expect(lineJumpPath(horizontal, [{ x: 40, y1: 0, y2: 100 }])).toBe('M 0 50 L 35 50 A 5 5 0 0 1 45 50 L 100 50');
    // Right to left: same arc, swept the other way to stay above
    expect(lineJumpPath([...horizontal].reverse(), [{ x: 40, y1: 0, y2: 100 }])).toBe('M 100 50 L 45 50 A 5 5 0 0 0 35 50 L 0 50');
  });

  it('ignores T junctions, crossings at a corner, and merges close crossings', () => {
    expect(lineJumpPath(horizontal, [{ x: 40, y1: 50, y2: 100 }])).toBe('M 0 50 L 100 50');
    expect(lineJumpPath(horizontal, [{ x: 3, y1: 0, y2: 100 }])).toBe('M 0 50 L 100 50');
    expect(lineJumpPath(horizontal, [{ x: 40, y1: 0, y2: 100 }, { x: 46, y1: 0, y2: 100 }]))
      .toBe('M 0 50 L 35 50 A 8 5 0 0 1 51 50 L 100 50');
  });

  it('only horizontal segments jump, over the other routes', () => {
    expect(verticalSegments([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 30 }])).toEqual([{ x: 10, y1: 0, y2: 30 }]);
    const base = { sourceHandleId: 'source-right', targetHandleId: 'target-left', curveMode: 'orthogonal' as EdgeCurveMode,
      parallelIndex: 0, parallelCount: 1, sourceSlot: 0, targetSlot: 0, offset: { x: 0, y: 0 }, hasStartArrow: false, hasEndArrow: false };
    // A: horizontal, then down, then horizontal; B: a straight horizontal line crossing A's vertical
    const a = computeEdgeRoute({ ...base, sourceX: 0, sourceY: 0, targetX: 200, targetY: 100 });
    const b = computeEdgeRoute({ ...base, sourceX: 0, sourceY: 50, targetX: 200, targetY: 50 });
    const [ja, jb] = withLineJumps([{ route: a }, { route: b }]);
    expect(ja.route.path).toBe(a.path);
    expect(jb.route.path).toContain('A 5 5 0 0 1 105 50');
  });
});

describe('labelColumnOffset', () => {
  it('keeps labels in the middle when lanes are far enough apart', () => {
    expect(labelColumnOffset(3, 10, 30, 600)).toBe(0);
  });
  it('puts neighbouring labels of tight lanes in different columns', () => {
    // 8 px lanes, 18 px labels: 3 columns, 170 px apart
    const offsets = [0, 1, 2, 3].map(i => labelColumnOffset(i, 60, MIN_LANE_SPACING, 800));
    expect(offsets).toEqual([-170, 0, 170, -170]);
  });
  it('squeezes the columns into a short run, and never makes more columns than links', () => {
    expect(labelColumnOffset(0, 60, MIN_LANE_SPACING, 300)).toBeCloseTo(-100);
    expect(labelColumnOffset(0, 2, 0.5, 800)).toBe(-85);
    expect(labelColumnOffset(0, 1, 0.5, 800)).toBe(0);
  });
});
