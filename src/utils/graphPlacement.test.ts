import { describe, it, expect } from 'vitest';
import type { Element } from '../types';
import { besideElements, placeInGraph } from './graphPlacement';

const el = (id: string, x: number, y: number, parentGroupId?: string) =>
  ({ id, position: { x, y }, visual: {}, ...(parentGroupId ? { parentGroupId } : {}) }) as unknown as Element;

describe('placeInGraph', () => {
  const graph = [el('a', 0, 0), el('b', 1000, 400)];

  it('keeps the centre of the view when it shows the graph', () => {
    expect(placeInGraph(graph, { x: 500, y: 200 })).toEqual({ x: 500, y: 200 });
    expect(placeInGraph(graph, { x: 1500, y: 300 })).toEqual({ x: 1500, y: 300 });
  });

  it('puts the add just right of the graph when the view is far from it', () => {
    expect(placeInGraph(graph, { x: 90000, y: -40000 })).toEqual({ x: 1370, y: 230 });
  });

  it('keeps the wanted place in an empty graph', () => {
    expect(placeInGraph([], { x: 90000, y: 0 })).toEqual({ x: 90000, y: 0 });
  });
});

describe('besideElements', () => {
  it('is right of the elements, at their middle height, group positions resolved', () => {
    const elements = [el('g', 100, 100), el('a', 10, 0, 'g'), el('b', 0, 200)];
    expect(besideElements([elements[1]!, elements[2]!], elements)).toEqual({ x: 360, y: 150 });
    expect(besideElements([], elements)).toBeNull();
  });
});
