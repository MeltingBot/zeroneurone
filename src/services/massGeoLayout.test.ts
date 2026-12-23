// The DataLake's canvas laid out geographically: the projection, and the mass
// read from its geographic index (massView.ts) at the projected places. The
// engine runs in-process on a memory directory, from the NeuroneDB checkout
// next to this copy (test only).
import { describe, expect, it } from 'vitest';
import { GEO_FIELDS, GEO_INDEX, IMPORTED_ELEMENTS } from '../db/importedData';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { canvasToGeo, geoToCanvas, project, unproject } from './massGeoLayout';
import { DETAIL_LIMIT, geoExtent, pickMassGeoOnCanvas, queryMassGeoLayout } from './massView';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

async function base(): Promise<NeuroneDBHandle & { close(): void }> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown): Promise<NeuroneDBHandle & { close(): void }> } }, { MemoryDir: new () => unknown }];
  const b = await Engine.open(new MemoryDir());
  await b.ensureCollection(IMPORTED_ELEMENTS);
  await b.ensurePointIndex(IMPORTED_ELEMENTS, GEO_INDEX, GEO_FIELDS);
  return b;
}

describe('the geographic layout of the DataLake', () => {
  it('projects and back, north up (y grows southward)', () => {
    for (const [lng, lat] of [[2.35, 48.85], [-1.68, 48.11], [9.1, 42.3], [-61.5, 16.2]] as const) {
      const p = project(lng, lat);
      const back = unproject(p.x, p.y);
      expect(back.lng).toBeCloseTo(lng, 9);
      expect(back.lat).toBeCloseTo(lat, 9);
    }
    expect(project(2, 50).y).toBeLessThan(project(2, 43).y);
    const box = { minX: -5, minY: 42, maxX: 8, maxY: 51 };
    const r = canvasToGeo(geoToCanvas(box));
    for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) expect(r[k]).toBeCloseTo(box[k], 9);
  });

  it('draws the mass where its coordinates place it: density over France, each site up close, a click finds it', async () => {
    const b = await base();
    try {
      // Sites on a 0.01° lattice over part of France, some without coordinates
      const docs = [];
      for (let i = 0; i < 9000; i++) {
        const lng = -1 + (i % 300) * 0.01;
        const lat = 45 + Math.floor(i / 300) * 0.01;
        docs.push({ id: `s${i}`, label: `Site ${i}`, position: { x: (i % 95) * 120, y: Math.floor(i / 95) * 120 }, ...(i % 10 === 9 ? {} : { geo: { lat, lng } }) });
      }
      await b.putMany(IMPORTED_ELEMENTS, docs);
      const ext = await geoExtent(b);
      expect(ext!.minX).toBeCloseTo(-1, 3);
      expect(ext!.maxX).toBeCloseTo(1.98, 3); // the column at 1.99 is the sites without coordinates
      expect(ext!.minY).toBeCloseTo(45, 3);
      expect(ext!.maxY).toBeCloseTo(45.29, 3);

      // The whole of it: a density, every site with coordinates counted, rows edged by the projection
      const all = geoToCanvas({ minX: -2, minY: 44, maxX: 3, maxY: 46 });
      const far = await queryMassGeoLayout(b, all, 0.01);
      expect(far.kind).toBe('density');
      if (far.kind !== 'density') return;
      expect(far.total).toBe(8100);
      expect(far.total).toBeGreaterThan(DETAIL_LIMIT);
      expect(far.rowY!.length).toBe(far.rows + 1);
      expect(far.rowY![0]).toBeGreaterThan(far.rowY![far.rows]!);

      // Up close: each site, at its projected place
      const p = project(-0.5, 45.1);
      const near = await queryMassGeoLayout(b, { minX: p.x - 300, minY: p.y - 300, maxX: p.x + 300, maxY: p.y + 300 }, 1);
      expect(near.kind).toBe('detail');
      if (near.kind !== 'detail') return;
      expect(near.ids.length).toBeGreaterThan(10);
      const i = near.ids.indexOf('s3050'); // lng -0.5, lat 45.10
      expect(i).toBeGreaterThanOrEqual(0);
      expect(near.x[i]).toBeCloseTo(p.x, 6);
      expect(near.y[i]).toBeCloseTo(p.y, 6);
      expect(await pickMassGeoOnCanvas(b, p.x + 5, p.y - 5, 20)).toEqual({ id: 's3050', label: 'Site 3050' });
      expect(await pickMassGeoOnCanvas(b, p.x + 5000, p.y + 5000, 20)).toBeNull();
    } finally {
      b.close();
    }
  });
});
