// Pilote des bancs P0 : npm run bench -- --size small --engines sqlite,dexie --browsers chromium,firefox [--label simd]
// Écrit un fichier par (taille, moteur, navigateur) dans bench/results/, plus une comparaison des moteurs.
// `--label` s'ajoute aux noms de fichiers, pour ne pas écraser un passage du même jour.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, firefox, type BrowserType } from 'playwright';
import { createServer } from 'vite';
import type { BenchResult } from './worker';

const { values } = parseArgs({
  options: {
    size: { type: 'string', default: 'small' },
    engines: { type: 'string', default: 'sqlite,dexie' },
    browsers: { type: 'string', default: 'chromium' },
    runs: { type: 'string', default: '20' },
    budget: { type: 'string', default: '120' },
    // Rejoue requêtes et opérations sur les bases déjà importées ; garde les mesures d'import existantes.
    reuse: { type: 'boolean', default: false },
    label: { type: 'string', default: '' },
    // Moteurs « *-paged » : budgets du cache en Mio (ex. 16,64,256). La base est importée au premier
    // budget, puis réutilisée pour les suivants.
    cache: { type: 'string', default: '' },
    // Moteurs « *-paged » : tailles de bloc en Kio (ex. 64,256). Chaque taille demande son propre import.
    block: { type: 'string', default: '' },
    // Supprime le profil du navigateur (et donc la base) une fois le moteur mesuré.
    cleanup: { type: 'boolean', default: false },
    // Moteurs « neuronedb* » : segments supplémentaires après l'import (appels réels réécrits à
    // l'identique puis vidés), pour mesurer les parcours sur plusieurs segments et des masques.
    segments: { type: 'string', default: '0' },
  },
});
if (!/^[a-z0-9-]*$/.test(values.label)) throw new Error(`Libellé invalide (a-z, 0-9, -) : ${values.label}`);
const suffix = values.label === '' ? '' : `-${values.label}`;

const BROWSERS: Record<string, BrowserType> = { chromium, firefox };
const root = resolve(import.meta.dirname, '..');
const resultsDir = join(root, 'bench', 'results');
const profilesDir = join(root, 'data', '.profiles');
const date = new Date().toISOString().slice(0, 10);
const machine = {
  cpu: cpus()[0]?.model ?? 'inconnu',
  cores: cpus().length,
  memoryGiB: Math.round(totalmem() / 2 ** 30),
  os: `${platform()} ${release()}`,
  node: process.version,
};

const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'warn' });
await server.listen();
await mkdir(resultsDir, { recursive: true });

