// @vitest-environment jsdom
// api.services.importDossier with replace: the archive replaces the dossier's
// DataLake too (not a mix of the archive's graph and the local DataLake), and
// nothing is deleted before the archive is checked. The engine runs in-process
// on memory directories, from the NeuroneDB checkout next to this one, as in
// storageMove.test.
import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';

// Under jsdom, import.meta.url is not a file URL: the sources by their path
const hoisted = vi.hoisted(() => ({ SOURCES: `${process.cwd()}/packages/neuronedb/src`, dirs: new Map<string, unknown>() }));

vi.mock('neuronedb', async (importOriginal) => {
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
          // The client's snapshot export (the engine has none): by pages of scan
          if (k === 'exportCollection') return async function* (c: string, o?: { batch?: number }) {
            for (let after: string | null = null; ; ) {
              const page = (await t.scan(c, { limit: o?.batch ?? 1000, after })) as { docs: unknown[]; next: string | null };
              if (page.docs.length > 0) yield page.docs;
              if ((after = page.next) === null) return;
            }
          };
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
  // Its other exports (compileLinearRegex) as they are
  return { ...(await importOriginal<object>()), NeuroneDB };
});

// jsdom's Blob has no stream() (the DataLake's gzip files are written through it)
if (!Blob.prototype.stream) {
  Blob.prototype.stream = function (this: Blob) {
    return new ReadableStream<Uint8Array>({
      start: async (controller) => {
        controller.enqueue(new Uint8Array(await this.arrayBuffer()));
        controller.close();
      },
    });
  } as Blob['stream'];
}
Object.defineProperty(navigator, 'storage', { configurable: true, value: { estimate: async () => ({}) } });

const ISLANDS = 'importedIslands';
type API = typeof import('./pluginAPI')['pluginAPI'];
let api: API;

beforeAll(async () => {
  const [{ useEncryptionStore }, { selectStorage }, { pluginAPI }] = await Promise.all([
    import('../stores/encryptionStore'), import('../db/storageSelect'), import('./pluginAPI'),
  ]);
  useEncryptionStore.setState({ isReady: true, isEnabled: false } as never);
  selectStorage();
  api = pluginAPI;
}, 60_000);

const row = (id: string) => ({ id, label: id, kind: 'Numéro' });

/** A dossier with one graph element and a DataLake of these rows (and an islands collection, when asked). */
async function dossierWithLake(ids: string[], islands = false): Promise<string> {
  const { dossierRepository } = await import('../db/repositories/dossierRepository');
  const { storage } = await import('../db/storage');
  const { element } = await import('../db/storage.contract');
  const dossier = await dossierRepository.create(`D ${ids.join(',')}`);
  await storage().dossier(dossier.id).elements.put([element(`g-${dossier.id}`, dossier.id, { label: 'graphe' })]);
  if (ids.length > 0) await api.datalake.write(dossier.id, { elements: [ids.map(row)] });
  if (islands) {
    const { withDossierBase } = await import('../db/storageSelect');
    await withDossierBase(dossier.id, async (base) => {
      await base.ensureCollection(ISLANDS);
      await base.putMany(ISLANDS, [{ id: 'island-1', size: 2 }]);
    });
  }
  return dossier.id;
}

async function collections(dossierId: string): Promise<string[]> {
  const { withExistingDossierBase } = await import('../db/storageSelect');
  return (await withExistingDossierBase(dossierId as never, async (base) => (await base.collections()).map((c) => c.name))) ?? [];
}

async function graphCount(dossierId: string): Promise<number> {
  const { storage } = await import('../db/storage');
  return storage().dossier(dossierId).elements.count();
}

const skipped = (warnings: string[]) => warnings.filter((w) => /massSkipped|DataLake déjà présent|DataLake already/i.test(w));

