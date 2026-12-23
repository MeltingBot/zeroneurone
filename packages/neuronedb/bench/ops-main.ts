// Banc des écritures courantes (bench/ops.html?engine=…) : lots de documents de la taille d'un élément
// de ZN, retouches, suppressions, vidage, réouverture. Moteurs :
// - neuronedb, neuronedb-key : journal du delta, chaque lot forcé sur le disque avant d'être annoncé ;
// - dexie : IndexedDB en clair (durabilité par défaut du navigateur) ;
// - dexie-aes : IndexedDB, chaque document scellé en AES-256-GCM (WebCrypto) avant l'écriture ;
// - dexie-aes-strict : idem, transactions en durabilité stricte (Chromium ; sans effet ailleurs).

import Dexie, { type Table } from 'dexie';
import { createRng, randInt } from '../generator/rng';
import { NeuroneDB, type Doc } from '../src/index';

declare global {
  interface Window {
    __opsResult?: { ok: true; result: unknown } | { ok: false; message: string; stack?: string };
  }
}

const BENCH_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 5) & 0xff);
const params = new URLSearchParams(location.search);
const engineName = params.get('engine') ?? 'neuronedb';
const out = document.getElementById('log')!;
const log = (text: string) => {
  out.textContent += text + '\n';
  console.log(`[ops] ${text}`);
};

/** Élément de dossier simulé (environ 350 octets de JSON). */
function element(rng: () => number, id: string): Doc {
  return {
    id,
    label: `Élément ${id}`,
    notes: 'Observation consignée lors de l’audition, à recouper avec les relevés téléphoniques du mois.'.slice(0, 40 + randInt(rng, 60)),
    tags: ['personne', 'véhicule', 'lieu', 'société'].slice(0, 1 + randInt(rng, 3)),
    position: { x: randInt(rng, 4000) - 2000, y: randInt(rng, 4000) - 2000 },
    debut: 1_700_000_000_000 + 86_400_000 * randInt(rng, 400),
    props: { couleur: '#c0503a', confiance: randInt(rng, 5), source: `pièce ${randInt(rng, 300)}` },
  };
}

interface Store {
  put(docs: Doc[]): Promise<void>;
  remove(ids: string[]): Promise<void>;
  get(id: string): Promise<Doc | null>;
  close(): Promise<void>;
  /** NeuroneDB seulement : la base, pour la phase des abonnements. */
  db?: NeuroneDB;
}

async function openNeurone(key: Uint8Array | undefined): Promise<Store> {
  const db = await NeuroneDB.open({ name: 'ops', key });
  await db.ensureCollection('el');
  return { put: (d) => db.putMany('el', d), remove: (ids) => db.deleteMany('el', ids), get: (id) => db.get('el', id), close: () => db.close(), db };
}

class OpsDexie extends Dexie {
  docs!: Table<{ id: string; iv?: Uint8Array; data: unknown }, string>;
  constructor(strict: boolean) {
    super('ops', strict ? { chromeTransactionDurability: 'strict' } : {});
    this.version(1).stores({ docs: 'id' });
  }
}

async function openDexie(sealed: boolean, strict: boolean): Promise<Store> {
  const db = new OpsDexie(strict);
  await db.open();
  const key = sealed ? await crypto.subtle.importKey('raw', BENCH_KEY, 'AES-GCM', false, ['encrypt', 'decrypt']) : null;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const seal = async (d: Doc) => {
    if (key === null) return { id: d.id, data: d };
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return { id: d.id, iv, data: new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(d)))) };
  };
  return {
    put: async (docs) => {
      const rows = await Promise.all(docs.map(seal));
      await db.docs.bulkPut(rows);
    },
    remove: (ids) => db.docs.bulkDelete(ids),
    get: async (id) => {
      const r = await db.docs.get(id);
      if (r === undefined) return null;
      if (key === null) return r.data as Doc;
      return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.iv! as BufferSource }, key, r.data as BufferSource))) as Doc;
    },
    close: async () => db.close(),
  };
}

const open = (): Promise<Store> => {
  switch (engineName) {
    case 'neuronedb':
      return openNeurone(undefined);
    case 'neuronedb-key':
      return openNeurone(BENCH_KEY);
    case 'dexie':
      return openDexie(false, false);
    case 'dexie-aes':
      return openDexie(true, false);
    case 'dexie-aes-strict':
      return openDexie(true, true);
    default:
      throw new Error(`Moteur inconnu : ${engineName}`);
  }
};

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? null : s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
};
const round = (x: number | null) => (x === null ? null : Math.round(x * 100) / 100);

