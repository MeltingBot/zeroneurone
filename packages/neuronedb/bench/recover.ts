// Banc de la récupération (Engine.recover) sous Node : durée et mémoire sur une grosse base abîmée.
// Base chiffrée sur disque, chargée en masse comme l'import en masse de ZN (éléments à nombreux champs,
// trois index de points, un index texte). Chaque cas, dans un processus neuf (--expose-gc), récupère
// une copie de cette base, abîmée selon le cas : saine ; premier bloc des corps de chaque segment ;
// premier bloc des ids de chaque segment (renameLostIds) ; masques illisibles (écriture par putMany,
// au lieu du chargement en masse).
//
// npx tsx bench/recover.ts [--elements 1000000] [--label x]
// Écrit bench/results/<date>-recover-node[-label].json.

import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync, writeSync, closeSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Engine } from '../src/engine';
import { Manifest } from '../src/storage/manifest';
import { NodeDir } from './nodedir';
import { element } from './recover-element';

const { values } = parseArgs({
  options: {
    elements: { type: 'string', default: '1000000' },
    label: { type: 'string', default: '' },
    // Interne : un seul cas, dans ce processus
    case: { type: 'string' },
    base: { type: 'string' },
  },
});
const root = resolve(import.meta.dirname, '..');
const KEY = new Uint8Array(32).fill(7);
const C = 'c';

/** La base de départ, chargée en masse ; rend la durée du chargement. */
async function build(path: string, n: number): Promise<number> {
  const db = await Engine.open(new NodeDir(path), { key: KEY });
  await db.ensureCollection(C);
  await db.ensurePointIndex(C, 'canvas', { x: 'position.x', y: 'position.y' });
  await db.ensurePointIndex(C, 'geo', { x: 'geo.lng', y: 'geo.lat' });
  await db.ensurePointIndex(C, 'time', { x: 't', y: 't' });
  await db.ensureTextIndex(C, 'text', ['label', 'properties.sup_id', 'properties.sta_nm', 'properties.commune', 'properties.code_insee']);
  const t = performance.now();
  const load = await db.bulkLoad(C);
  for (let start = 0; start < n; start += 10_000) {
    const docs = [];
    for (let i = start; i < Math.min(n, start + 10_000); i++) docs.push(element(i));
    await load.add(docs as never);
  }
  await load.commit();
  db.close();
  return Math.round(performance.now() - t);
}

type Damage = 'none' | 'bodyBytes' | 'docBytes' | 'masks';
interface Case {
  damage: Damage;
  renameLostIds?: boolean;
}

/** Inverse un octet du premier bloc du fichier `role` de chaque segment. */
async function damage(path: string, role: Exclude<Damage, 'none'>): Promise<number> {
  type Body = { collections: Record<string, { segments: { files: Record<string, string> }[] }> };
  const body = (await Manifest.open<Body>(new NodeDir(path), KEY))!.body;
  let n = 0;
  for (const seg of body.collections[C]!.segments) {
    const fd = openSync(join(path, seg.files[role]!), 'r+');
    try {
      const b = new Uint8Array(1);
      readSync(fd, b, 0, 1, 40);
      b[0] = b[0]! ^ 0xff;
      writeSync(fd, b, 0, 1, 40);
      n++;
    } finally {
      closeSync(fd);
    }
  }
  return n;
}

async function runCase(c: Case, base: string): Promise<Record<string, unknown>> {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (!gc) throw new Error('--expose-gc attendu');
  const work = mkdtempSync(join(tmpdir(), 'ndb-recover-'));
  const src = join(work, 'src');
  const dst = join(work, 'dst');
  cpSync(base, src, { recursive: true });
  try {
    const segments = c.damage === 'none' ? 0 : await damage(src, c.damage);
    gc();
    let rss = 0;
    const timer = setInterval(() => (rss = Math.max(rss, process.memoryUsage().rss)), 50);
    const t = performance.now();
    let report;
    try {
      report = await Engine.recover(new NodeDir(src), new NodeDir(dst), { key: KEY, renameLostIds: c.renameLostIds === true });
    } finally {
      clearInterval(timer);
    }
    const ms = Math.round(performance.now() - t);
    const r = report.collections[C]!;
    const MiB = (b: number) => Math.round(b / 2 ** 20);
    return { damagedSegments: segments, recoverMs: ms, peakRssMiB: MiB(rss), recovered: r.recovered, lost: r.lost, renamed: r.renamed, masksLost: r.masksLost, docsPerSecond: Math.round(r.recovered / (ms / 1000)) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (values.case !== undefined) {
  process.stdout.write(JSON.stringify(await runCase(JSON.parse(values.case) as Case, values.base!)));
} else {
  const n = Number(values.elements);
  const base = mkdtempSync(join(tmpdir(), 'ndb-recover-base-'));
  try {
    const buildMs = await build(base, n);
    process.stdout.write(`base de ${n} éléments chargée en ${buildMs} ms\n`);
    const cases: Record<string, Case> = {
      'base saine': { damage: 'none' },
      'premier bloc des corps de chaque segment': { damage: 'bodyBytes' },
      'premier bloc des ids de chaque segment, renameLostIds': { damage: 'docBytes', renameLostIds: true },
      'masques illisibles (putMany)': { damage: 'masks' },
    };
    const out: Record<string, unknown> = {};
    for (const [name, c] of Object.entries(cases)) {
      const r = spawnSync(process.execPath, [...process.execArgv, '--expose-gc', import.meta.filename, '--case', JSON.stringify(c), '--base', base], { encoding: 'utf8', maxBuffer: 1 << 20 });
      if (r.status !== 0) throw new Error(`${name} : ${r.stderr}`);
      out[name] = { ...c, ...JSON.parse(r.stdout) };
      process.stdout.write(`${name} : ${r.stdout}\n`);
    }
    const date = new Date().toISOString().slice(0, 10);
    const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
    const label = values.label ? `-${values.label}` : '';
    writeFileSync(join(root, 'bench', 'results', `${date}-recover-node-${n}${label}.json`), JSON.stringify({
      date, machine, versions: { neuronedb: '0.0.0' }, elements: n, buildMs,
      notes: [
        'Base chiffrée (AES-GCM) sur disque, chargée en masse ; chaque cas récupère sa copie, dans un processus neuf.',
        'peakRssMiB : pointe du processus entier pendant recover, ramasse-miettes en retard compris.',
        'Un octet inversé à la position 40 du fichier visé de chaque segment (son premier bloc).',
      ],
      cases: out,
    }, null, 1) + '\n');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
