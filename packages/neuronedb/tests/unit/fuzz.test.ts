// Fuzzing des décodeurs : une base réelle (arêtes et documents, quatre sortes d'index, plusieurs
// segments, masques, journal) est altérée, puis interrogée et compactée. Propriété : chaque opération
// réussit ou rend CORRUPT ; jamais INTERNAL ni une exception brute.
//
// Le CRC-32 de chaque bloc refuserait toute altération brute avant les décodeurs : on altère donc le
// CLAIR d'un fichier puis on le rescelle avec un CRC valide (ou on republie un manifeste dont la
// somme est juste). La valeur fausse atteint ainsi le décodeur, comme le ferait un bug d'écriture.
// Une boucle sans fin bloquerait le test jusqu'au délai de Vitest (hang détecté, pas masqué).
//
// FUZZ_CASES=2000 npx vitest run tests/unit/fuzz.test.ts  pour une passe plus longue.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { openFileV3, sealFileV3 } from '../../src/crypto/blocks';
import { CHECKSUM } from '../../src/crypto/cipher';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc, type EngineOptions } from '../../src/engine';
import { NeuroneDBError } from '../../src/errors';
import { MemoryDir } from '../../src/storage/fs';
import { Manifest } from '../../src/storage/manifest';
import { segmentFileNames, type SegmentMeta } from '../../src/storage/segment';

const CASES = Number(process.env.FUZZ_CASES ?? 300);
const OPTS: EngineOptions = { blockBytes: 512, deltaMaxRows: 200, maxSegments: 4, bulkChunkDocs: 300 };
const T0 = 1_700_000_000_000;

interface Body {
  blockBytes: number;
  collections: Record<string, { segments: SegmentMeta[] }>;
}

async function build(): Promise<MemoryDir> {
  const dir = new MemoryDir();
  const rng = createRng('fuzz', 'base');
  const db = await Engine.open(dir, OPTS);
  await db.ensureCollection('liens', { edges: DEFAULT_EDGE_FIELDS });
  await db.ensureIndex('liens', 'type');
  await db.ensureIntervalIndex('liens', 'quand', { start: 'at' });
  const edge = (i: number): Doc => ({ id: `e${i}`, from: `n${randInt(rng, 60)}`, to: `n${randInt(rng, 60)}`, at: T0 + 1000 * randInt(rng, 500), type: ['appel', 'sms', 'mail'][randInt(rng, 3)]! });
  let l = await db.bulkLoad('liens', { edges: DEFAULT_EDGE_FIELDS });
  await l.add(Array.from({ length: 500 }, (_, i) => edge(i)));
  await l.commit();
  await db.putMany('liens', Array.from({ length: 150 }, (_, i) => edge(i % 3 === 0 ? i : 500 + i))); // retouches et nouveaux
  await db.deleteMany('liens', Array.from({ length: 30 }, (_, i) => `e${7 * i}`));
  await db.flush();
  await db.ensureCollection('fiches');
  await db.ensureIndex('fiches', 'pays', { fold: true });
  await db.ensurePointIndex('fiches', 'canevas', { x: 'pos.x', y: 'pos.y' });
  await db.ensureTextIndex('fiches', 'texte', ['nom', 'notes']);
  await db.ensureIntervalIndex('fiches', 'periode', { start: 'debut', end: 'fin' });
  const fiche = (i: number): Doc => ({
    id: `f${String(i).padStart(3, '0')}`,
    nom: ['Dupont', 'Émilie Durand', 'Société Marseille', 'Ötzi'][randInt(rng, 4)]!,
    notes: `note ${randInt(rng, 50)} véhicule`,
    pays: ['FR', 'fr', 'BE', 'DE'][randInt(rng, 4)]!,
    pos: { x: randInt(rng, 2000) - 1000, y: randInt(rng, 2000) - 1000 },
    debut: T0 + 86_400_000 * randInt(rng, 100),
    fin: T0 + 86_400_000 * (100 + randInt(rng, 100)),
  });
  l = await db.bulkLoad('fiches');
  await l.add(Array.from({ length: 400 }, (_, i) => fiche(i)));
  await l.commit();
  await db.putMany('fiches', Array.from({ length: 120 }, (_, i) => fiche(3 * i)));
  await db.flush();
  await db.putMany('fiches', Array.from({ length: 30 }, (_, i) => fiche(400 + i))); // reste dans le journal
  db.close();
  return dir;
}

function clone(src: MemoryDir, names: string[]): MemoryDir {
  const d = new MemoryDir();
  for (const n of names) d.store(n, new Uint8Array(src.bytes(n)));
  return d;
}