try {
  for (const browserName of values.browsers.split(',')) {
    const type = BROWSERS[browserName];
    if (type === undefined) throw new Error(`Navigateur inconnu : ${browserName}`);
    const probe = await type.launch();
    const browserVersion = probe.version();
    await probe.close();

    const byEngine = new Map<string, BenchResult>();
    const caches = values.cache === '' ? [null] : values.cache.split(',').map(Number);
    const blocks = values.block === '' ? [null] : values.block.split(',').map(Number);
    // Budgets et tailles de bloc ne s'appliquent qu'aux moteurs paginés ; les autres tournent une fois.
    // Une base par (moteur, taille de bloc), réutilisée pour chaque budget.
    const plan = values.engines.split(',').flatMap((e) =>
      (e.endsWith('-paged') ? blocks : [null]).flatMap((blk) => {
        const list = e.endsWith('-paged') ? caches : [null];
        return list.map((c, i) => [e, blk, c, i, list.length] as const);
      }),
    );
    for (const [engine, block, cache, ci, ncache] of plan) {
      // Profil persistant et neuf : OPFS et IndexedDB sur disque, comme pour un utilisateur.
      const base = block === null ? engine : `${engine}-b${block}`;
      const profile = join(profilesDir, `${browserName}-${base}`);
      const reuse = values.reuse || ci > 0;
      const tag = cache === null ? base : `${base}-c${cache}`;
      if (!reuse) await rm(profile, { recursive: true, force: true });
      const ctx = await type.launchPersistentContext(profile, { headless: true });
      const page = await ctx.newPage();
      page.on('console', (m) => {
        if (m.text().startsWith('[bench]')) process.stdout.write(`${browserName} ${m.text()}\n`);
      });
      page.on('pageerror', (err) => process.stderr.write(`${browserName} erreur de page : ${err.message}\n`));
      const url = `http://localhost:5179/bench/index.html?engine=${engine}&size=${values.size}&runs=${values.runs}&budget=${Number(values.budget) * 1000}${reuse ? '&reuse=1' : ''}${cache === null ? '' : `&cache=${cache}`}${block === null ? '' : `&block=${block}`}${values.segments === '0' ? '' : `&segments=${Number(values.segments)}`}`;
      let outcome: NonNullable<Window['__benchResult']>;
      try {
        await page.goto(url);
        await page.waitForFunction(() => window.__benchResult !== undefined, null, { timeout: 0, polling: 1000 });
        outcome = (await page.evaluate(() => window.__benchResult))!;
      } catch (err) {
        // Onglet ou navigateur tombé (mémoire, par exemple) : on le note et on passe au moteur suivant.
        outcome = { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
      await ctx.close().catch(() => {});
      if (!outcome.ok) {
        const file = join(resultsDir, `${date}-${values.size}-${tag}-${browserName}${suffix}-echec.json`);
        await writeFile(file, JSON.stringify({ date, browser: { name: browserName, version: browserVersion }, machine, engine, ...outcome }, null, 2) + '\n');
        process.stdout.write(`échec : ${tag} sur ${browserName} : ${outcome.message}\n`);
        if (values.cleanup && ci === ncache - 1) await rm(profile, { recursive: true, force: true });
        continue;
      }

      byEngine.set(tag, outcome.result);
      const fileOf = (t: string) => join(resultsDir, `${date}-${values.size}-${t}-${browserName}${suffix}.json`);
      const file = fileOf(tag);
      let record: Record<string, unknown> = { date, browser: { name: browserName, version: browserVersion }, machine, cacheMiB: cache, blockKiB: block, ...outcome.result };
      if (reuse) {
        // Les mesures d'import viennent du passage qui a créé la base ; seules requêtes et opérations sont remplacées.
        const previous = JSON.parse(await readFile(values.reuse ? file : fileOf(`${base}-c${caches[0]}`), 'utf8')) as Record<string, unknown>;
        record = { ...previous, cacheMiB: cache, blockKiB: block, engine: outcome.result.engine, queries: outcome.result.queries, ops: outcome.result.ops, queriesReplayedOn: date, queriesBrowserVersion: browserVersion };
      }
      await writeFile(file, JSON.stringify(record, null, 2) + '\n');
      process.stdout.write(`résultats : ${file}\n`);
      if (values.cleanup && ci === ncache - 1) await rm(profile, { recursive: true, force: true });
    }

    if (byEngine.size > 1 || [...byEngine.values()].some((r) => r.queries.some((q) => q.variant !== undefined))) {
      const [first, ...others] = [...byEngine];
      // Mesures appariées par requête et libellé : les suites peuvent différer d'un moteur à l'autre,
      // et la variante « noyau » doit donner les mêmes résultats que l'algorithme commun de référence.
      const key = (q: { query: string; label: string }) => `${q.query}|${q.label}`;
      const reference = new Map(first![1].queries.filter((q) => q.variant === undefined).map((q) => [key(q), q]));
      const mismatches: { query: string; label: string; variant?: string; engine: string; cases: number[] }[] = [];
      for (const [name, res] of [first!, ...others]) {
        for (const q of res.queries) {
          const ref = reference.get(key(q));
          if (ref === undefined || ref === q) continue;
          const cases = q.hashes.flatMap((h, i) => (ref.hashes[i] !== undefined && ref.hashes[i] !== h ? [i] : []));
          if (cases.length > 0) mismatches.push({ query: q.query, label: q.label, variant: q.variant, engine: name, cases });
        }
      }
      const file = join(resultsDir, `${date}-${values.size}-${browserName}-comparaison${suffix}.json`);
      await writeFile(file, JSON.stringify({ date, reference: first![0], mismatches }, null, 2) + '\n');
      process.stdout.write(
        mismatches.length === 0
          ? `${browserName} : mêmes résultats pour tous les moteurs\n`
          : `${browserName} : résultats différents : ${JSON.stringify(mismatches)}\n`,
      );
    }
  }
} finally {
  await server.close();
}
// Le serveur Vite peut garder des poignées ouvertes : on sort explicitement.
process.exit(0);