describe('importDossier({ replace: true }) and the DataLake', { timeout: 60_000 }, () => {
  it('restores the archive\'s DataLake, islands included, without a mix nor massSkipped', async () => {
    const id = await dossierWithLake(['a', 'b'], true);
    const zip = await api.services.exportDossier(id);
    await api.datalake.write(id, { elements: [[row('c')]] });
    expect((await api.datalake.count(id)).elements).toBe(3);

    const result = await api.services.importDossier(zip, { targetDossierId: id, replace: true });
    expect(result.success).toBe(true);
    expect(skipped(result.warnings)).toEqual([]);
    expect((await api.datalake.count(id)).elements).toBe(2);
    expect(await collections(id)).toContain(ISLANDS);
    expect(await graphCount(id)).toBe(1);
  });

  it('an archive without DataLake leaves the dossier without one', async () => {
    const bare = await dossierWithLake([]);
    const zip = await api.services.exportDossier(bare);
    const id = await dossierWithLake(['a', 'b'], true);

    const result = await api.services.importDossier(zip, { targetDossierId: id, replace: true });
    expect(result.success).toBe(true);
    expect(await api.datalake.available(id)).toBe('empty');
    expect(await collections(id)).not.toContain(ISLANDS);
  });

  it('without replace, the DataLake present is kept, with the warning', async () => {
    const id = await dossierWithLake(['a', 'b']);
    const zip = await api.services.exportDossier(id);
    await api.datalake.write(id, { elements: [[row('c')]] });

    const result = await api.services.importDossier(zip, { targetDossierId: id });
    expect((await api.datalake.count(id)).elements).toBe(3);
    expect(skipped(result.warnings)).toHaveLength(1);
  });

  it('with a placement, replace still restores the DataLake', async () => {
    const id = await dossierWithLake(['a', 'b']);
    const zip = await api.services.exportDossier(id);
    await api.datalake.write(id, { elements: [[row('c')]] });

    const result = await api.services.importDossier(zip, { targetDossierId: id, replace: true, positionOffset: { x: 10, y: 10 } });
    expect(result.success).toBe(true);
    expect((await api.datalake.count(id)).elements).toBe(2);
  });

  it('api.datalake.onChange is told once the archive\'s DataLake is loaded', async () => {
    const source = await dossierWithLake(['a', 'b']);
    const zip = await api.services.exportDossier(source);
    const { dossierRepository } = await import('../db/repositories/dossierRepository');
    const target = (await dossierRepository.create('Cible')).id;
    let calls = 0;
    const off = api.datalake.onChange(target, () => calls++);
    try {
      const result = await api.services.importDossier(zip, { targetDossierId: target });
      expect(result.success).toBe(true);
      expect((await api.datalake.count(target)).elements).toBe(2);
      expect(calls).toBeGreaterThan(0);
    } finally {
      off();
    }
  });

  it('an archive refused deletes nothing: no dossier.json, an unreadable DataLake manifest, a DataLake alone', async () => {
    const id = await dossierWithLake(['a', 'b', 'c'], true);
    const exported = await JSZip.loadAsync(await api.services.exportDossier(id));

    const noJson = new JSZip();
    noJson.file('readme.txt', 'x');
    const badManifest = await JSZip.loadAsync(await exported.generateAsync({ type: 'uint8array' }));
    badManifest.file('imported/manifest.json', '{"format":99,"collections":[]}');
    const [{ exportDataLake }, { withDossierBase }] = await Promise.all([import('../services/dataLakeArchive'), import('../db/storageSelect')]);
    const lakeAlone = await withDossierBase(id as never, (base) => exportDataLake(base, 'lake'));
    expect(lakeAlone).not.toBeNull();

    const archives: Blob[] = [await noJson.generateAsync({ type: 'blob' }), await badManifest.generateAsync({ type: 'blob' }), lakeAlone!];
    for (const blob of archives) {
      const result = await api.services.importDossier(blob, { targetDossierId: id, replace: true });
      expect(result.success).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
      expect((await api.datalake.count(id)).elements).toBe(3);
      expect(await collections(id)).toContain(ISLANDS);
      expect(await graphCount(id)).toBe(1);
    }
  });

  it('forgets the files noted as imported', async () => {
    const id = await dossierWithLake(['a']);
    const zip = await api.services.exportDossier(id);
    const { db } = await import('../db/database');
    await db.dossiers.update(id, { importedFiles: [{ filename: 'f.zip', sha256: '00', importedAt: new Date() }] });

    await api.services.importDossier(zip, { targetDossierId: id, replace: true });
    expect((await db.dossiers.get(id))?.importedFiles).toBeUndefined();
  });
});

describe('dossier:dataLakeChanged through the API', { timeout: 60_000 }, () => {
  it('a write and a replacing restore emit it for the dossier', async () => {
    const { onPluginEvent } = await import('./pluginEventBus');
    const id = await dossierWithLake(['a', 'b']);
    const zip = await api.services.exportDossier(id);
    const seen: string[] = [];
    const off = onPluginEvent('dossier:dataLakeChanged', (e) => { if (e.dossierId === id) seen.push(String(e.meta?.change)); });
    try {
      await api.datalake.write(id, { elements: [[row('c')]] });
      expect(seen).toEqual(['rows']);
      await api.services.importDossier(zip, { targetDossierId: id, replace: true });
      // The DataLake dropped, then the archive's loaded
      expect(seen.length).toBeGreaterThanOrEqual(2);
    } finally {
      off();
    }
  });
});

describe('lakeChangedAt', { timeout: 60_000 }, () => {
  it('noted at a write, updatedAt left alone, never exported', async () => {
    const { db } = await import('../db/database');
    const id = await dossierWithLake([]);
    const before = await db.dossiers.get(id);
    await api.datalake.write(id, { elements: [[row('a')]] });
    await vi.waitFor(async () => expect((await db.dossiers.get(id))?.lakeChangedAt).toBeInstanceOf(Date));
    const after = (await db.dossiers.get(id))!;
    expect(after.updatedAt).toEqual(before!.updatedAt);

    const zip = await JSZip.loadAsync(await api.services.exportDossier(id));
    const json = JSON.parse(await zip.file('dossier.json')!.async('string'));
    expect(json.dossier).not.toHaveProperty('lakeChangedAt');
  });
});
