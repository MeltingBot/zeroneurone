// Récupération (Engine.recover) d'une base abîmée volontairement, en clair et chiffrée : ce qui se
// lit est recopié dans une base neuve, le reste compté ; la base cassée n'est jamais écrite.

import { describe, expect, it } from 'vitest';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc, type RecoveryReport } from '../../src/engine';
import { MemoryDir } from '../../src/storage/fs';
import { Manifest } from '../../src/storage/manifest';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 3) & 0xff);
const canon = (d: Doc | null) => JSON.stringify(Object.fromEntries(Object.entries(d ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))));
/** Petits blocs : un bloc abîmé ne porte que quelques documents. */
const OPTS = { blockBytes: 256, deltaMaxRows: 100_000 };

interface SegmentFiles {
  files: Record<string, string>;
  indexes?: Record<string, Record<string, unknown>>;
  docs: number;
}
type Body = { collections: Record<string, { segments: SegmentFiles[] }>; journal: string | null };

const fiche = (i: number, v = 1): Doc => ({ id: `f${String(i).padStart(4, '0')}`, nom: `Fiche ${i}`, v, texte: 'x'.repeat(40) });
const lien = (i: number): Doc => ({ id: `l${String(i).padStart(4, '0')}`, from: `f${String(i).padStart(4, '0')}`, to: `f${String(i + 1).padStart(4, '0')}`, at: 1000 + i, poids: i });

async function scanAll(db: Engine, c: string): Promise<Doc[]> {
  const out: Doc[] = [];
  let after: string | null = null;
  do {
    const page: { docs: Doc[]; next: string | null } = await db.scan(c, { limit: 1000, after });
    out.push(...page.docs);
    after = page.next;
  } while (after !== null);
  return out;
}

/**
 * Base de deux collections : `fiches` (200 documents, un index de champ) en deux segments, puis 20
 * retouches et 10 suppressions dans le journal ; `liens` (100 arêtes) en un segment.
 */
async function build(key: Uint8Array | null): Promise<{ dir: MemoryDir; fiches: Map<string, Doc>; liens: Map<string, Doc> }> {
  const dir = new MemoryDir();
  const db = await Engine.open(dir, { key, ...OPTS });
  await db.ensureCollection('fiches');
  await db.ensureIndex('fiches', 'nom');
  await db.ensureCollection('liens', { edges: DEFAULT_EDGE_FIELDS });
  const fiches = new Map<string, Doc>();
  const liens = new Map<string, Doc>();
  const put = async (docs: Doc[]) => {
    await db.putMany('fiches', docs);
    for (const d of docs) fiches.set(d.id, d);
  };
  await put(Array.from({ length: 100 }, (_, i) => fiche(i)));
  await db.flush();
  await put(Array.from({ length: 100 }, (_, i) => fiche(100 + i)));
  const ls = Array.from({ length: 100 }, (_, i) => lien(i));
  await db.putMany('liens', ls);
  for (const d of ls) liens.set(d.id, d);
  await db.flush();
  await put(Array.from({ length: 20 }, (_, i) => fiche(i * 10, 2)));
  const gone = Array.from({ length: 10 }, (_, i) => fiche(i * 10 + 5).id);
  await db.deleteMany('fiches', gone);
  for (const id of gone) fiches.delete(id);
  db.close();
  return { dir, fiches, liens };
}

async function bodyOf(dir: MemoryDir, key: Uint8Array | null): Promise<Body> {
  return (await Manifest.open<Body>(dir, key))!.body;
}

/** Inverse un octet d'un fichier (dans le bloc qui contient la position `at`). */
function flip(dir: MemoryDir, name: string, at = 10): void {
  const bytes = dir.bytes(name);
  bytes[at] = bytes[at]! ^ 0xff;
}

async function snapshot(dir: MemoryDir): Promise<Map<string, string>> {
  return new Map((await dir.list()).map((n) => [n, Buffer.from(dir.bytes(n)).toString('base64')]));
}

