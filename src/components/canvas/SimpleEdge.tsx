import { memo } from 'react';
import { type EdgeProps } from '@xyflow/react';
import { scaledLinkWidth } from '../../utils/linkWidthScale';
import { arrowPolygon, computeEdgeRoute, type Point } from '../../utils/edgeRouting';
import type { OrthogonalRoute } from '../../types';

/**
 * Ultra-lightweight edge for large graphs (200+ links).
 * Renders the link's route (the one CustomEdge draws: curve, lanes, bends) plus its arrow
 * heads — no labels, halos, or controls, so a selected link keeps its place.
 * ~10x fewer SVG DOM nodes than CustomEdge, critical for Firefox SVG performance.
 */
interface SimpleEdgeData {
  color?: string;
  thickness?: number;
  dashArray?: string;
  hasStartArrow?: boolean;
  hasEndArrow?: boolean;
  isDimmed?: boolean;
  isSelected?: boolean;
  isHighlighted?: boolean;
  flow?: 'forward' | 'backward' | 'both' | null;
  curveMode?: 'straight' | 'curved' | 'orthogonal';
  parallelIndex?: number;
  parallelCount?: number;
  sourceSlot?: number;
  targetSlot?: number;
  sourceLane?: number;
  targetLane?: number;
  laneSpacing?: number;
  curveOffset?: Point;
  orthogonalRoute?: OrthogonalRoute | null;
  bendPoints?: Point[] | null;
}

function SimpleEdgeComponent(props: EdgeProps) {
  const data = props.data as SimpleEdgeData | undefined;

  const color = data?.color ?? '#9a948d';
  const thickness = data?.thickness ?? 2;
  const dashArray = data?.dashArray;
  const isDimmed = data?.isDimmed ?? false;
  const isSelected = data?.isSelected ?? false;
  const isHighlighted = data?.isHighlighted ?? false;
  const flow = data?.flow ?? null;

  const hasStartArrow = data?.hasStartArrow ?? false;
  const hasEndArrow = data?.hasEndArrow ?? false;

  const curveMode = data?.curveMode ?? 'curved';
  const route = computeEdgeRoute({
    sourceX: props.sourceX,
    sourceY: props.sourceY,
    targetX: props.targetX,
    targetY: props.targetY,
    sourceHandleId: props.sourceHandleId,
    targetHandleId: props.targetHandleId,
    curveMode,
    parallelIndex: data?.parallelIndex ?? 0,
    parallelCount: data?.parallelCount ?? 1,
    sourceSlot: data?.sourceSlot ?? 0,
    targetSlot: data?.targetSlot ?? 0,
    sourceLane: data?.sourceLane,
    targetLane: data?.targetLane,
    laneSpacing: data?.laneSpacing,
    offset: data?.curveOffset ?? { x: 0, y: 0 },
    bends: curveMode === 'orthogonal' ? data?.orthogonalRoute ?? null : null,
    bendPoints: curveMode === 'straight' ? data?.bendPoints ?? null : null,
    hasStartArrow,
    hasEndArrow,
  });
  const path = route.path;
  const { x: sourceX, y: sourceY } = route.sourcePoint;
  const { x: targetX, y: targetY } = route.targetPoint;

  return (
    <g style={{
      opacity: isDimmed ? 0.15 : 1,
      filter: isHighlighted && !isDimmed ? 'drop-shadow(0 0 3px var(--color-accent))' : undefined,
    }}>
      {isSelected && (
        <path
          d={path}
          fill="none"
          style={{ stroke: 'var(--color-accent)', strokeWidth: scaledLinkWidth(thickness + 6) }}
          strokeLinecap="round"
          opacity={0.25}
        />
      )}
      <path
        d={path}
        fill="none"
        stroke="transparent"
        strokeWidth={12}
      />
      <path
        d={path}
        fill="none"
        stroke={color}
        style={{ strokeWidth: scaledLinkWidth(thickness) }}
        strokeDasharray={dashArray}
        strokeLinecap="round"
      />
      {hasEndArrow && <polygon points={arrowPolygon(targetX, targetY, route.endAngle)} fill={color} />}
      {hasStartArrow && <polygon points={arrowPolygon(sourceX, sourceY, route.startAngle + Math.PI)} fill={color} />}
      {/* Cycle: accent dashes moving the way the cycle runs */}
      {flow && (
        <path
          d={path}
          className={`cycle-flow-line ${flow}`}
          strokeWidth={Math.max(2, thickness)}
        />
      )}
    </g>
  );
}

function areSimpleEdgePropsEqual(prev: EdgeProps, next: EdgeProps): boolean {
  if (prev.sourceX !== next.sourceX) return false;
  if (prev.sourceY !== next.sourceY) return false;
  if (prev.targetX !== next.targetX) return false;
  if (prev.targetY !== next.targetY) return false;
  if (prev.sourceHandleId !== next.sourceHandleId) return false;
  if (prev.targetHandleId !== next.targetHandleId) return false;
  const pd = prev.data as SimpleEdgeData | undefined;
  const nd = next.data as SimpleEdgeData | undefined;
  if (pd?.color !== nd?.color) return false;
  if (pd?.thickness !== nd?.thickness) return false;
  if (pd?.dashArray !== nd?.dashArray) return false;
  if (pd?.hasStartArrow !== nd?.hasStartArrow) return false;
  if (pd?.hasEndArrow !== nd?.hasEndArrow) return false;
  if (pd?.isDimmed !== nd?.isDimmed) return false;
  if (pd?.isHighlighted !== nd?.isHighlighted) return false;
  if (pd?.flow !== nd?.flow) return false;
  if (pd?.isSelected !== nd?.isSelected) return false;
  // Route: references are kept by the edge cache while the link is unchanged
  if (pd?.curveMode !== nd?.curveMode) return false;
  if (pd?.parallelIndex !== nd?.parallelIndex || pd?.parallelCount !== nd?.parallelCount) return false;
  if (pd?.sourceSlot !== nd?.sourceSlot || pd?.targetSlot !== nd?.targetSlot) return false;
  if (pd?.sourceLane !== nd?.sourceLane || pd?.targetLane !== nd?.targetLane) return false;
  if (pd?.laneSpacing !== nd?.laneSpacing) return false;
  if (pd?.curveOffset !== nd?.curveOffset) return false;
  if (pd?.orthogonalRoute !== nd?.orthogonalRoute || pd?.bendPoints !== nd?.bendPoints) return false;
  return true;
}

export const SimpleEdge = memo(SimpleEdgeComponent, areSimpleEdgePropsEqual);
