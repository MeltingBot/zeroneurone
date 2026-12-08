/// <reference lib="webworker" />
// Déroulé d'un banc dans le Worker : import en flux, requêtes Q1 à Q8, puis opérations courantes.

import { DAY_MS, DAYS, PERIOD_START } from '../generator/presets';
import { createRng, pick } from '../generator/rng';
import type { CallRecord, GroundTruth, IdentifierRecord, Manifest } from '../generator/types';
import { DexieEngine } from './engines/dexie';
import { SegmentsEngine, type SegmentsCipher } from './engines/segments';
import { PagedSegmentsEngine } from './engines/segmentsPaged';
import { NeuroneDBEngine } from './engines/neuronedb';
import { SqliteEngine, TUNED_CACHE_KIB } from './engines/sqlite';
import { isMutableEngine, isQueryEngine, type Engine, type GraphEngine, type Kind, type QueryEngine } from './engines/types';
import { fetchJson, ndjsonBatches } from './ndjson';
import { opfsInventory, plaintextScan } from './opfs';
import { buildParams, runGraphQueries, runQueries, type Measure } from './queries';

export interface BenchRequest {
  engine: GraphEngine['name'];
  size: string;
  runs: number;
  budgetMs: number;
  /** Rejoue requêtes et opérations sur la base déjà importée, sans la recréer. */
  reuse: boolean;
  /** Moteurs « *-paged » : budget du cache de blocs en clair, en Mio. */
  cacheMiB: number | null;
  /** Moteurs segments : taille des blocs de scellement à l'import, en Kio (256 par défaut). */
  blockKiB: number | null;
  /** Moteurs neuronedb* : segments supplémentaires après l'import. */
  segments: number;
}

export interface OpMeasure {
  op: string;
  ms: number[];
  p50: number | null;
  notes?: string;
}

export type WorkerMessage =
  | { type: 'log'; text: string }
  | { type: 'done'; result: BenchResult }
  | { type: 'error'; message: string; stack?: string };

export interface BenchResult {
  engine: ReturnType<GraphEngine['info']>;
  /**
   * `all` : Q1 à Q8 et opérations courantes ; `read` : Q1 à Q8 et réouverture seulement (moteur
   * immuable après l'import) ; `graph` : Q1 à Q3 seulement (moteur limité au graphe).
   */
  suite: 'all' | 'read' | 'graph';
  dataset: { size: string; seed: string; counts: Manifest['counts'] };
  runsPerQuery: number;
  /** Vrai si la base existante a été réutilisée : import, stockage et OPFS ne sont alors pas mesurés. */
  reused: boolean;
  initMs: number;
  import: { kind: Kind; rows: number; ms: number; rowsPerSecond: number }[];
  afterImportMs: number;
  storageBytes: number | null;
  /** Fichiers présents dans OPFS après l'import, avec leur taille en octets. */
  opfs: { path: string; bytes: number }[];
  queries: Measure[];
  ops: OpMeasure[];
  /** Moteur chiffré : résultat de l'ouverture avec une mauvaise clé ; null sans chiffrement. */
  wrongKey: 'refusée' | null;
  /**
   * Fichiers OPFS contenant en clair un marqueur connu du jeu de données (numéro, mot de message,
   * en-tête SQLite, chemin logique de la base), avec le décalage de la première occurrence.
   */
  plaintext: { path: string; marker: string; offset: number }[] | null;
  /** Débit du chiffre seul (segments chiffrés), par taille de bloc. */
  cipherThroughput: { blockBytes: number; sealMBps: number; openMBps: number }[];
  env: { userAgent: string; hardwareConcurrency: number; deviceMemory: number | null };
}

const BATCH = 10_000;
const OPS_REPS = 3;
const OPS_DOCS = 20_000;
const opsId = (rep: number, i: number) => `x${rep}-${String(i).padStart(6, '0')}`;
const allOpsIds = () => Array.from({ length: OPS_REPS * OPS_DOCS }, (_, k) => opsId(Math.floor(k / OPS_DOCS), k % OPS_DOCS));
const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: WorkerMessage) => scope.postMessage(m);
const log = (text: string) => post({ type: 'log', text });

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)]!;
}

