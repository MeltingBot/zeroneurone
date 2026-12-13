// Tests dans les navigateurs, sans intervention (npm run test:browser, après npm run build) :
// paquet construit importé par une page (toute l'API, avec clé), un seul onglet par base, et quelques
// coupures du banc de crash (SIGKILL ou onglet fermé pendant les écritures), et la mémoire du Worker
// (Chromium : measureUserAgentSpecificMemory, page isolée par COOP et COEP ; ailleurs, non mesurée).
// Code de sortie 1 au premier échec. Les profils sont jetés ; `--memory-out <fichier>` garde les
// mesures de mémoire (bench/results/), sinon aucun résultat n'est écrit.

import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type BrowserType, type Page } from 'playwright';
import { createServer } from 'vite';
import { sharedTests } from './shared';

const { values } = parseArgs({ options: { browsers: { type: 'string', default: 'chromium,firefox' }, kills: { type: 'string', default: '3' }, 'memory-out': { type: 'string' }, 'memory-edges': { type: 'string', default: '100000' }, 'memory-fiches': { type: 'string', default: '30000' }, only: { type: 'string' } } });
const memory: Record<string, unknown> = {};
const root = resolve(import.meta.dirname, '../..');
// WebKit (Safari) : optionnel (--browsers chromium,firefox,webkit) ; il demande des bibliothèques système
// (`sudo npx playwright install-deps webkit`). Les coupures du banc de crash restent sur Chromium et Firefox.
const BROWSERS: Record<string, BrowserType> = { chromium, firefox, webkit };
// Un terminal ouvert depuis VS Code en snap transmet des variables (modules GIO, GTK) qui font charger à
// WebKit des bibliothèques du snap, incompatibles : son processus réseau échoue. WebKit est lancé sans elles.
const SNAP_VARS = ['GIO_MODULE_DIR', 'GTK_PATH', 'GTK_EXE_PREFIX', 'LOCPATH', 'GDK_PIXBUF_MODULE_FILE', 'GSETTINGS_SCHEMA_DIR'];
/**
 * Contexte de navigation : WebKit ne donne OPFS qu'avec un profil persistant (en contexte éphémère, comme
 * en navigation privée, `getDirectory` lève UnknownError) ; on lui ouvre un profil temporaire, supprimé à
 * la fermeture.
 */
async function newContext(name: string, browser: Browser): Promise<BrowserContext> {
  if (name !== 'webkit') return browser.newContext();
  const dir = await mkdtemp(join(tmpdir(), 'neuronedb-webkit-'));
  const ctx = await webkit.launchPersistentContext(dir, launchOptions('webkit'));
  ctx.on('close', () => void rm(dir, { recursive: true, force: true }));
  return ctx;
}
const launchOptions = (name: string) => (name === 'webkit' ? { headless: true, env: Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !SNAP_VARS.includes(k))) as Record<string, string> } : { headless: true });
let failures = 0;
const report = (name: string, ok: boolean, detail = '') => {
  process.stdout.write(`${ok ? 'ok    ' : 'ÉCHEC '} ${name}${detail ? ` : ${detail}` : ''}\n`);
  if (!ok) failures++;
};

// Le point d'entrée principal ne charge jamais la lecture Parquet (elle n'est que dans dist/parquet.js).
const mainEntry = await readFile(join(root, 'dist/index.js'), 'utf8');
report('paquet : dist/index.js sans lecture Parquet', !/hyparquet|parquet\.js|fflate|fzstd/.test(mainEntry));

