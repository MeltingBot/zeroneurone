const running = new Map<string, Promise<unknown>>();

/**
 * Runs `task` after the tasks already queued under `key`: a read then a write of one row (a file attached
 * to an element) never interleaves with another on the same row, so none of them is lost.
 */
export function oneAtATime<T>(key: string, task: () => Promise<T>): Promise<T> {
  const before = running.get(key) ?? Promise.resolve();
  const done = before.then(task, task);
  const settled = done.then(() => undefined, () => undefined);
  running.set(key, settled);
  void settled.then(() => {
    if (running.get(key) === settled) running.delete(key);
  });
  return done;
}
