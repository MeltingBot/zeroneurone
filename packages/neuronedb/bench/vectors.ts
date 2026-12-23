// Banc des vecteurs (`ensureVectorIndex`, `similar`) sous Node : N documents (un libellé et un
// plongement de `dims` composantes à 4 décimales, comme un float32 rendu en JSON), base chiffrée sur
// disque. Mesure la construction, la taille de la base avec et sans le champ vecteur, et `similar` :
// parcours complet, préfiltré par 1 000 et 100 000 ids ; à froid (base rouverte) et à chaud (médiane),
// et la mémoire retenue après les requêtes. Chaque cas dans un processus neuf (--expose-gc).
//
// npx tsx bench/vectors.ts [--cases 200000x256,200000x384] [--runs 5] [--label x]
// Écrit bench/results/<date>-vectors-node[-label].json.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Engine } from '../src/engine';
import { NodeDir } from './nodedir';

const { values } = parseArgs({
  options: {
    cases: { type: 'string', default: '200000x256,200000x384' },
    runs: { type: 'string', default: '5' },
    label: { type: 'string', default: '' },
    case: { type: 'string' },
  },
});
const root = resolve(import.meta.dirname, '..');
const KEY = new Uint8Array(32).fill(4);
const MiB = (b: number) => Math.round(b / 2 ** 20);

/** Suite pseudo-aléatoire déterministe (xorshift32) dans [-1, 1). */
function rand(seed: number): () => number {
  let x = seed | 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 2 ** 31 - 1;
  };
}

/** Plongement du document i : 64 sujets, chacun un vecteur de base, plus du bruit. */
function vectorOf(i: number, dims: number): number[] {
  const topic = rand(1 + (i % 64));
  const noise = rand(1000 + i);
  return Array.from({ length: dims }, () => Math.round((topic() + 0.6 * noise()) * 1e4) / 1e4);
}

const dirBytes = (path: string) => readdirSync(path).reduce((n, f) => n + statSync(join(path, f)).size, 0);

async function build(path: string, n: number, dims: number, withVectors: boolean): Promise<number> {
  const t = performance.now();
  const db = await Engine.open(new NodeDir(path), { key: KEY });
  await db.ensureCollection('d');
  if (withVectors) await db.ensureVectorIndex('d', 'sens', { path: 'vec', dims });
  const load = await db.bulkLoad('d');
  for (let s = 0; s < n; s += 5000) {
    await load.add(Array.from({ length: Math.min(5000, n - s) }, (_, k) => ({ id: `d${String(s + k).padStart(8, '0')}`, label: `Message ${s + k} sur le sujet ${(s + k) % 64}`, ...(withVectors ? { vec: vectorOf(s + k, dims) } : {}) })) as never);
  }
  await load.commit();
  db.close();
  return performance.now() - t;
}

async function measure(path: string, n: number, dims: number, runs: number): Promise<Record<string, unknown>> {
  const gc = (globalThis as { gc?: () => void }).gc!;
  const retained = () => (gc(), process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers);
  const before = retained();
  const q = vectorOf(n + 7, dims);
  const among1k = Array.from({ length: 1000 }, (_, i) => `d${String((i * 7919) % n).padStart(8, '0')}`);
  const among100k = Array.from({ length: Math.min(100_000, n) }, (_, i) => `d${String((i * 7919) % n).padStart(8, '0')}`);
  const out: Record<string, unknown> = {};
  for (const [name, opts] of [['complet', {}], ['among 1 000', { among: among1k }], ['among 100 000', { among: among100k }]] as const) {
    const db = await Engine.open(new NodeDir(path), { key: KEY });
    const times: number[] = [];
    let first = '';
    for (let r = 0; r <= runs; r++) {
      const t = performance.now();
      const res = await db.similar('d', 'sens', q, { k: 10, ...opts });
      times.push(performance.now() - t);
      first = res.ids[0] ?? '';
    }
    db.close();
    const warm = times.slice(1).sort((a, b) => a - b);
    out[name] = { coldMs: Math.round(times[0]!), warmMedianMs: Math.round(warm[Math.floor(warm.length / 2)]!), first };
  }
  return { ...out, retainedAfterMiB: MiB(retained() - before) };
}

if (values.case !== undefined) {
  const [what, n, dims, path] = values.case.split(':') as [string, string, string, string];
  if (what === 'build') process.stdout.write(JSON.stringify({ ms: await build(path, Number(n), Number(dims), true) }));
  else if (what === 'plain') process.stdout.write(JSON.stringify({ ms: await build(path, Number(n), Number(dims), false) }));
  else process.stdout.write(JSON.stringify(await measure(path, Number(n), Number(dims), Number(values.runs))));
} else {
  const out: Record<string, unknown> = {};
  for (const c of values.cases.split(',')) {
    const [n, dims] = c.split('x').map(Number) as [number, number];
    const run = (arg: string) => {
      const r = spawnSync(process.execPath, [...process.execArgv, '--expose-gc', import.meta.filename, '--runs', values.runs, '--case', arg], { encoding: 'utf8', maxBuffer: 1 << 20 });
      if (r.status !== 0) throw new Error(`${arg} : ${r.stderr}`);
      return JSON.parse(r.stdout) as Record<string, unknown>;
    };
    const withV = mkdtempSync(join(tmpdir(), 'ndb-vec-'));
    const plain = mkdtempSync(join(tmpdir(), 'ndb-vec-plain-'));
    try {
      const built = run(`build:${n}:${dims}:${withV}`);
      const bare = run(`plain:${n}:${dims}:${plain}`);
      const row = {
        buildMs: Math.round(built.ms as number), buildWithoutVectorsMs: Math.round(bare.ms as number),
        baseMiB: MiB(dirBytes(withV)), baseWithoutVectorsMiB: MiB(dirBytes(plain)), vectorColumnMiB: MiB(((dims + 1) * n)),
        ...run(`measure:${n}:${dims}:${withV}`),
      };
      out[c] = row;
      process.stdout.write(`${c} : ${JSON.stringify(row)}\n`);
    } finally {
      rmSync(withV, { recursive: true, force: true });
      rmSync(plain, { recursive: true, force: true });
    }
  }
  const date = new Date().toISOString().slice(0, 10);
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  const label = values.label ? `-${values.label}` : '';
  writeFileSync(join(root, 'bench', 'results', `${date}-vectors-node${label}.json`), JSON.stringify({
    date, machine, versions: { neuronedb: '0.0.0' }, params: { runs: Number(values.runs), k: 10, decimals: 4 },
    notes: ['Base chiffrée sur disque (blocs compressés). vectorColumnMiB : taille théorique de la colonne int8 ((dims + 1) × N). Depuis le format 12 (décision 29), le vecteur n’est plus dans le corps du document : la colonne en garde la seule copie.', 'coldMs : base rouverte, première requête ; warmMedianMs : médiane des suivantes. retainedAfterMiB : tas + ArrayBuffer retenus après les requêtes, cache de blocs compris (64 Mio au plus).'],
    cases: out,
  }, null, 1) + '\n');
}
