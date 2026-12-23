// @vitest-environment jsdom
// api.services.importDossier into a dossier of the former storage (an
// installation from v2, the user not agreed to NeuroneDB yet): the archive's
// DataLake goes in once askMove says so, the plugin's own or, without it, ZN's
// question (pluginUi moveAsk); declined, it is left out with massNotMoved.
// Same in-process engine as importDossier.replace.test.
import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';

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

type API = typeof import('./pluginAPI')['pluginAPI'];
let api: API;
let notMoved: string;

beforeAll(async () => {
  // Rows in Dexie before anything reads the storage state: an installation from before
  const { db } = await import('../db/database');
  const { element } = await import('../db/storage.contract');
  await db.dossiers.put({ id: 'old', name: 'Avant', createdAt: new Date(), updatedAt: new Date() } as never);
  await db.elements.put(element('o1', 'old'));
  const [{ useEncryptionStore }, { selectStorage }, { pluginAPI }, { importMessage }] = await Promise.all([
    import('../stores/encryptionStore'), import('../db/storageSelect'), import('./pluginAPI'), import('../services/importMessages'),
  ]);
  useEncryptionStore.setState({ isReady: true, isEnabled: false } as never);
  selectStorage();
  api = pluginAPI;
  notMoved = importMessage('archive.massNotMoved');
}, 60_000);

/** A dossier archive: no graph, a DataLake of two elements. */
async function archiveWithLake(): Promise<Blob> {
  const { addMassToZip } = await import('../services/massArchive');
  const { IMPORTED_ELEMENTS } = await import('../db/importedData');
  const zip = new JSZip();
  zip.file('dossier.json', JSON.stringify({ version: '1.2.0', dossier: { id: 'src', name: 'Source' }, elements: [], links: [] }));
  const written = await addMassToZip(zip, {
    collections: async () => [{ name: IMPORTED_ELEMENTS, edges: null, indexes: [] }],
    async *exportCollection() {
      yield [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }];
    },
  } as never);
  expect(written).toBe(2);
  return zip.generateAsync({ type: 'blob' });
}

/** A new dossier, kept in Dexie (the user not agreed). */
async function v2Dossier(id: string): Promise<string> {
  const { db } = await import('../db/database');
  const { needsMove } = await import('../db/storageSelect');
  await db.dossiers.put({ id, name: id, createdAt: new Date(), updatedAt: new Date() } as never);
  expect(await needsMove(id as never)).toBe(true);
  return id;
}

describe('importDossier into a dossier of the former storage', { timeout: 60_000 }, () => {
  it('askMove true: the dossier moves, the DataLake goes in', async () => {
    const id = await v2Dossier('yes');
    const askMove = vi.fn(async () => true);
    const result = await api.services.importDossier(await archiveWithLake(), { targetDossierId: id, askMove });
    expect(askMove).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
    expect(result.warnings).not.toContain(notMoved);
    expect((await api.datalake.count(id)).elements).toBe(2);
  });

  it('askMove false: the DataLake is left out, with massNotMoved', async () => {
    const id = await v2Dossier('no');
    const result = await api.services.importDossier(await archiveWithLake(), { targetDossierId: id, askMove: async () => false });
    expect(result.success).toBe(true);
    expect(result.warnings).toContain(notMoved);
    expect(await api.datalake.available(id)).toBe('not-moved');
  });

  it('without askMove, ZN asks its own question; declined as closed', async () => {
    const { getPluginUiRequest, settleMoveAsk } = await import('./pluginUi');
    const id = await v2Dossier('asked');
    const pending = api.services.importDossier(await archiveWithLake(), { targetDossierId: id });
    await vi.waitFor(() => expect(getPluginUiRequest()?.kind).toBe('moveAsk'));
    settleMoveAsk(true);
    const result = await pending;
    expect(result.warnings).not.toContain(notMoved);
    expect((await api.datalake.count(id)).elements).toBe(2);

    const other = await v2Dossier('closed');
    const refused = api.services.importDossier(await archiveWithLake(), { targetDossierId: other });
    await vi.waitFor(() => expect(getPluginUiRequest()?.kind).toBe('moveAsk'));
    settleMoveAsk(false);
    expect((await refused).warnings).toContain(notMoved);
  });

  it('an archive without DataLake asks nothing', async () => {
    const id = await v2Dossier('bare');
    const zip = new JSZip();
    zip.file('dossier.json', JSON.stringify({ version: '1.2.0', dossier: { id: 'src', name: 'Source' }, elements: [], links: [] }));
    const askMove = vi.fn(async () => true);
    const result = await api.services.importDossier(await zip.generateAsync({ type: 'blob' }), { targetDossierId: id, askMove });
    expect(result.success).toBe(true);
    expect(askMove).not.toHaveBeenCalled();
  });
});
