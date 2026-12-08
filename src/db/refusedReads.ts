/**
 * A read refused as damaged (CORRUPT) that its reader gets past (massKeys: the keys sampled from the rest of
 * the DataLake) is still told here, with the base that refused it: the pool flags that base's dossier, as for
 * a refusal that reached it (neuronedbPool, withBase).
 */

const listeners = new Set<(base: object) => void>();

/** Tells that `base` refused a read as damaged, the refusal caught by its reader. */
export function noteRefusedRead(base: object): void {
  for (const fn of listeners) fn(base);
}

/** `fn` called with the base of each refusal noted; the returned function stops it. */
export function onRefusedRead(fn: (base: object) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
