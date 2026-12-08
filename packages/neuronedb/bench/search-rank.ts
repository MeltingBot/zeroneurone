// Banc de la recherche classée (`search` avec `rank`, BM25) sous Node, sur les messages du jeu simulé
// (data/<taille>/messages-*.ndjson, `npm run generate`) : un mot rare, un courant et un très courant
// (choisis d'après leur fréquence réelle), et un début de mot ; première page de 100, sans et avec
// classement. Base chiffrée sur disque, rouverte avant chaque cas : la première exécution est à froid.
//
// npx tsx bench/search-rank.ts [--size large] [--runs 5] [--label x]
// Écrit bench/results/<date>-search-rank-node[-label].json.

import { createReadStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { Engine } from '../src/engine';
import { tokenize } from '../src/indexes/fulltext/tokenize';
import { NodeDir } from './nodedir';

const { values } = parseArgs({ options: { size: { type: 'string', default: 'large' }, runs: { type: 'string', default: '5' }, label: { type: 'string', default: '' } } });
const root = resolve(import.meta.dirname, '..');
const dataDir = join(root, 'data', values.size);
const manifest = JSON.parse(readFileSync(join(dataDir, 'manifest.json'), 'utf8')) as { files: { messages: string[] } };
const KEY = new Uint8Array(32).fill(9);
const RUNS = Number(values.runs);

const path = mkdtempSync(join(tmpdir(), 'ndb-search-'));
try {
  const df = new Map<string, number>();
  let n = 0;
  {
    const db = await Engine.open(new NodeDir(path), { key: KEY });
    await db.ensureCollection('m');
    await db.ensureTextIndex('m', 't', ['text']);
    const load = await db.bulkLoad('m');
    let batch: object[] = [];
    for (const f of manifest.files.messages) {
      for await (const line of createInterface({ input: createReadStream(join(dataDir, f)) })) {
        if (!line) continue;
        const m = JSON.parse(line) as { id: string; text: string };
        for (const w of tokenize(m.text)) df.set(w, (df.get(w) ?? 0) + 1);
        batch.push({ id: m.id, text: m.text });
        n++;
        if (batch.length === 10_000) (await load.add(batch as never), (batch = []));
      }
    }
    if (batch.length > 0) await load.add(batch as never);
    await load.commit();
    db.close();
  }
  // Mots choisis par leur fréquence : la plus proche de 300, de 20 000 et la plus forte
  const words = [...df.entries()].filter(([w]) => w.length >= 3);
  const near = (target: number) => words.reduce((a, b) => (Math.abs(b[1] - target) < Math.abs(a[1] - target) ? b : a));
  const top = words.reduce((a, b) => (b[1] > a[1] ? b : a));
  const cases: Record<string, { text: string; df: number }> = {
    rare: { text: near(300)[0], df: near(300)[1] },
    courant: { text: near(20_000)[0], df: near(20_000)[1] },
    'très courant': { text: top[0], df: top[1] },
    'début de mot': { text: top[0].slice(0, 2), df: words.filter(([w]) => w.startsWith(top[0].slice(0, 2))).reduce((s, [, k]) => s + k, 0) },
  };
  const out: Record<string, unknown> = {};
  for (const [name, c] of Object.entries(cases)) {
    const row: Record<string, unknown> = { text: c.text, occurrences: c.df };
    for (const rank of [false, true]) {
      const db = await Engine.open(new NodeDir(path), { key: KEY });
      const times: number[] = [];
      let partial = false;
      let first = '';
      for (let r = 0; r <= RUNS; r++) {
        // Une autre recherche classée d'abord : la liste gardée pour la page suivante est oubliée, le
        // classement est refait (le cache de blocs reste chaud)
        await db.search('m', 't', 'zzzzzz', { rank: true });
        const t = performance.now();
        const res = await db.search('m', 't', c.text, { limit: 100, rank });
        times.push(performance.now() - t);
        partial = res.partial === true;
        first = String((res.docs[0] as { text?: string } | undefined)?.text ?? '');
      }
      db.close();
      const warm = times.slice(1).sort((a, b) => a - b);
      row[rank ? 'classé' : 'par ids'] = { coldMs: Math.round(times[0]!), warmMedianMs: Math.round(warm[Math.floor(warm.length / 2)]!), ...(rank ? { partial, first } : {}) };
    }
    out[name] = row;
    process.stdout.write(`${name} : ${JSON.stringify(row)}\n`);
  }
  const date = new Date().toISOString().slice(0, 10);
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  const label = values.label ? `-${values.label}` : '';
  writeFileSync(join(root, 'bench', 'results', `${date}-search-rank-node${label}.json`), JSON.stringify({
    date, machine, versions: { neuronedb: '0.0.0' }, params: { size: values.size, messages: n, runs: RUNS, limit: 100, rankMax: 20_000 },
    notes: ['Base chiffrée sur disque, rouverte pour chaque mesure : coldMs première exécution, warmMedianMs médiane des suivantes (classement refait à chaque fois : une autre recherche classée entre deux).', 'occurrences : documents contenant le mot (début de mot : somme sur les mots complétés, un document peut compter plusieurs fois).'],
    cases: out,
  }, null, 1) + '\n');
} finally {
  rmSync(path, { recursive: true, force: true });
}
