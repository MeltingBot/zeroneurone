/**
 * A read refused as damaged (CORRUPT) that its reader gets past (massKeys: the keys sampled from the rest of
 * the DataLake) is still told here, with the base that refused it: the pool flags that base's dossier, as for
 * a refusal that reached it (neuronedbPool, withBase).
 */

const listeners = new Set<(base: object) => void>();
/** Views of a base (lakeActivity's watchedBase, a Proxy) and the base they stand for. */
const viewed = new WeakMap<object, object>();

/** `view` stands for `base`: a refusal noted on the view is told with the base itself. */
export function noteBaseView(view: object, base: object): void {
  viewed.set(view, base);
}

/** Tells that `base` refused a read as damaged, the refusal caught by its reader. */
export function noteRefusedRead(base: object): void {
  const own = viewed.get(base) ?? base;
  for (const fn of listeners) fn(own);
}

/** `fn` called with the base of each refusal noted; the returned function stops it. */
export function onRefusedRead(fn: (base: object) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