/** Toutes les opérations publiques sur la base ; les erreurs sont collectées par l'appelant. */
const OPS: [string, (db: Engine) => Promise<unknown>][] = [
  ['get', (db) => db.getMany('liens', ['e1', 'e2', 'e505', 'e7', 'absent'])],
  ['getFiches', (db) => db.getMany('fiches', ['f000', 'f003', 'f399', 'f410'])],
  ['find', (db) => db.find('liens', { where: { type: 'sms' }, limit: 50 })],
  ['findFold', (db) => db.find('fiches', { where: { pays: 'fr' } })],
  ['inWindow', (db) => db.inWindow('liens', 'quand', [T0 + 100_000, T0 + 300_000], { limit: 40 })],
  ['inWindowFiches', (db) => db.inWindow('fiches', 'periode', [T0, T0 + 86_400_000 * 50])],
  ['inBox', (db) => db.inBox('fiches', 'canevas', { minX: -300, minY: -300, maxX: 300, maxY: 300 })],
  ['search', (db) => db.search('fiches', 'texte', 'emilie dur')],
  ['searchRare', (db) => db.search('fiches', 'texte', 'note 7 vehicule', { prefix: false })],
  ['adjacent', (db) => db.adjacent('liens', ['n1', 'n2', 'n3'])],
  ['neighbors', (db) => db.neighbors('liens', 'n4', { depth: 2 })],
  ['path', (db) => db.path('liens', 'n5', 'n42')],
  ['scan', async (db) => {
    for (const c of ['liens', 'fiches']) for (let after: string | null = null, n = 0; n < 50; n++) if ((after = (await db.scan(c, { limit: 200, after })).next) === null) break;
  }],
  ['stats', async (db) => db.stats()],
  ['compactLiens', (db) => db.compact('liens')],
  ['compactFiches', (db) => db.compact('fiches')],
  ['afterCompact', (db) => db.getMany('liens', ['e1', 'e505'])],
  ['write', async (db) => {
    await db.putMany('fiches', [{ id: 'nouveau', nom: 'Zoé', pos: { x: 1, y: 1 } }]);
    await db.flush();
  }],
];

type Outcome = { op: string; error: unknown };

/** Ouvre et passe toutes les opérations ; rend les erreurs qui ne sont pas CORRUPT. */
async function exercise(dir: MemoryDir): Promise<{ bad: Outcome[]; corrupt: number }> {
  const bad: Outcome[] = [];
  let corrupt = 0;
  const judge = (op: string, err: unknown) => {
    if (err instanceof NeuroneDBError && err.code === 'CORRUPT') corrupt++;
    else bad.push({ op, error: err });
  };
  let db: Engine;
  try {
    db = await Engine.open(dir, OPTS);
  } catch (err) {
    judge('open', err);
    return { bad, corrupt };
  }
  for (const [name, op] of OPS) {
    try {
      await op(db);
    } catch (err) {
      judge(name, err);
    }
  }
  db.close();
  return { bad, corrupt };
}

/** Une altération du clair d'un fichier. */
function mutate(rng: () => number, p: Uint8Array, other: Uint8Array): { what: string; out: Uint8Array } {
  const L = p.length;
  const out = new Uint8Array(p);
  const v = new DataView(out.buffer);
  const k = randInt(rng, 9);
  if (L === 0 || k === 0) {
    const extra = Uint8Array.from({ length: 1 + randInt(rng, 16) }, () => randInt(rng, 256));
    const grown = new Uint8Array(L + extra.length);
    grown.set(p);
    grown.set(extra, L);
    return { what: `ajout de ${extra.length} octets`, out: grown };
  }
  switch (k) {
    case 1: {
      const at = randInt(rng, L);
      out[at]! ^= 1 << randInt(rng, 8);
      return { what: `bit inversé à ${at}`, out };
    }
    case 2:
      if (L >= 4) {
        const at = 4 * randInt(rng, L >> 2);
        const val = [0, 1, 0xffffffff, 0x7fffffff, 0x80000000, randInt(rng, 2 ** 32), L, L + 1][randInt(rng, 8)]!;
        v.setUint32(at, val, true);
        return { what: `u32 ${val} à ${at}`, out };
      }
      break;
    case 3:
      if (L >= 8) {
        const at = 8 * randInt(rng, L >> 3);
        const val = [NaN, -1, 1e300, 2 ** 53, 0.5, randInt(rng, 2 * L), Infinity, 0][randInt(rng, 8)]!;
        v.setFloat64(at, val, true);
        return { what: `f64 ${val} à ${at}`, out };
      }
      break;
    case 4:
      return { what: 'troncature', out: p.slice(0, randInt(rng, L)) };
    case 5:
      if (L >= 8) {
        // Deux mots permutés : une suite triée ou croissante ne l'est plus.
        const a = 4 * randInt(rng, L >> 2);
        const b = 4 * randInt(rng, L >> 2);
        const x = v.getUint32(a, true);
        v.setUint32(a, v.getUint32(b, true), true);
        v.setUint32(b, x, true);
        return { what: `mots ${a} et ${b} permutés`, out };
      }
      break;
    case 6: {
      const at = randInt(rng, L);
      const len = Math.min(L - at, 1 + randInt(rng, 64));
      out.fill(0, at, at + len);
      return { what: `${len} octets nuls à ${at}`, out };
    }
    case 7:
      return { what: 'contenu d’un autre fichier', out: new Uint8Array(other) };
    case 8: {
      // Texte (bornes, masques en JSON) : un caractère remplacé par un caractère imprimable.
      const at = randInt(rng, L);
      out[at] = 0x20 + randInt(rng, 0x5f);
      return { what: `caractère ${String.fromCharCode(out[at]!)} à ${at}`, out };
    }
  }
  out[randInt(rng, L)]! ^= 0xff;
  return { what: 'octet inversé', out };
}

