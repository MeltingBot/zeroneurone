// Banc de la mémoire résidente d'une base ouverte, sous Node : ce que le moteur garde en mémoire tant
// que la base est ouverte (offsets du graphe, repères des fichiers et des index, filtres des segments,
// masques, bornes des index de points, miroir du delta), hors cache de blocs. Bases comme le DataLake
// de ZN : N éléments à nombreux champs (trois index de points, un index texte, deux index de champ)
// et N liens datés entre N / 4 numéros. Chaque mesure dans un processus neuf (--expose-gc) : tas +
// ArrayBuffer retenus après ramasse-miettes, avant et après l'ouverture, puis après quelques requêtes
// (le cache se remplit jusqu'à son budget), et l'estimation du moteur (stats().residentBytes).
//
// npx tsx bench/resident-memory.ts [--sizes 1000000,3000000,5000000] [--label x]
// Écrit bench/results/<date>-resident-memory-node[-label].json.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_CACHE_BYTES, Engine } from '../src/engine';
import { NodeDir } from './nodedir';

const { values } = parseArgs({
  options: {
    sizes: { type: 'string', default: '1000000,3000000,5000000' },
    label: { type: 'string', default: '' },
    // Interne : construire (`build:N:chemin`) ou mesurer (`open:chemin`) dans ce processus
    case: { type: 'string' },
  },
});
const root = resolve(import.meta.dirname, '..');
const KEY = new Uint8Array(32).fill(7);
const EL = 'elements';
const LN = 'links';
const OPS = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];
const T0 = Date.UTC(2024, 0, 1);
const MiB = (b: number) => Math.round(b / 2 ** 20);

function element(i: number): object {
  const s = i >> 2;
  return {
    id: `e${i}`, label: `${30000 + s} ${OPS[i % 4]}`, kind: 'Relais',
    position: { x: (i % 1000) * 120, y: Math.floor(i / 1000) * 120 },
    geo: { lat: 45 + (s % 3000) / 1000, lng: 2 + Math.floor(s / 3000) / 1000 }, t: T0 + i * 60_000,
    properties: { operateur: OPS[i % 4], sup_id: String(30000 + s), commune: `Commune ${Math.floor(s / 5)}`, statut: i % 10 === 0 ? 'En projet' : 'En service', hauteur: s % 120 },
  };
}

/** Un appel entre deux des N / 4 premiers éléments (des numéros), daté. */
const link = (i: number, n: number): object => ({ id: `c${i}`, fromId: `e${i % (n >> 2)}`, toId: `e${(i * 7919) % (n >> 2)}`, at: T0 + i * 1000, t: T0 + i * 1000, type: 'Appel' });

async function build(n: number, path: string): Promise<void> {
  const db = await Engine.open(new NodeDir(path), { key: KEY });
  await db.ensureCollection(EL);
  await db.ensurePointIndex(EL, 'canvas', { x: 'position.x', y: 'position.y' });
  await db.ensurePointIndex(EL, 'geo', { x: 'geo.lng', y: 'geo.lat' });
  await db.ensurePointIndex(EL, 'time', { x: 't', y: 't' });
  await db.ensureTextIndex(EL, 'text', ['label', 'properties.sup_id', 'properties.commune']);
  await db.ensureIndex(EL, 'properties.operateur');
  await db.ensureIndex(EL, 'properties.statut');
  const edges = { from: 'fromId', to: 'toId', at: 'at' };
  await db.ensureCollection(LN, { edges });
  await db.ensurePointIndex(LN, 'time', { x: 't', y: 't' });
  for (const [c, make] of [[EL, (i: number) => element(i)], [LN, (i: number) => link(i, n)]] as const) {
    const load = await db.bulkLoad(c, c === LN ? { edges } : undefined);
    for (let start = 0; start < n; start += 10_000) await load.add(Array.from({ length: Math.min(10_000, n - start) }, (_, k) => make(start + k)) as never);
    await load.commit();
  }
  // Un delta comme après quelques retouches : 20 000 éléments réécrits, 2 000 supprimés (masques)
  await db.putMany(EL, Array.from({ length: 20_000 }, (_, k) => ({ ...(element(k * 13) as object), note: 'retouché' })) as never);
  await db.deleteMany(EL, Array.from({ length: 2000 }, (_, k) => `e${k * 97 + 5}`));
  db.close();
}

