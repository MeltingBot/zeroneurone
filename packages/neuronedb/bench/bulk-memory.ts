// Banc du chargement en masse sous Node : mémoire selon la taille des lots (bulkChunkDocs,
// bulkChunkBytes). Deux formes de documents : des éléments à nombreux champs, comme l'import en
// masse de ZN (trois index de points, un index texte sur cinq champs), et des liens (arêtes datées,
// index du temps). Base chiffrée sur un vrai répertoire (pas MemoryDir, qui garderait les fichiers
// dans la mémoire du processus). Chaque cas tourne dans un processus neuf (--expose-gc) : pic RSS,
// et mémoire retenue (tas + ArrayBuffer après ramasse-miettes) pendant les lots et pendant la fusion.
//
// npx tsx bench/bulk-memory.ts [--elements 1000000] [--links 3000000] [--label x]
// Écrit bench/results/<date>-bulk-memory-node[-label].json.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_BULK_CHUNK_BYTES, DEFAULT_BULK_CHUNK_DOCS, Engine } from '../src/engine';
import { NodeDir } from './nodedir';

const { values } = parseArgs({
  options: {
    elements: { type: 'string', default: '1000000' },
    links: { type: 'string', default: '3000000' },
    label: { type: 'string', default: '' },
    // Interne : un seul cas, dans ce processus
    case: { type: 'string' },
  },
});
const root = resolve(import.meta.dirname, '..');

interface Case {
  kind: 'elements' | 'links';
  n: number;
  docs?: number;
  bytes?: number;
}

const OPS = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];

/** Un élément simulé d'un référentiel de sites, de la forme qu'écrit l'import en masse de ZN. */
function element(i: number): object {
  const s = i >> 2;
  return {
    id: `array:sites:${i + 1}`, label: `${30000 + s} ${OPS[i % 4]}`, kind: 'Relais', source: 'sites.csv',
    position: { x: (i % 1000) * 120, y: Math.floor(i / 1000) * 120 },
    geo: { lat: 45 + (s % 3000) / 1000, lng: 2 + Math.floor(s / 3000) / 1000 },
    properties: {
      id: String(i + 1), operateur: OPS[i % 4], sup_id: String(30000 + s), sta_nm: `00${32750000 + s}`,
      commune: `Commune ${Math.floor(s / 5)} sur Rivière`, code_insee: String(10000 + (s % 35000)), statut: 'En service',
      systeme: ['GSM 900', 'UMTS 2100', 'LTE 800', '5G NR 3500'][i % 4], bande: i % 7,
      date_service: `${2010 + (s % 14)}-0${1 + (s % 9)}-1${s % 9}`, hauteur: s % 120,
    },
  };
}

const T0 = Date.UTC(2024, 0, 1);
/** Un appel simulé entre deux numéros, daté. */
const link = (i: number): object => ({ id: `c${i}`, fromId: `+336${i % 20000}`, toId: `+337${(i * 7919) % 50000}`, at: T0 + i * 1000, t: T0 + i * 1000, type: 'Appel', properties: { 'Durée': i % 600 } });

