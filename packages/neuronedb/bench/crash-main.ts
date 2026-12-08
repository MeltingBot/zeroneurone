// Banc de crash du moteur (bench/crash.html?mode=write|check&key=0|1&start=…&acked=…), piloté par
// crash-run.ts, qui tue le navigateur ou ferme l'onglet pendant les écritures.
// - write : ouvre la base (charge la base initiale si start = 0), puis exécute les opérations
//   start, start + 1, … en annonçant chacune une fois terminée (« ack i »), jusqu'à être tué ;
// - check : rouvre la base ; elle doit être exactement dans l'état d'après un préfixe des opérations
//   au moins aussi long que les `acked` annoncées (des opérations validées peuvent n'avoir pas été
//   annoncées avant la mort du processus). Vérifie tous les documents, des voisinages et un find.

import { DEFAULT_EDGE_FIELDS, NeuroneDB, type Doc } from '../src/index';
import { baseDocs, Model, modelAfter, opAt, type Op } from './crash-ops';

declare global {
  interface Window {
    __crashResult?: { ok: true; result: unknown } | { ok: false; message: string; stack?: string };
  }
}

/** Clé de banc (données simulées uniquement). */
const BENCH_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 41 + 3) & 0xff);
const params = new URLSearchParams(location.search);
const mode = params.get('mode') ?? 'write';
const KEY = params.get('key') !== '0' ? BENCH_KEY : undefined;
const OPEN = { name: 'crash', key: KEY, deltaMaxRows: 2000, maxSegments: 3, bulkChunkDocs: 5000, busyTimeoutMs: 15_000 };

const out = document.getElementById('log')!;
const log = (text: string) => {
  out.textContent += text + '\n';
  console.log(`[crash] ${text}`);
};

async function exec(db: NeuroneDB, op: Op): Promise<void> {
  if (op.kind === 'put') await db.putMany('c', op.docs);
  else if (op.kind === 'delete') await db.deleteMany('c', op.ids);
  else await db.compact('c');
}

async function write(): Promise<unknown> {
  const start = Number(params.get('start') ?? 0);
  const db = await NeuroneDB.open(OPEN);
  if (start === 0) {
    await db.ensureCollection('c', { edges: DEFAULT_EDGE_FIELDS });
    await db.ensureIndex('c', 'kind');
    const l = await db.bulkLoad('c', { edges: DEFAULT_EDGE_FIELDS });
    const base = baseDocs();
    for (let i = 0; i < base.length; i += 2000) await l.add(base.slice(i, i + 2000));
    await l.commit();
  }
  const model = modelAfter(start);
  log('ready');
  for (let i = start; ; i++) {
    const op = opAt(i, model);
    await exec(db, op);
    model.apply(op);
    log(`ack ${i}`);
  }
}

const same = (a: Doc | null | undefined, b: Doc | undefined) => JSON.stringify(a === null || a === undefined ? null : sortKeys(a)) === JSON.stringify(b === undefined ? null : sortKeys(b));
const sortKeys = (d: Doc) => Object.fromEntries(Object.entries(d).sort(([x], [y]) => (x < y ? -1 : 1)));

async function check(): Promise<unknown> {
  const acked = Number(params.get('acked'));
  const t0 = performance.now();
  const db = await NeuroneDB.open(OPEN);
  const openMs = performance.now() - t0;
  // Critère de durabilité : la base est exactement dans l'état d'après un préfixe des opérations, au
  // moins aussi long que ce qui a été annoncé (les dernières annonces peuvent se perdre avec le
  // processus : des opérations validées peuvent ne pas avoir été annoncées).
  const MAX_AHEAD = 30;
  const models: Model[] = [modelAfter(acked)];
  for (let k = 0; k < MAX_AHEAD; k++) {
    const next = models[k]!.clone();
    next.apply(opAt(acked + k, models[k]!));
    models.push(next);
  }
  const ids = [...models[MAX_AHEAD]!.everIds];
  const got = await db.getMany('c', ids);
  const k = models.findIndex((mm) => ids.every((id, i) => same(got[i], mm.docs.get(id))));
  const which = k < 0 ? null : acked + k;
  if (which === null) {
    const before = models[0]!;
    const badIdx = ids.map((_, i) => i).filter((i) => !same(got[i], before.docs.get(ids[i]!)));
    const detail = badIdx.slice(0, 4).map((i) => ({ id: ids[i], got: got[i] ?? null, before: before.docs.get(ids[i]!) ?? null }));
    const st = await db.stats();
    return { pass: false, reason: 'documents', badCount: badIdx.length, detail, stats: st.collections['c'], generation: st.generation, deltaRows: st.deltaRows, openMs };
  }
  const m = models[k]!;
  // Voisinages de quelques nœuds, et un find complet.
  const nodes = Array.from({ length: 25 }, (_, i) => `n${(i * 113) % 3000}`);
  for (const x of nodes) {
    const want = new Set<string>();
    for (const d of m.docs.values()) {
      if (d.from === x) want.add(d.to as string);
      if (d.to === x) want.add(d.from as string);
    }
    const have = new Set((await db.adjacent('c', [x])).map(([, v]) => v));
    if (have.size !== want.size || [...want].some((v) => !have.has(v))) return { pass: false, reason: `voisins de ${x}`, openMs };
  }
  const found: string[] = [];
  let next: string | null = null;
  do {
    const page: { docs: Doc[]; next: string | null } = await db.find('c', { where: { kind: 'b' }, limit: 1000, after: next });
    found.push(...page.docs.map((d) => d.id));
    next = page.next;
  } while (next !== null);
  const wantB = [...m.docs.values()].filter((d) => d.kind === 'b').map((d) => d.id).sort();
  if (found.length !== wantB.length || found.some((id, i) => id !== wantB[i])) return { pass: false, reason: 'find', openMs };
  const st = await db.stats();
  if (st.collections['c']?.docs !== m.docs.size) return { pass: false, reason: `nombre de documents ${st.collections['c']?.docs} au lieu de ${m.docs.size}`, openMs };
  await db.close();
  return { pass: true, prefix: which, ahead: k, docs: m.docs.size, segments: st.collections['c']?.segments, openMs: Math.round(openMs) };
}

/** Audit en lecture seule, dans un Worker (handles synchrones). */
function audit(): Promise<unknown> {
  const w = new Worker(new URL('./crash-audit-worker.ts', import.meta.url), { type: 'module' });
  return new Promise((resolve) => {
    w.onmessage = (ev) => resolve(ev.data);
    w.postMessage({ key: KEY ?? null });
  });
}

function audit2(): Promise<unknown> {
  const w = new Worker(new URL('./crash-audit2-worker.ts', import.meta.url), { type: 'module' });
  return new Promise((resolve) => {
    w.onmessage = (ev) => resolve(ev.data);
    w.postMessage({ key: KEY ?? null, ids: (params.get('ids') ?? '').split(',') });
  });
}

(async () => {
  try {
    const result = mode === 'check' ? await check() : mode === 'audit' ? await audit() : mode === 'audit2' ? await audit2() : await write();
    window.__crashResult = { ok: true, result };
  } catch (err) {
    log(`erreur : ${err instanceof Error ? err.message : String(err)}`);
    window.__crashResult = { ok: false, message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined };
  }
})();

