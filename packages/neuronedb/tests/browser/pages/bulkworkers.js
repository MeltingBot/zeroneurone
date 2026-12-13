// Chargement en masse avec Workers auxiliaires (bulkWorkers) depuis le paquet construit : mêmes réponses
// qu'avec bulkWorkers: 0, en clair et chiffré, annulation propre, réouverture sans fichier orphelin.
import { NeuroneDB } from '/dist/index.js';

const check = (cond, what) => {
  if (!cond) throw new Error(`échec : ${what}`);
};
const DOCS = 60_000;
let TOTAL = DOCS;
const timings = [];
// Phase en cours, lue par run.ts pour compter les lots écrits par les auxiliaires (Worker.evaluate)
window.__phase = '';
const edge = (i) => ({ id: `e${String((i * 7919) % TOTAL).padStart(6, '0')}`, from: `n${i % 997}`, to: `n${(i * 31) % 991}`, at: 1_000 + (i % 5000), label: `lien ${i % 40}`, n: i });

async function files(name) {
  const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('neuronedb')).getDirectoryHandle(name);
  const out = [];
  for await (const [n] of dir) out.push(n);
  return out;
}

async function run(name, key, workers) {
  window.__phase = `${key ? 'c' : 'p'}${workers}`;
  const db = await NeuroneDB.open({ name, ...(key ? { key } : {}), bulkWorkers: workers, bulkChunkDocs: 10_000 });
  const t0 = performance.now();
  const l = await db.bulkLoad('c', { edges: { from: 'from', to: 'to', at: 'at' } });
  for (let i = 0; i < DOCS; i += 5000) await l.add(Array.from({ length: 5000 }, (_, k) => edge(i + k)));
  await l.commit();
  timings.push(`${key ? 'chiffré' : 'clair'} ${workers} aux. ${DOCS} docs : ${Math.round(performance.now() - t0)} ms`);
  const digest = async () => {
    const out = [(await db.stats()).collections.c.docs];
    for (const i of [0, 17, 4242, 59_999]) out.push(JSON.stringify(Object.entries(await db.get('c', edge(i).id) ?? {}).sort()));
    out.push(JSON.stringify((await db.adjacent('c', ['n3', 'n8', 'n41'], [-Infinity, Infinity])) ?? null));
    return out.join('|');
  };
  const first = await digest();
  await db.close();
  const nfiles = (await files(name)).length;
  const again = await NeuroneDB.open({ name, ...(key ? { key } : {}), bulkWorkers: workers });
  const second = await (async () => {
    const out = [(await again.stats()).collections.c.docs];
    for (const i of [0, 17, 4242, 59_999]) out.push(JSON.stringify(Object.entries(await again.get('c', edge(i).id) ?? {}).sort()));
    out.push(JSON.stringify((await again.adjacent('c', ['n3', 'n8', 'n41'], [-Infinity, Infinity])) ?? null));
    return out.join('|');
  })();
  check(first === second, `réouverture identique (${name})`);
  await again.close();
  await NeuroneDB.delete(name);
  return { digest: first, nfiles };
}

// Chargement interrompu : abort (avec accusé) ou close sans commit ; fichiers restants après réouverture
async function interrupted(name, key, workers, how) {
  window.__phase = `${key ? 'c' : 'p'}${workers}-${how}`;
  const opts = { name, ...(key ? { key } : {}), bulkWorkers: workers, bulkChunkDocs: 5_000 };
  const db = await NeuroneDB.open(opts);
  const l = await db.bulkLoad('c', { edges: { from: 'from', to: 'to', at: 'at' } });
  for (let i = 0; i < DOCS; i += 5000) await l.add(Array.from({ length: 5000 }, (_, k) => edge(i + k)));
  const t0 = performance.now();
  if (how === 'abort') await l.abort();
  else await db.close();
  check(performance.now() - t0 < 10_000, `${how} en moins de 10 s`);
  if (how === 'abort') await db.close();
  const again = await NeuroneDB.open(opts); // BUSY ou fichier verrouillé : l'ouverture échoue
  check(((await again.stats()).collections.c?.docs ?? 0) === 0, `collection vide après ${how}`);
  await again.close();
  const left = (await files(name)).length;
  await NeuroneDB.delete(name);
  return left;
}

try {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const t = Date.now();
  for (const k of [null, key]) {
    const a = await run(`bw0-${t}-${k ? 'c' : 'p'}`, k, 0);
    const b = await run(`bw2-${t}-${k ? 'c' : 'p'}`, k, 2);
    check(a.digest === b.digest, `mêmes réponses avec et sans auxiliaires (${k ? 'chiffré' : 'clair'})`);
    check(a.nfiles === b.nfiles, `mêmes fichiers après le commit (${k ? 'chiffré' : 'clair'}) : ${a.nfiles} / ${b.nfiles}`);
    // Abort et close en cours de chargement : exactement les fichiers du chargement sur place, clair et chiffré
    for (const how of ['abort', 'close']) {
      const ref = await interrupted(`bwi0-${t}-${k ? 'c' : 'p'}-${how}`, k, 0, how);
      const got = await interrupted(`bwi2-${t}-${k ? 'c' : 'p'}-${how}`, k, 2, how);
      check(got === ref, `aucun fichier orphelin après ${how} (${k ? 'chiffré' : 'clair'}) : ${ref} / ${got}`);
    }
  }
  // Mesure informative : 200 000 documents, écriture sans auxiliaire puis avec le nombre par défaut
  TOTAL = 200_000;
  for (const w of [0, undefined]) {
    const nm = `bwm-${t}-${w ?? 'd'}`;
    const m = await NeuroneDB.open({ name: nm, bulkWorkers: w });
    const t1 = performance.now();
    const ml = await m.bulkLoad('c', { edges: { from: 'from', to: 'to', at: 'at' } });
    for (let i = 0; i < TOTAL; i += 5000) await ml.add(Array.from({ length: 5000 }, (_, k) => edge(i + k)));
    await ml.commit();
    check((await m.stats()).collections.c.docs === TOTAL, `200 000 documents (${w ?? 'défaut'})`);
    timings.push(`clair ${w ?? 'défaut'} aux. 200000 docs : ${Math.round(performance.now() - t1)} ms`);
    await m.close();
    await NeuroneDB.delete(nm);
  }
  TOTAL = DOCS;
  window.__phase = '';
  window.__result = { ok: true, message: timings.join(' ; ') };
} catch (e) {
  window.__result = { ok: false, message: String(e?.message ?? e) };
}
