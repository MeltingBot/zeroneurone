// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EdgeProps } from '@xyflow/react';
import { SimpleEdge } from './SimpleEdge';
import { linkToEdge } from './canvasConversion';
import { computeEdgeRoute } from '../../utils/edgeRouting';
import type { Link } from '../../types';

const link = (id: string, extra: Partial<Link> = {}) => ({
  id, fromId: 'a', toId: 'b', label: 'x', notes: '', directed: true, direction: 'forward', properties: [], assetIds: [],
  confidence: null, visual: { color: '#888', thickness: 2, style: 'solid' }, curveOffset: { x: 0, y: 30 },
  createdAt: new Date(), updatedAt: new Date(), ...extra,
}) as unknown as Link;

const positions = new Map([['a', { x: 0, y: 0 }], ['b', { x: 400, y: 0 }]]);
const slots = { source: 1, target: 1, sourceLane: 20, targetLane: 20, laneSpacing: 8 };

describe('simplified edges (large graphs)', () => {
  it('carry the route of the full edge', () => {
    const simple = linkToEdge(link('l'), false, false, positions, 'auto', 'curved',
      undefined, undefined, undefined, 1, 3, undefined, undefined, undefined, undefined, true, slots);
    const full = linkToEdge(link('l'), true, false, positions, 'auto', 'curved',
      false, undefined, undefined, 1, 3, undefined, undefined, undefined, undefined, false, slots);
    expect(simple.type).toBe('simple');
    for (const key of ['curveMode', 'parallelIndex', 'parallelCount', 'sourceSlot', 'targetSlot', 'sourceLane', 'targetLane', 'laneSpacing', 'curveOffset', 'orthogonalRoute', 'bendPoints']) {
      expect((simple.data as Record<string, unknown>)[key], key).toEqual((full.data as Record<string, unknown>)[key]);
    }
  });

  it('draw that route, not a straight line between the handles', () => {
    const data = linkToEdge(link('l'), false, false, positions, 'auto', 'curved',
      undefined, undefined, undefined, 1, 3, undefined, undefined, undefined, undefined, true, slots).data!;
    const props = { id: 'l', source: 'a', target: 'b', sourceX: 0, sourceY: 0, targetX: 400, targetY: 0,
      sourceHandleId: 'source-right', targetHandleId: 'target-left', data } as unknown as EdgeProps;
    const html = renderToStaticMarkup(createElement(SimpleEdge, props));
    const route = computeEdgeRoute({
      sourceX: 0, sourceY: 0, targetX: 400, targetY: 0, sourceHandleId: 'source-right', targetHandleId: 'target-left',
      curveMode: 'curved', parallelIndex: 1, parallelCount: 3, sourceSlot: 1, targetSlot: 1, sourceLane: 20, targetLane: 20,
      laneSpacing: 8, offset: { x: 0, y: 30 }, hasStartArrow: false, hasEndArrow: true,
    });
    expect(html).toContain(`d="${route.path}"`);
    expect(route.path).not.toMatch(/^M [\d.-]+ [\d.-]+ L [\d.-]+ [\d.-]+$/);
  });
});