async function timed(fn: () => Promise<unknown>): Promise<number> {
  const t0 = performance.now();
  await fn();
  return performance.now() - t0;
}

async function run(req: BenchRequest): Promise<BenchResult> {
  const base = `/data/${req.size}`;
  const manifest = await fetchJson<Manifest>(`${base}/manifest.json`);
  const gt = await fetchJson<GroundTruth>(`${base}/${manifest.groundTruth}`);
  const identifiers: IdentifierRecord[] = [];
  for (const f of manifest.files.identifiers) for await (const b of ndjsonBatches<IdentifierRecord>(`${base}/${f}`, BATCH)) identifiers.push(...b);

  const engine = createEngine(req.engine, req.cacheMiB, req.blockKiB, req.segments);
  const readable = isQueryEngine(engine);
  const mutable = isMutableEngine(engine);
  const initMs = await timed(() => engine.init());
  if (req.reuse) {
    await engine.open();
    // Les documents d'un ancien passage des opérations courantes ne doivent pas fausser les requêtes.
    if (mutable) await engine.deleteCalls(allOpsIds());
    for (const kind of engine.kinds) {
      const stored = await engine.count(kind);
      if (stored !== manifest.counts[kind]) throw new Error(`Base réutilisée : ${kind} contient ${stored} lignes, ${manifest.counts[kind]} attendues`);
    }
    log(`${req.engine} : base ${req.size} existante réutilisée`);
  } else {
    await engine.recreate();
    log(`${req.engine} prêt en ${initMs.toFixed(0)} ms, import de ${req.size}`);
  }

  const imports: BenchResult['import'] = [];
  for (const kind of req.reuse ? [] : engine.kinds) {
    let rows = 0;
    const t0 = performance.now();
    // Sonde : un import muet plus de 30 s est signalé, avec l'étape en cours (lecture ou insertion).
    const state = { file: '', phase: 'lecture', at: performance.now() };
    const watchdog = setInterval(() => {
      const idle = (performance.now() - state.at) / 1000;
      if (idle < 30) return;
      const probe = (engine as { probe?: () => Promise<string> }).probe;
      log(`  SONDE ${kind} : aucun progrès depuis ${idle.toFixed(0)} s, ${rows} lignes, ${state.phase} de ${state.file}`);
      if (probe !== undefined) void Promise.race([probe(), new Promise<string>((r) => setTimeout(() => r('sans réponse en 10 s'), 10_000))]).then((t) => log(`  SONDE moteur : ${t}`));
    }, 30_000);
    try {
      for (const f of manifest.files[kind]) {
        state.file = f;
        for await (const batch of ndjsonBatches<never>(`${base}/${f}`, BATCH)) {
          state.phase = 'insertion';
          state.at = performance.now();
          await engine.insert(kind, batch);
          rows += batch.length;
          state.phase = 'lecture';
          state.at = performance.now();
          if (rows % 500_000 < BATCH) log(`  ${kind} : ${rows} lignes`);
        }
      }
    } finally {
      clearInterval(watchdog);
    }
    const ms = performance.now() - t0;
    imports.push({ kind, rows, ms, rowsPerSecond: Math.round(rows / (ms / 1000)) });
    log(`  ${kind} : ${rows} lignes en ${(ms / 1000).toFixed(1)} s`);
    const stored = await engine.count(kind);
    if (stored !== manifest.counts[kind]) throw new Error(`${kind} : ${stored} lignes stockées, ${manifest.counts[kind]} attendues`);
  }
  const afterImportMs = req.reuse ? 0 : await timed(() => engine.afterImport());
  if (!req.reuse) log(`  index et statistiques après import : ${(afterImportMs / 1000).toFixed(1)} s`);
  const storageBytes = req.reuse ? null : ((await navigator.storage.estimate()).usage ?? null);
  const opfs = req.reuse ? [] : await opfsInventory();

  const params = buildParams(gt, identifiers);
  const queries = readable
    ? await runQueries(engine, params, req.runs, req.budgetMs, log)
    : await runGraphQueries(engine, params, req.runs, req.budgetMs, log);
  const ops = mutable
    ? await runOps(engine, params.persons)
    : readable
      ? await runReadOps(engine, await firstCall(base, manifest))
      : [];
  let wrongKey: BenchResult['wrongKey'] = null;
  if (engine.verifyWrongKey !== undefined) {
    await engine.verifyWrongKey();
    wrongKey = 'refusée';
    log('  mauvaise clé : refusée à l\'ouverture');
  }
  const cipherThroughput = engine instanceof SegmentsEngine ? await engine.cipherThroughput() : [];
  for (const c of cipherThroughput) log(`  débit du chiffre, blocs de ${c.blockBytes >> 10} Kio : ${c.sealMBps} Mo/s en chiffrement, ${c.openMBps} Mo/s en déchiffrement`);
  const info = engine.info();
  await engine.close();
  const plaintext = req.reuse ? null : await plaintextScan(await plaintextMarkers(base, manifest));
  if (plaintext !== null) log(`  marqueurs en clair dans OPFS : ${plaintext.length === 0 ? 'aucun' : JSON.stringify(plaintext)}`);

  const nav = navigator as Navigator & { deviceMemory?: number };
  return {
    engine: info,
    suite: mutable ? 'all' : readable ? 'read' : 'graph',
    dataset: { size: manifest.size, seed: manifest.seed, counts: manifest.counts },
    runsPerQuery: req.runs,
    reused: req.reuse,
    initMs,
    import: imports,
    afterImportMs,
    storageBytes,
    opfs,
    queries,
    ops,
    wrongKey,
    plaintext,
    cipherThroughput,
    env: { userAgent: nav.userAgent, hardwareConcurrency: nav.hardwareConcurrency, deviceMemory: nav.deviceMemory ?? null },
  };
}

