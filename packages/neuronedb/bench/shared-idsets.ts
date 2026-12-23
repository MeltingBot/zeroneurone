// Mémoire du Worker selon le nombre d'ensembles d'ids gardés (mode partagé : 16 par onglet, 64 au total),
// dans Chromium (paquet construit : `npm run build` d'abord). Quatre onglets ouvrent la base en mode
// partagé (un meneur, trois suiveurs) et gardent 16 ensembles chacun ; mesure dans l'onglet meneur,
// à qui appartient le Worker, puis après la fermeture des suiveurs (leurs ensembles libérés).
//   npx tsx bench/shared-idsets.ts [--docs 200000] [--sizes 10000,100000] [--out bench/results/….json]
import { writeFile } from 'node:fs/promises';
import { cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const { values } = parseArgs({ options: { docs: { type: 'string', default: '200000' }, sizes: { type: 'string', default: '10000,100000' }, out: { type: 'string' } } });
const root = resolve(import.meta.dirname, '..');
const server = await createServer({
  root: join(root, 'tests/browser/pages'),
  configFile: false,
  logLevel: 'warn',
  server: { port: 5182, strictPort: true, fs: { allow: [root] }, headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } },
  resolve: { alias: { '/dist/': join(root, 'dist') + '/' } },
});
await server.listen();
const runs: unknown[] = [];
try {
  // Le « headless shell » par défaut refuse la mesure ; le nouveau mode sans affichage l'accepte.
  const browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--js-flags=--expose-gc'] });
  try {
    const docs = Number(values.docs);
    for (const size of values.sizes.split(',').map(Number)) {
      const ctx = await browser.newContext();
      const pages = [];
      for (let k = 0; k < 4; k++) {
        const p = await ctx.newPage();
        await p.goto('http://localhost:5182/idsets.html');
        await p.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
        pages.push(p);
      }
      type Api = { api: { available(): boolean; open(n: string): Promise<string>; load(d: number): Promise<void>; makeSets(f: number, c: number, s: number, d: number): Promise<void>; measure(): Promise<number>; close(): Promise<void> } };
      const leader = pages[0]!;
      if (!(await leader.evaluate(() => (window as unknown as Api).api.available()))) throw new Error('mesure de mémoire indisponible');
      const name = `idsets-${size}`;
      const roles: string[] = [];
      for (const p of pages) roles.push(await p.evaluate((n) => (window as unknown as Api).api.open(n), name));
      await leader.evaluate((d) => (window as unknown as Api).api.load(d), docs);
      const workerMiB: Record<string, number> = { base: await leader.evaluate(() => (window as unknown as Api).api.measure()) };
      for (let k = 0; k < 4; k++) {
        await pages[k]!.evaluate(([f, c, s, d]) => (window as unknown as Api).api.makeSets(f!, c!, s!, d!), [k * 16, 16, size, docs]);
        workerMiB[`sets${(k + 1) * 16}`] = await leader.evaluate(() => (window as unknown as Api).api.measure());
      }
      for (const p of pages.slice(1)) await p.evaluate(() => (window as unknown as Api).api.close());
      workerMiB.followersClosed = await leader.evaluate(() => (window as unknown as Api).api.measure());
      const r = { docs, size, roles, workerMiB };
      process.stdout.write(`${JSON.stringify(r)}\n`);
      runs.push(r);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
if (values.out !== undefined) {
  const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
  await writeFile(values.out, JSON.stringify({ date: new Date().toISOString().slice(0, 10), browser: `chromium ${chromium.name()}`, machine, runs }, null, 2) + '\n');
}