// Pages servies depuis tests/browser/pages, le paquet depuis dist/.
const server = await createServer({
  root: join(root, 'tests/browser/pages'),
  configFile: false,
  logLevel: 'warn',
  // Isolement entre origines : requis par measureUserAgentSpecificMemory.
  server: { port: 5181, strictPort: true, fs: { allow: [root] }, headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } },
  resolve: { alias: { '/dist/': join(root, 'dist') + '/' } },
  // Fichiers des tests servis tels quels (fetch), sous /parquet/…
  publicDir: join(root, 'tests/fixtures'),
});
await server.listen();
const url = (p: string) => `http://localhost:5181/${p}`;
try {
  for (const name of values.browsers.split(',')) {
    const type = BROWSERS[name]!;
    const browser = await type.launch(launchOptions(name));
    try {
      // 0. Mode partagé entre onglets (tests/browser/shared.ts ; `--only shared` : ces tests seuls ; `--only bulk` : le chargement avec auxiliaires seul).
      if (values.only !== 'bulk') await sharedTests(name, browser, newContext, url, report);
      if (values.only === 'shared') continue;
      // 1. API complète depuis le paquet construit.
      const ctx = await newContext(name, browser);
      const page = await ctx.newPage();
      if (values.only !== 'bulk') {
        await page.goto(url('api.html'));
        await page.waitForFunction(() => (window as unknown as { __result?: unknown }).__result !== undefined, null, { timeout: 60_000 });
        const r = (await page.evaluate(() => (window as unknown as { __result: { ok: boolean; message?: string } }).__result))!;
        report(`${name} : API du paquet`, r.ok, r.message);
      }
      // 1 ter. Chargement en masse avec Workers auxiliaires : mêmes réponses qu'avec bulkWorkers: 0, annulation propre.
      const bw = await ctx.newPage();
      const seen = new Set<string>();
      // Lots écrits par les auxiliaires, par phase du chargement (lus pendant que les Workers vivent)
      const lotsByPhase = new Map<string, number>();
      // Fusions faites par les auxiliaires, par phase : total des compteurs de chaque Worker, et leurs intervalles
      // [début, fin] (le début d'une fusion en cours est lu avec l'heure du Worker) pour compter les fusions simultanées
      const mergedByPhase = new Map<string, Map<number, number>>();
      const spansByPhase = new Map<string, Map<string, [number, number]>>();
      const ids = new Map<unknown, number>();
      let polling = true;
      const poll = (async () => {
        while (polling) {
          const phase = await bw.evaluate(() => (window as unknown as { __phase: string }).__phase).catch(() => '');
          for (const w of bw.workers()) {
            if (!w.url().includes('bulkWorker')) continue;
            if (!ids.has(w)) ids.set(w, ids.size);
            const id = ids.get(w)!;
            const st = await w
              .evaluate(() => {
                const g = self as unknown as { __bulkDone?: number; __bulkMerged?: number; __bulkMerging?: number; __bulkMergeSpans?: [number, number][] };
                return { done: g.__bulkDone ?? 0, merged: g.__bulkMerged ?? 0, merging: g.__bulkMerging ?? 0, spans: g.__bulkMergeSpans ?? [], now: Date.now() };
              })
              .catch(() => null);
            if (st === null) continue;
            if (st.done > (lotsByPhase.get(phase) ?? 0)) lotsByPhase.set(phase, st.done);
            if (!mergedByPhase.has(phase)) mergedByPhase.set(phase, new Map());
            const m = mergedByPhase.get(phase)!;
            m.set(id, Math.max(m.get(id) ?? 0, st.merged));
            if (!spansByPhase.has(phase)) spansByPhase.set(phase, new Map());
            const sp = spansByPhase.get(phase)!;
            for (const [a, b] of st.spans) sp.set(`${id}:${a}`, [a, b]);
            if (process.env.NDB_DEBUG && (st.merging > 0 || st.merged > 0)) process.stdout.write(`  [${phase}] worker ${id} merging=${st.merging} merged=${st.merged} spans=${st.spans.length}\n`);
            if (st.merging > 0) {
              sp.set(`${id}:${st.merging}`, [st.merging, st.now]);
              // Une fusion est en cours : la page des tests d'interruption peut l'interrompre
              if (phase.startsWith('x')) await bw.evaluate(() => ((window as unknown as { __mergeSeen: boolean }).__mergeSeen = true)).catch(() => {});
            }
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      })();
      const mergesOf = (phase: string): number => [...(mergedByPhase.get(phase)?.values() ?? [])].reduce((a, b) => a + b, 0);
      const peakOf = (phase: string): number => {
        const ev: [number, number][] = [];
        for (const [a, b] of spansByPhase.get(phase)?.values() ?? []) ev.push([a, 1], [b, -1]);
        ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]); // à égalité, les fins d'abord
        let cur = 0;
        let peak = 0;
        for (const [, d] of ev) peak = Math.max(peak, (cur += d));
        return peak;
      };
      bw.on('worker', (w) => seen.add(w.url().replace(/^.*\/assets\//, '').replace(/-[\w-]+\.js.*$/, '')));
      await bw.goto(url('bulkworkers.html'));
      await bw.waitForFunction(() => (window as unknown as { __result?: unknown }).__result !== undefined, null, { timeout: 300_000 });
      polling = false;
      await poll;
      const rb = (await bw.evaluate(() => (window as unknown as { __result: { ok: boolean; message?: string } }).__result))!;
      const wrote = (lotsByPhase.get('p2') ?? 0) > 0 && (lotsByPhase.get('c2') ?? 0) > 0;
      report(`${name} : chargement avec auxiliaires`, rb.ok && seen.has('bulkWorker') && wrote, `${rb.message ?? ''} ; lots écrits par un auxiliaire : ${[...lotsByPhase].map(([k, v]) => `${k}=${v}`).join(' ')}`);
      // Paquets fusionnés dans les auxiliaires : aucune fusion sans auxiliaire ni avec un seul, au plus une à la fois jusqu'à 4
      const mergePhases = ['p0', 'p1', 'p2', 'p4', 'c0', 'c1', 'c2', 'c4'].map((k) => `m${k}`);
      const commitAt = (await bw.evaluate(() => (window as unknown as { __commitAt?: Record<string, number> }).__commitAt ?? {}).catch(() => ({}))) as Record<string, number>;
      // Fusions commencées avant le début du commit : elles recouvrent l'écriture (un Worker lit son début avec l'heure de la page)
      const early = (phase: string): number => [...(spansByPhase.get(phase)?.values() ?? []), ...(spansByPhase.get(`${phase}c`)?.values() ?? [])].filter(([start]) => start < (commitAt[phase] ?? 0)).length;
      const counts = mergePhases.map((ph) => `${ph}=${mergesOf(ph)}+${mergesOf(`${ph}c`)}/${Math.max(peakOf(ph), peakOf(`${ph}c`))}/${early(ph)}`).join(' ');
      const mergeOk = ['p', 'c'].every((k) => mergesOf(`m${k}0`) === 0 && mergesOf(`m${k}1`) === 0 && [2, 4].every((w) => mergesOf(`m${k}${w}c`) > 0 && early(`m${k}${w}`) > 0) && [0, 1, 2, 4].every((w) => Math.max(peakOf(`m${k}${w}`), peakOf(`m${k}${w}c`)) <= (w <= 1 ? 0 : Math.min(2, w - 1)))); // fusions de front par défaut (bulkPool.ts)
      report(`${name} : fusions de paquets dans les auxiliaires, commencées pendant l'écriture (fusions écriture+commit/pic simultané/avant commit)`, mergeOk, counts);
      await bw.close();
      // 1 quater. Index déclaré après coup, construit par les auxiliaires : mêmes réponses qu'avec bulkWorkers: 0, et des segments construits par eux
      const iw = await ctx.newPage();
      const indexedByPhase = new Map<string, Map<number, number>>();
      const iwIds = new Map<unknown, number>();
      let iwPolling = true;
      const iwPoll = (async () => {
        while (iwPolling) {
          const phase = await iw.evaluate(() => (window as unknown as { __phase: string }).__phase).catch(() => '');
          for (const w of iw.workers()) {
            if (!w.url().includes('bulkWorker')) continue;
            if (!iwIds.has(w)) iwIds.set(w, iwIds.size);
            const n = await w.evaluate(() => (self as unknown as { __bulkIndexed?: number }).__bulkIndexed ?? 0).catch(() => 0);
            if (!indexedByPhase.has(phase)) indexedByPhase.set(phase, new Map());
            const m = indexedByPhase.get(phase)!;
            m.set(iwIds.get(w)!, Math.max(m.get(iwIds.get(w)!) ?? 0, n));
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      })();
      await iw.goto(url('indexworkers.html'));
      await iw.waitForFunction(() => (window as unknown as { __result?: unknown }).__result !== undefined, null, { timeout: 900_000 });
      iwPolling = false;
      await iwPoll;
      const ri = (await iw.evaluate(() => (window as unknown as { __result: { ok: boolean; message?: string } }).__result))!;
      // Les Workers d'une phase partagent un compteur de segments qu'ils ont indexés : la somme de leurs maxima, par phase
      const indexedIn = (phase: string): number => [...(indexedByPhase.get(phase)?.values() ?? [])].reduce((a, b) => a + b, 0);
      const built = ['p2', 'p4', 'c2', 'c4'].map((ph) => `${ph}=${indexedIn(ph)}`).join(' ');
      // Phases p0 et c0 (sans auxiliaire) : aucun segment indexé ailleurs que dans le moteur ; le compteur d'un Worker terminé avant d'être lu manque : au moins un segment par index (5) avec des auxiliaires
      const indexOk = indexedIn('p0') === 0 && indexedIn('c0') === 0 && ['p2', 'p4', 'c2', 'c4'].every((ph) => indexedIn(ph) >= 5);
      report(`${name} : index construits par les auxiliaires`, ri.ok && indexOk, `${ri.message ?? ''} ; segments indexés par un auxiliaire : ${built}`);
      await iw.close();
      if (values.only === 'bulk') {
        await ctx.close();
        continue;
      }
      // 1 bis. Lecture Parquet depuis le paquet construit (dist/parquet.js).
      const pq = await ctx.newPage();
      await pq.goto(url('parquet.html'));
      await pq.waitForFunction(() => (window as unknown as { __result?: unknown }).__result !== undefined, null, { timeout: 60_000 });
      const rp = (await pq.evaluate(() => (window as unknown as { __result: { ok: boolean; message?: string } }).__result))!;
      report(`${name} : lecture Parquet du paquet`, rp.ok, rp.message);
      await pq.close();
      // 2. Un seul onglet par base.
      const tab = async (): Promise<Page> => {
        const p = await ctx.newPage();
        await p.goto(url('tabs.html'));
        await p.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
        return p;
      };
      const a = await tab();
      const b = await tab();
      type W = { NDB: { open(o: { name: string }): Promise<{ close(): Promise<void>; putMany(c: string, d: unknown[]): Promise<void>; get(c: string, id: string): Promise<unknown> }> }; db?: { close(): Promise<void> } };
      await a.evaluate(async () => {
        const w = window as unknown as W;
        w.db = await w.NDB.open({ name: 'onglets' });
      });
      const refused = await b.evaluate(async () => {
        const t = performance.now();
        try {
          await (window as unknown as W).NDB.open({ name: 'onglets' });
          return 'accepté';
        } catch (e) {
          return `${(e as { code: string }).code}:${Math.round(performance.now() - t)}`;
        }
      });
      const [code, ms] = refused.split(':');
      report(`${name} : second onglet refusé tout de suite`, code === 'BUSY' && Number(ms) < 1000, refused);
      const reopened = await a.evaluate(async () => {
        const w = window as unknown as W;
        await w.db!.close();
        for (let i = 0; i < 10; i++) await (await w.NDB.open({ name: 'onglets' })).close();
        return 'ok';
      });
      report(`${name} : fermetures et réouvertures dans un même onglet`, reopened === 'ok');
      const written = await b.evaluate(async () => {
        const db = await (window as unknown as W).NDB.open({ name: 'onglets' });
        await db.putMany('c', [{ id: 'x', v: 1 }]);
        return 'ok';
      });
      await b.close(); // fermeture brutale, sans close()
      const c = await tab();
      const reread = await c.evaluate(async () => {
        const db = await (window as unknown as W).NDB.open({ name: 'onglets' });
        const d = await db.get('c', 'x');
        await db.close();
        return JSON.stringify(d);
      });
      report(`${name} : reprise après la fermeture brutale d'un onglet`, written === 'ok' && reread === '{"id":"x","v":1}', reread);
      await ctx.close();
      // 4. Mémoire du Worker, sous deux budgets de cache.
      type Step = { totalMiB: number; workerMiB: number; cacheAllocatedMiB?: number };
      type M = { ok: boolean; message?: string; available?: boolean; steps?: Record<string, Step> };
      const runs: Record<string, M> = {};
      // Chromium : le « headless shell » par défaut refuse la mesure ; le nouveau mode sans affichage l'accepte.
      const mbrowser = name === 'chromium' ? await chromium.launch({ headless: true, channel: 'chromium' }) : browser;
      for (const cache of [16, 64]) {
        const mctx = await newContext(name, mbrowser);
        const mp = await mctx.newPage();
        await mp.goto(url(`memory.html?cache=${cache}&edges=${values['memory-edges']}&fiches=${values['memory-fiches']}`));
        await mp.waitForFunction(() => (window as unknown as { __result?: unknown }).__result !== undefined, null, { timeout: 1_800_000, polling: 1000 });
        runs[cache] = (await mp.evaluate(() => (window as unknown as { __result: M }).__result))!;
        await mctx.close();
        if (!runs[cache]!.ok || !runs[cache]!.available) break;
      }
      if (mbrowser !== browser) await mbrowser.close();
      const r16 = runs[16]!;
      if (!r16.ok) report(`${name} : mémoire du Worker`, false, r16.message);
      else if (!r16.available) report(`${name} : mémoire du Worker`, true, 'non mesurée (measureUserAgentSpecificMemory indisponible)');
      else {
        const r64 = runs[64]!;
        const line = (r: M) => Object.entries(r.steps!).map(([k, v]) => `${k} ${v.workerMiB}`).join(', ');
        // Invariants du moteur, sans seuil choisi : cache alloué dans son budget, Worker libéré à la fermeture.
        // Arène au plus du budget, plus la zone de travail des blocs scellés (16 blocs de 64 Kio, environ 1 Mio).
        const bounded = (r: M, cache: number) => r.ok && r.steps!.readAll!.cacheAllocatedMiB! <= cache + 1.01 && r.steps!.closed!.workerMiB === 0;
        report(`${name} : mémoire du Worker, cache de 16 Mio (Mio)`, bounded(r16, 16), line(r16));
        report(`${name} : mémoire du Worker, cache de 64 Mio (Mio)`, bounded(r64, 64), r64.ok ? line(r64) : r64.message);
        memory[name] = { version: browser.version(), headless: name === 'chromium' ? 'channel chromium' : 'défaut', runs };
      }
    } catch (err) {
      report(`${name} : déroulement`, false, String(err));
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
if (values['memory-out'] !== undefined && Object.keys(memory).length > 0) {
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  await writeFile(values['memory-out'], JSON.stringify({ date: new Date().toISOString().slice(0, 10), machine, browsers: memory }, null, 2) + '\n');
  process.stdout.write(`mesures de mémoire : ${values['memory-out']}\n`);
}
// 3. Coupures courtes du banc de crash.
const crashBrowsers = values.browsers.split(',').filter((b) => b !== 'webkit').join(',');
if (crashBrowsers !== '' && values.only !== 'shared' && values.only !== 'bulk') {
  const crash = spawnSync('npx', ['tsx', 'bench/crash-run.ts', '--browsers', crashBrowsers, '--kills', values.kills, '--no-save'], { cwd: root, encoding: 'utf8' });
  for (const line of (crash.stdout ?? '').split('\n')) if (/coupure/.test(line)) process.stdout.write(`       ${line}\n`);
  report(`coupures (${values.kills} par navigateur et par mode de clé)`, crash.status === 0, crash.status === 0 ? '' : (crash.stderr ?? '').slice(-500));
}
process.stdout.write(failures === 0 ? 'tous les tests navigateur passent\n' : `${failures} échec(s)\n`);
process.exit(failures === 0 ? 0 : 1);
