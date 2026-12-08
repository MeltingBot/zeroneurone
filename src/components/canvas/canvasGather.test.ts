// The canvas gathered from the NeuroneDB base must be the one gathered from the
// store, on random dossiers (nested groups, children, elements drawn large,
// tabs with exclusions, hidden elements) and random areas. The engine runs
// in-process on a memory directory, from the NeuroneDB checkout next to this
// one (as in neuronedbStorage.test.ts).
import { describe, expect, it } from 'vitest';
import { element, link } from '../../db/storage.contract';
import { createNeuroneDBStorage, prepareNeuroneDBStorage, type NeuroneDBHandle } from '../../db/neuronedbStorage';
import { fromStoredRow } from '../../db/rowFormat';
import type { Element, Link } from '../../types';
import { gatherEngine, gatherMemory, REACH, type Area, type Shown } from './canvasGather';

const SOURCES = new URL('../../../packages/neuronedb/src', import.meta.url).href;

async function openBase(): Promise<NeuroneDBHandle> {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, o?: unknown): Promise<unknown> } }, { MemoryDir: new () => unknown }];
  const db = (await Engine.open(new MemoryDir(), { deltaMaxRows: 200, maxSegments: 3 })) as NeuroneDBHandle;
  await prepareNeuroneDBStorage(db, { dedicated: true });
  return db;
}

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % n;
  };
}

function dossier(seed: number): { elements: Element[]; links: Link[]; r: (n: number) => number } {
  const r = rng(seed);
  const elements: Element[] = [];
  const at = (i: number) => new Date(Date.UTC(2024, 0, 1) + (i % 7) * 1000); // equal dates: id decides
  // Groups, some nested (relative positions inside their parent)
  const groups: Element[] = [];
  for (let g = 0; g < 6; g++) {
    const parent = g > 1 && r(2) === 0 ? groups[r(groups.length)] : undefined;
    const el = element(`g${g}`, 'd1', {
      isGroup: true, createdAt: at(g), parentGroupId: (parent?.id ?? null) as never,
      position: parent ? { x: 10 + r(200), y: 10 + r(200) } : { x: r(6000) - 1000, y: r(6000) - 1000 },
      visual: { color: '#fff', borderColor: '#000', shape: 'rectangle', size: 'medium', icon: null, image: null, customWidth: 150 + r(900), customHeight: 100 + r(700) },
    });
    groups.push(el);
    elements.push(el);
  }
  for (let i = 0; i < 260; i++) {
    const inGroup = r(4) === 0 ? groups[r(groups.length)] : undefined;
    const large = r(25) === 0;
    elements.push(element(`e${String(i).padStart(3, '0')}`, 'd1', {
      label: 'x'.repeat(r(40)), createdAt: at(i),
      parentGroupId: (inGroup?.id ?? null) as never,
      position: inGroup ? { x: r(400) - 50, y: r(300) - 50 } : { x: r(6000) - 1000, y: r(6000) - 1000 },
      visual: { color: '#fff', borderColor: '#000', shape: (['rectangle', 'circle', 'diamond'] as const)[r(3)], size: (['small', 'medium', 'large'] as const)[r(3)], icon: null, image: null,
        ...(large ? { customWidth: REACH + r(1500), customHeight: 50 + r(1500) } : {}) },
    }));
  }
  const ids = elements.map((e) => e.id);
  const links = Array.from({ length: 400 }, (_, i) => ({ ...link(`l${String(i).padStart(3, '0')}`, ids[r(ids.length)]!, ids[r(ids.length)]!), createdAt: at(i) }) as Link);
  return { elements, links, r };
}

describe('canvas gathered from the base', () => {
  it('gives the same elements and links as from the store, area after area', async () => {
    // The hard cases did come up (else the comparison proves little)
    const seen = { children: 0, large: 0, ghosts: 0, farEnds: 0, links: 0, empty: 0 };
    for (let seed = 1; seed <= 6; seed++) {
      const { elements, links, r } = dossier(seed);
      const db = await openBase();
      const store = createNeuroneDBStorage(db, { dedicated: true });
      await store.dossier('d1' as never).elements.insert(elements);
      await store.dossier('d1' as never).links.insert(links);
      if (seed % 2 === 0) await db.flush();
      for (let k = 0; k < 25; k++) {
        const hiddenIds = new Set(elements.filter(() => r(12) === 0).map((e) => e.id as string));
        const tab = r(3) === 0;
        const s: Shown = {
          hidden: (el) => hiddenIds.has(el.id),
          activeTabId: tab ? 't' : null,
          members: new Set(tab ? elements.filter(() => r(5) === 0).map((e) => e.id as string) : []),
          excluded: new Set(tab ? elements.filter(() => r(20) === 0).map((e) => e.id as string) : []),
        };
        const x = r(6000) - 1500;
        const y = r(6000) - 1500;
        const area: Area = { minX: x, minY: y, maxX: x + 200 + r(2500), maxY: y + 200 + r(2000) };
        const want = gatherMemory(elements, links, s, area);
        const got = await gatherEngine(db, s, area, fromStoredRow);
        expect(got, `graine ${seed}, vue ${k}`).toEqual(want);
        const byId = new Map(elements.map((e) => [e.id as string, e]));
        const taken = want.elementIds.map((id) => byId.get(id)!);
        if (taken.some((e) => e.parentGroupId)) seen.children++;
        if (taken.some((e) => (e.visual.customWidth ?? 0) >= REACH)) seen.large++;
        if (s.activeTabId && taken.some((e) => !s.members.has(e.id))) seen.ghosts++;
        if (want.linkIds.length > 0) seen.links++;
        if (want.elementIds.length === 0) seen.empty++;
        const far = (e: Element) => { const p = e.position; return p.x < area.minX - 2 * REACH || p.x > area.maxX + 2 * REACH || p.y < area.minY - 2 * REACH || p.y > area.maxY + 2 * REACH; };
        if (taken.some((e) => !e.parentGroupId && !e.isGroup && (e.visual.customWidth ?? 0) < REACH && far(e))) seen.farEnds++;
      }
    }
    for (const [k, n] of Object.entries(seen)) if (k !== 'empty') expect(n, k).toBeGreaterThan(3);
    expect(seen.empty).toBeLessThan(100);
  });

  it('takes the groups above a child and the far end of a link', () => {
    const g = element('g', 'd1', { isGroup: true, position: { x: 0, y: 0 }, visual: { color: '#fff', borderColor: '#000', shape: 'rectangle', size: 'medium', icon: null, image: null, customWidth: 300, customHeight: 300 } });
    const c = element('c', 'd1', { parentGroupId: 'g' as never, position: { x: 50, y: 50 } });
    const far = element('far', 'd1', { position: { x: 90_000, y: 90_000 } });
    const s: Shown = { hidden: () => false, activeTabId: null, members: new Set(), excluded: new Set() };
    const got = gatherMemory([g, c, far], [link('l', 'c', 'far')], s, { minX: 40, minY: 40, maxX: 60, maxY: 60 });
    expect(got.elementIds.sort()).toEqual(['c', 'far', 'g']);
    expect(got.linkIds).toEqual(['l']);
  });
});
