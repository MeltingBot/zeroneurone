// Compression (et décompression des lectures de nombreux blocs, `inflateElsewhere`) des blocs hors du
// thread du moteur : quelques Workers auxiliaires (`deflateWorker.ts`),
// lancés à la première compression. Dans le navigateur, CompressionStream compresse sur le thread qui
// l'appelle : pendant un chargement, environ un tiers du temps du Worker du moteur (mesuré sous
// Chromium, 300 000 éléments en masse). Les blocs en cours d'un écrivain (`StreamWriter`, IN_FLIGHT) se
// compressent ainsi en parallèle. Sans Worker (Node, tests) ou si un Worker ne peut pas en lancer un
// autre, `compress` rend null et l'appelant compresse lui-même.
//
// Un pool par contexte (Worker du moteur, ou auxiliaire de chargement en masse, `bulkWorker.ts`). Pendant un
// chargement à auxiliaires, le pool du moteur est suspendu (`suspendDeflatePool`) : les auxiliaires écrivent
// les lots et compressent sur place, un seul budget de cœurs. Un auxiliaire suspend aussi le sien, mais le
// rouvre le temps de chaque fusion : ses blocs partent alors vers ses propres Workers de compression, qui
// vivent jusqu'à la fin de l'auxiliaire. La compaction finale, dans le moteur, retrouve son pool.

interface Pending {
  resolve: (out: Uint8Array) => void;
  reject: (err: Error) => void;
}

interface Helper {
  w: Worker;
  busy: number;
}

/** Workers auxiliaires au plus. */
const MAX_HELPERS = 6;

let helpers: Helper[] | null = null;
/** Lancement impossible ou Worker en panne : plus d'essai, compression sur place. */
let off = false;
/** Suspensions en cours (un chargement avec auxiliaires d'écriture) : la compression reste sur place. */
let suspended = 0;
let nextId = 1;
const pending = new Map<number, Pending & { helper: Helper }>();

function start(): Helper[] | null {
  if (helpers !== null || off) return helpers;
  if (typeof Worker === 'undefined' || typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') {
    off = true;
    return null;
  }
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency > 0 ? navigator.hardwareConcurrency : 2;
  const n = Math.max(1, Math.min(MAX_HELPERS, cores - 2));
  try {
    const list: Helper[] = [];
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('./deflateWorker.ts', import.meta.url), { type: 'module', name: 'neuronedb:deflate' });
      const h: Helper = { w, busy: 0 };
      w.onmessage = (e: MessageEvent<{ id: number; out?: ArrayBuffer; error?: string }>) => {
        const p = pending.get(e.data.id);
        if (p === undefined) return;
        pending.delete(e.data.id);
        h.busy--;
        if (e.data.out !== undefined) p.resolve(new Uint8Array(e.data.out));
        else p.reject(new Error(e.data.error ?? 'compression'));
      };
      // Worker en panne (non chargé, CSP…) : ses blocs repassent sur place, et plus aucun Worker
      w.onerror = (ev) => {
        ev.preventDefault?.();
        stop(new Error('Worker de compression indisponible'));
      };
      list.push(h);
    }
    helpers = list;
  } catch {
    off = true;
    return null;
  }
  return helpers;
}

function stop(err: Error): void {
  off = true;
  for (const h of helpers ?? []) h.w.terminate();
  helpers = null;
  for (const [id, p] of pending) {
    pending.delete(id);
    p.reject(err);
  }
}

/**
 * Compresse une copie du bloc dans un Worker auxiliaire ; null si aucun n'est disponible (l'appelant
 * compresse alors lui-même). Rejette si le Worker échoue : l'appelant compresse sur place.
 */
export function compressElsewhere(plain: Uint8Array): Promise<Uint8Array> | null {
  if (suspended > 0) return null;
  const list = start();
  if (list === null || list.length === 0) return null;
  let h = list[0]!;
  for (const x of list) if (x.busy < h.busy) h = x;
  const id = nextId++;
  const copy = plain.slice(); // le bloc de l'appelant est réutilisé : une copie part, transférée
  h.busy++;
  return new Promise<Uint8Array>((resolve, reject) => {
    pending.set(id, { resolve, reject, helper: h });
    h.w.postMessage({ id, data: copy.buffer }, [copy.buffer]);
  });
}

/**
 * Décompresse une copie d'un bloc (deflate brut, `plainLen` octets en clair) dans un Worker auxiliaire ;
 * null si aucun n'est disponible. Rejette si le Worker échoue ou si le bloc ne se décompresse pas en
 * `plainLen` octets : l'appelant décompresse alors sur place (qui dit l'erreur du bloc, s'il y en a une).
 * Pour une lecture de nombreux blocs : ils se décompressent en parallèle, le thread du moteur reste libre.
 */
export function inflateElsewhere(packed: Uint8Array, plainLen: number): Promise<Uint8Array> | null {
  if (suspended > 0) return null;
  const list = start();
  if (list === null || list.length === 0) return null;
  let h = list[0]!;
  for (const x of list) if (x.busy < h.busy) h = x;
  const id = nextId++;
  const copy = packed.slice();
  h.busy++;
  return new Promise<Uint8Array>((resolve, reject) => {
    pending.set(id, { resolve, reject, helper: h });
    h.w.postMessage({ id, data: copy.buffer, inflate: plainLen }, [copy.buffer]);
  });
}

/** Plus aucun Worker de compression dans ce contexte, définitivement (contrairement à `suspendDeflatePool`, que `resumeDeflatePool` lève). */
export function disableDeflatePool(): void {
  stop(new Error('Compression sur place'));
}

/** Suspend le pool (sans l'arrêter) : les blocs se compressent sur place, ceux déjà partis finissent. Appariée à `resumeDeflatePool`. */
export function suspendDeflatePool(): void {
  suspended++;
}

export function resumeDeflatePool(): void {
  if (suspended > 0) suspended--;
}

/** Suspensions en cours (diagnostic des tests). */
export function deflatePoolSuspensions(): number {
  return suspended;
}
