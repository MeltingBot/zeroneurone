// Banc du nettoyage des demi-paires de substitution (décision 38), sous Node : ce qu'il ajoute à une
// écriture et à une lecture par ids. Mesure, sur des documents de forme courante (sans demi-paire, le
// cas de presque toutes les écritures) : `wellFormedJson` sur leur texte JSON, `wellFormedValue` sur
// leurs ids, et, pour comparaison, le `JSON.parse` de ces textes (que `writeMany` fait déjà) et un
// `putMany` complet sur une base chiffrée en mémoire. Chaque mesure est la médiane de `runs` passages,
// après un passage d'échauffement.
//
// npx tsx bench/well-formed.ts [--docs 500000] [--runs 5] [--label x]
// Écrit bench/results/<date>-well-formed-node[-label].json.

import { writeFileSync } from 'node:fs';
import { cpus, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Engine, type Doc } from '../src/engine';
import { MemoryDir } from '../src/storage/fs';
import { wellFormedJson, wellFormedValue } from '../src/wellFormed';

const { values } = parseArgs({
  options: {
    docs: { type: 'string', default: '500000' },
    runs: { type: 'string', default: '5' },
    label: { type: 'string', default: '' },
  },
});
const root = resolve(import.meta.dirname, '..');
const N = Number(values.docs);
const RUNS = Number(values.runs);
const BATCH = 5_000;

/** Un élément simulé, de la forme de ceux de ZN : libellé accentué, tags, propriétés, position. */
function element(i: number): Doc {
  return {
    id: `${String(i).padStart(8, '0')}-4a1b-8c2d-${String(i * 7).padStart(12, '0')}`,
    label: `Élément ${i} — note`,
    tags: ['personne', i % 3 === 0 ? 'société' : 'lieu'],
    properties: [{ key: 'téléphone', type: 'text', value: `+33 6 ${String(i).padStart(8, '0')}` }],
    position: { x: i % 1000, y: -(i >> 10) },
  };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
function time(run: () => void): number {
  run(); // échauffement
  const out: number[] = [];
  for (let r = 0; r < RUNS; r++) {
    const t = performance.now();
    run();
    out.push(performance.now() - t);
  }
  return median(out);
}

const docs = Array.from({ length: N }, (_, i) => element(i));
const texts = docs.map((d) => JSON.stringify(d));
const ids = docs.map((d) => d.id);
let sink = 0;

const wellFormedJsonMs = time(() => {
  for (const t of texts) sink += wellFormedJson(t).length;
});
const wellFormedIdsMs = time(() => {
  sink += wellFormedValue(ids).length;
});
const jsonParseMs = time(() => {
  for (const t of texts) sink += (JSON.parse(t) as { id: string }).id.length;
});

const putManyRuns: number[] = [];
for (let r = 0; r <= RUNS; r++) {
  const db = await Engine.open(new MemoryDir(), { key: new Uint8Array(32).fill(7) });
  await db.ensureCollection('c');
  const t = performance.now();
  for (let i = 0; i < N; i += BATCH) await db.putMany('c', docs.slice(i, i + BATCH));
  if (r > 0) putManyRuns.push(performance.now() - t); // le premier passage échauffe
  db.close();
}

const result = {
  bench: 'well-formed',
  date: new Date().toISOString(),
  node: process.version,
  machine: { platform: platform(), release: release(), cpu: cpus()[0]?.model, cpus: cpus().length, memGiB: Math.round(totalmem() / 2 ** 30) },
  docs: N,
  runs: RUNS,
  ms: {
    wellFormedJson: Math.round(wellFormedJsonMs * 10) / 10,
    wellFormedValueIds: Math.round(wellFormedIdsMs * 10) / 10,
    jsonParse: Math.round(jsonParseMs),
    putMany: Math.round(median(putManyRuns)),
  },
  sink: sink > 0,
};
const file = resolve(root, 'bench/results', `${result.date.slice(0, 10)}-well-formed-node${values.label ? `-${values.label}` : ''}.json`);
writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result.ms), '→', file);