/** Clé de banc (données simulées uniquement). Jamais dérivée ni réutilisée hors des bancs. */
const BENCH_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);

function createEngine(name: BenchRequest['engine'], cacheMiB: number | null, blockKiB: number | null, segments = 0): GraphEngine {
  const blockBytes = blockKiB === null ? undefined : blockKiB * 1024;
  const paged = (cipher: SegmentsCipher) => {
    if (cacheMiB === null) throw new Error(`${name} : budget de cache requis (paramètre cache, en Mio)`);
    return new PagedSegmentsEngine({ cipher, key: cipher === 'none' ? undefined : BENCH_KEY, cacheBytes: cacheMiB * 2 ** 20, blockBytes });
  };
  switch (name) {
    case 'neuronedb':
    case 'neuronedb-key':
      return new NeuroneDBEngine({ key: name === 'neuronedb' ? null : BENCH_KEY, cacheBytes: cacheMiB === null ? undefined : cacheMiB * 2 ** 20, extraSegments: segments });
    case 'segments-paged':
      return paged('none');
    case 'segments-aes-paged':
      return paged('aes-gcm');
    case 'segments-xchacha-paged':
      return paged('xchacha20-poly1305');
    case 'dexie':
      return new DexieEngine();
    case 'segments':
      return new SegmentsEngine({ cipher: 'none', blockBytes });
    case 'segments-aes':
      return new SegmentsEngine({ cipher: 'aes-gcm', key: BENCH_KEY, blockBytes });
    case 'segments-xchacha':
      return new SegmentsEngine({ cipher: 'xchacha20-poly1305', key: BENCH_KEY, blockBytes });
    case 'sqlite':
    case 'sqlite-cache':
    case 'sqlite-bulk':
    case 'sqlite-csr':
      return new SqliteEngine({
        cacheKiB: name === 'sqlite' ? null : TUNED_CACHE_KIB,
        bulk: name === 'sqlite-bulk' || name === 'sqlite-csr',
        csr: name === 'sqlite-csr',
      });
  }
}