async function recovered(dir: MemoryDir, key: Uint8Array | null): Promise<{ report: RecoveryReport; db: Engine; to: MemoryDir }> {
  const before = await snapshot(dir);
  const to = new MemoryDir();
  const report = await Engine.recover(dir, to, { key });
  expect(await snapshot(dir)).toEqual(before); // la base cassée n'est jamais écrite
  return { report, db: await Engine.open(to, { key }), to };
}

function expectDocs(got: Doc[], want: Map<string, Doc>): void {
  for (const d of got) expect(canon(d), d.id).toBe(canon(want.get(d.id) ?? null));
}

for (const key of [null, KEY]) {
  describe(`Engine.recover, base ${key === null ? 'en clair' : 'chiffrée'}`, () => {
    it('base saine : tout recopié, index redéclarés et reconstruits', async () => {
      const { dir, fiches, liens } = await build(key);
      const { report, db } = await recovered(dir, key);
      expect(report.journal).toBe('intact');
      expect(report.collections.fiches).toEqual({ recovered: fiches.size, lost: 0, skippedSegments: 0, masksLost: false, vectorsLost: false, renamed: 0 });
      expect(report.renamedPrefix).toBeNull();
      expect(report.collections.liens).toMatchObject({ recovered: liens.size, lost: 0 });
      const all = await scanAll(db, 'fiches');
      expect(all.map((d) => d.id)).toEqual([...fiches.keys()].sort());
      expectDocs(all, fiches);
      expectDocs(await scanAll(db, 'liens'), liens);
      expect((await db.find('fiches', { where: { nom: 'Fiche 150' } })).docs.map((d) => d.id)).toEqual(['f0150']);
      expect(await db.neighbors('liens', 'f0010')).toEqual(expect.arrayContaining(['f0009', 'f0011']));
      db.close();
    });

    it("un fichier d'index abîmé : la requête par l'index refuse, la récupération rend tout", async () => {
      const { dir, fiches } = await build(key);
      const body = await bodyOf(dir, key);
      const idx = Object.values(body.collections.fiches!.segments[0]!.indexes!)[0]!;
      flip(dir, idx.bytes as string);
      const broken = await Engine.open(dir, { key });
      await expect(broken.find('fiches', { where: { nom: 'Fiche 3' } })).rejects.toMatchObject({ code: 'CORRUPT' });
      broken.close();
      const { report, db } = await recovered(dir, key);
      expect(report.collections.fiches).toMatchObject({ recovered: fiches.size, lost: 0, skippedSegments: 0 });
      expectDocs(await scanAll(db, 'fiches'), fiches);
      expect((await db.find('fiches', { where: { nom: 'Fiche 3' } })).docs.map((d) => d.id)).toEqual(['f0003']);
      db.close();
    });

    it('un bloc de corps abîmé : seuls ses documents perdus, et comptés', async () => {
      const { dir, fiches } = await build(key);
      const seg = (await bodyOf(dir, key)).collections.fiches!.segments[1]!;
      flip(dir, seg.files.bodyBytes!);
      const { report, db } = await recovered(dir, key);
      const all = await scanAll(db, 'fiches');
      const r = report.collections.fiches!;
      expect(r.lost).toBeGreaterThan(0);
      expect(r.lost).toBeLessThan(seg.docs);
      expect(r.recovered).toBe(all.length);
      expect(all.length).toBe(fiches.size - r.lost);
      // Les perdus sont ceux du segment abîmé ; tous les autres sont là, tels quels
      const missing = [...fiches.keys()].filter((id) => !all.some((d) => d.id === id));
      expect(missing.every((id) => id >= 'f0100')).toBe(true);
      expectDocs(all, fiches);
      db.close();
    });

    it("un bloc d'ids abîmé : ses documents perdus ; avec renameLostIds, gardés sous un id neuf", async () => {
      const { dir, fiches } = await build(key);
      const seg = (await bodyOf(dir, key)).collections.fiches!.segments[1]!;
      flip(dir, seg.files.docBytes!);
      // Sans l'option : perdus, et comptés
      const plain = await recovered(dir, key);
      const lostIds = plain.report.collections.fiches!;
      expect(lostIds.lost).toBeGreaterThan(0);
      expect(lostIds.renamed).toBe(0);
      expect(plain.report.renamedPrefix).toBeNull();
      expectDocs(await scanAll(plain.db, 'fiches'), fiches);
      plain.db.close();
      // Avec : les corps se lisent, rien n'est perdu ; chacun sous un id neuf, son contenu tel quel
      const to = new MemoryDir();
      const report = await Engine.recover(dir, to, { key, renameLostIds: true });
      const db = await Engine.open(to, { key });
      const r = report.collections.fiches!;
      const prefix = report.renamedPrefix!;
      expect(prefix).toMatch(/^recovered-[0-9a-f]{12}-$/);
      expect(r.lost).toBe(0);
      expect(r.renamed).toBeGreaterThan(0);
      const all = await scanAll(db, 'fiches');
      expect(r.recovered).toBe(all.length);
      const renamed = all.filter((d) => d.id.startsWith(prefix));
      expect(renamed).toHaveLength(r.renamed);
      for (const d of renamed) {
        const n = Number(String(d.nom).slice('Fiche '.length));
        expect(n).toBeGreaterThanOrEqual(100);
        // Une version remplacée ou supprimée depuis peut revenir (masques non comparables sans l'id)
        expect(canon({ ...d, id: fiche(n).id })).toBe(canon(fiche(n, d.v as number)));
      }
      expectDocs(all.filter((d) => !d.id.startsWith(prefix)), fiches);
      db.close();
    });

    it('avancement : croissant, sur les documents à lire, fini à done = total (base saine ou abîmée)', async () => {
      for (const damaged of [false, true]) {
        const { dir } = await build(key);
        if (damaged) flip(dir, (await bodyOf(dir, key)).collections.fiches!.segments[1]!.files.bodyBytes!);
        const seen: { step: string; done: number; total: number }[] = [];
        await Engine.recover(dir, new MemoryDir(), { key, onProgress: (p) => seen.push(p) });
        expect(seen.length).toBeGreaterThan(2);
        expect(seen.every((p) => p.step === 'recover')).toBe(true);
        const total = seen[0]!.total;
        // 200 fiches et 100 liens en segments, 20 retouches dans le delta (les suppressions n'y sont pas des documents)
        expect(total).toBe(320);
        expect(seen.every((p) => p.total === total)).toBe(true);
        for (let i = 1; i < seen.length; i++) expect(seen[i]!.done).toBeGreaterThanOrEqual(seen[i - 1]!.done);
        expect(seen.at(-1)!.done).toBe(total);
      }
    });

    it('un fichier indispensable illisible : ce segment sauté, les autres recopiés', async () => {
      const { dir, fiches } = await build(key);
      const seg = (await bodyOf(dir, key)).collections.fiches!.segments[1]!;
      dir.store(seg.files.docOffsets!, new Uint8Array(3)); // table scellée illisible
      const { report, db } = await recovered(dir, key);
      const r = report.collections.fiches!;
      expect(r).toMatchObject({ skippedSegments: 1, lost: seg.docs, masksLost: true });
      const all = await scanAll(db, 'fiches');
      expect(all.length).toBe(r.recovered);
      expect(all.every((d) => d.id < 'f0100' || (d.v as number) === 2)).toBe(true); // ceux du segment 1 : seulement leurs retouches (journal)
      expectDocs(all, fiches);
      db.close();
    });

    it('masques illisibles : la version la plus récente gardée', async () => {
      const dir = new MemoryDir();
      const db0 = await Engine.open(dir, { key, ...OPTS });
      await db0.ensureCollection('fiches');
      await db0.putMany('fiches', Array.from({ length: 30 }, (_, i) => fiche(i)));
      await db0.flush();
      await db0.putMany('fiches', Array.from({ length: 10 }, (_, i) => fiche(i, 2))); // masque les premières versions
      await db0.flush();
      db0.close();
      const seg = (await bodyOf(dir, key)).collections.fiches!.segments[1]!;
      flip(dir, seg.files.masks!);
      const { report, db } = await recovered(dir, key);
      expect(report.collections.fiches).toMatchObject({ masksLost: true, lost: 0, recovered: 30 });
      const all = await scanAll(db, 'fiches');
      expect(all).toHaveLength(30);
      for (const d of all) expect(d.v).toBe(Number(d.id.slice(1)) < 10 ? 2 : 1);
      db.close();
    });

    it('arêtes : un bloc de leurs positions abîmé, ces liens écartés et comptés, les autres avec leurs bouts', async () => {
      const { dir, liens } = await build(key);
      const seg = (await bodyOf(dir, key)).collections.liens!.segments[0]!;
      flip(dir, seg.files.docPos!);
      const { report, db } = await recovered(dir, key);
      const r = report.collections.liens!;
      const all = await scanAll(db, 'liens');
      expect(r.lost).toBeGreaterThan(0);
      expect(all.length).toBe(liens.size - r.lost);
      expectDocs(all, liens); // from, to et at compris
      db.close();
    });

    it("journal cassé au milieu : les écritures jusqu'à la cassure", async () => {
      const dir = new MemoryDir();
      const db0 = await Engine.open(dir, { key, ...OPTS });
      await db0.ensureCollection('fiches');
      for (let i = 0; i < 10; i++) await db0.putMany('fiches', [fiche(i)]); // une trame par écriture
      db0.close();
      const journal = (await bodyOf(dir, key)).journal!;
      const size = dir.bytes(journal).length;
      flip(dir, journal, Math.floor(size / 2));
      await expect(Engine.open(dir, { key })).rejects.toMatchObject({ code: 'CORRUPT' }); // trame invalide suivie de valides
      const { report, db } = await recovered(dir, key);
      expect(report.journal).toBe('cut');
      const ids = (await scanAll(db, 'fiches')).map((d) => d.id);
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.length).toBeLessThan(10);
      expect(ids).toEqual(Array.from({ length: ids.length }, (_, i) => fiche(i).id)); // un préfixe
      db.close();
    });

    it('un emplacement du manifeste abîmé : comme une base saine ; les deux : CORRUPT, rien écrit', async () => {
      const { dir, fiches } = await build(key);
      const one = await snapshot(dir);
      flip(dir, 'manifest-1', dir.bytes('manifest-1').length - 5);
      const { report, db } = await recovered(dir, key);
      expect(report.collections.fiches!.recovered).toBe(fiches.size);
      db.close();
      flip(dir, 'manifest-0', dir.bytes('manifest-0').length - 5);
      const to = new MemoryDir();
      await expect(Engine.recover(dir, to, { key })).rejects.toMatchObject({ code: 'CORRUPT' });
      expect(await to.list()).toEqual([]);
      expect((await snapshot(dir)).size).toBe(one.size);
    });

    it('cible déjà une base : INVALID, rien touché', async () => {
      const { dir } = await build(key);
      const { dir: other } = await build(key);
      const before = await snapshot(other);
      await expect(Engine.recover(dir, other, { key })).rejects.toMatchObject({ code: 'INVALID' });
      expect(await snapshot(other)).toEqual(before);
    });
  });
}

it('mauvaise clé : WRONG_KEY, rien écrit', async () => {
  const { dir } = await build(KEY);
  const to = new MemoryDir();
  await expect(Engine.recover(dir, to, { key: Uint8Array.from(KEY, (b) => b ^ 1) })).rejects.toMatchObject({ code: 'WRONG_KEY' });
  expect(await to.list()).toEqual([]);
});
