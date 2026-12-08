// Banc des arêtes entre deux nœuds (Node, base chiffrée sur disque) : un nœud « appareil » relié à tous
// ses liens (N arêtes vers P correspondants, beaucoup à la même seconde), et quelques arêtes entre
// correspondants. Pour la première page d'un fil (appareil, correspondant), compare `edgesBetween` à la
// lecture que ZN faisait avant (edgesAmong sur la période du nœud, coupée en deux tant qu'une fenêtre
// tient plus d'une page) ; puis tout un fil page par page avec edgesBetween, et une paire de petits nœuds.
// Aucun document relu dans les deux cas (seulement les ids) : le coût du moteur, pas celui de l'hôte.
//
// npx tsx bench/edges-between.ts [--edges 1000000] [--peers 1000] [--samples 20] [--label x]
// Écrit bench/results/<date>-edges-between-node[-label].json.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Engine, type TimeWindow } from '../src/engine';
import { NodeDir } from './nodedir';

const { values } = parseArgs({
  options: {
    edges: { type: 'string', default: '1000000' },
    peers: { type: 'string', default: '1000' },
    samples: { type: 'string', default: '20' },
    label: { type: 'string', default: '' },
  },
});
if (!/^[a-z0-9-]*$/.test(values.label)) throw new Error(`Libellé invalide (a-z, 0-9, -) : ${values.label}`);
const root = resolve(import.meta.dirname, '..');
const N = Number(values.edges);
const P = Number(values.peers);
const SAMPLES = Number(values.samples);
const LIMIT = 500;
const T0 = Date.UTC(2026, 0, 1);
const peer = (k: number) => `p${String(k).padStart(5, '0')}`;

/** La lecture de ZN avant le contrat 5 (dataLakeReads.linksBetween, 661daff2), ids seulement. */
async function oldFirstPage(db: Engine, a: string, b: string, limit: number): Promise<number> {
  const need = limit + 1;
  const page = Math.max(need, 1000);
  let got = 0;
  const collect = async (w: TimeWindow): Promise<void> => {
    const ids = await db.edgesAmong('e', [a, b], { window: w });
    if (ids.length === 0) return;
    if (ids.length <= page || w[1] - w[0] < 1) {
      got += Math.min(ids.length, need - got);
      return;
    }
    const mid = Math.floor((w[0] + w[1]) / 2);
    await collect([w[0], mid]);
    if (got < need) await collect([mid + 1, w[1]]);
  };
  const h = await db.histogram('e', a, { buckets: 1 });
  if (h.counts[0]! > 0) await collect([h.from, h.to]);
  return got;
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((x, y) => x - y);
  const at = (q: number) => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]! * 10) / 10;
  return { p50: at(0.5), p95: at(0.95), max: Math.round(s[s.length - 1]! * 10) / 10 };
};

const path = mkdtempSync(join(tmpdir(), 'ndb-edges-'));
try {
  const db = await Engine.open(new NodeDir(path), { key: new Uint8Array(32).fill(7) });
  const EDGES = { from: 'from', to: 'to', at: 'at' };
  await db.ensureCollection('e', { edges: EDGES });
  const tLoad = performance.now();
  const load = await db.bulkLoad('e', { edges: EDGES });
  for (let s = 0; s < N; s += 50_000) {
    await load.add(Array.from({ length: Math.min(50_000, N - s) }, (_, k) => {
      const i = s + k;
      // Trois liens par seconde : des égalités à chaque coupure de page
      const out = i % 2 === 0;
      return { id: `m${String(i).padStart(8, '0')}`, from: out ? 'dev' : peer(i % P), to: out ? peer(i % P) : 'dev', at: T0 + Math.floor(i / 3) * 1000 };
    }) as never);
  }
  await load.commit();
  // Quelques arêtes entre correspondants (petits nœuds)
  await db.putMany('e', Array.from({ length: 5 * P }, (_, i) => ({ id: `x${i}`, from: peer(i % P), to: peer((i + 1) % P), at: T0 + i * 1000 })) as never);
  await db.flush();
  const loadMs = Math.round(performance.now() - tLoad);
  const targets = Array.from({ length: SAMPLES }, (_, k) => peer((k * 7919) % P));
  const oldMs: number[] = [];
  const newMs: number[] = [];
  // Chaque méthode sur tous les échantillons, l'une après l'autre : l'une ne vide pas le cache de l'autre
  const got = new Map<string, number>();
  for (const p of targets) {
    const t = performance.now();
    const n = await db.edgesBetween('e', 'dev', p, { limit: LIMIT });
    newMs.push(performance.now() - t);
    got.set(p, n.edges.length);
  }
  for (const p of targets) {
    const t = performance.now();
    const o = await oldFirstPage(db, 'dev', p, LIMIT);
    oldMs.push(performance.now() - t);
    if (got.get(p) !== Math.min(LIMIT, o)) throw new Error(`Pages différentes pour ${p} : ${got.get(p)} contre ${o}`);
  }
  // Tout un fil, page par page
  const threadMs: number[] = [];
  let threadEdges = 0;
  for (const p of targets.slice(0, 5)) {
    const t = performance.now();
    let after;
    let count = 0;
    for (;;) {
      const page = await db.edgesBetween('e', 'dev', p, { limit: LIMIT, ...(after ? { after } : {}) });
      count += page.edges.length;
      if (page.next === null) break;
      after = page.next;
    }
    threadMs.push(performance.now() - t);
    threadEdges = count;
  }
  // Deux petits nœuds
  const smallMs: number[] = [];
  for (const k of [1, 2, 3, 4, 5]) {
    const t = performance.now();
    await db.edgesBetween('e', peer(k), peer(k + 1), { limit: LIMIT });
    smallMs.push(performance.now() - t);
  }
  db.close();
  const out = {
    loadMs,
    firstPage: { old: stats(oldMs), edgesBetween: stats(newMs) },
    wholeThread: { edges: threadEdges, pages: Math.ceil(threadEdges / LIMIT), edgesBetween: stats(threadMs) },
    smallNodes: { edgesBetween: stats(smallMs) },
  };
  process.stdout.write(JSON.stringify(out, null, 1) + '\n');
  const date = new Date().toISOString().slice(0, 10);
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  const label = values.label ? `-${values.label}` : '';
  writeFileSync(join(root, 'bench', 'results', `${date}-edges-between-node${label}.json`), JSON.stringify({
    date, machine, versions: { neuronedb: '0.0.0' }, params: { edges: N, peers: P, samples: SAMPLES, limit: LIMIT },
    notes: [
      'Base chiffrée sur disque, cache par défaut (64 Mio). Un nœud dev porte toutes les arêtes ; trois arêtes par seconde.',
      'old : la lecture de ZN avant le contrat 5 (edgesAmong sur des fenêtres coupées en deux), ids seulement ; edgesBetween : une page, ids et dates. Depuis le format 13, chaque méthode est mesurée sur tous les échantillons à la suite (avant : alternées, l’une vidait le cache de l’autre).',
      'Temps en ms ; p50, p95 et max sur les échantillons.',
    ],
    cases: out,
  }, null, 1) + '\n');
} finally {
  rmSync(path, { recursive: true, force: true });
}
