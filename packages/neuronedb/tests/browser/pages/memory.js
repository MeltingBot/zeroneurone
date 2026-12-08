// Mémoire du Worker du moteur (paquet construit), par performance.measureUserAgentSpecificMemory :
// Chromium seulement, page isolée (COOP et COEP, posés par le serveur de tests/browser/run.ts).
// memory.html?cache=<Mio> : chargement, réouverture, lecture de toute la base, écritures et compaction.
import { NeuroneDB } from '/dist/index.js';

const MIB = 2 ** 20;
const params = new URLSearchParams(location.search);
const cacheMiB = Number(params.get('cache') ?? 64);
// memory.html?cache=<Mio>&edges=<n>&fiches=<n> : tailles réglables (base plus grande que le cache).
const EDGES = Number(params.get('edges') ?? 100_000);
const FICHES = Number(params.get('fiches') ?? 30_000);

async function measure() {
  const r = await performance.measureUserAgentSpecificMemory();
  let worker = 0;
  for (const b of r.breakdown) if (b.attribution.some((a) => a.scope === 'DedicatedWorkerGlobalScope')) worker += b.bytes;
  return { totalMiB: +(r.bytes / MIB).toFixed(1), workerMiB: +(worker / MIB).toFixed(1) };
}

const fiche = (i) => ({
  id: `f${String(i).padStart(6, '0')}`,
  nom: `Personne ${i % 977} de la société ${i % 131}`,
  notes: 'Observation consignée lors de l’audition, à recouper avec les relevés du mois.',
  pays: ['FR', 'BE', 'DE', 'ES'][i % 4],
  pos: { x: (i * 7919) % 4000 - 2000, y: (i * 104729) % 4000 - 2000 },
});
const edge = (i) => ({ id: `e${String(i).padStart(7, '0')}`, from: `n${(i * 7919) % 20_000}`, to: `n${(i * 104729) % 20_000}`, at: 1_700_000_000_000 + 1000 * i, type: i % 3 === 0 ? 'appel' : 'sms' });

try {
  if (!crossOriginIsolated || typeof performance.measureUserAgentSpecificMemory !== 'function') {
    window.__result = { ok: true, available: false };
  } else {
    const steps = {};
    const name = `memoire-${cacheMiB}-${Date.now()}`;
    const opts = { name, cacheBytes: cacheMiB * MIB };
    let db = await NeuroneDB.open(opts);
    steps.open = await measure();
    await db.ensureCollection('liens', { edges: { from: 'from', to: 'to', at: 'at' } });
    await db.ensureIndex('liens', 'type');
    let l = await db.bulkLoad('liens', { edges: { from: 'from', to: 'to', at: 'at' } });
    for (let i = 0; i < EDGES; i += 10_000) await l.add(Array.from({ length: 10_000 }, (_, k) => edge(i + k)));
    await l.commit();
    await db.ensureCollection('fiches');
    await db.ensureTextIndex('fiches', 'texte', ['nom', 'notes']);
    await db.ensurePointIndex('fiches', 'canevas', { x: 'pos.x', y: 'pos.y' });
    l = await db.bulkLoad('fiches');
    for (let i = 0; i < FICHES; i += 10_000) await l.add(Array.from({ length: 10_000 }, (_, k) => fiche(i + k)));
    await l.commit();
    steps.loaded = await measure();
    await db.close();
    db = await NeuroneDB.open(opts);
    steps.reopened = await measure();
    // Toute la base relue : le cache se remplit jusqu'à son budget.
    let n = 0;
    for (let i = 0; i < EDGES; i += 2000) n += (await db.getMany('liens', Array.from({ length: 2000 }, (_, k) => edge(i + k).id))).filter((d) => d !== null).length;
    for (let i = 0; i < FICHES; i += 2000) n += (await db.getMany('fiches', Array.from({ length: 2000 }, (_, k) => fiche(i + k).id))).filter((d) => d !== null).length;
    if (n !== EDGES + FICHES) throw new Error(`relu ${n} documents sur ${EDGES + FICHES}`);
    await db.neighbors('liens', 'n1', { depth: 2 });
    await db.search('fiches', 'texte', 'personne 12');
    await db.inBox('fiches', 'canevas', { minX: -500, minY: -500, maxX: 500, maxY: 500 });
    const st = await db.stats();
    steps.readAll = { ...(await measure()), cacheAllocatedMiB: +(st.cacheAllocatedBytes / MIB).toFixed(1), residentMiB: +((st.residentBytes ?? 0) / MIB).toFixed(1) };
    // 20 000 écritures, un vidage du delta, puis compaction complète.
    for (let i = 0; i < 20_000; i += 1000) await db.putMany('fiches', Array.from({ length: 1000 }, (_, k) => fiche(FICHES + i + k)));
    await db.flush();
    await db.compact('fiches');
    steps.compacted = await measure();
    await db.close();
    steps.closed = await measure();
    window.__result = { ok: true, available: true, cacheMiB, edges: EDGES, fiches: FICHES, steps, stats: st };
  }
} catch (err) {
  window.__result = { ok: false, message: err instanceof Error ? `${err.message}\n${err.stack}` : String(err) };
}
