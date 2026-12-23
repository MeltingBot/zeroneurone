// Banc de la migration 12 → 13 (Node, base chiffrée sur disque) : une collection de N arêtes chargée en
// masse, ramenée au format 12 (index inverse retiré du manifeste, ses fichiers supprimés), puis rouverte
// avec `upgrade` : durée de l'ouverture qui migre (l'index écrit pour chaque segment d'arêtes), place
// ajoutée, et une page d'arêtes d'un nœud très connecté avant et après.
//
// npx tsx bench/migrate-13.ts [--edges 5000000] [--label x]
// Écrit bench/results/<date>-migrate-13-node[-label].json.

import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Engine } from '../src/engine';
import { Manifest } from '../src/storage/manifest';
import type { SegmentMeta } from '../src/storage/segment';
import { NodeDir } from './nodedir';

const { values } = parseArgs({ options: { edges: { type: 'string', default: '5000000' }, label: { type: 'string', default: '' } } });
if (!/^[a-z0-9-]*$/.test(values.label)) throw new Error(`Libellé invalide (a-z, 0-9, -) : ${values.label}`);
const root = resolve(import.meta.dirname, '..');
const N = Number(values.edges);
const P = 5000;
const T0 = Date.UTC(2026, 0, 1);
const KEY = new Uint8Array(32).fill(3);
const peer = (k: number) => `p${String(k).padStart(5, '0')}`;
const bytesOf = (path: string) => readdirSync(path).reduce((n, f) => n + statSync(join(path, f)).size, 0);
type Body = { blockBytes: number; journal: string | null; collections: Record<string, { segments: SegmentMeta[] }> };

async function page(db: Engine): Promise<number> {
  const ms: number[] = [];
  for (let k = 0; k < 10; k++) {
    const t = performance.now();
    await db.edgesBetween('e', 'dev', peer((k * 7919) % P), { limit: 500 });
    ms.push(performance.now() - t);
  }
  return Math.round(ms.sort((a, b) => a - b)[5]! * 10) / 10;
}

const path = mkdtempSync(join(tmpdir(), 'ndb-migrate-'));
try {
  let db = await Engine.open(new NodeDir(path), { key: KEY });
  const EDGES = { from: 'from', to: 'to', at: 'at' };
  await db.ensureCollection('e', { edges: EDGES });
  const load = await db.bulkLoad('e', { edges: EDGES });
  for (let s = 0; s < N; s += 50_000) {
    await load.add(Array.from({ length: Math.min(50_000, N - s) }, (_, k) => {
      const i = s + k;
      const out = i % 2 === 0;
      return { id: `m${String(i).padStart(8, '0')}`, from: out ? 'dev' : peer(i % P), to: out ? peer(i % P) : 'dev', at: T0 + Math.floor(i / 3) * 1000 };
    }) as never);
  }
  await load.commit();
  db.close();
  // Ramenée au format 12 : sans index inverse
  const dir = new NodeDir(path);
  const opened = (await Manifest.open<Body>(dir, KEY))!;
  const gone: string[] = [];
  for (const c of Object.values(opened.body.collections)) for (const m of c.segments) if (m.origins) (gone.push(m.origins.bits, m.origins.rows), delete m.origins);
  await opened.manifest.publish(opened.body, 12);
  for (const f of gone) await dir.remove(f);
  const before = bytesOf(path);
  // Format 12 : relue par docPos
  const t0 = performance.now();
  db = await Engine.open(new NodeDir(path), { key: KEY, upgrade: true });
  const migrateMs = Math.round(performance.now() - t0);
  const after = bytesOf(path);
  const pageAfterMs = await page(db);
  db.close();
  const out = { edges: N, migrateMs, addedMiB: Math.round((after - before) / 2 ** 20), baseMiB: Math.round(after / 2 ** 20), pageAfterMs };
  process.stdout.write(JSON.stringify(out, null, 1) + '\n');
  const date = new Date().toISOString().slice(0, 10);
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  const label = values.label ? `-${values.label}` : '';
  writeFileSync(join(root, 'bench', 'results', `${date}-migrate-13-node${label}.json`), JSON.stringify({
    date, machine, versions: { neuronedb: '0.0.0' }, params: { edges: N, peers: P },
    notes: ['Base chiffrée sur disque, une collection d’arêtes chargée en masse (un segment). migrateMs : ouverture avec upgrade, de 12 à 13. pageAfterMs : médiane de 10 premières pages (500 arêtes) entre le nœud dev et un correspondant.'],
    cases: out,
  }, null, 1) + '\n');
} finally {
  rmSync(path, { recursive: true, force: true });
}
