// Migration du format, à partir des bases figées de tests/fixtures/format-<n>/ (octets écrits par un
// moteur de ce format, jamais régénérés) : relecture, refus sans accord, étapes, crash, copie brute.

import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openFileV3, sealFileV3 } from '../../src/crypto/blocks';
import { fileCipher } from '../../src/crypto/keys';
import { Engine, type EngineOptions } from '../../src/engine';
import { fromShape, toShape, NeuroneDBError } from '../../src/errors';
import { copyBase } from '../../src/storage/copy';
import { MemoryDir } from '../../src/storage/fs';
import { FORMAT_VERSION, Manifest } from '../../src/storage/manifest';
import type { Migration } from '../../src/storage/migrations';
import { indexFileNames, opaqueName, type SegmentMeta } from '../../src/storage/segment';
import { FIXTURE_KEY, FIXTURE_OPTS, queryAll } from '../fixtures/base';

/** Format courant : la base figée de ce format sert de départ aux migrations factices F → F + 1 → F + 2. */
const F = FORMAT_VERSION;
const FIXTURES = resolve(import.meta.dirname, '../fixtures');

async function fixture(format: number, variant: 'clair' | 'cle'): Promise<MemoryDir> {
  const dir = new MemoryDir();
  const from = join(FIXTURES, `format-${format}`, variant);
  for (const name of await readdir(from)) dir.store(name, new Uint8Array(await readFile(join(from, name))));
  return dir;
}

const expected = async (format: number) => JSON.parse(await readFile(join(FIXTURES, `format-${format}`, 'expected.json'), 'utf8')) as Record<string, unknown>;

interface Body {
  blockBytes: number;
  journal: string | null;
  collections: Record<string, { segments: SegmentMeta[] }>;
}

/** Fichiers que le corps du manifeste désigne (plus les deux emplacements du manifeste). */
function referenced(body: Body): Set<string> {
  const live = new Set(['manifest-0', 'manifest-1']);
  if (body.journal !== null) live.add(body.journal);
  for (const c of Object.values(body.collections)) {
    for (const s of c.segments) {
      for (const f of Object.values(s.files)) live.add(f);
      if (s.origins) live.add(s.origins.bits).add(s.origins.rows);
      for (const i of Object.values(s.indexes ?? {})) for (const f of indexFileNames(i)) live.add(f);
    }
  }
  return live;
}

/** Étape factice de `from` à `from + 1` : réécrit le fichier des masques de chaque segment sous un nouveau nom. */
function rewriteMasks(from: number, opts: { failAfter?: number } = {}): Migration {
  return {
    from,
    describe: 'fichier des masques réécrit sous un nouveau nom',
    async run(raw, { dir, ring }) {
      const body = structuredClone(raw) as Body;
      let written = 0;
      for (const c of Object.values(body.collections)) {
        for (const s of c.segments) {
          if (opts.failAfter !== undefined && written === opts.failAfter) throw new Error('panne simulée pendant la migration');
          const old = s.files.masks;
          const plain = await openFileV3(await fileCipher(ring, old), old, (dir as MemoryDir).bytes(old), body.blockBytes);
          const name = opaqueName();
          const f = await dir.open(name, true);
          f.write(await sealFileV3(await fileCipher(ring, name), name, plain, body.blockBytes), 0);
          f.flush();
          f.close();
          s.files.masks = name;
          written++;
        }
      }
      return body;
    },
  };
}

/** Les champs `vec` (vecteurs de la base figée) sous leur forme gardée par le moteur (k / 127). */
function canonVecs(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(canonVecs);
  if (x === null || typeof x !== 'object') return x;
  return Object.fromEntries(
    Object.entries(x).map(([k, v]) => {
      if (k !== 'vec' || !Array.isArray(v) || !v.every((n) => typeof n === 'number')) return [k, canonVecs(v)];
      const n = Math.sqrt(v.reduce((a: number, y: number) => a + y * y, 0));
      return [k, n === 0 ? v : v.map((y: number) => Math.round((127 * y) / n) / 127 || 0)];
    }),
  );
}

const at = (current: number, migrations: Migration[], extra: EngineOptions = {}): EngineOptions => ({ ...FIXTURE_OPTS, ...extra, formats: { current, migrations } });

