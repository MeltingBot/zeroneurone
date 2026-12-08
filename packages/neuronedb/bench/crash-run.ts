// Pilote du banc de crash du moteur : npm run bench:crash -- --browsers chromium,firefox [--kills 6] [--label x]
// Pour chaque navigateur, avec clé puis sans : base initiale, puis écritures (putMany, deleteMany,
// vidages et compactions par niveaux, compaction complète de temps en temps). Le pilote coupe après
// un nombre aléatoire d'opérations annoncées et un délai aléatoire : soit SIGKILL du navigateur, soit
// fermeture de l'onglet. À la réouverture, la base doit être exactement dans l'état d'après un préfixe
// des opérations au moins aussi long que ce qui a été annoncé (ni opération annoncée perdue, ni état
// intermédiaire). Écrit bench/results/<date>-crash-<navigateur>[-label].json.

import { execFileSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, firefox, type BrowserContext, type BrowserType } from 'playwright';
import { createServer } from 'vite';
import { createRng, randInt } from '../generator/rng';

const { values } = parseArgs({
  options: {
    browsers: { type: 'string', default: 'chromium' },
    kills: { type: 'string', default: '6' },
    label: { type: 'string', default: '' },
    // sigkill, onglet, ou les deux au hasard.
    how: { type: 'string', default: 'both' },
    // Tests automatisés (npm run test:browser) : n'écrit pas de résultats.
    'no-save': { type: 'boolean', default: false },
  },
});
if (!/^[a-z0-9-]*$/.test(values.label)) throw new Error(`Libellé invalide (a-z, 0-9, -) : ${values.label}`);
const suffix = values.label === '' ? '' : `-${values.label}`;
const BROWSERS: Record<string, BrowserType> = { chromium, firefox };
const root = resolve(import.meta.dirname, '..');
const resultsDir = join(root, 'bench', 'results');
const profilesDir = join(root, 'data', '.profiles');
const date = new Date().toISOString().slice(0, 10);
const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
const URL_ = 'http://localhost:5179/bench/crash.html';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pids = (profile: string): number[] => {
  try {
    return execFileSync('pgrep', ['-f', '--', profile], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
};

const launch = (type: BrowserType, profile: string): Promise<BrowserContext> => type.launchPersistentContext(profile, { headless: true });

/** Écrit jusqu'à la coupure ; rend le nombre d'opérations annoncées et la façon de couper. */
async function writeAndKill(type: BrowserType, name: string, profile: string, key: number, start: number, rng: () => number): Promise<{ acked: number; how: string; ms: number }> {
  const ctx = await launch(type, profile);
  const page = await ctx.newPage();
  const target = start + 1 + randInt(rng, 25);
  const delay = randInt(rng, 400);
  const pick = randInt(rng, 2) === 0 ? 'sigkill' : 'onglet';
  const how = values.how === 'both' ? pick : values.how;
  let acked = start;
  let error: string | null = null;
  const t0 = Date.now();
  const done = new Promise<void>((resolveDone) => {
    page.on('console', (m) => {
      const text = m.text();
      if (text.startsWith('[crash] erreur')) (error = text), resolveDone();
      const hit = /^\[crash\] ack (\d+)$/.exec(text);
      if (hit === null) return;
      acked = Number(hit[1]) + 1;
      if (acked === target) setTimeout(resolveDone, delay);
    });
  });
  page.on('pageerror', (err) => process.stderr.write(`${name} erreur de page : ${err.message}\n`));
  await page.goto(`${URL_}?mode=write&key=${key}&start=${start}`);
  await Promise.race([done, sleep(300_000)]);
  // Les annonces arrivent après la validation : `acked` est sûr au moment de la coupure.
  const at = acked;
  if (how === 'sigkill') {
    for (const pid of pids(profile)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // déjà mort
      }
    }
    for (let i = 0; i < 100 && pids(profile).length > 0; i++) await sleep(100);
    await ctx.close().catch(() => {});
  } else {
    await page.close({ runBeforeUnload: false }).catch(() => {});
    await ctx.close().catch(() => {});
  }
  if (error !== null) throw new Error(`${name} : ${error}`);
  return { acked: at, how, ms: Date.now() - t0 };
}

async function check(type: BrowserType, name: string, profile: string, key: number, acked: number): Promise<{ pass: boolean; prefix?: number; [k: string]: unknown }> {
  const ctx = await launch(type, profile);
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.text().startsWith('[crash] erreur')) process.stdout.write(`${name} ${m.text()}\n`);
  });
  await page.goto(`${URL_}?mode=check&key=${key}&acked=${acked}`);
  await page.waitForFunction(() => window.__crashResult !== undefined, null, { timeout: 300_000, polling: 500 });
  const outcome = (await page.evaluate(() => window.__crashResult))!;
  await ctx.close();
  if (!outcome.ok) return { pass: false, reason: outcome.message };
  return outcome.result as { pass: boolean; prefix?: number };
}

const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'warn' });
await server.listen();
await mkdir(resultsDir, { recursive: true });
let failures = 0;
try {
  for (const name of values.browsers.split(',')) {
    const type = BROWSERS[name];
    if (type === undefined) throw new Error(`Navigateur inconnu : ${name}`);
    const out: Record<string, unknown> = { date, machine, browser: { name, version: (await (await type.launch()).version()) } };
    for (const key of [1, 0]) {
      const profile = join(profilesDir, `${name}-crash-${key ? 'cle' : 'clair'}`);
      await rm(profile, { recursive: true, force: true });
      const rng = createRng('crash-run', `${name}-${key}`);
      const rounds = [];
      let state = 0;
      for (let k = 0; k < Number(values.kills); k++) {
        const w = await writeAndKill(type, name, profile, key, state, rng);
        const r = await check(type, name, profile, key, w.acked);
        rounds.push({ ...w, ...r });
        const label = `${name} ${key ? 'clé' : 'clair'} coupure ${k + 1} (${w.how}, après ${w.acked} opérations)`;
        process.stdout.write(`${label} : ${r.pass ? `ok, état ${r.prefix} (+${r.ahead})` : `ÉCHEC ${JSON.stringify(r)}`}\n`);
        if (!r.pass) {
          failures++;
          process.stdout.write(`profil gardé pour examen : ${profile}\n`);
          break;
        }
        state = r.prefix!;
      }
      out[key ? 'cle' : 'clair'] = rounds;
      if (rounds.every((r) => r.pass)) await rm(profile, { recursive: true, force: true });
    }
    if (!values['no-save']) {
      const file = join(resultsDir, `${date}-crash-${name}${suffix}.json`);
      await writeFile(file, JSON.stringify(out, null, 2) + '\n');
      process.stdout.write(`résultats : ${file}\n`);
    }
  }
} finally {
  await server.close();
}
process.exit(failures === 0 ? 0 : 1);