async function run(): Promise<unknown> {
  const rng = createRng('ops', engineName);
  let store = await open();
  const result: Record<string, unknown> = { engine: engineName };
  let next = 0;
  const ids: string[] = [];
  // Écritures par lots : chaque appel est une transaction (un forçage sur le disque pour NeuroneDB).
  for (const [batch, calls] of [
    [1, 200],
    [10, 100],
    [100, 50],
    [1000, 10],
  ] as const) {
    const ms: number[] = [];
    for (let c = 0; c < calls; c++) {
      const docs = Array.from({ length: batch }, () => element(rng, `d${next++}`));
      const t = performance.now();
      await store.put(docs);
      ms.push(performance.now() - t);
      for (const d of docs) ids.push(d.id);
    }
    const total = ms.reduce((a, b) => a + b, 0);
    result[`put${batch}`] = { calls, p50: round(pct(ms, 0.5)), p95: round(pct(ms, 0.95)), max: round(Math.max(...ms)), docsPerSecond: Math.round((batch * calls) / (total / 1000)) };
    log(`lots de ${batch} : p50 ${round(pct(ms, 0.5))} ms, p95 ${round(pct(ms, 0.95))} ms, ${Math.round((batch * calls) / (total / 1000))} documents/s`);
  }
  // Retouches et suppressions, par lots de 100.
  for (const op of ['update', 'delete'] as const) {
    const ms: number[] = [];
    for (let c = 0; c < 20; c++) {
      const chosen = Array.from({ length: 100 }, () => ids[randInt(rng, ids.length)]!);
      const t = performance.now();
      if (op === 'update') await store.put(chosen.map((id) => element(rng, id)));
      else await store.remove(chosen);
      ms.push(performance.now() - t);
    }
    result[op] = { batch: 100, p50: round(pct(ms, 0.5)), p95: round(pct(ms, 0.95)) };
    log(`${op} par 100 : p50 ${round(pct(ms, 0.5))} ms, p95 ${round(pct(ms, 0.95))} ms`);
  }
  // Réouverture avec environ 20 000 documents écrits (dans le delta pour NeuroneDB : rejeu du journal).
  await store.close();
  let t = performance.now();
  store = await open();
  const reopenMs = performance.now() - t;
  t = performance.now();
  const first = await store.get(ids[ids.length - 1]!);
  result.reopen = { docs: next, ms: round(reopenMs), firstGetMs: round(performance.now() - t), found: first !== null };
  log(`réouverture (${next} documents) : ${round(reopenMs)} ms, premier get ${round(performance.now() - t)} ms`);
  // Lots de 1 000 jusqu'au-delà de 50 000 documents : NeuroneDB vide le delta en segment (pic de latence).
  const ms: number[] = [];
  while (next < 75_000) {
    const docs = Array.from({ length: 1000 }, () => element(rng, `d${next++}`));
    const t1 = performance.now();
    await store.put(docs);
    ms.push(performance.now() - t1);
  }
  result.flushPhase = { batch: 1000, calls: ms.length, p50: round(pct(ms, 0.5)), max: round(Math.max(...ms)) };
  log(`lots de 1 000 jusqu'à ${next} documents : p50 ${round(pct(ms, 0.5))} ms, max ${round(Math.max(...ms))} ms`);
  // Abonnements (NeuroneDB) : 200 déplacements d'un élément, sans puis avec 16 vues inBox en mosaïque sur
  // le canevas. Mesure : écriture puis lecture d'un id (la lecture attend la réévaluation des vues).
  if (store.db !== undefined) {
    const db = store.db;
    await db.ensurePointIndex('el', 'canevas', { x: 'position.x', y: 'position.y' });
    const move = async () => {
      const t1 = performance.now();
      await store.put([element(rng, ids[randInt(rng, ids.length)]!)]);
      await store.get(ids[0]!);
      return performance.now() - t1;
    };
    const phase = async () => {
      const xs: number[] = [];
      for (let m = 0; m < 200; m++) xs.push(await move());
      return { p50: round(pct(xs, 0.5)), p95: round(pct(xs, 0.95)), max: round(Math.max(...xs)) };
    };
    const without = await phase();
    let notes = 0;
    const stops: (() => Promise<void>)[] = [];
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        const rect = { minX: -2000 + 1000 * i, minY: -2000 + 1000 * j, maxX: -2000 + 1000 * i + 999, maxY: -2000 + 1000 * j + 999 };
        stops.push(await db.subscribe({ op: 'inBox', collection: 'el', name: 'canevas', rect, limit: 100_000 }, () => notes++));
      }
    }
    const subscribed = await phase();
    for (const s of stops) await s();
    result.subscribe = { docs: next, views: 16, moves: 200, without, subscribed, notifications: notes - 16 };
    log(`déplacements, sans abonnement : p50 ${without.p50} ms ; avec 16 vues : p50 ${subscribed.p50} ms, p95 ${subscribed.p95} ms (${notes - 16} notifications)`);
  }
  await store.close();
  const est = await navigator.storage.estimate();
  result.storageBytes = est.usage ?? null;
  return result;
}

(async () => {
  try {
    window.__opsResult = { ok: true, result: await run() };
  } catch (err) {
    log(`erreur : ${err instanceof Error ? err.message : String(err)}`);
    window.__opsResult = { ok: false, message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined };
  }
})();
