/**
 * A dossier's base opens in one tab at a time (BUSY elsewhere). A tab refused
 * one asks the tab holding it to let it go: that tab leaves the dossier, its
 * base closed once its writes are done, then answers; the asking tab opens it.
 */

const CHANNEL = 'zn-dossier-handover';

type Message = { type: 'release' | 'released'; dossierId: string };

function channel(): BroadcastChannel | null {
  return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
}

/**
 * While this tab holds `dossierId`: a request from another tab runs `release`
 * (the dossier left, its base closed), then is answered. Returns the stop.
 */
export function answerReleaseRequests(dossierId: string, release: () => Promise<void>): () => void {
  const ch = channel();
  if (!ch) return () => {};
  let releasing = false;
  ch.onmessage = (event: MessageEvent<Message>) => {
    const msg = event.data;
    if (msg?.type !== 'release' || msg.dossierId !== dossierId || releasing) return;
    releasing = true;
    void release()
      .catch((err) => console.warn('[ZN] Dossier not released for another tab', dossierId, err))
      .finally(() => {
        ch.postMessage({ type: 'released', dossierId } satisfies Message);
        ch.close();
      });
  };
  return () => {
    if (!releasing) ch.close();
  };
}

/**
 * Asks the tab holding `dossierId` to let it go. True once it has (its base
 * closed), false when no tab answered within `timeoutMs`.
 */
export function askRelease(dossierId: string, timeoutMs = 30_000): Promise<boolean> {
  const ch = channel();
  if (!ch) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const done = (released: boolean) => {
      clearTimeout(timer);
      ch.close();
      resolve(released);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    ch.onmessage = (event: MessageEvent<Message>) => {
      if (event.data?.type === 'released' && event.data.dossierId === dossierId) done(true);
    };
    ch.postMessage({ type: 'release', dossierId } satisfies Message);
  });
}
