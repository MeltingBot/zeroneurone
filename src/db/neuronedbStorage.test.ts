// The NeuroneDB store against the same contract as Dexie. Node has no OPFS nor
// Worker: the engine runs in-process on a memory directory, taken from the
// NeuroneDB checkout next to this one (test only; the package holds no sources). Imported by a computed path so that ZN's
// type check does not take in NeuroneDB's sources, built with other options.
import { describe, it, expect } from 'vitest';
import { element, storageContract, link } from './storage.contract';
import { createNeuroneDBStorage, prepareNeuroneDBStorage, type NeuroneDBHandle } from './neuronedbStorage';

const SOURCES = new URL('../../packages/neuronedb/src', import.meta.url).href;

interface EngineModule {
  Engine: { open(dir: unknown, opts?: Record<string, unknown>): Promise<unknown> };
}
interface FsModule {
  MemoryDir: new () => unknown;
}

async function open(dir?: unknown) {
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`),
  ])) as [EngineModule, FsModule];
  const db = (await Engine.open(dir ?? new MemoryDir(), { deltaMaxRows: 4, maxSegments: 2 })) as NeuroneDBHandle;
  await prepareNeuroneDBStorage(db);
  return { db, store: createNeuroneDBStorage(db) };
}

storageContract('NeuroneDB', async () => (await open()).store);

describe('NeuroneDB store: counts per dossier', () => {
  it('are kept between writes and follow every kind of write', async () => {
    const { db, store } = await open();
    let counted = 0;
    const count = db.count.bind(db);
    db.count = (c, q) => { counted++; return count(c, q); };
    const d = store.dossier('d1' as never);
    await d.elements.insert([element('a'), element('b')]);
    expect(await d.elements.count()).toBe(2);
    expect(await d.elements.count()).toBe(2);
    expect(counted).toBe(1);
    await d.elements.put([element('c')]);
    expect(await d.elements.count()).toBe(3);
    await d.write({ elements: { delete: ['a'] } });
    expect(await d.elements.count()).toBe(2);
    await d.elements.delete(['b']);
    expect(await d.elements.count()).toBe(1);
    await d.clear();
    expect(await d.elements.count()).toBe(0);
    // A count running while a write lands is not kept
    const racing = d.elements.count();
    await d.elements.insert([element('r')]);
    await racing;
    expect(await d.elements.count()).toBe(1);
  });
});

describe('NeuroneDB store: deleting a dossier', () => {
  it('leaves no masked row nor pending journal', async () => {
    const { db, store } = await open();
    await store.insertByDossier({
      elements: Array.from({ length: 20 }, (_, i) => element(`e${i}`, i < 12 ? 'gone' : 'kept')),
      links: [link('l1', 'e0', 'e1', 'gone'), link('l2', 'e12', 'e13', 'kept')],
    });
    await store.deleteDossier('gone' as never);
    const stats = (await db.stats()) as unknown as { collections: Record<string, { docs: number; masks: number; deltaDocs: number }> };
    for (const name of ['elements', 'links']) {
      expect(stats.collections[name].masks, name).toBe(0);
      expect(stats.collections[name].deltaDocs, name).toBe(0);
    }
    expect(stats.collections.elements.docs).toBe(8);
    expect(await store.totals()).toMatchObject({ elements: 8, links: 1 });
  });
});

describe('NeuroneDB store: the fields of ZN 2.97-2.98', () => {
  it('grading of properties and events, a tag icon colour: kept after the base is reopened', async () => {
    const { MemoryDir } = (await import(/* @vite-ignore */ `${SOURCES}/storage/fs.ts`)) as FsModule;
    const dir = new MemoryDir();
    const { db, store } = await open(dir);
    const graded = element('g', 'd1', {
      properties: [
        { key: 'Téléphone', value: '0600000000', type: 'text', confidence: 40 },
        { key: 'Employeur', value: 'ACME', type: 'text', evaluation: { scale: 'europol', source: 'B', info: '2' } },
      ],
      events: [{ id: 'ev1', date: new Date('2024-03-01T10:00:00Z'), label: 'Rencontre', confidence: 80, evaluation: { scale: 'admiralty', source: 'A', info: '1' } }],
      visual: { ...element('x').visual, icon: 'User', iconColor: '#dc2626' },
    });
    const l = { ...link('l', 'g', 'g'), properties: [{ key: 'Montant', value: 120, type: 'number' as const, confidence: 60 }] };
    const d = store.dossier('d1' as never);
    await d.elements.insert([graded]);
    await d.links.insert([l]);
    await db.flush();

    const again = (await open(dir)).store.dossier('d1' as never);
    const back = await again.elements.get('g');
    expect(back?.properties).toEqual(graded.properties);
    // Event dates come back as stored (ISO text); elementRepository makes them Dates again, as with Dexie
    expect(back?.events).toEqual(graded.events.map((ev) => ({ ...ev, date: ev.date.toISOString() })));
    expect(back?.visual).toEqual(graded.visual);
    expect((await again.links.get('l'))?.properties).toEqual(l.properties);
  });
});
