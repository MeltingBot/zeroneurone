/** Asked in this session already (a browser that prompts remembers the answer; one that does not may grant it later) */
let askedThisSession = false;

/**
 * A DataLake about to be written (an import, a restore, a plugin's rows): the
 * browser asked for persistent storage, so that it does not evict a mass
 * under storage pressure (an erasure of the site's data by the user still
 * removes it). Asked again at each session's first write while it is not
 * granted: Chrome answers silently, from how much the site is used, and may
 * grant it later; Firefox asks the user once and keeps the answer. Not
 * awaited by the caller; the storage window asks on demand too.
 */
export function requestPersistence(): void {
  if (askedThisSession) return;
  askedThisSession = true;
  void (async () => {
    try {
      if (typeof navigator === 'undefined' || !navigator.storage?.persist) return;
      if (await navigator.storage.persisted()) return;
      await navigator.storage.persist();
    } catch {
      // Not offered here: nothing to do
    }
  })();
}

/**
 * The same request, awaited (at most `timeoutMs`): a long import measures the room it has after the
 * answer, the quota of a persistent site being larger (Firefox: up to half the disk, instead of 10 GiB).
 * True when the storage is persistent; false where it is not offered, refused, or not answered in time.
 */
export async function ensurePersistence(timeoutMs = 30_000): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    askedThisSession = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
    try {
      return await Promise.race([navigator.storage.persist(), late]);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

/** For the tests: as at the start of a session */
export function resetPersistenceAsked(): void {
  askedThisSession = false;
}