/** Marqueurs qui ne doivent jamais apparaître en clair dans une base chiffrée. */
async function plaintextMarkers(base: string, manifest: Manifest): Promise<string[]> {
  const call = await firstCall(base, manifest);
  let text = '';
  for await (const batch of ndjsonBatches<{ text: string }>(`${base}/${manifest.files.messages[0]!}`, 1)) {
    text = batch[0]!.text;
    break;
  }
  const word = text.split(/\s+/).find((w) => /^[\x21-\x7e]{6,}$/.test(w));
  return [call.caller, call.cell, ...(word === undefined ? [] : [word]), 'SQLite format 3', '/bench.sqlite3', '"formatVersion"'];
}


/** Opérations courantes (DESIGN §7, P0) : écriture de 20 000 documents en un lot, ouverture, 500 mises à jour, 500 suppressions. */
async function runOps(engine: Engine, persons: string[]): Promise<OpMeasure[]> {
  const rng = createRng('bench-ops');
  const write: number[] = [];
  const update: number[] = [];
  const del: number[] = [];
  const open: number[] = [];
  for (let rep = 0; rep < OPS_REPS; rep++) {
    const docs: CallRecord[] = Array.from({ length: OPS_DOCS }, (_, i) => ({
      id: opsId(rep, i),
      type: 'voice',
      caller: pick(rng, persons),
      callee: pick(rng, persons),
      ts: PERIOD_START + Math.floor(rng() * DAYS * DAY_MS),
      duration: 1 + Math.floor(rng() * 600),
      cell: '001-01-100-10000',
      imei: null,
    }));
    write.push(await timed(() => engine.insert('calls', docs)));
    const ids = docs.map((d) => d.id);
    update.push(await timed(() => engine.updateCalls(ids.slice(0, 500))));
    del.push(await timed(() => engine.deleteCalls(ids.slice(500, 1000))));
    await engine.close();
    open.push(
      await timed(async () => {
        await engine.open();
        const doc = await engine.getCall(ids[0]!);
        if (doc?.duration !== docs[0]!.duration + 1) throw new Error('Relecture après réouverture incorrecte');
      }),
    );
  }
  // La base retrouve son contenu d'origine, pour pouvoir être réutilisée.
  await engine.deleteCalls(allOpsIds());
  return [
    { op: 'écriture 20 000 documents (1 lot)', ms: write, p50: median(write) },
    { op: 'ouverture + première lecture par id', ms: open, p50: median(open), notes: 'module déjà chargé ; voir initMs' },
    { op: 'mise à jour 500 par id', ms: update, p50: median(update) },
    { op: 'suppression 500 par id', ms: del, p50: median(del) },
  ];
}

/** Premier appel du jeu de données, tel qu'il a été importé. */
async function firstCall(base: string, manifest: Manifest): Promise<CallRecord> {
  for await (const batch of ndjsonBatches<CallRecord>(`${base}/${manifest.files.calls[0]!}`, 1)) return batch[0]!;
  throw new Error('Aucun appel dans le jeu de données');
}

/** Moteur immuable : seulement la réouverture suivie d'une lecture par id, vérifiée champ par champ. */
async function runReadOps(engine: QueryEngine, expected: CallRecord): Promise<OpMeasure[]> {
  const open: number[] = [];
  for (let rep = 0; rep < OPS_REPS; rep++) {
    await engine.close();
    open.push(
      await timed(async () => {
        await engine.open();
        const doc = await engine.getCall(expected.id);
        if (JSON.stringify(doc) !== JSON.stringify(expected)) throw new Error(`Relecture après réouverture incorrecte : ${JSON.stringify(doc)}`);
      }),
    );
  }
  return [{ op: 'ouverture + première lecture par id', ms: open, p50: median(open), notes: 'sans écriture préalable : moteur immuable après l\'import' }];
}

scope.onmessage = (ev: MessageEvent<BenchRequest>) => {
  run(ev.data).then(
    (result) => post({ type: 'done', result }),
    (err: unknown) =>
      post({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      }),
  );
};
