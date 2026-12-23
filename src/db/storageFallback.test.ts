// Without the browser's file storage (Safari's and Firefox's private browsing refuse OPFS), every dossier is
// served by Dexie, as an earlier ZN serves it, with no DataLake and nothing offered to move; but never on a
// storage that already had bases (a moved dossier has no rows left in Dexie: it would show empty). Each case
// starts a fresh page: new modules, emptied databases, no settings.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DossierId } from '../types';

const hoisted = vi.hoisted(() => ({ SOURCES: new URL('../../packages/neuronedb/src', import.meta.url).href, dirs: new Map<string, unknown>() }));

vi.mock('neuronedb', async () => {
  type Raw = Record<string, (...args: unknown[]) => unknown>;
  const [{ Engine }, { MemoryDir }] = (await Promise.all([
    import(/* @vite-ignore */ `${hoisted.SOURCES}/engine.ts`),
    import(/* @vite-ignore */ `${hoisted.SOURCES}/storage/fs.ts`),
  ])) as [{ Engine: { open(dir: unknown, opts: unknown): Promise<Raw> } }, { MemoryDir: new () => unknown }];
  const NeuroneDB = {
    async open(opts: { name: string; key?: Uint8Array }) {
      let dir = hoisted.dirs.get(opts.name);
      if (!dir) hoisted.dirs.set(opts.name, (dir = new MemoryDir()));
      return Engine.open(dir, { key: opts.key ?? null });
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
// The browser's file storage: refused (private browsing) unless a test opens it
let opfs: 'refused' | 'open' = 'refused';
vi.stubGlobal('navigator', {
  storage: {
    estimate: async () => ({}),
    getDirectory: async () => {
      if (opfs === 'refused') throw new DOMException('The operation failed for an unknown transient reason', 'UnknownError');
      return {};
    },
  },
});
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});

/** The databases of the page before, closed before they are deleted. */
let opened: { close(): void }[] = [];

/** A fresh page on an empty browser profile: its modules, with `before` run on the Dexie tables first. */
async function page(before?: (db: typeof import('./database').db, element: typeof import('./storage.contract').element) => Promise<void>) {
  for (const d of opened) d.close();
  await Dexie.delete('zeroneurone');
  await Dexie.delete('zeroneurone-storage');
  vi.resetModules();
  kept.clear();
  hoisted.dirs.clear();
  const { db } = await import('./database');
  const { element } = await import('./storage.contract');
  if (before) await before(db, element);
  const { useEncryptionStore } = await import('../stores/encryptionStore');
  useEncryptionStore.setState({ isReady: true, isEnabled: false } as never);
  const select = await import('./storageSelect');
  select.selectStorage();
  const { storage } = await import('./storage');
  const { storageDb } = await import('./storageDatabase');
  opened = [db, storageDb];
  return { db, element, select, storage, storageDb };
}

const newDossier = async (db: { dossiers: { put(d: unknown): Promise<unknown> } }, id: string) =>
  db.dossiers.put({ id, name: `Dossier ${id}`, createdAt: new Date(), updatedAt: new Date() });

describe('storage without the browser\'s file storage (OPFS)', () => {
  beforeEach(() => {
    opfs = 'refused';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('refused on an empty storage: every dossier in Dexie, no DataLake, nothing to move, no agreement recorded', async () => {
    const { db, element, select, storage, storageDb } = await page();
    expect(await select.servedByDexieOnly()).toBe(true);
    expect(await select.storageMoveState()).toBe('unavailable');
    await newDossier(db, 'n');
    await storage().dossier('n' as DossierId).elements.put([element('e1', 'n')]);
    expect(await db.elements.where('dossierId').equals('n').count()).toBe(1);
    expect((await storage().dossier('n' as DossierId).elements.get('e1'))?.id).toBe('e1');
    expect(await storageDb.storageBases.count()).toBe(0);
    expect(select.neuronedbStarted()).toBe(false);
    expect(await select.dossierBaseState('n' as DossierId)).toBe('not-moved');
    expect(await select.needsMove('n' as DossierId)).toBe(false);
    expect(await select.dossiersInOldStorage()).toEqual([]);
    expect(await select.dossiersToResume()).toEqual([]);
    await expect(select.withDossierBase('n' as DossierId, async () => 1)).rejects.toMatchObject({ code: 'NO_OPFS' });
    await expect(select.createReferential('Antennes')).rejects.toMatchObject({ code: 'NO_OPFS' });
    await expect(select.moveDossier('n' as DossierId)).rejects.toMatchObject({ code: 'NO_OPFS' });
    await expect(select.moveDossiers()).rejects.toMatchObject({ code: 'NO_OPFS' });
    expect(kept.has('zn:storage:moveConsent')).toBe(false);
    expect(await storageDb.storageBases.count()).toBe(0);
  });

  it('refused on a storage with a moved dossier: no fallback, the dossier is not served empty from Dexie', async () => {
    const { db, element, select, storage } = await page(async (db) => {
      await newDossier(db, 'm');
      const { storageDb } = await import('./storageDatabase');
      await storageDb.storageBases.put({ dossierId: 'm', base: 'zn-m', encrypted: false } as never);
    });
    expect(await select.servedByDexieOnly()).toBe(false);
    expect(await select.storageMoveState()).not.toBe('unavailable');
    expect(await select.dossierBaseState('m' as DossierId)).toBe('base');
    // Its rows are never written to Dexie beside its base
    await storage().dossier('m' as DossierId).elements.put([element('e1', 'm')]).catch(() => {});
    expect(await db.elements.where('dossierId').equals('m').count()).toBe(0);
  });

  it('refused on a storage with a shared DataLake: no fallback', async () => {
    const { select } = await page(async () => {
      const { storageDb } = await import('./storageDatabase');
      await storageDb.referentials.put({ id: 'r', base: 'znref-r', encrypted: false, name: 'Antennes', createdAt: 0 } as never);
    });
    expect(await select.servedByDexieOnly()).toBe(false);
  });

  it('open: NeuroneDB as usual', async () => {
    opfs = 'open';
    const { db, element, select, storage, storageDb } = await page();
    expect(await select.servedByDexieOnly()).toBe(false);
    expect(await select.storageMoveState()).toBe('agreed');
    await newDossier(db, 'n');
    await storage().dossier('n' as DossierId).elements.put([element('e1', 'n')]);
    expect((await storageDb.storageBases.get('n'))?.base).toBe('zn-n');
    expect(await db.elements.count()).toBe(0);
  });
});
