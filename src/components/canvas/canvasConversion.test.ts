// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Element } from '../../types';
import { elementToNode } from './canvasConversion';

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

  it('leaves a free or ghost annotation untied', () => {
    expect(elementToNode(element({ isAnnotation: true }), false, false, null).parentId).toBeUndefined();
    const ghost = elementToNode(element({ isAnnotation: true, parentGroupId: 'g1' }), false, false, null,
      undefined, false, undefined, undefined, undefined, 0, false, null, null, [], 'none', 'small', 'light', true);
    expect(ghost.parentId).toBeUndefined();
  });
});