async function runCase(c: Case): Promise<Record<string, unknown>> {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (!gc) throw new Error('--expose-gc attendu');
  const path = mkdtempSync(join(tmpdir(), 'ndb-bulk-'));
  let rss = 0;
  const timer = setInterval(() => (rss = Math.max(rss, process.memoryUsage().rss)), 50);
  const retained = () => {
    gc();
    const m = process.memoryUsage();
    return m.heapUsed + m.arrayBuffers;
  };
  try {
    const db = await Engine.open(new NodeDir(path), { key: new Uint8Array(32).fill(7), ...(c.docs ? { bulkChunkDocs: c.docs } : {}), ...(c.bytes ? { bulkChunkBytes: c.bytes } : {}) });
    const C = 'c';
    const edges = c.kind === 'links' ? { from: 'fromId', to: 'toId', at: 'at' } : null;
    await db.ensureCollection(C, edges ? { edges } : undefined);
    if (c.kind === 'elements') {
      await db.ensurePointIndex(C, 'canvas', { x: 'position.x', y: 'position.y' });
      await db.ensurePointIndex(C, 'geo', { x: 'geo.lng', y: 'geo.lat' });
      await db.ensurePointIndex(C, 'time', { x: 't', y: 't' });
      await db.ensureTextIndex(C, 'text', ['label', 'properties.sup_id', 'properties.sta_nm', 'properties.commune', 'properties.code_insee']);
    } else {
      await db.ensurePointIndex(C, 'time', { x: 't', y: 't' });
    }
    const load = await db.bulkLoad(C, edges ? { edges } : undefined);
    const make = c.kind === 'elements' ? element : link;
    let batchRetained = 0;
    const t = performance.now();
    for (let start = 0; start < c.n; start += 10_000) {
      const docs = [];
      for (let i = start; i < Math.min(c.n, start + 10_000); i++) docs.push(make(i));
      await load.add(docs as never);
      // Tous les 100 000 documents : ce que le lot en cours retient
      if (start % 100_000 === 90_000) batchRetained = Math.max(batchRetained, retained());
    }
    const addMs = performance.now() - t;
    let mergeRetained = 0;
    let k = 0;
    const segments = { n: 0 };
    await load.commit({
      onProgress: (s) => {
        if (s.step === 'merge' && ++k % 40 === 0) mergeRetained = Math.max(mergeRetained, retained());
        if (s.step === 'write' && s.done === 0) segments.n++;
      },
    });
    const totalMs = performance.now() - t;
    db.close();
    const MiB = (b: number) => Math.round(b / 2 ** 20);
    return { addMs: Math.round(addMs), totalMs: Math.round(totalMs), peakRssMiB: MiB(rss), batchRetainedMiB: MiB(batchRetained), mergeRetainedMiB: MiB(mergeRetained) };
  } finally {
    clearInterval(timer);
    rmSync(path, { recursive: true, force: true });
  }
}

if (values.case !== undefined) {
  process.stdout.write(JSON.stringify(await runCase(JSON.parse(values.case) as Case)));
} else {
  const ne = Number(values.elements);
  const nl = Number(values.links);
  const cases: Record<string, Case> = {
    'éléments, lots de 500 000 documents ou 256 Mio (ancien défaut)': { kind: 'elements', n: ne, docs: 500_000, bytes: 256 * 2 ** 20 },
    'éléments, lots de 100 000 documents': { kind: 'elements', n: ne, docs: 100_000, bytes: 256 * 2 ** 20 },
    'éléments, défaut actuel': { kind: 'elements', n: ne },
    'liens, lots de 500 000 documents ou 256 Mio (ancien défaut)': { kind: 'links', n: nl, docs: 500_000, bytes: 256 * 2 ** 20 },
    'liens, lots de 100 000 documents': { kind: 'links', n: nl, docs: 100_000, bytes: 256 * 2 ** 20 },
    'liens, défaut actuel': { kind: 'links', n: nl },
  };
  const out: Record<string, unknown> = {};
  for (const [name, c] of Object.entries(cases)) {
    const r = spawnSync(process.execPath, [...process.execArgv, '--expose-gc', import.meta.filename, '--case', JSON.stringify(c)], { encoding: 'utf8', maxBuffer: 1 << 20 });
    if (r.status !== 0) throw new Error(`${name} : ${r.stderr}`);
    out[name] = { ...c, ...JSON.parse(r.stdout) };
    process.stdout.write(`${name} : ${r.stdout}\n`);
  }
  const date = new Date().toISOString().slice(0, 10);
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  const label = values.label ? `-${values.label}` : '';
  writeFileSync(join(root, 'bench', 'results', `${date}-bulk-memory-node${label}.json`), JSON.stringify({
    date, machine, versions: { neuronedb: '0.0.0' },
    defaults: { bulkChunkDocs: DEFAULT_BULK_CHUNK_DOCS, bulkChunkBytes: DEFAULT_BULK_CHUNK_BYTES },
    notes: [
      'Base chiffrée (AES-GCM) sur disque. peakRssMiB : pointe du processus entier, ramasse-miettes en retard compris.',
      'batchRetainedMiB : tas + ArrayBuffer après ramasse-miettes, relevé tous les 100 000 documents (le pic transitoire de l’écriture d’un segment n’y est pas).',
      'mergeRetainedMiB : idem pendant la fusion des segments à la validation (cache de blocs de 64 Mio compris).',
    ],
    cases: out,
  }, null, 1) + '\n');
}
