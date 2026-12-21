// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { ArchiveIntegrityCheck, INTEGRITY_MANIFEST, addIntegrityManifest, parseIntegrityManifest } from './archiveIntegrity';
import { exportService } from './exportService';
import { importService } from './importService';
import { db } from '../db/database';
import { clearAllPlugins, registerPlugin } from '../plugins/pluginRegistry';
import type { Dossier, Element } from '../types';

/** SHA256SUMS lists every file of a ZN archive; the import checks it. */

const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

const dossier = {
  id: 'd', name: 'Affaire', description: '', createdAt: new Date('2024-01-01'), updatedAt: new Date('2024-01-02'),
} as unknown as Dossier;
const element = {
  id: 'a', dossierId: 'd', label: 'A', notes: '', tags: [], properties: [], confidence: null, source: '', date: null,
  dateRange: null, position: { x: 0, y: 0 }, geo: null, events: [], visual: { color: '#fff', shape: 'circle' },
  assetIds: [], isGroup: false, parentGroupId: null, childIds: [], createdAt: new Date(), updatedAt: new Date(),
} as unknown as Element;

const exportArchive = async () =>
  JSZip.loadAsync(await (await exportService.exportToZip(dossier, [element], [], [])).arrayBuffer());

const toFile = async (zip: JSZip) =>
  new File([await zip.generateAsync({ type: 'arraybuffer' })], 'archive.zip', { type: 'application/zip' });

describe('SHA256SUMS at the export', () => {
  afterEach(() => clearAllPlugins());

  it('lists every file with its SHA-256, in the format of sha256sum', async () => {
    const zip = await exportArchive();
    const manifest = await zip.file(INTEGRITY_MANIFEST)!.async('string');
    const json = await zip.file('dossier.json')!.async('uint8array');
    expect(manifest).toBe(`${sha(json)}  dossier.json\n`);
  });

  it('covers the files added by the plugins', async () => {
    registerPlugin('export:hooks', { name: 'p', onExport: async (zip: JSZip) => { zip.file('plugins/p/data.json', '{"x":1}'); } });
    const zip = await exportArchive();
    const expected = parseIntegrityManifest(await zip.file(INTEGRITY_MANIFEST)!.async('string'));
    expect([...expected.keys()]).toEqual(['dossier.json', 'plugins/p/data.json']);
    expect(expected.get('plugins/p/data.json')).toBe(sha('{"x":1}'));
  });

  it('leaves SHA256SUMS out when asked', async () => {
    const blob = await exportService.exportToZip(dossier, [element], [], [], undefined, undefined, undefined, undefined, undefined, undefined, { integrity: false });
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(zip.file(INTEGRITY_MANIFEST)).toBeNull();
  });

  it('reads the binary mode of sha256sum and ignores other lines', () => {
    const hash = 'A'.repeat(64);
    expect(parseIntegrityManifest(`${hash} *assets/x.png\n# comment\n`))
      .toEqual(new Map([['assets/x.png', 'a'.repeat(64)]]));
  });
});

describe('Integrity check of an archive', () => {
  const archive = async () => {
    const zip = new JSZip();
    zip.file('dossier.json', '{}');
    zip.file('assets/x.bin', new Uint8Array([1, 2, 3]));
    await addIntegrityManifest(zip);
    return zip;
  };

  const problems = async (zip: JSZip) => (await ArchiveIntegrityCheck.load(zip, 1e6))!.finish(zip, 1e6);

  it('finds nothing to report in an untouched archive', async () => {
    expect(await problems(await archive())).toEqual([]);
  });

  it('reports a changed, a missing and an added file', async () => {
    const zip = await archive();
    zip.file('dossier.json', '{"x":1}');
    zip.remove('assets/x.bin');
    zip.file('extra.txt', 'x');
    expect(await problems(zip)).toEqual([
      { kind: 'missing', path: 'assets/x.bin' },
      { kind: 'changed', path: 'dossier.json' },
      { kind: 'added', path: 'extra.txt' },
    ]);
  });

  it('uses the bytes already read by the import', async () => {
    const zip = await archive();
    const check = (await ArchiveIntegrityCheck.load(zip, 1e6))!;
    await check.check('assets/x.bin', new Uint8Array([9]));
    expect(await check.finish(zip, 1e6)).toEqual([{ kind: 'changed', path: 'assets/x.bin' }]);
  });

  it('has nothing to check without SHA256SUMS', async () => {
    const zip = new JSZip();
    zip.file('dossier.json', '{}');
    expect(await ArchiveIntegrityCheck.load(zip, 1e6)).toBeNull();
  });

  it('reports a list it cannot read', async () => {
    const zip = await archive();
    zip.file(INTEGRITY_MANIFEST, 'garbage');
    expect(await problems(zip)).toEqual([{ kind: 'unreadable' }]);
  });
});