describe('Format et migrations', () => {
  for (const variant of ['clair', 'cle'] as const) {
    const key = variant === 'cle' ? FIXTURE_KEY : null;

    it(`${variant} : la base figée au format ${FORMAT_VERSION} se relit à l'identique, et reste inscriptible`, async () => {
      const dir = await fixture(FORMAT_VERSION, variant);
      const db = await Engine.open(dir, { ...FIXTURE_OPTS, key });
      expect(await queryAll(db)).toEqual(await expected(FORMAT_VERSION));
      await db.putMany('fiches', [{ id: 'nouvelle', nom: 'Émilie' }]);
      await db.flush();
      await db.compact('fiches');
      expect(await db.get('fiches', 'nouvelle')).toEqual({ id: 'nouvelle', nom: 'Émilie' });
      db.close();
    });

    it(`${variant} : sans accord, refus (FORMAT, upgradable) et base intacte ; avec accord, migrée et identique`, async () => {
      const dir = await fixture(F, variant);
      const before = new Map((await dir.list()).map((n) => [n, new Uint8Array(dir.bytes(n))]));
      const steps = [rewriteMasks(F)];
      await expect(Engine.open(dir, at(F + 1, steps, { key }))).rejects.toMatchObject({ code: 'FORMAT', info: { found: F, current: F + 1, upgradable: true } });
      expect(new Map((await dir.list()).map((n) => [n, dir.bytes(n)]))).toEqual(before); // rien n'a été écrit

      const db = await Engine.open(dir, at(F + 1, steps, { key, upgrade: true }));
      expect(await queryAll(db)).toEqual(await expected(F));
      db.close();
      const m = (await Manifest.open<Body>(dir, key, F + 1))!;
      expect(m.formatVersion).toBe(F + 1);
      expect(new Set(await dir.list())).toEqual(referenced(m.body)); // anciens fichiers des masques supprimés
      // Rouverte au format F + 1 sans accord (rien à migrer) ; refusée par un moteur du format F.
      const again = await Engine.open(dir, at(F + 1, steps, { key }));
      expect(await queryAll(again)).toEqual(await expected(F));
      again.close();
      await expect(Engine.open(dir, { ...FIXTURE_OPTS, key })).rejects.toMatchObject({ code: 'FORMAT', info: { found: F + 1, current: F, upgradable: false } });
    });
  }

  for (const variant of ['clair', 'cle'] as const) {
    for (const from of [9, 10, 11, 12]) {
      it(`${variant} : la base figée au format ${from}, migrée au format ${FORMAT_VERSION} par les vraies étapes (rien réécrit), identique`, async () => {
        const key = variant === 'cle' ? FIXTURE_KEY : null;
        const dir = await fixture(from, variant);
        await expect(Engine.open(dir, { ...FIXTURE_OPTS, key })).rejects.toMatchObject({ code: 'FORMAT', info: { found: from, current: FORMAT_VERSION, upgradable: true } });
        const db = await Engine.open(dir, { ...FIXTURE_OPTS, key, upgrade: true });
        // Les requêtes de son format (une base d'avant le 11 n'a pas d'index de vecteurs). Depuis le format
        // 12, similar note la forme quantifiée du vecteur (décision 29) : mêmes ids, notes à 0,01 près.
        const got = await queryAll(db, from);
        const want = await expected(from);
        const sim = (x: Record<string, unknown>) => x.similar as { ids: string[]; scores: number[] } | undefined;
        if (from === 11) {
          expect(sim(got)!.ids).toEqual(sim(want)!.ids);
          sim(got)!.scores.forEach((v, i) => expect(Math.abs(v - sim(want)!.scores[i]!)).toBeLessThan(0.01));
          for (const x of [got, want]) delete (x as { similar?: unknown }).similar;
          // Documents rejoués du journal : vecteur sous sa forme gardée ; ceux des segments la prennent à
          // leur prochaine fusion. Comparés sous cette forme, le reste à l'identique.
          expect(canonVecs(got)).toEqual(canonVecs(want));
        } else expect(got).toEqual(want);
        db.close();
        const migrated = (await Manifest.open<Body>(dir, key, FORMAT_VERSION))!;
        expect(migrated.formatVersion).toBe(FORMAT_VERSION);
        // Étape 12 → 13 : chaque segment d'arêtes a reçu son index inverse, sans être réécrit
        const edgeSegs = Object.values(migrated.body.collections).flatMap((c) => c.segments).filter((m) => m.edges > 0);
        expect(edgeSegs.length).toBeGreaterThan(0);
        expect(edgeSegs.every((m) => m.origins !== undefined)).toBe(true);
      });
    }
  }

  it('une base d’un format d’avant le 9 (non diffusé) : refusée, sans migration possible', async () => {
    for (const old of [3, 8]) {
      const dir = new MemoryDir();
      await (await Manifest.create(dir, null, old)).publish({ blockBytes: 65536, journal: null, collections: {} });
      await expect(Engine.open(dir, { ...FIXTURE_OPTS, upgrade: true })).rejects.toMatchObject({ code: 'FORMAT', info: { found: old, current: F, upgradable: false } });
    }
  });

  it('panne pendant une étape : la base reste au format de départ, encore migrable, sans fichier en trop', async () => {
    const dir = await fixture(F, 'clair');
    await expect(Engine.open(dir, at(F + 1, [rewriteMasks(F, { failAfter: 2 })], { upgrade: true }))).rejects.toThrow(/panne simulée/);
    expect((await Manifest.open<Body>(dir, null, F + 1))!.formatVersion).toBe(F);
    await expect(Engine.open(dir, at(F + 1, [rewriteMasks(F)]))).rejects.toMatchObject({ code: 'FORMAT', info: { upgradable: true } });
    const db = await Engine.open(dir, at(F + 1, [rewriteMasks(F)], { upgrade: true }));
    expect(await queryAll(db)).toEqual(await expected(F));
    db.close();
    const m = (await Manifest.open<Body>(dir, null, F + 1))!;
    expect(new Set(await dir.list())).toEqual(referenced(m.body)); // fichiers de l'étape interrompue purgés
  });

  it('deux étapes, panne entre elles : la migration reprend de la version intermédiaire', async () => {
    const dir = await fixture(F, 'cle');
    const key = FIXTURE_KEY;
    await expect(Engine.open(dir, at(F + 2, [rewriteMasks(F), rewriteMasks(F + 1, { failAfter: 1 })], { key, upgrade: true }))).rejects.toThrow(/panne simulée/);
    expect((await Manifest.open<Body>(dir, key, F + 2))!.formatVersion).toBe(F + 1);
    await expect(Engine.open(dir, at(F + 2, [rewriteMasks(F), rewriteMasks(F + 1)], { key }))).rejects.toMatchObject({ code: 'FORMAT', info: { found: F + 1, current: F + 2, upgradable: true } });
    const db = await Engine.open(dir, at(F + 2, [rewriteMasks(F), rewriteMasks(F + 1)], { key, upgrade: true }));
    expect(await queryAll(db)).toEqual(await expected(F));
    db.close();
    expect((await Manifest.open<Body>(dir, key, F + 2))!.formatVersion).toBe(F + 2);
  });

  it('étape manquante : FORMAT, sans migration possible', async () => {
    const dir = await fixture(F, 'clair');
    await expect(Engine.open(dir, at(F + 2, [rewriteMasks(F + 1)], { upgrade: true }))).rejects.toMatchObject({ code: 'FORMAT', info: { found: F, current: F + 2, upgradable: false } });
  });

  it('copie brute (copyBase) : s’ouvre avec la même clé ; source absente ou cible existante refusées ; copie interrompue sans manifeste', async () => {
    const src = await fixture(F, 'cle');
    const copy = new MemoryDir();
    const r = await copyBase(src, copy);
    expect(r.files).toBe((await src.list()).length);
    const db = await Engine.open(copy, { ...FIXTURE_OPTS, key: FIXTURE_KEY });
    expect(await queryAll(db)).toEqual(await expected(F));
    db.close();
    await expect(copyBase(new MemoryDir(), new MemoryDir())).rejects.toMatchObject({ code: 'INVALID' });
    await expect(copyBase(src, copy)).rejects.toMatchObject({ code: 'INVALID' });
    // Panne d'écriture pendant la copie : rien ne reste de la cible.
    const cut = new MemoryDir();
    cut.writeBudget = 20_000;
    await expect(copyBase(src, cut)).rejects.toThrow();
    expect(await cut.list()).toEqual([]);
    // Restes d'une copie coupée sans nettoyage (sans manifeste) : la tentative suivante les remplace.
    cut.writeBudget = null;
    cut.store('reste', new Uint8Array(10));
    await copyBase(src, cut);
    expect(new Set(await cut.list())).toEqual(new Set(await src.list()));
    // Espace insuffisant : refus avant d'écrire.
    const small = new MemoryDir();
    await expect(copyBase(src, small, async () => 1000)).rejects.toMatchObject({ code: 'QUOTA', info: { committed: false } });
    expect(await small.list()).toEqual([]);
  });

  it('FORMAT et son détail traversent le Worker (forme sérialisée)', () => {
    const err = fromShape(toShape(new NeuroneDBError('FORMAT', 'migration requise', { found: F, current: F + 1, upgradable: true })));
    expect(err).toMatchObject({ code: 'FORMAT', info: { found: F, current: F + 1, upgradable: true } });
    expect(toShape(new NeuroneDBError('CORRUPT', 'x'))).not.toHaveProperty('info');
  });
});
