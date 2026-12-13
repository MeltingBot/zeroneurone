// Index déclaré après coup, construit par des Workers auxiliaires (bulkWorkers) depuis le paquet construit :
// mêmes réponses qu'avec bulkWorkers: 0 (champ, points avec et sans where, texte, morceaux de mots), en clair
// et chiffré, sur plusieurs segments avec versions masquées et suppressions ; progression monotone jusqu'au
// total. run.ts compte, pendant que les Workers vivent, les segments dont un auxiliaire a construit l'index
// (self.__bulkIndexed) : sans eux, l'égalité des réponses ne prouverait rien.
import { NeuroneDB } from '/dist/index.js';

const check = (cond, what) => {
  if (!cond) throw new Error(`échec : ${what}`);
};
const DOCS = 150_000;
const timings = [];
window.__phase = '';

const doc = (i) => ({
  id: `d${String((i * 7919) % DOCS).padStart(7, '0')}`,
  tag: ['a', 'b', 'c', 'd'][i % 4],
  city: ['Paris', 'Lyon', 'Évry', 'Nîmes', 'Lille', 'Brest'][i % 6],
  x: (i * 37) % 1000,
  y: (i * 91) % 1000,
  text: `fiche ${i} lot ${i % 13} ${['pomme', 'poire', 'cerise'][i % 3]}`,
});

async function files(name) {
  const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('neuronedb')).getDirectoryHandle(name);
  const out = [];
  for await (const [n] of dir) out.push(n);
  return out;
}

async function run(name, key, workers) {
  window.__phase = `${key ? 'c' : 'p'}${workers}`;
  const db = await NeuroneDB.open({ name, ...(key ? { key } : {}), bulkWorkers: workers, bulkChunkDocs: 10_000, mergeMaxDocs: 40_000 });
  const l = await db.bulkLoad('c');
  for (let i = 0; i < DOCS; i += 5000) await l.add(Array.from({ length: 5000 }, (_, k) => doc(i + k)));
  await l.commit();
  // Versions masquées et suppressions dans les segments
  await db.putMany('c', Array.from({ length: 4000 }, (_, k) => ({ ...doc(k * 37), tag: 'z', text: `réécrit ${k}` })));
  await db.deleteMany('c', Array.from({ length: 3000 }, (_, k) => doc(k * 41 + 5).id));
  await db.flush();
  const segments = (await db.stats()).collections.c.segments;
  check(segments >= 3, `plusieurs segments : ${segments}`);
  const out = [];
  const progress = [];
  const t0 = performance.now();
  const step = async (label, fn) => {
    const seen = [];
    let total = -1;
    const t = performance.now();
    await fn((p) => {
      if (p.step === 'build') (total = p.total), seen.push(p.done);
    });
    timings.push(`${key ? 'chiffré' : 'clair'} ${workers} aux. ${label} : ${Math.round(performance.now() - t)} ms`);
    check(seen.length > 0 && seen[0] === 0 && seen.at(-1) === total, `progression de 0 au total (${label}, ${workers})`);
    check(seen.every((v, i) => i === 0 || v >= seen[i - 1]), `progression monotone (${label}, ${workers})`);
    progress.push(total);
  };
  await step('champ', (onProgress) => db.ensureIndex('c', 'tag', { onProgress }));
  await step('points', (onProgress) => db.ensurePointIndex('c', 'pos', { x: 'x', y: 'y', onProgress }));
  await step('points where', (onProgress) => db.ensurePointIndex('c', 'posa', { x: 'x', y: 'y', where: { path: 'tag', equals: 'a' }, onProgress }));
  await step('texte', (onProgress) => db.ensureTextIndex('c', 'txt', ['text', 'city'], { onProgress }));
  await step('morceaux de mots', (onProgress) => db.ensureNgramIndex('c', 'city', { fold: true, onProgress }));
  timings.push(`${key ? 'chiffré' : 'clair'} ${workers} aux. 5 index : ${Math.round(performance.now() - t0)} ms`);
  const rect = { minX: 100, maxX: 600, minY: 50, maxY: 800 };
  out.push(JSON.stringify(progress));
  out.push(await db.count('c', { where: { tag: 'a' } }));
  out.push((await db.count('c', { where: { tag: 'z' } })));
  const box = (await db.inBox('c', 'pos', rect, { limit: 100_000 })).docs.map((d) => d.id).sort();
  out.push(box.join());
  out.push((await db.inBox('c', 'posa', rect, { limit: 100_000 })).docs.map((d) => d.id).sort().join());
  out.push(Array.from((await db.gridCount('c', 'pos', { minX: 0, maxX: 1000, minY: 0, maxY: 1000 }, { cols: 5, rows: 5 })).counts).join());
  out.push((await db.search('c', 'txt', 'pomme lyon', { limit: 1000 })).docs.map((d) => d.id).sort().join());
  out.push((await db.search('c', 'txt', 'réécrit', { limit: 1000 })).docs.length);
  const digest = out.join('|');
  await db.close();
  const nfiles = (await files(name)).length;
  // Réouverture : les index construits se relisent
  const again = await NeuroneDB.open({ name, ...(key ? { key } : {}), bulkWorkers: workers });
  check((await again.inBox('c', 'pos', rect, { limit: 100_000 })).docs.length === box.length, `réouverture : mêmes points (${name})`);
  await again.close();
  await NeuroneDB.delete(name);
  return { digest, nfiles, segments };
}

try {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const t = Date.now();
  for (const k of [null, key]) {
    const tag = k ? 'chiffré' : 'clair';
    const ref = await run(`iw0-${t}-${k ? 'c' : 'p'}`, k, 0);
    for (const w of [2, 4]) {
      const got = await run(`iw${w}-${t}-${k ? 'c' : 'p'}`, k, w);
      check(got.digest === ref.digest, `mêmes réponses avec ${w} auxiliaire(s) et sans (${tag})`);
      check(got.nfiles === ref.nfiles, `mêmes fichiers (${tag}, ${w} aux.) : ${ref.nfiles} / ${got.nfiles}`);
      check(got.segments === ref.segments, `mêmes segments (${tag}, ${w} aux.)`);
    }
  }
  window.__phase = '';
  window.__result = { ok: true, message: timings.join(' ; ') };
} catch (e) {
  window.__result = { ok: false, message: String(e?.message ?? e) };
}
