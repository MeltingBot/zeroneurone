// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider, useStoreApi, type Node } from '@xyflow/react';
import type { Element } from '../../types';
import { resolveAbsolutePosition } from '../../utils/graphFormat';
import { detachOrphanNodes, elementToNode } from './canvasConversion';
import { hasAncestorIn, parentsFirst } from './groupNesting';

function element(id: string, x: number, y: number, parentGroupId: string | null = null, isGroup = true): Element {
  return {
    id, label: id, notes: '', tags: [], properties: [], position: { x, y },
    parentGroupId, isGroup, isAnnotation: false, childIds: [], assetIds: [],
    visual: { color: '#fff', borderColor: '#000', shape: 'rectangle', size: 'medium', icon: null, image: null },
  } as unknown as Element;
}

/** The nodes the canvas gives React Flow for these elements, `hidden` ones not drawn */
function canvasNodes(elements: Element[], hidden: string[] = []): Node[] {
  const byId = new Map(elements.map((el) => [el.id, el]));
  const built = elements.filter((el) => !hidden.includes(el.id)).map((el) => elementToNode(el, false, false, null));
  return parentsFirst(detachOrphanNodes(built, (id) => {
    const group = byId.get(id);
    return group && resolveAbsolutePosition(group, byId);
  }));
}

/** Where React Flow itself draws each node, and what it warned about */
function drawnByReactFlow(nodes: Node[]) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const drawn: Record<string, { x: number; y: number }> = {};
  function Read() {
    for (const [id, n] of useStoreApi().getState().nodeLookup) drawn[id] = n.internals.positionAbsolute;
    return null;
  }
  renderToStaticMarkup(<ReactFlowProvider initialNodes={nodes}><Read /></ReactFlowProvider>);
  const warnings = warn.mock.calls.map((c) => String(c[0]));
  warn.mockRestore();
  return { drawn, warnings };
}

// The innermost first: nothing says a group comes after the one it sits in
const NESTED = [
  element('leaf', 1, 2, 'inner', false),
  element('inner', 10, 20, 'middle'),
  element('middle', 100, 200, 'outer'),
  element('outer', 1000, 2000),
];

describe('groups in groups, as React Flow places them', () => {
  it('draws every level at its place, whatever the order of the elements', () => {
    const { drawn, warnings } = drawnByReactFlow(canvasNodes(NESTED));
    expect(drawn).toEqual({
      outer: { x: 1000, y: 2000 },
      middle: { x: 1100, y: 2200 },
      inner: { x: 1110, y: 2220 },
      leaf: { x: 1111, y: 2222 },
    });
    expect(warnings).toEqual([]);
  });

  it('moves every level with the outer group', () => {
    const moved = NESTED.map((el) => (el.id === 'outer' ? { ...el, position: { x: 1500, y: 1900 } } : el));
    const { drawn } = drawnByReactFlow(canvasNodes(moved));
    expect(drawn.middle).toEqual({ x: 1600, y: 2100 });
    expect(drawn.inner).toEqual({ x: 1610, y: 2120 });
    expect(drawn.leaf).toEqual({ x: 1611, y: 2122 });
  });

  it('keeps what a hidden group holds at its place', () => {
    const { drawn, warnings } = drawnByReactFlow(canvasNodes(NESTED, ['middle']));
    expect(drawn.inner).toEqual({ x: 1110, y: 2220 });
    expect(drawn.leaf).toEqual({ x: 1111, y: 2222 });
    expect(warnings).toEqual([]);
  });

  it('draws groups in a loop, once each and without a loop of parents', () => {
    const loop = [element('a', 1, 1, 'b'), element('b', 2, 2, 'a'), element('self', 3, 3, 'self'), element('in', 4, 4, 'a', false)];
    const nodes = canvasNodes(loop);
    expect(nodes.map((n) => n.id).sort()).toEqual(['a', 'b', 'in', 'self']);
    const parents = new Map(nodes.map((n) => [n.id, n.parentId]));
    for (const n of nodes) {
      let steps = 0;
      for (let p = n.parentId; p; p = parents.get(p)) expect(++steps).toBeLessThan(5);
    }
    expect(drawnByReactFlow(nodes).warnings).toEqual([]);
  });
});

describe('parentsFirst', () => {
  const node = (id: string, parentId?: string) => ({ id, position: { x: 0, y: 0 }, data: {}, ...(parentId ? { parentId } : {}) }) as Node;

  it('keeps the array when it is in order', () => {
    const nodes = [node('g'), node('h', 'g'), node('a', 'h'), node('b')];
    expect(parentsFirst(nodes)).toBe(nodes);
  });

  it('moves only what has to, and keeps the nodes', () => {
    const nodes = [node('a'), node('h', 'g'), node('b'), node('g'), node('c', 'h')];
    const out = parentsFirst(nodes);
    expect(out.map((n) => n.id)).toEqual(['a', 'g', 'h', 'b', 'c']);
    for (const n of out) expect(nodes).toContain(n);
  });
});

describe('hasAncestorIn', () => {
  const parents: Record<string, string | null> = { leaf: 'inner', inner: 'outer', outer: null, a: 'b', b: 'a' };
  const parentOf = (id: string) => parents[id];

  it('finds a group above at any level, not the item itself', () => {
    expect(hasAncestorIn('leaf', new Set(['outer']), parentOf)).toBe(true);
    expect(hasAncestorIn('leaf', new Set(['leaf']), parentOf)).toBe(false);
    expect(hasAncestorIn('outer', new Set(['leaf']), parentOf)).toBe(false);
  });

  it('ends on groups in a loop', () => {
    expect(hasAncestorIn('a', new Set(['x']), parentOf)).toBe(false);
  });
});
