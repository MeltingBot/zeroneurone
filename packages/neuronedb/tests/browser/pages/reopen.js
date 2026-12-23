// Reproduction : fermer puis rouvrir une base chiffrée, puis quelques sauts d'adjacent, en boucle
// (le Q3 « à froid » du banc). reopen.html?edges=<n>&loops=<n>. Un chien de garde note l'étape qui
// ne rend pas la main en 30 s.
import { NeuroneDB } from '/dist/index.js';

const p = new URLSearchParams(location.search);
const EDGES = Number(p.get('edges') ?? 200_000);
const LOOPS = Number(p.get('loops') ?? 40);
const key = crypto.getRandomValues(new Uint8Array(32));
const name = `reouverture-${Date.now()}`;
const log = [];
let step = 'début';
const watch = async (what, f) => {
  step = what;
  const t0 = performance.now();
  let timer;
  const out = await Promise.race([f(), new Promise((_, no) => (timer = setTimeout(() => no(new Error(`bloqué : ${what} (plus de 30 s)`)), 30_000)))]);
  clearTimeout(timer);
  return { out, ms: performance.now() - t0 };
};
try {
  let db = (await watch('open initial', () => NeuroneDB.open({ name, key }))).out;
  await db.ensureCollection('c', { edges: { from: 'from', to: 'to', at: 'at' } });
  const l = await db.bulkLoad('c', { edges: { from: 'from', to: 'to', at: 'at' } });
  for (let i = 0; i < EDGES; i += 20_000) await l.add(Array.from({ length: 20_000 }, (_, k) => ({ id: `e${i + k}`, from: `n${((i + k) * 7919) % 50_000}`, to: `n${((i + k) * 104729) % 50_000}`, at: 1000 * (i + k) })));
  await (await watch('commit', () => l.commit())).out;
  for (let k = 0; k < LOOPS; k++) {
    const c = await watch(`close ${k}`, () => db.close());
    const o = await watch(`open ${k}`, () => NeuroneDB.open({ name, key }));
    db = o.out;
    let frontier = [`n${(k * 31) % 50_000}`];
    const q = await watch(`adjacent ${k}`, async () => {
      for (let hop = 0; hop < 3; hop++) frontier = [...new Set((await db.adjacent('c', frontier.slice(0, 2000))).map(([, v]) => v))];
    });
    log.push({ k, closeMs: Math.round(c.ms), openMs: Math.round(o.ms), adjacentMs: Math.round(q.ms) });
  }
  await db.close();
  await NeuroneDB.delete(name);
  window.__result = { ok: true, log };
} catch (e) {
  window.__result = { ok: false, step, message: String(e), log };
}
