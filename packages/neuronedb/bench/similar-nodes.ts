// Banc de similarNodes sous Node : les appels du jeu simulé (data/<taille>/calls-*.ndjson) chargés dans
// une base chiffrée sur disque, puis similarNodes pour 50 numéros de personnes tirés au hasard (k = 20) :
// durée à froid (première requête après ouverture) et médiane.
//
// npx tsx bench/similar-nodes.ts [--size medium] [--label x]
// Écrit bench/results/<date>-similar-nodes-node[-label].json.

import { createReadStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { Engine } from '../src/engine';
import { NodeDir } from './nodedir';

const { values } = parseArgs({ options: { size: { type: 'string', default: 'medium' }, label: { type: 'string', default: '' } } });
const root = resolve(import.meta.dirname, '..');
const dataDir = join(root, 'data', values.size);
const manifest = JSON.parse(readFileSync(join(dataDir, 'manifest.json'), 'utf8')) as { files: { calls: string[]; identifiers: string[] } };
const KEY = new Uint8Array(32).fill(6);
const edges = { from: 'caller', to: 'callee', at: 'ts' };

const path = mkdtempSync(join(tmpdir(), 'ndb-similar-nodes-'));
try {
  let calls = 0;
  {
    const db = await Engine.open(new NodeDir(path), { key: KEY });
    await db.ensureCollection('appels', { edges });
    const load = await db.bulkLoad('appels', { edges });
    let batch: object[] = [];
    for (const f of manifest.files.calls) {
      for await (const line of createInterface({ input: createReadStream(join(dataDir, f)) })) {
        if (!line) continue;
        const c = JSON.parse(line) as { id: string; caller: string; callee: string; ts: number };
        batch.push({ id: c.id, caller: c.caller, callee: c.callee, ts: c.ts });
        calls++;
        if (batch.length === 10_000) (await load.add(batch as never), (batch = []));
      }
    }
    if (batch.length > 0) await load.add(batch as never);
    await load.commit();
    db.close();
  }
  const persons: string[] = [];
  for (const f of manifest.files.identifiers) {
    for await (const line of createInterface({ input: createReadStream(join(dataDir, f)) })) if (line) {
      const r = JSON.parse(line) as { msisdn: string; kind: string };
      if (r.kind === 'person') persons.push(r.msisdn);
    }
  }
  const picked = Array.from({ length: 50 }, (_, i) => persons[(i * 7919) % persons.length]!);
  const db = await Engine.open(new NodeDir(path), { key: KEY });
  const times: number[] = [];
  let results = 0;
  for (const id of picked) {
    const t = performance.now();
    results += (await db.similarNodes('appels', id, { k: 20 })).length;
    times.push(performance.now() - t);
  }
  db.close();
  const sorted = times.slice(1).sort((a, b) => a - b);
  const out = { calls, numbers: picked.length, coldMs: Math.round(times[0]!), medianMs: Math.round(sorted[Math.floor(sorted.length / 2)]!), p95Ms: Math.round(sorted[Math.floor(sorted.length * 0.95)]!), maxMs: Math.round(sorted.at(-1)!), meanResults: Math.round(results / picked.length) };
  process.stdout.write(JSON.stringify(out) + '\n');
  const date = new Date().toISOString().slice(0, 10);
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  const label = values.label ? `-${values.label}` : '';
  writeFileSync(join(root, 'bench', 'results', `${date}-similar-nodes-node${label}.json`), JSON.stringify({ date, machine, versions: { neuronedb: '0.0.0' }, params: { size: values.size, k: 20 }, result: out }, null, 1) + '\n');
} finally {
  rmSync(path, { recursive: true, force: true });
}
