// Banc de la lecture Parquet (src/parquet) sous Node : débit et mémoire selon la taille des groupes de
// lignes. Trois fichiers des mêmes lignes simulées (Snappy, écrits par hyparquet-writer dans data/) :
// des groupes de `--group` lignes, et un seul groupe, avec ou sans index des pages. Chaque cas
// tourne dans un processus neuf : la mémoire de pointe (maxRSS) est la sienne. Le fichier est lu en Blob
// (fs.openAsBlob) par tranches, comme un File dans le navigateur ; les lignes lues sont jetées.
//
// npx tsx bench/parquet.ts [--rows 2000000] [--group 100000] [--batch 5000] [--label x]
// Écrit bench/results/<date>-parquet-node[-label].json.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openAsBlob, statSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { parquetInfo, parquetRows } from '../src/parquet/index';

const { values } = parseArgs({
  options: {
    rows: { type: 'string', default: '2000000' },
    group: { type: 'string', default: '100000' },
    batch: { type: 'string', default: '5000' },
    label: { type: 'string', default: '' },
    // Interne : un seul cas, dans ce processus
    case: { type: 'string' },
  },
});
const root = resolve(import.meta.dirname, '..');
const rows = Number(values.rows);
const group = Number(values.group);
const batch = Number(values.batch);
const OPS = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];

const fileOf = (g: number, index = true) => join(root, 'data', 'parquet', `bench-${rows}-g${g}${index ? '' : '-sans-index'}.parquet`);

/** Lignes simulées d'un référentiel de sites : id, libellé, opérateur, coordonnées, date, entiers. */
function write(path: string, g: number, index = true): void {
  const n = rows;
  const t0 = Date.UTC(2020, 0, 1);
  const buf = parquetWriteBuffer({
    rowGroupSize: g,
    columnData: ([
      { name: 'id', data: Array.from({ length: n }, (_, i) => `s${i}`), type: 'STRING' },
      { name: 'label', data: Array.from({ length: n }, (_, i) => `Site ${i % 50_000} de la commune ${Math.floor(i / 7) % 30_000}`), type: 'STRING' },
      { name: 'operator', data: Array.from({ length: n }, (_, i) => OPS[i % 4]!), type: 'STRING' },
      { name: 'lat', data: Float64Array.from({ length: n }, (_, i) => 42 + ((i * 7919) % 900_000) / 100_000), type: 'DOUBLE' },
      { name: 'lng', data: Float64Array.from({ length: n }, (_, i) => -4 + ((i * 104_729) % 1_200_000) / 100_000), type: 'DOUBLE' },
      { name: 'at', data: Array.from({ length: n }, (_, i) => new Date(t0 + i * 61_000)), type: 'TIMESTAMP' },
      { name: 'sup', data: BigInt64Array.from({ length: n }, (_, i) => BigInt(30_000 + Math.floor(i / 4))), type: 'INT64' },
      { name: 'height', data: Int32Array.from({ length: n }, (_, i) => i % 120), type: 'INT32' },
    ] as const).map((c) => ({ ...c, offsetIndex: index })),
  });
  mkdirSync(join(root, 'data', 'parquet'), { recursive: true });
  writeFileSync(path, new Uint8Array(buf));
}

async function runCase(path: string): Promise<Record<string, unknown>> {
  const blob = await openAsBlob(path);
  const info = await parquetInfo(blob);
  const t = performance.now();
  let n = 0;
  let firstMs: number | null = null;
  let heapPeak = 0;
  for await (const b of parquetRows(blob, { batchRows: batch })) {
    if (firstMs === null) firstMs = performance.now() - t;
    n += b.rows.length;
    const m = process.memoryUsage();
    heapPeak = Math.max(heapPeak, m.heapUsed + m.arrayBuffers);
  }
  const ms = performance.now() - t;
  if (n !== info.rows) throw new Error(`lignes lues ${n} sur ${info.rows}`);
  return {
    rows: n,
    rowGroups: info.rowGroups,
    fileMB: +(statSync(path).size / 1e6).toFixed(1),
    readMs: Math.round(ms),
    firstBatchMs: Math.round(firstMs ?? 0),
    rowsPerSecond: Math.round(n / (ms / 1000)),
    // maxRSS : pointe du processus entier (Node, modules, lecture) ; heap : relevé entre deux lots
    maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
    heapBetweenBatchesPeakMiB: Math.round(heapPeak / 2 ** 20),
  };
}

if (values.case === 'aucun') {
  // Référence : le processus qui charge le module sans rien lire
  process.stdout.write(JSON.stringify({ maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) }));
} else if (values.case !== undefined) {
  process.stdout.write(JSON.stringify(await runCase(values.case)));
} else {
  // Un seul groupe : avec index des pages (lu par tranches), et sans (défaut de pyarrow : décodé d'un coup)
  const cases: Record<string, [number, boolean] | null> = {
    'référence (rien lu)': null,
    [`groupes de ${group}`]: [group, true],
    'un seul groupe, index des pages': [rows, true],
    'un seul groupe, sans index des pages': [rows, false],
  };
  const out: Record<string, unknown> = {};
  for (const [name, c] of Object.entries(cases)) {
    const path = c === null ? 'aucun' : fileOf(...c);
    if (c !== null && !existsSync(path)) write(path, ...c);
    const r = spawnSync(process.execPath, [...process.execArgv, import.meta.filename, '--rows', String(rows), '--batch', String(batch), '--case', path], { encoding: 'utf8', maxBuffer: 1 << 20 });
    if (r.status !== 0) throw new Error(`${name} : ${r.stderr}`);
    out[name] = JSON.parse(r.stdout);
    process.stdout.write(`${name} : ${r.stdout}\n`);
  }
  const date = new Date().toISOString().slice(0, 10);
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  const label = values.label ? `-${values.label}` : '';
  const result = {
    date, machine, versions: { hyparquet: '1.31.5', neuronedb: '0.0.0' },
    params: { rows, group, batch, codec: 'SNAPPY', source: 'Blob (fs.openAsBlob), lu par tranches' },
    notes: [
      'Lignes lues puis jetées : coût de la lecture et de la conversion en documents JSON, sans écriture dans le moteur.',
      'maxRssMiB : pointe du processus Node entier (un processus par cas). heapBetweenBatchesPeakMiB : relevé entre deux lots, pas pendant le décodage d’un groupe.',
    ],
    cases: out,
  };
  mkdirSync(join(root, 'bench', 'results'), { recursive: true });
  writeFileSync(join(root, 'bench', 'results', `${date}-parquet-node${label}.json`), JSON.stringify(result, null, 1) + '\n');
}