/**
 * Ventilation de ce que le moteur garde par structure (champs internes lus par réflexion) : octets des
 * tableaux typés, chaînes comptées à 1 octet par caractère (identifiants ASCII) plus 16 d'en-tête et 8
 * de case de tableau, entrées de Map comptées à 40 octets plus leurs chaînes. Estimation, à confronter
 * à la mesure retenue (tas + ArrayBuffer) hors cache alloué.
 */
function breakdown(db: Engine): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (k: string, b: number) => (out[k] = (out[k] ?? 0) + b);
  const str = (s: string) => s.length + 24;
  const strs = (a: readonly string[]) => a.reduce((n, s) => n + str(s), 16);
  const f = (o: object, k: string) => (o as Record<string, unknown>)[k];
  // Repères : tableau de chaînes (avant la pagination) ou PagedFence (ses repères résidents)
  const fenceBytes = (x: unknown) => (Array.isArray(x) ? strs(x as string[]) : strs(f(x as object, 'top') as string[]));
  const collections = f(db, 'colls') as Map<string, object>;
  for (const [name, c] of collections) {
    for (const seg of f(c, 'segments') as object[]) {
      add(`${name}.offsets (CSR)`, (f(seg, 'offsets') as Uint32Array).byteLength);
      add(`${name}.fence (noms)`, fenceBytes(f(seg, 'fence')));
      add(`${name}.docFence (ids)`, fenceBytes(f(seg, 'docFence')));
      add(`${name}.bloom`, (f(f(seg, 'bloom') as object, 'bits') as Uint8Array).byteLength);
      add(`${name}.cache de noms (anneau)`, (f(seg, 'order') as Int32Array).byteLength);
      let names = 0;
      for (const v of (f(seg, 'nameOf') as Map<number, string>).values()) names += 40 + str(v);
      for (const k of (f(seg, 'idOf') as Map<string, number>).keys()) names += 40 + str(k);
      add(`${name}.cache de noms (entrées)`, names);
      for (const [key, idx] of f(seg, 'indexes') as Map<string, object>) {
        const kind = idx.constructor.name;
        const sorted = kind === 'NgramIndex' ? (f(idx, 'grams') as object) : idx;
        let b = 0;
        if (f(sorted, 'fence') !== undefined) b += fenceBytes(f(sorted, 'fence'));
        if (f(idx, 'bounds') !== undefined) b += (f(idx, 'bounds') as Float64Array).byteLength;
        if (f(idx, 'vocabulary') !== undefined && f(idx, 'vocabulary') !== null) b += strs(f(idx, 'vocabulary') as string[]);
        add(`${name}.index ${kind} ${key.slice(0, 40)}`, b);
      }
    }
    let delta = 0;
    for (const [id, d] of f(c, 'docs') as Map<string, object>) delta += 40 + str(id) + 2 * JSON.stringify(d).length;
    add(`${name}.miroir du delta (JSON ×2)`, delta);
    let masks = 0;
    for (const m of (f(c, 'masks') as Map<string, { byId: Map<string, unknown>; byNode: Map<number, Map<number, number[]>> }>).values()) {
      for (const k of m.byId.keys()) masks += 40 + str(k) + 48;
      for (const inner of m.byNode.values()) masks += 40 + inner.size * 72;
    }
    add(`${name}.masques`, masks);
  }
  return Object.fromEntries(Object.entries(out).filter(([, b]) => b >= 1 << 16).map(([k, b]) => [k, Math.round((b / 2 ** 20) * 10) / 10]));
}

