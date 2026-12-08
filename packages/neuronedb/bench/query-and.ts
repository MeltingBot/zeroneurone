// Banc des requêtes « et » sur des index de champ, sous Node, comme les requêtes de ZN sur son
// DataLake : un million d'éléments à nombreux champs, quatre index de champ, des conditions de
// sélectivités très différentes réunies par « et », servies par les seuls index (indexOnly) et lues
// par pages de 100 000 ids (chaque page relance le plan). Base chiffrée sur disque, rouverte avant
// les mesures (cache froid à la première requête de chaque cas).
//
// npx tsx bench/query-and.ts [--docs 1000000] [--runs 5] [--label x]
// Écrit bench/results/<date>-query-and-node[-label].json.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Engine } from '../src/engine';
import type { QueryExpr } from '../src/planner/query';
import { NodeDir } from './nodedir';

const { values } = parseArgs({
  options: {
    docs: { type: 'string', default: '1000000' },
    runs: { type: 'string', default: '5' },
    label: { type: 'string', default: '' },
  },
});
const root = resolve(import.meta.dirname, '..');
const N = Number(values.docs);
const RUNS = Number(values.runs);
const OPS = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];
const C = 'elements';
const KEY = new Uint8Array(32).fill(7);

/** Un site simulé : opérateur (4 valeurs), statut (90 % en service, tous ceux de SFR), commune (20 sites chacune), bande (7). */
function element(i: number): object {
  const s = i >> 2;
  return {
    id: `e${String(i).padStart(7, '0')}`, label: `${30000 + s} ${OPS[i % 4]}`,
    properties: { operateur: OPS[i % 4], statut: i % 10 === 0 ? 'En projet' : 'En service', commune: `Commune ${Math.floor(s / 5)}`, bande: i % 7, hauteur: s % 120 },
  };
}

const leaf = (path: string, value: string | number): QueryExpr => ({ path: `properties.${path}`, op: 'eq', value });
const CASES: Record<string, QueryExpr> = {
  'commune seule (20)': leaf('commune', 'Commune 1234'),
  'opérateur et statut et commune (250 000, 900 000, 20 → 5)': { and: [leaf('operateur', 'SFR'), leaf('statut', 'En service'), leaf('commune', 'Commune 1234')] },
  'commune et opérateur (20, 250 000 → 5)': { and: [leaf('commune', 'Commune 1234'), leaf('operateur', 'SFR')] },
  'opérateur et bande (250 000, 143 000 → 36 000)': { and: [leaf('operateur', 'SFR'), leaf('bande', 3)] },
  'opérateur et statut (250 000, 900 000 → 250 000, sur 3 pages)': { and: [leaf('operateur', 'SFR'), leaf('statut', 'En service')] },
};

/** Tous les ids de la requête, par pages de 100 000, comme ZN (idsByIndexes). */
async function all(db: Engine, expr: QueryExpr): Promise<number> {
  let n = 0;
  for (let after: string | null = null; ; ) {
    const page: { ids: string[]; next: string | null; unplanned?: true } = await db.query(C, expr, { limit: 100_000, after, indexOnly: true });
    if (page.unplanned) throw new Error('requête non servie par les index');
    n += page.ids.length;
    if ((after = page.next) === null) return n;
  }
}

const path = mkdtempSync(join(tmpdir(), 'ndb-query-'));
try {
  const t = performance.now();
  {
    const db = await Engine.open(new NodeDir(path), { key: KEY });
    await db.ensureCollection(C);
    for (const p of ['operateur', 'statut', 'commune', 'bande']) await db.ensureIndex(C, `properties.${p}`);
    const load = await db.bulkLoad(C);
    for (let start = 0; start < N; start += 10_000) {
      await load.add(Array.from({ length: Math.min(10_000, N - start) }, (_, k) => element(start + k)) as never);
    }
    await load.commit();
    db.close();
  }
  process.stdout.write(`chargé en ${Math.round(performance.now() - t)} ms\n`);
  const out: Record<string, unknown> = {};
  for (const [name, expr] of Object.entries(CASES)) {
    const db = await Engine.open(new NodeDir(path), { key: KEY });
    const times: number[] = [];
    let count = 0;
    for (let r = 0; r <= RUNS; r++) {
      const t0 = performance.now();
      count = await all(db, expr);
      times.push(performance.now() - t0);
    }
    db.close();
    const warm = times.slice(1).sort((a, b) => a - b);
    out[name] = { count, coldMs: Math.round(times[0]!), warmMedianMs: Math.round(warm[Math.floor(warm.length / 2)]!) };
    process.stdout.write(`${name} : ${JSON.stringify(out[name])}\n`);
  }
  const date = new Date().toISOString().slice(0, 10);
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  const label = values.label ? `-${values.label}` : '';
  writeFileSync(join(root, 'bench', 'results', `${date}-query-and-node${label}.json`), JSON.stringify({
    date, machine, versions: { neuronedb: '0.0.0' }, params: { docs: N, runs: RUNS, page: 100_000 },
    notes: ['Base chiffrée sur disque, rouverte pour chaque cas : coldMs est la première exécution, warmMedianMs la médiane des suivantes.'],
    cases: out,
  }, null, 1) + '\n');
} finally {
  rmSync(path, { recursive: true, force: true });
}
