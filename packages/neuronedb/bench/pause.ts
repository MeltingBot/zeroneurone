// Banc des points de pause (setPause) sous Node : la validation d'un chargement en masse d'éléments à
// nombreux champs (plusieurs lots, donc une fusion), sans crochet puis avec un crochet qui fait une
// lecture courte (un document par son id) à chaque pause. Mesure la durée de la validation et l'attente qu'aurait une lecture arrivée
// au pire moment (le plus long intervalle sans pause, du début de la validation à sa fin).
//
// npx tsx bench/pause.ts [--docs 1000000] [--label x]
// Écrit bench/results/<date>-pause-node[-label].json.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Engine } from '../src/engine';
import { NodeDir } from './nodedir';

const { values } = parseArgs({ options: { docs: { type: 'string', default: '1000000' }, label: { type: 'string', default: '' } } });
const root = resolve(import.meta.dirname, '..');
const N = Number(values.docs);
const OPS = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];
const element = (i: number): object => {
  const s = i >> 2;
  return {
    id: `e${String(i).padStart(8, '0')}`, label: `${30000 + s} ${OPS[i % 4]}`, position: { x: (i % 1000) * 120, y: Math.floor(i / 1000) * 120 },
    geo: { lat: 45 + (s % 3000) / 1000, lng: 2 + Math.floor(s / 3000) / 1000 },
    properties: { operateur: OPS[i % 4], sup_id: String(30000 + s), commune: `Commune ${Math.floor(s / 5)} sur Rivière`, statut: 'En service', hauteur: s % 120 },
  };
};

async function run(withHook: boolean): Promise<Record<string, unknown>> {
  const path = mkdtempSync(join(tmpdir(), 'ndb-pause-'));
  try {
    const db = await Engine.open(new NodeDir(path), { key: new Uint8Array(32).fill(5) });
    await db.ensureCollection('c');
    await db.ensurePointIndex('c', 'canvas', { x: 'position.x', y: 'position.y' });
    await db.ensurePointIndex('c', 'geo', { x: 'geo.lng', y: 'geo.lat' });
    await db.ensureTextIndex('c', 'text', ['label', 'properties.sup_id', 'properties.commune']);
    await db.ensureIndex('c', 'properties.operateur');
    const load = await db.bulkLoad('c');
    for (let s = 0; s < N; s += 10_000) await load.add(Array.from({ length: Math.min(10_000, N - s) }, (_, k) => element(s + k)) as never);
    const marks: number[] = [];
    let readMs = 0;
    if (withHook) {
      db.setPause(async () => {
        const t = performance.now();
        marks.push(t);
        // Une lecture courte : un élément par son id (le coût des pauses elles-mêmes, pas celui d'une requête)
        await db.get('c', `e${String((marks.length * 7919) % N).padStart(8, '0')}`);
        readMs += performance.now() - t;
      });
    }
    const t0 = performance.now();
    const r = await load.commit();
    const t1 = performance.now();
    db.close();
    const points = [t0, ...marks, t1];
    let worst = 0;
    for (let i = 1; i < points.length; i++) worst = Math.max(worst, points[i]! - points[i - 1]!);
    return { commitMs: Math.round(t1 - t0), segmentsMerged: r.segments, pauses: marks.length, readsMs: Math.round(readMs), worstWaitMs: Math.round(worst), firstPauseAfterMs: marks.length > 0 ? Math.round(marks[0]! - t0) : null };
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

const out = { sansCrochet: await run(false), avecCrochet: await run(true) };
process.stdout.write(JSON.stringify(out, null, 1) + '\n');
const date = new Date().toISOString().slice(0, 10);
const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
const label = values.label ? `-${values.label}` : '';
writeFileSync(join(root, 'bench', 'results', `${date}-pause-node${label}.json`), JSON.stringify({
  date, machine, versions: { neuronedb: '0.0.0' }, params: { docs: N },
  notes: ['Base chiffrée sur disque. worstWaitMs : plus long intervalle sans pause pendant la validation (attente d’une lecture arrivée au pire moment, sans crochet : toute la validation).', 'readsMs : temps passé dans les lectures servies aux pauses (un document par son id à chaque pause).'],
  cases: out,
}, null, 1) + '\n');