describe('Integrity check at the import of a ZN archive', () => {
  beforeEach(async () => {
    await db.elements.clear();
    await db.links.clear();
    await db.dossiers.clear();
  });

  it('imports an untouched archive without warning', async () => {
    const result = await importService.importFromZip(await toFile(await exportArchive()), 'd1');
    expect(result.success).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('warns about a dossier.json changed after the export, and still imports', async () => {
    const zip = await exportArchive();
    const json = JSON.parse(await zip.file('dossier.json')!.async('string'));
    json.elements[0].label = 'B';
    zip.file('dossier.json', JSON.stringify(json));
    const result = await importService.importFromZip(await toFile(zip), 'd1');
    expect(result.success).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('dossier.json');
  });

  it('says nothing for an archive without SHA256SUMS', async () => {
    const zip = await exportArchive();
    zip.remove(INTEGRITY_MANIFEST);
    const result = await importService.importFromZip(await toFile(zip), 'd1');
    expect(result.warnings).toEqual([]);
  });
});

describe('Plugin import hooks', () => {
  beforeEach(async () => {
    await db.elements.clear();
    await db.links.clear();
    await db.dossiers.clear();
  });
  afterEach(() => clearAllPlugins());

  it('get the old → new ids of what the import made, to rewire their data', async () => {
    let given: { elements: ReadonlyMap<string, string> } | null = null;
    registerPlugin('import:hooks', { name: 'p', onImport: async (_zip: JSZip, _d: string, ids) => { given = ids; } });
    await importService.importFromZip(await toFile(await exportArchive()), 'd1');
    const newId = given!.elements.get('a');
    expect(newId).toBeTruthy();
    expect(newId).not.toBe('a');
    expect((await db.elements.get(newId!))?.label).toBe('A');
  });
});

describe('Plugin export hooks with a box', () => {
  afterEach(() => clearAllPlugins());

  const files = async (options?: { optionalHooks?: Record<string, boolean> }) => {
    const blob = await exportService.exportToZip(dossier, [element], [], [], undefined, undefined, undefined, undefined, undefined, undefined, options);
    return Object.keys((await JSZip.loadAsync(await blob.arrayBuffer())).files).filter((n) => n.startsWith('plugins/') && !n.endsWith('/'));
  };

  it('run only when ticked in the export window, always elsewhere', async () => {
    registerPlugin('export:hooks', { name: 'opt', option: { label: () => 'Opt' }, onExport: async (zip: JSZip) => { zip.file('plugins/opt.json', '{}'); } });
    registerPlugin('export:hooks', { name: 'always', onExport: async (zip: JSZip) => { zip.file('plugins/always.json', '{}'); } });
    expect(await files({ optionalHooks: { opt: false } })).toEqual(['plugins/always.json']);
    expect((await files({ optionalHooks: { opt: true } })).sort()).toEqual(['plugins/always.json', 'plugins/opt.json']);
    // A backup, the copy before a deletion: no choice given
    expect((await files()).sort()).toEqual(['plugins/always.json', 'plugins/opt.json']);
  });
});
