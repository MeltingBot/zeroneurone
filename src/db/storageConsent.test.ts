// Which storage a dossier is served by before and after the user agrees to the new one (storageSelect):
// before, every dossier without a base stays in Dexie, a new one too, and nothing makes a base unasked;
// one dossier moved on its own does not agree for the others; an installation with nothing in Dexie is
// agreed at once. Each case starts a fresh page: new modules, emptied databases, no settings.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DossierId, Element } from '../types';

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

/** An installation from before: dossier `old` and its element, in the Dexie tables only. */
const fromBefore = async (db: typeof import('./database').db, element: (id: string, d: string) => Element) => {
  await newDossier(db, 'old');
  await db.elements.put(element('o1', 'old'));
};

describe('storage before and after the agreement', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('nothing in Dexie: agreed at once, not recorded; a new dossier gets its base', async () => {
    const { db, element, select, storage, storageDb } = await page();
    expect(await select.storageMoveState()).toBe('agreed');
    expect(kept.has('zn:storage:moveConsent')).toBe(false);
    await newDossier(db, 'n');
    expect(await select.dossierBaseState('n' as DossierId)).toBe('new');
    await storage().dossier('n' as DossierId).elements.put([element('e1', 'n')]);
    expect((await storageDb.storageBases.get('n'))?.base).toBe('zn-n');
    expect(await db.elements.count()).toBe(0);
    expect(await select.dossiersInOldStorage()).toEqual([]);
  });

  it('an installation from before, not agreed: a new dossier stays in Dexie, and no base is made unasked', async () => {
    const { db, element, select, storage, storageDb } = await page(fromBefore);
    expect(await select.storageMoveState()).toBe('ask');
    await newDossier(db, 'n');
    expect(await select.dossierBaseState('n' as DossierId)).toBe('not-moved');
    expect(await select.needsMove('n' as DossierId)).toBe(true);
    await storage().dossier('n' as DossierId).elements.put([element('e1', 'n')]);
    expect(await db.elements.where('dossierId').equals('n').count()).toBe(1);
    expect(await storageDb.storageBases.count()).toBe(0);
    await expect(select.withDossierBase('n' as DossierId, async () => 1)).rejects.toMatchObject({ code: 'NOT_MOVED' });
    expect(await storageDb.storageBases.count()).toBe(0);
    expect((await select.dossiersInOldStorage()).sort()).toEqual(['n', 'old']);
  });

  it('one dossier moved on its own: the others stay, nothing agreed', async () => {
    const { db, element, select, storage, storageDb } = await page(fromBefore);
    await newDossier(db, 'n');
    await storage().dossier('n' as DossierId).elements.put([element('e1', 'n')]);
    await select.moveDossier('n' as DossierId);
    expect((await storageDb.storageBases.get('n'))?.base).toBe('zn-n');
    expect(await db.elements.where('dossierId').equals('n').count()).toBe(0);
    expect((await storage().dossier('n' as DossierId).elements.get('e1'))?.id).toBe('e1');
    expect(await select.dossierBaseState('n' as DossierId)).toBe('base');
    expect(await select.dossierBaseState('old' as DossierId)).toBe('not-moved');
    expect(await select.storageMoveState()).toBe('ask');
    expect(await select.dossiersInOldStorage()).toEqual(['old']);
    // A new dossier after it still stays in Dexie
    await newDossier(db, 'n2');
    expect(await select.dossierBaseState('n2' as DossierId)).toBe('not-moved');
  });

  it('"Later" is kept; the whole move agrees and clears it, new dossiers then get their base', async () => {
    const { db, element, select, storage, storageDb } = await page(fromBefore);
    select.moveLater();
    expect(await select.storageMoveState()).toBe('later');
    await select.moveDossiers();
    expect(await select.storageMoveState()).toBe('agreed');
    expect(kept.has('zn:storage:moveLater')).toBe(false);
    expect((await storageDb.storageBases.get('old'))?.base).toBe('zn-old');
    expect(await db.elements.count()).toBe(0);
    await newDossier(db, 'n');
    expect(await select.dossierBaseState('n' as DossierId)).toBe('new');
    await storage().dossier('n' as DossierId).elements.put([element('e1', 'n')]);
    expect((await storageDb.storageBases.get('n'))?.base).toBe('zn-n');
  });

  it('nothing left in Dexie, after "Later" and every dossier moved one by one: agreed', async () => {
    const { db, select } = await page(fromBefore);
    select.moveLater();
    expect(await select.storageMoveState()).toBe('later');
    await select.moveDossier('old' as DossierId);
    expect(await db.elements.count()).toBe(0);
    expect(await select.storageMoveState()).toBe('agreed');
    await newDossier(db, 'n');
    expect(await select.dossierBaseState('n' as DossierId)).toBe('new');
  });

  it('an empty profile agreed at once, then a dossier written to Dexie in the same page: nothing resumed unasked', async () => {
    const { db, element, select } = await page();
    expect(await select.storageMoveState()).toBe('agreed');
    await fromBefore(db, element);
    // The page still takes the profile for empty (read once), but nothing is moved without the user
    expect(await select.storageMoveState()).toBe('agreed');
    expect(await select.dossiersToResume()).toEqual([]);
    expect(kept.has('zn:storage:moveConsent')).toBe(false);
    // Agreed by the user (recorded): an interrupted move resumes
    kept.set('zn:storage:moveConsent', new Date().toISOString());
    expect(await select.dossiersToResume()).toEqual(['old']);
  });

  it('an empty profile agreed at once, then dossiers written to Dexie by an earlier ZN: asked, not moved', async () => {
    const first = await page();
    expect(await first.select.storageMoveState()).toBe('agreed');
    await newDossier(first.db, 'n');
    await first.storage().dossier('n' as DossierId).elements.put([first.element('e1', 'n')]);
    // The same address used by an earlier ZN: a dossier and its rows in Dexie only, then ZN v3 again
    await fromBefore(first.db, first.element);
    vi.resetModules();
    const { select, db } = await import('./storageSelect').then(async (select) => ({ select, db: (await import('./database')).db }));
    opened.push(db);
    select.selectStorage();
    expect(await select.storageMoveState()).toBe('ask');
    expect(await select.dossiersInOldStorage()).toEqual(['old']);
    expect(await select.dossierBaseState('n' as DossierId)).toBe('base');
    expect(await db.elements.where('dossierId').equals('old').count()).toBe(1);
  });
});
