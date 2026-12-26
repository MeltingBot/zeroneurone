// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Element } from '../../types';
import { elementToNode, detachOrphanNodes } from './canvasConversion';
import type { Node } from '@xyflow/react';

function element(over: Partial<Element>): Element {
  return {
    id: 'a1', label: 'Note', notes: '', tags: [], properties: [], position: { x: 40, y: 60 },
    parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [], assetIds: [],
    visual: { color: '#fff', borderColor: '#000', shape: 'rectangle', size: 'medium', icon: null, image: null },
    ...over,
  } as unknown as Element;
}

describe('elementToNode, group members', () => {
  it('ties an annotation in a group to its frame, like an element', () => {
    const note = elementToNode(element({ isAnnotation: true, parentGroupId: 'g1' }), false, false, null);
    const el = elementToNode(element({ id: 'e1', parentGroupId: 'g1' }), false, false, null);
    expect(note.type).toBe('annotation');
    expect(note.parentId).toBe('g1');
    expect(el.parentId).toBe('g1');
  });

  it('ties a group in a group to the outer frame, unless a ghost', () => {
    const inner = element({ id: 'g2', isGroup: true, parentGroupId: 'g1' });
    expect(elementToNode(inner, false, false, null)).toMatchObject({ type: 'groupFrame', parentId: 'g1', position: { x: 40, y: 60 } });
    const ghost = elementToNode(inner, false, false, null,
      undefined, false, undefined, undefined, undefined, 0, false, null, null, [], 'none', 'small', 'light', true);
    expect(ghost.parentId).toBeUndefined();
  });

  it('leaves a free or ghost annotation untied', () => {
    expect(elementToNode(element({ isAnnotation: true }), false, false, null).parentId).toBeUndefined();
    const ghost = elementToNode(element({ isAnnotation: true, parentGroupId: 'g1' }), false, false, null,
      undefined, false, undefined, undefined, undefined, 0, false, null, null, [], 'none', 'small', 'light', true);
    expect(ghost.parentId).toBeUndefined();
  });
});

describe('detachOrphanNodes', () => {
  const node = (id: string, x: number, y: number, parentId?: string): Node =>
    ({ id, position: { x, y }, data: {}, ...(parentId ? { parentId } : {}) }) as Node;

  it('keeps the array when every parent is drawn', () => {
    const nodes = [node('g', 100, 100), node('a', 10, 10, 'g')];
    expect(detachOrphanNodes(nodes, () => undefined)).toBe(nodes);
  });

  it('draws at its absolute place a child whose group is hidden', () => {
    const nodes = [node('a', 10, 20, 'g'), node('b', 5, 5)];
    const out = detachOrphanNodes(nodes, (id) => (id === 'g' ? { x: 100, y: 200 } : undefined));
    expect(out[0]).toMatchObject({ id: 'a', position: { x: 110, y: 220 } });
    expect(out[0].parentId).toBeUndefined();
    expect(out[1]).toBe(nodes[1]);
  });

  it('draws as is a child whose group no longer exists', () => {
    const out = detachOrphanNodes([node('a', 10, 20, 'gone')], () => undefined);
    expect(out[0]).toMatchObject({ id: 'a', position: { x: 10, y: 20 } });
    expect(out[0].parentId).toBeUndefined();
  });
});
