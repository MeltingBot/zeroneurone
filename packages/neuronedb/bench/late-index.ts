// Banc d'un index d'intervalles déclaré sur une collection déjà remplie (Node, base chiffrée sur disque) :
// le cas d'un DataLake de ZN importé avant son index de date (TIME_ORDER_INDEX, contrat 5), qui le
// construit au premier import suivant ou au premier inPeriod. Le format ne change pas : une collection
// remplie sans cet index est celle d'avant. Mesure la durée de la construction, la mémoire du processus
// pendant, et l'attente qu'aurait une lecture arrivée au pire moment (plus long intervalle sans pause),
// avec un crochet qui lit un document par son id à chaque pause ; puis une première page par la date.
//
// npx tsx bench/late-index.ts [--docs 1000000] [--label x]
// Écrit bench/results/<date>-late-index-node[-label].json.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Engine } from '../src/engine';
import { NodeDir } from './nodedir';

const { values } = parseArgs({ options: { docs: { type: 'string', default: '1000000' }, label: { type: 'string', default: '' } } });
if (!/^[a-z0-9-]*$/.test(values.label)) throw new Error(`Libellé invalide (a-z, 0-9, -) : ${values.label}`);
const root = resolve(import.meta.dirname, '..');
const N = Number(values.docs);
const T0 = Date.UTC(2020, 0, 1);
const OPS = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];
// Une ligne de DataLake comme ZN l'écrit (libellé, propriétés, place, date `t`), dans le désordre du temps
const row = (i: number): object => ({
  id: `e${String(i).padStart(8, '0')}`, label: `${30000 + (i >> 2)} ${OPS[i % 4]}`, kind: 'site', scope: 'anfr',
  position: { x: (i % 1000) * 120, y: Math.floor(i / 1000) * 120 }, geo: { lat: 45 + (i % 3000) / 1000, lng: 2 + Math.floor(i / 3000) / 1000 },
  t: T0 + ((i * 7919) % N) * 60_000,
  properties: { operateur: OPS[i % 4], sup_id: String(30000 + (i >> 2)), commune: `Commune ${i % 5000}`, hauteur: i % 120 },
});

const path = mkdtempSync(join(tmpdir(), 'ndb-lateindex-'));
try {
  let db = await Engine.open(new NodeDir(path), { key: new Uint8Array(32).fill(9) });
  await db.ensureCollection('el');
  await db.ensurePointIndex('el', 'time', { x: 't', y: 't' });
  await db.ensurePointIndex('el', 'geo', { x: 'geo.lng', y: 'geo.lat' });
  await db.ensureTextIndex('el', 'text', ['label', 'properties.sup_id', 'properties.commune']);
  const load = await db.bulkLoad('el');
  for (let s = 0; s < N; s += 10_000) await load.add(Array.from({ length: Math.min(10_000, N - s) }, (_, k) => row(s + k)) as never);
  await load.commit();
  // Quelques écritures après le chargement, comme un DataLake qui a servi (corrections, ré-analyse)
  for (let s = 0; s < 120_000; s += 10_000) await db.putMany('el', Array.from({ length: 10_000 }, (_, k) => row((s + k) * 7 % N)) as never);
  await db.flush();
  const segmentsBefore = db.stats().collections.el?.segments ?? null;
  db.close();
  // Rouverte, comme au premier usage dans une nouvelle session
  db = await Engine.open(new NodeDir(path), { key: new Uint8Array(32).fill(9) });
  const marks: number[] = [];
  let readMs = 0;
  db.setPause(async () => {
    const t = performance.now();
    marks.push(t);
    await db.get('el', `e${String((marks.length * 104729) % N).padStart(8, '0')}`);
    readMs += performance.now() - t;
  });
  let peakRss = process.memoryUsage().rss;
  const rssBefore = peakRss;
  const sampler = setInterval(() => (peakRss = Math.max(peakRss, process.memoryUsage().rss)), 20);
  const t0 = performance.now();
  await db.ensureIntervalIndex('el', 'timeOrder', { start: 't' });
  const t1 = performance.now();
  clearInterval(sampler);
  const points = [t0, ...marks, t1];
  let worst = 0;
  for (let i = 1; i < points.length; i++) worst = Math.max(worst, points[i]! - points[i - 1]!);
  db.setPause(null);
  const tp = performance.now();
  const first = await db.inWindow('el', 'timeOrder', [T0, T0 + N * 60_000], { limit: 1000 });
  const firstPageMs = performance.now() - tp;
  if (first.docs.length !== 1000) throw new Error(`Première page : ${first.docs.length}`);
  db.close();
  const MiB = (b: number) => Math.round(b / 2 ** 20);
  const out = {
    segmentsBefore,
    buildMs: Math.round(t1 - t0),
    pauses: marks.length,
    readsMs: Math.round(readMs),
    worstWaitMs: Math.round(worst),
    rssBeforeMiB: MiB(rssBefore),
    rssPeakMiB: MiB(peakRss),
    firstPageMs: Math.round(firstPageMs * 10) / 10,
  };
  process.stdout.write(JSON.stringify(out, null, 1) + '\n');
  const date = new Date().toISOString().slice(0, 10);
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  const label = values.label ? `-${values.label}` : '';
  writeFileSync(join(root, 'bench', 'results', `${date}-late-index-node${label}.json`), JSON.stringify({
    date, machine, versions: { neuronedb: '0.0.0' }, params: { docs: N },
    notes: [
      'Base chiffrée sur disque, cache par défaut. Collection remplie (chargement en masse puis 120 000 réécritures), rouverte, puis ensureIntervalIndex sur `t`.',
      'worstWaitMs : plus long intervalle sans pause pendant la construction (attente d’une lecture arrivée au pire moment). rss : mémoire du processus Node, échantillonnée toutes les 20 ms.',
    ],
    cases: out,
  }, null, 1) + '\n');
} finally {
  rmSync(path, { recursive: true, force: true });
}
