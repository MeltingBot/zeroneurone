// Pilote du banc de la récupération dans le navigateur :
// npm run bench:recover -- --browsers chromium,firefox [--elements 1000000] [--label x]
// Un profil neuf par navigateur, supprimé ensuite. Écrit bench/results/<date>-recover-<navigateur>-<n>[-label].json.

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, firefox, type BrowserType } from 'playwright';
import { createServer } from 'vite';

const { values } = parseArgs({
  options: {
    browsers: { type: 'string', default: 'chromium' },
    elements: { type: 'string', default: '1000000' },
    label: { type: 'string', default: '' },
  },
});
if (!/^[a-z0-9-]*$/.test(values.label)) throw new Error(`Libellé invalide (a-z, 0-9, -) : ${values.label}`);
if (!/^\d+$/.test(values.elements)) throw new Error(`Nombre d'éléments invalide : ${values.elements}`);
const suffix = values.label === '' ? '' : `-${values.label}`;
const BROWSERS: Record<string, BrowserType> = { chromium, firefox };
const root = resolve(import.meta.dirname, '..');
const resultsDir = join(root, 'bench', 'results');
const profilesDir = join(root, 'data', '.profiles');
const date = new Date().toISOString().slice(0, 10);
const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };

const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'warn' });
await server.listen();
await mkdir(resultsDir, { recursive: true });
try {
  for (const name of values.browsers.split(',')) {
    const type = BROWSERS[name];
    if (type === undefined) throw new Error(`Navigateur inconnu : ${name}`);
    const profile = join(profilesDir, `${name}-recover`);
    await rm(profile, { recursive: true, force: true });
    const ctx = await type.launchPersistentContext(profile, { headless: true });
    const version = ctx.browser()?.version() ?? 'inconnue';
    const page = await ctx.newPage();
    page.on('console', (m) => {
      if (m.text().startsWith('[recover]')) process.stdout.write(`${name} ${m.text().slice(10)}\n`);
    });
    page.on('pageerror', (err) => process.stderr.write(`${name} erreur de page : ${err.message}\n`));
    await page.goto(`http://localhost:5179/bench/recover.html?elements=${values.elements}`);
    await page.waitForFunction(() => window.__recoverResult !== undefined, null, { timeout: 3_600_000, polling: 1000 });
    const r = (await page.evaluate(() => window.__recoverResult))!;
    await ctx.close();
    await rm(profile, { recursive: true, force: true });
    if (!r.ok) throw new Error(`${name} : ${r.message}`);
    const file = join(resultsDir, `${date}-recover-${name}-${values.elements}${suffix}.json`);
    await writeFile(file, JSON.stringify({
      date, machine, browser: { name, version },
      notes: [
        'Base chiffrée chargée en masse, puis copie brute, et récupération d\'une copie par cas, dans le Worker de NeuroneDB.',
        'Un octet inversé à la position 40 du fichier visé de chaque segment (son premier bloc ; masks : ses masques), comme bench/recover.ts.',
      ],
      result: r.result,
    }, null, 2) + '\n');
    process.stdout.write(`résultats : ${file}\n`);
  }
} finally {
  await server.close();
}
process.exit(0);
