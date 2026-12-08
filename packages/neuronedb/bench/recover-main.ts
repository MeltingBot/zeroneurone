// Banc de la récupération dans le navigateur (bench/recover.html?elements=…) : base chiffrée chargée en
// masse comme l'import en masse de ZN, puis copie brute (NeuroneDB.copy, celle que ZN garde avant de
// récupérer) et récupération (NeuroneDB.recover, avec onProgress), chronométrées, d'une copie de cette
// base : saine, ou abîmée comme sous Node (bench/recover.ts) : premier bloc des corps, ou des ids, de
// chaque segment ; ou ses masques illisibles (la récupération écrit alors par putMany).

import { NeuroneDB, type Doc } from '../src/index';
import { element } from './recover-element';

declare global {
  interface Window {
    __recoverResult?: { ok: true; result: unknown } | { ok: false; message: string; stack?: string };
  }
}

/** Le fichier abîmé de chaque segment. */
type Role = 'bodyBytes' | 'docBytes' | 'masks';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 5) & 0xff);
const C = 'c';
const n = Number(new URLSearchParams(location.search).get('elements') ?? '1000000');
const out = document.getElementById('log')!;
const log = (text: string) => {
  out.textContent += text + '\n';
  console.log(`[recover] ${text}`);
};
const sizeOf = async (name: string) => (await NeuroneDB.list()).find((b) => b.name === name)?.bytes ?? null;

async function run(): Promise<unknown> {
  for (const name of ['src', 'copie', 'work', 'dst']) await NeuroneDB.delete(name);
  const db = await NeuroneDB.open({ name: 'src', key: KEY });
  await db.ensureCollection(C);
  await db.ensurePointIndex(C, 'canvas', { x: 'position.x', y: 'position.y' });
  await db.ensurePointIndex(C, 'geo', { x: 'geo.lng', y: 'geo.lat' });
  await db.ensurePointIndex(C, 'time', { x: 't', y: 't' });
  await db.ensureTextIndex(C, 'text', ['label', 'properties.sup_id', 'properties.sta_nm', 'properties.commune', 'properties.code_insee']);
  let t = performance.now();
  const load = await db.bulkLoad(C);
  for (let start = 0; start < n; start += 10_000) {
    const docs: Doc[] = [];
    for (let i = start; i < Math.min(n, start + 10_000); i++) docs.push(element(i) as Doc);
    await load.add(docs);
  }
  await load.commit();
  await db.close();
  const loadMs = Math.round(performance.now() - t);
  const bytes = await sizeOf('src');
  log(`${n} éléments chargés en ${loadMs} ms, ${bytes} octets`);

  t = performance.now();
  const copied = await NeuroneDB.copy('src', 'copie');
  const copyMs = Math.round(performance.now() - t);
  log(`copie brute : ${copyMs} ms (${copied.files} fichiers, ${copied.bytes} octets)`);
  await NeuroneDB.delete('copie');

  const cases: Record<string, { damage: 'none' | Role; renameLostIds?: boolean }> = {
    'base saine': { damage: 'none' },
    'premier bloc des corps de chaque segment': { damage: 'bodyBytes' },
    'premier bloc des ids de chaque segment, renameLostIds': { damage: 'docBytes', renameLostIds: true },
    'masques illisibles (putMany)': { damage: 'masks' },
  };
  const results: Record<string, unknown> = {};
  for (const [label, c] of Object.entries(cases)) {
    // Chaque cas sur sa copie de la base : la base de départ reste saine
    await NeuroneDB.copy('src', 'work');
    const segments = c.damage === 'none' ? 0 : await damage('work', c.damage);
    let ticks = 0;
    let last = { done: 0, total: 0 };
    let firstTickMs: number | null = null;
    t = performance.now();
    const report = await NeuroneDB.recover('work', 'dst', {
      key: KEY,
      renameLostIds: c.renameLostIds === true,
      onProgress: (p) => {
        ticks++;
        firstTickMs ??= Math.round(performance.now() - t);
        last = { done: p.done, total: p.total };
      },
    });
    const recoverMs = Math.round(performance.now() - t);
    const r = report.collections[C]!;
    log(`${label} : ${recoverMs} ms, ${r.recovered} recopiés, ${r.lost} perdus, ${r.renamed} renommés, ${r.masksLost} masques perdus, ${ticks} avancements (premier à ${firstTickMs} ms, dernier ${last.done} / ${last.total})`);
    results[label] = {
      ...c, damagedSegments: segments, recoverMs, recovered: r.recovered, lost: r.lost, renamed: r.renamed, masksLost: r.masksLost,
      docsPerSecond: Math.round(r.recovered / (recoverMs / 1000)), progress: { ticks, firstTickMs, last },
    };
    await NeuroneDB.delete('work');
    await NeuroneDB.delete('dst');
  }
  await NeuroneDB.delete('src');
  return { elements: n, loadMs, bytes, copyMs, copyFiles: copied.files, copyBytes: copied.bytes, cases: results };
}

/** Abîme la base fermée `name` dans un Worker (bench/recover-damage-worker.ts) ; rend le nombre de segments touchés. */
function damage(name: string, role: Role): Promise<number> {
  const w = new Worker(new URL('./recover-damage-worker.ts', import.meta.url), { type: 'module' });
  return new Promise<number>((resolve, reject) => {
    w.onmessage = (e: MessageEvent<{ ok: true; segments: number } | { ok: false; message: string }>) => {
      w.terminate();
      if (e.data.ok) resolve(e.data.segments);
      else reject(new Error(e.data.message));
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message));
    };
    w.postMessage({ name, key: KEY, collection: C, role });
  });
}

run().then(
  (result) => (window.__recoverResult = { ok: true, result }),
  (err: Error) => {
    log(`erreur : ${err.message}`);
    window.__recoverResult = { ok: false, message: err.message, stack: err.stack };
  },
);
