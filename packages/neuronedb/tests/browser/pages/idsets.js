// Mémoire du Worker selon le nombre d'ensembles d'ids (`idSet`) gardés en mode partagé (16 par onglet,
// 64 au total) : `npx tsx bench/shared-idsets.ts` pilote quatre onglets de cette page. Chromium
// seulement (performance.measureUserAgentSpecificMemory, page isolée par COOP et COEP).
import { NeuroneDB } from '/dist/index.js';

const MIB = 2 ** 20;
const id = (i) => `f${String(i).padStart(7, '0')}`;
const doc = (i) => ({ id: id(i), nom: `Personne ${i % 977}`, pos: { x: (i * 7919) % 4000 - 2000, y: (i * 104729) % 4000 - 2000 } });
const RECT = { minX: -2000, minY: -2000, maxX: 2000, maxY: 2000 };
let db = null;

window.api = {
  available: () => crossOriginIsolated && typeof performance.measureUserAgentSpecificMemory === 'function',
  open: async (name) => {
    db = await NeuroneDB.open({ name, shared: true });
    return db.role;
  },
  load: async (docs) => {
    await db.ensureCollection('fiches');
    await db.ensurePointIndex('fiches', 'canevas', { x: 'pos.x', y: 'pos.y' });
    const l = await db.bulkLoad('fiches');
    for (let i = 0; i < docs; i += 10_000) await l.add(Array.from({ length: 10_000 }, (_, k) => doc(i + k)));
    await l.commit();
  },
  /** `count` ensembles de `size` ids distincts (à partir de l'ensemble n° `from`), chacun utilisé une fois par gridCount. */
  makeSets: async (from, count, size, docs) => {
    for (let s = from; s < from + count; s++) {
      const set = await db.idSet(Array.from({ length: size }, (_, k) => id((s * size + k * 7) % docs)));
      await db.gridCount('fiches', 'canevas', RECT, { cols: 4, rows: 4 }, { idSet: set });
    }
  },
  /** Mémoire des Workers de cette page (le Worker de la base, pour l'onglet meneur), en Mio. */
  measure: async () => {
    if (typeof globalThis.gc === 'function') globalThis.gc();
    const r = await performance.measureUserAgentSpecificMemory();
    let worker = 0;
    for (const b of r.breakdown) if (b.attribution.some((a) => a.scope === 'DedicatedWorkerGlobalScope')) worker += b.bytes;
    return +(worker / MIB).toFixed(1);
  },
  close: () => db.close(),
};
window.ready = true;