async function measure(path: string): Promise<Record<string, unknown>> {
  const gc = (globalThis as { gc?: () => void }).gc!;
  const retained = () => {
    gc();
    gc();
    const m = process.memoryUsage();
    return m.heapUsed + m.arrayBuffers;
  };
  const before = retained();
  const t = performance.now();
  const db = await Engine.open(new NodeDir(path), { key: KEY });
  const openMs = performance.now() - t;
  const opened = retained() - before;
  const st = db.stats();
  const parts = breakdown(db);
  // Quelques lectures : recherche, requête, zone, voisinage (le cache se remplit)
  const tr = performance.now();
  await db.search(EL, 'text', 'Commune 1234', { limit: 50 });
  await db.query(EL, { and: [{ path: 'properties.operateur', op: 'eq', value: 'SFR' }, { path: 'properties.statut', op: 'eq', value: 'En projet' }] }, { limit: 1000 });
  await db.inBox(EL, 'geo', { minX: 2, minY: 45, maxX: 2.2, maxY: 45.5 }, { limit: 1000 });
  await db.contacts(LN, 'e1', { limit: 100 });
  // Lectures par id (repères des ids) et recherches de mots (repères de l'index texte), à chaud
  const tl = performance.now();
  for (let i = 0; i < 2000; i++) await db.get(EL, `e${(i * 7919) % 1_000_000}`);
  for (let i = 0; i < 200; i++) await db.search(EL, 'text', `Commune ${(i * 37) % 50_000}`, { limit: 20 });
  const lookupsMs = performance.now() - tl;
  const readsMs = performance.now() - tr;
  const used = retained() - before;
  const segments = Object.fromEntries(Object.entries(st.collections).map(([k, v]) => [k, { segments: v.segments, docs: v.docs, deltaDocs: v.deltaDocs, masks: v.masks }]));
  db.close();
  return { openMs: Math.round(openMs), retainedOpenMiB: MiB(opened), retainedAfterReadsMiB: MiB(used), engineResidentMiB: MiB(st.residentBytes), cacheAllocatedMiB: MiB(st.cacheAllocatedBytes), retainedOpenOutsideCacheMiB: MiB(opened - st.cacheAllocatedBytes), readsMs: Math.round(readsMs), lookupsMs: Math.round(lookupsMs), breakdownMiB: parts, collections: segments };
}

if (values.case !== undefined) {
  const [what, ...rest] = values.case.split(':');
  if (what === 'build') await build(Number(rest[0]), rest.slice(1).join(':'));
  else process.stdout.write(JSON.stringify(await measure(rest.join(':'))));
} else {
  const out: Record<string, unknown> = {};
  for (const n of values.sizes.split(',').map(Number)) {
    const path = mkdtempSync(join(tmpdir(), 'ndb-resident-'));
    try {
      const run = (c: string) => {
        const r = spawnSync(process.execPath, [...process.execArgv, '--expose-gc', import.meta.filename, '--case', c], { encoding: 'utf8', maxBuffer: 1 << 20 });
        if (r.status !== 0) throw new Error(`${c} : ${r.stderr}`);
        return r.stdout;
      };
      const t = performance.now();
      run(`build:${n}:${path}`);
      const buildMs = Math.round(performance.now() - t);
      out[String(n)] = { buildMs, ...JSON.parse(run(`open:${path}`)) };
      process.stdout.write(`${n} : ${JSON.stringify(out[String(n)])}\n`);
    } finally {
      rmSync(path, { recursive: true, force: true });
    }
  }
  const date = new Date().toISOString().slice(0, 10);
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  const label = values.label ? `-${values.label}` : '';
  writeFileSync(join(root, 'bench', 'results', `${date}-resident-memory-node${label}.json`), JSON.stringify({
    date, machine, versions: { neuronedb: '0.0.0' }, params: { cacheBudgetMiB: MiB(DEFAULT_CACHE_BYTES), delta: '20 000 éléments réécrits, 2 000 supprimés' },
    notes: ['retained* : tas + ArrayBuffer après ramasse-miettes, moins la même mesure avant l’ouverture (modules chargés compris dans la base de référence).', 'engineResidentMiB : estimation du moteur (stats().residentBytes), hors miroir du delta et caches de noms.'],
    sizes: out,
  }, null, 1) + '\n');
}
