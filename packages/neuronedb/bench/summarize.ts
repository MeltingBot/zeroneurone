// Résume les fichiers de bench/results/ en tableaux Markdown : npm run bench:summary -- [préfixe de fichier]

import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { BenchResult } from './worker';

interface ResultFile extends BenchResult {
  date: string;
  browser: { name: string; version: string };
}

const dir = resolve(import.meta.dirname, 'results');
const prefix = process.argv[2] ?? '';
const files = (await readdir(dir)).filter((f) => f.startsWith(prefix) && f.endsWith('.json') && !f.includes('comparaison')).sort();
const results: ResultFile[] = [];
for (const f of files) results.push(JSON.parse(await readFile(join(dir, f), 'utf8')) as ResultFile);

const fmt = (x: number | null | undefined) => (x === null || x === undefined ? '–' : x < 10 ? x.toFixed(1) : String(Math.round(x)));
const col = (r: ResultFile) => `${r.engine.name} ${r.browser.name} ${r.dataset.size}`;

const lines: string[] = [];
lines.push(`| Mesure | ${results.map(col).join(' | ')} |`);
lines.push(`|---|${results.map(() => '---').join('|')}|`);
const row = (label: string, cell: (r: ResultFile) => string) => lines.push(`| ${label} | ${results.map(cell).join(' | ')} |`);

row('Import (lignes/s, appels)', (r) => String(r.import.find((i) => i.kind === 'calls')?.rowsPerSecond ?? '–'));
row('Import total (s)', (r) => (r.import.reduce((s, i) => s + i.ms, 0) / 1000).toFixed(1));
row('Taille de la base SQLite (Mo)', (r) => {
  const b = r.engine.notes['db_bytes'];
  return typeof b === 'number' ? String(Math.round(b / 2 ** 20)) : '–';
});
row('Stockage estimé par le navigateur (Mo)', (r) => (r.storageBytes === null ? '–' : String(Math.round(r.storageBytes / 2 ** 20))));
for (const op of new Set(results.flatMap((r) => r.ops.map((o) => o.op)))) row(`${op}, p50 (ms)`, (r) => fmt(r.ops.find((o) => o.op === op)?.p50));
// Lignes appariées par requête, libellé et variante : les suites diffèrent selon les moteurs.
const qkey = (q: { query: string; label: string; variant?: string }) => `${q.query}|${q.label}|${q.variant ?? ''}`;
const allQueries = new Map<string, { query: string; label: string; variant?: string }>();
for (const r of results) for (const q of r.queries) if (!allQueries.has(qkey(q))) allQueries.set(qkey(q), q);
for (const q of allQueries.values()) {
  const tag = q.variant === undefined ? '' : ` [${q.variant}]`;
  row(`${q.query} ${q.label}${tag}, p95 (ms)`, (r) => {
    const m = r.queries.find((x) => qkey(x) === qkey(q));
    if (m === undefined) return '–';
    if (m.error !== undefined) return 'erreur';
    const flag = m.correct === false ? ' ✗' : '';
    const partial = m.notes.length > 0 ? ` (${m.runs} cas)` : '';
    return `${fmt(m.p95)}${flag}${partial}`;
  });
}
process.stdout.write(lines.join('\n') + '\n');