/** Une altération structurelle d'un segment dans le manifeste (somme recalculée). */
function mutateMeta(rng: () => number, seg: SegmentMeta, others: SegmentMeta[]): string {
  const s = seg as unknown as Record<string, unknown>;
  const k = randInt(rng, 8);
  const pick = (n: number) => [0, 1, n - 1, n + 1, 2 * n + 3, -1, 2 ** 31, 0.5][randInt(rng, 8)]!;
  switch (k) {
    case 0:
      s.n = pick(seg.n);
      return `n = ${String(s.n)}`;
    case 1:
      s.docs = pick(seg.docs);
      return `docs = ${String(s.docs)}`;
    case 2:
      s.edges = pick(seg.edges);
      return `edges = ${String(s.edges)}`;
    case 3:
      s.hasBodies = !seg.hasBodies;
      return `hasBodies = ${String(s.hasBodies)}`;
    case 4: {
      const roles = Object.keys(seg.files) as (keyof SegmentMeta['files'])[];
      const a = roles[randInt(rng, roles.length)]!;
      const b = roles[randInt(rng, roles.length)]!;
      [seg.files[a], seg.files[b]] = [seg.files[b], seg.files[a]];
      return `fichiers ${a} et ${b} échangés`;
    }
    case 5: {
      const idx = Object.values(seg.indexes ?? {});
      if (idx.length === 0) return 'aucun index';
      const f = idx[randInt(rng, idx.length)]! as unknown as Record<string, unknown>;
      const key = ['count', 'blockSize', 'maxSpan'].filter((x) => x in f)[0] ?? 'count';
      f[key] = pick(Number(f[key] ?? 0));
      return `index.${key} = ${String(f[key])}`;
    }
    case 6:
      s.minKey = pick(seg.maxKey);
      return `minKey = ${String(s.minKey)}`;
    default: {
      const o = others[randInt(rng, others.length)]!;
      seg.files = { ...o.files };
      return 'fichiers d’un autre segment';
    }
  }
}

describe('Fuzzing des décodeurs', () => {
  it(`${CASES} altérations du clair des fichiers, puis du manifeste : CORRUPT ou succès, jamais INTERNAL`, async () => {
    const base = await build();
    const names = await base.list();
    const found = await Manifest.open<Body>(base, null);
    const body = found!.body;
    const segs = Object.values(body.collections).flatMap((c) => c.segments);
    expect(segs.length).toBeGreaterThan(2);
    const files = segs.flatMap(segmentFileNames);
    // La base intacte passe toutes les opérations.
    expect((await exercise(clone(base, names))).bad).toEqual([]);
    const rng = createRng('fuzz', 'cas');
    const failures: string[] = [];
    let corrupt = 0;
    for (let c = 0; c < CASES; c++) {
      const dir = clone(base, names);
      let what: string;
      if (c % 5 === 4) {
        // Manifeste : republié avec une valeur structurelle fausse et une somme juste.
        const m = await Manifest.open<Body>(dir, null);
        const b = m!.body;
        const all = Object.values(b.collections).flatMap((x) => x.segments);
        what = `manifeste : ${mutateMeta(rng, all[randInt(rng, all.length)]!, all)}`;
        await m!.manifest.publish(b);
      } else {
        const name = files[randInt(rng, files.length)]!;
        const other = files[randInt(rng, files.length)]!;
        const plain = await openFileV3(CHECKSUM, name, dir.bytes(name), body.blockBytes);
        const otherPlain = await openFileV3(CHECKSUM, other, dir.bytes(other), body.blockBytes);
        const m = mutate(rng, plain, otherPlain);
        what = `${name} : ${m.what}`;
        dir.store(name, await sealFileV3(CHECKSUM, name, m.out, body.blockBytes));
      }
      const r = await exercise(dir);
      corrupt += r.corrupt;
      for (const b of r.bad) {
        const e = b.error;
        const where = ((e as Error)?.stack ?? '').split('\n').filter((l) => l.includes('/src/')).slice(0, 3).map((l) => l.trim().replace(/^at /, '').replace(/\(.*\/src\//, '(')).join(' < ');
        failures.push(`cas ${c} (${what}) → ${b.op} : ${e instanceof NeuroneDBError ? e.code : (e as Error)?.name} ${(e as Error)?.message ?? String(e)} [${where}]`);
      }
    }
    expect(corrupt).toBeGreaterThan(0); // les altérations sont bien vues
    expect(failures, failures.slice(0, 40).join('\n')).toEqual([]);
  }, 600_000);
});
