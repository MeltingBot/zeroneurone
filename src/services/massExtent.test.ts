import { describe, expect, it } from 'vitest';
import { massExtent } from './massImport';
import { canvasExtent, geoExtent } from './massView';
import { CANVAS_INDEX, GEO_INDEX, IMPORTED_ELEMENTS } from '../db/importedData';

/** A base that has bounds and nothing else: a pass over the points (gridCount) would fail. */
function fakeBase(box: { minX: number; minY: number; maxX: number; maxY: number } | null) {
  const asked: string[] = [];
  const base = {
    extent: async (collection: string, name: string) => {
      asked.push(`${collection}/${name}`);
      return box;
    },
    gridCount: async () => {
      throw new Error('a pass over the points');
    },
  };
  return { base, asked };
}

describe('the extent of a mass, from the engine\'s bounds', () => {
  it('frames the canvas and the map without counting points', async () => {
    const { base, asked } = fakeBase({ minX: -10, minY: 5, maxX: 30, maxY: 40 });
    expect(await canvasExtent(base as never)).toEqual({ minX: -10, minY: 5, maxX: 30, maxY: 40 });
    expect(await geoExtent(base as never)).toEqual({ minX: -10, minY: 5, maxX: 30, maxY: 40 });
    expect(asked).toEqual([`${IMPORTED_ELEMENTS}/${CANVAS_INDEX}`, `${IMPORTED_ELEMENTS}/${GEO_INDEX}`]);
  });

  it('is null for a mass without points', async () => {
    const { base } = fakeBase(null);
    expect(await canvasExtent(base as never)).toBeNull();
    expect(await massExtent(base as never)).toBeNull();
  });

  it('gives the left edge and the bottom of the mass, rounded outward', async () => {
    const { base } = fakeBase({ minX: -10.4, minY: 0, maxX: 30, maxY: 40.2 });
    expect(await massExtent(base as never)).toEqual({ minX: -11, maxY: 41 });
  });
});
