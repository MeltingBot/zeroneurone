// Banc de la compaction par niveaux qu'une écriture déclenche (Node, base chiffrée sur disque) : des lots
// écrits par putMany jusqu'à ce qu'un vidage fusionne `maxSegments` segments. Mesure la durée de l'écriture
// qui fusionne, et l'attente qu'aurait une lecture arrivée au pire moment pendant elle (le plus long
// intervalle sans pause, du début de l'écriture à sa fin), sans crochet puis avec un crochet qui lit un
// document par son id à chaque pause. N'utilise que l'API commune aux versions comparées (setPause, putMany).
//
// npx tsx bench/auto-compact.ts [--docs 400000] [--batch 10000] [--label x]
// Écrit bench/results/<date>-auto-compact-node[-label].json.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Engine } from '../src/engine';
import { NodeDir } from './nodedir';

const { values } = parseArgs({
  options: { docs: { type: 'string', default: '400000' }, batch: { type: 'string', default: '10000' }, label: { type: 'string', default: '' } },
});
if (!/^[a-z0-9-]*$/.test(values.label)) throw new Error(`Libellé invalide (a-z, 0-9, -) : ${values.label}`);
const root = resolve(import.meta.dirname, '..');
const N = Number(values.docs);
const BATCH = Number(values.batch);
const OPS = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];
const element = (i: number): object => {
  const s = i >> 2;
  return {
    id: `e${String(i).padStart(8, '0')}`, label: `${30000 + s} ${OPS[i % 4]}`, position: { x: (i % 1000) * 120, y: Math.floor(i / 1000) * 120 },
    properties: { operateur: OPS[i % 4], sup_id: String(30000 + s), commune: `Commune ${Math.floor(s / 5)} sur Rivière`, hauteur: s % 120 },
  };
};

async function run(withHook: boolean): Promise<Record<string, unknown>> {
  const path = mkdtempSync(join(tmpdir(), 'ndb-autocompact-'));
  try {
    // 50 000 lignes par vidage, 8 segments d'un niveau fusionnés : 400 000 documents donnent une fusion
    const db = await Engine.open(new NodeDir(path), { key: new Uint8Array(32).fill(5), deltaMaxRows: 50_000, maxSegments: 8 });
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'canvas', { x: 'position.x', y: 'position.y' });
    await db.ensureTextIndex('c', 'text', ['label', 'properties.sup_id', 'properties.commune']);
    await db.ensureIndex('c', 'properties.operateur');
    let marks: number[] = [];
    let reads = 0;
    let readMs = 0;
    if (withHook) {
      db.setPause(async () => {
        const t = performance.now();
        marks.push(t);
        await db.get('c', `e${String((reads++ * 7919) % Math.max(1, N / 2)).padStart(8, '0')}`);
        readMs += performance.now() - t;
      });
    }
    let slowest = { ms: 0, pauses: 0, worstWaitMs: 0, at: 0 };
    const t0 = performance.now();
    for (let s = 0; s < N; s += BATCH) {
      marks = [];
      const a = performance.now();
      await db.putMany('c', Array.from({ length: Math.min(BATCH, N - s) }, (_, k) => element(s + k)) as never);
      const b = performance.now();
      const points = [a, ...marks, b];
      let worst = 0;
      for (let i = 1; i < points.length; i++) worst = Math.max(worst, points[i]! - points[i - 1]!);
      if (b - a > slowest.ms) slowest = { ms: Math.round(b - a), pauses: marks.length, worstWaitMs: Math.round(worst), at: s };
    }
    const total = performance.now() - t0;
    const segments = db.stats().collections.c?.segments ?? null;
    db.close();
    return { writeMs: Math.round(total), segmentsAfter: segments, slowestWriteMs: slowest.ms, slowestAtDoc: slowest.at, pausesInSlowest: slowest.pauses, worstWaitMs: slowest.worstWaitMs, readsServed: reads, readsMs: Math.round(readMs) };
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

const out = { sansCrochet: await run(false), avecCrochet: await run(true) };
process.stdout.write(JSON.stringify(out, null, 1) + '\n');
const date = new Date().toISOString().slice(0, 10);
const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
const label = values.label ? `-${values.label}` : '';
writeFileSync(join(root, 'bench', 'results', `${date}-auto-compact-node${label}.json`), JSON.stringify({
  date, machine, versions: { neuronedb: '0.0.0' }, params: { docs: N, batch: BATCH, deltaMaxRows: 50_000, maxSegments: 8 },
  notes: [
    'Base chiffrée sur disque. slowestWriteMs : le putMany le plus long (celui dont le vidage fusionne les segments).',
    'worstWaitMs : plus long intervalle sans pause pendant ce putMany (attente d’une lecture arrivée au pire moment ; sans pause : toute l’écriture).',
  ],
  cases: out,
}, null, 1) + '\n');
