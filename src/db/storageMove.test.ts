// Moving the dossiers of an installation from before (Dexie tables) to their NeuroneDB bases
// (moveDossiers). The engine runs in-process on memory directories, from the NeuroneDB checkout next to
// this one, behind the client's own document check (client/validate.ts), as the browser's client does.
import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({ SOURCES: new URL('../../packages/neuronedb/src', import.meta.url).href, dirs: new Map<string, unknown>() }));

vi.mock('neuronedb', async () => {
  type Raw = Record<string, (...args: unknown[]) => unknown>;
  const [{ Engine }, { MemoryDir }, { checkDocs, checkWriteOps }] = (await Promise.all([
    import(/* @vite-ignore */ `${hoisted.SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${hoisted.SOURCES}/storage/fs.ts`),
    import(/* @vite-ignore */ `${hoisted.SOURCES}/client/validate.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts: unknown): Promise<Raw> } }, { MemoryDir: new () => unknown }, { checkDocs(d: unknown[]): void; checkWriteOps(o: unknown[]): void }];
  const NeuroneDB = {
    async open(opts: { name: string; key?: Uint8Array }) {
      let dir = hoisted.dirs.get(opts.name);
      if (!dir) hoisted.dirs.set(opts.name, (dir = new MemoryDir()));
      const raw = await Engine.open(dir, { key: opts.key ?? null });
      return new Proxy(raw, {
        get(t, k, r) {
          if (k === 'putMany') return (c: string, d: unknown[]) => (checkDocs(d), t.putMany(c, d));
          if (k === 'writeMany') return (o: unknown[]) => (checkWriteOps(o), t.writeMany(o));
          const v = Reflect.get(t, k, r);
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
    },
    async delete(name: string) {
      hoisted.dirs.delete(name);
    },
    async list() {
      return [...hoisted.dirs.keys()].map((name) => ({ name, bytes: 1 }));
    },
    async copy() {},
  };
  return { NeuroneDB };
});

vi.stubGlobal('window', {});
// The storage the browser says is free: unknown (no estimate) unless a test sets it
let freeStorage: number | null = null;
vi.stubGlobal('navigator', {
  storage: { estimate: async () => (freeStorage === null ? {} : { quota: freeStorage, usage: 0 }) },
});
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});

import { db } from './database';
import { clearMovedLeftovers, dossiersToMove, moveDossier, moveDossiers, moveRoom, selectStorage } from './storageSelect';
import { storage } from './storage';
import { element } from './storage.contract';
import { elementRepository } from './repositories/elementRepository';
import { useEncryptionStore } from '../stores/encryptionStore';
import type { DossierId, Element } from '../types';

beforeAll(() => {
  useEncryptionStore.setState({ isReady: true, isEnabled: false } as never);
  selectStorage();
});

async function inDexie(id: string, elements: Element[]): Promise<void> {
  await db.dossiers.put({ id, name: `Dossier ${id}`, createdAt: new Date(), updatedAt: new Date() } as never);
  await db.elements.bulkPut(elements);
}

describe('moveDossiers', () => {
  it('keeps the Dates of property values, as ZN writes them', async () => {
    const day = new Date('2024-03-05T00:00:00.000Z');
    await inDexie('m1', [element('a', 'm1', { properties: [{ key: 'naissance', type: 'date', value: day }, { key: 'v', type: 'text', value: 'x' }] } as never)]);
    await moveDossiers();
    const moved = await elementRepository.getById('m1' as DossierId, 'a' as never);
    expect(moved!.properties[0].value).toBeInstanceOf(Date);
    expect((moved!.properties[0].value as Date).toISOString()).toBe(day.toISOString());
    expect(moved!.properties[1].value).toBe('x');
    expect(await db.elements.where('dossierId').equals('m1').count()).toBe(0);
  });

  it('leaves a dossier it cannot move in Dexie, readable, and moves the others', async () => {
    await inDexie('bad', [element('b1', 'bad'), element('b2', 'bad', { properties: [{ key: 'n', type: 'number', value: 10n }] } as never)]);
    await inDexie('good', [element('g1', 'good')]);
    await expect(moveDossiers()).rejects.toThrow(/"Dossier bad": /);
    expect(await dossiersToMove()).toEqual(['bad']);
    expect(await storage().dossier('bad' as DossierId).elements.count()).toBe(2);
    expect((await storage().dossier('bad' as DossierId).elements.get('b1'))?.id).toBe('b1');
    expect(await db.elements.where('dossierId').equals('good').count()).toBe(0);
    expect((await storage().dossier('good' as DossierId).elements.get('g1'))?.id).toBe('g1');
  });

  it('refuses a move the storage left would not hold, before any copy, and leaves the dossier in Dexie', async () => {
    await inDexie('big', [element('k1', 'big', { label: 'x'.repeat(4000) } as never)]);
    const { needed } = await moveRoom(['big' as DossierId]);
    expect(needed).toBeGreaterThan(64 * 2 ** 20); // the copy, its margin, and the room kept for the rest
    freeStorage = needed - 1;
    try {
      expect(await moveRoom(['big' as DossierId])).toEqual({ needed, largest: needed, free: needed - 1 });
      await expect(moveDossiers()).rejects.toThrow(/"Dossier big": /);
      expect(await dossiersToMove()).toContain('big');
      expect(await db.elements.where('dossierId').equals('big').count()).toBe(1);
      expect((await storage().dossier('big' as DossierId).elements.get('k1'))?.id).toBe('k1');
      // Room again: it moves
      freeStorage = needed;
      await moveDossier('big' as DossierId);
      expect(await db.elements.where('dossierId').equals('big').count()).toBe(0);
      expect((await storage().dossier('big' as DossierId).elements.get('k1'))?.id).toBe('k1');
    } finally {
      freeStorage = null;
    }
  });

  it('clears the Dexie rows a move stopped after its marker left, and only those of moved dossiers', async () => {
    await inDexie('left', [element('l1', 'left', { label: 'moved' } as never)]);
    await moveDossier('left' as DossierId);
    // The tab closed between the marker and the removal of its rows: they are back in Dexie
    await db.elements.bulkPut([element('l1', 'left', { label: 'stale' } as never), element('l2', 'left')]);
    await inDexie('waiting', [element('w1', 'waiting')]);
    expect(await clearMovedLeftovers()).toBe(1);
    expect(await db.elements.where('dossierId').equals('left').count()).toBe(0);
    expect((await storage().dossier('left' as DossierId).elements.get('l1'))?.label).toBe('moved');
    // Not moved: its rows are its only copy
    expect(await db.elements.where('dossierId').equals('waiting').count()).toBe(1);
    expect(await clearMovedLeftovers()).toBe(0);
  });
});
