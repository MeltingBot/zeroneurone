// Pilote du banc des écritures courantes : npm run bench:ops -- --browsers chromium,firefox [--label x]
// Un profil neuf par (navigateur, moteur), supprimé ensuite. Écrit bench/results/<date>-ops-<navigateur>[-label].json.

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, firefox, type BrowserType } from 'playwright';
import { createServer } from 'vite';

const { values } = parseArgs({
  options: {
    browsers: { type: 'string', default: 'chromium' },
    engines: { type: 'string', default: 'neuronedb,neuronedb-key,dexie,dexie-aes,dexie-aes-strict' },
    label: { type: 'string', default: '' },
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

const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'warn' });
await server.listen();
await mkdir(resultsDir, { recursive: true });
try {
  for (const name of values.browsers.split(',')) {
    const type = BROWSERS[name];
    if (type === undefined) throw new Error(`Navigateur inconnu : ${name}`);
    const b = await type.launch();
    const version = b.version();
    await b.close();
    const out: Record<string, unknown> = { date, machine, browser: { name, version }, engines: {} };
    for (const engine of values.engines.split(',')) {
      const profile = join(profilesDir, `${name}-ops-${engine}`);
      await rm(profile, { recursive: true, force: true });
      const ctx = await type.launchPersistentContext(profile, { headless: true });
      const page = await ctx.newPage();
      page.on('console', (m) => {
        if (m.text().startsWith('[ops]')) process.stdout.write(`${name} ${engine} ${m.text().slice(6)}\n`);
      });
      page.on('pageerror', (err) => process.stderr.write(`${name} erreur de page : ${err.message}\n`));
      await page.goto(`http://localhost:5179/bench/ops.html?engine=${engine}`);
      await page.waitForFunction(() => window.__opsResult !== undefined, null, { timeout: 600_000, polling: 500 });
      const r = (await page.evaluate(() => window.__opsResult))!;
      await ctx.close();
      await rm(profile, { recursive: true, force: true });
      if (!r.ok) throw new Error(`${name} ${engine} : ${r.message}`);
      (out.engines as Record<string, unknown>)[engine] = r.result;
    }
    const file = join(resultsDir, `${date}-ops-${name}${suffix}.json`);
    await writeFile(file, JSON.stringify(out, null, 2) + '\n');
    process.stdout.write(`résultats : ${file}\n`);
  }
} finally {
  await server.close();
}
process.exit(0);
