import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

/**
 * Code left behind by a deployment. A tab opened before an update still runs
 * the old code; the service worker, updated, has dropped the old chunks, so
 * the first lazy load asks for a file the server no longer has. One page
 * reload fetches the new code. Twice in 10 s: no reload, the error shows.
 */
const RETRY_KEY = 'zn_chunk_retry';

/** Reloads the page unless it was already reloaded for this in the last 10 s. */
export function reloadForStaleChunk(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RETRY_KEY) ?? 0);
    if (Date.now() - last <= 10_000) return false;
    sessionStorage.setItem(RETRY_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/** React.lazy, reloading the page once when the chunk is gone. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- same bound as React.lazy
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(() =>
    factory().catch((err: unknown) => {
      // Reloading: keep the Suspense fallback until the page goes
      if (reloadForStaleChunk()) return new Promise<{ default: T }>(() => {});
      throw err;
    }),
  );
}

/** Vite's own signal that a chunk's preload failed: same remedy. */
export function installStaleChunkReload(): void {
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadForStaleChunk()) event.preventDefault();
  });
}
