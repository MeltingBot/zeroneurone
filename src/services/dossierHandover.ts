/**
 * A dossier's base opens in one tab at a time (BUSY elsewhere). A tab refused
 * one asks the tab holding it to let it go. That tab answers at once: busy (an
 * import, an export, a long computation, a shared session: it keeps the
 * dossier), or releasing; it then leaves the dossier, its base closed once its
 * writes are done, and says released. The asking tab opens it.
 */

const CHANNEL = 'zn-dossier-handover';

type Message = { type: 'release' | 'busy' | 'releasing' | 'released'; dossierId: string };

export type ReleaseOutcome = 'released' | 'busy' | 'none';

function channel(): BroadcastChannel | null {
  return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
}

/**
 * While this tab holds `dossierId`: a request from another tab is refused when
 * `busy()` says so; otherwise `release` runs (the dossier left, its base
 * closed), and the asking tab is told. Returns the stop.
 */
export function answerReleaseRequests(dossierId: string, busy: () => boolean, release: () => Promise<void>): () => void {
  const ch = channel();
  if (!ch) return () => {};
  let releasing = false;
  ch.onmessage = (event: MessageEvent<Message>) => {
    const msg = event.data;
    if (msg?.type !== 'release' || msg.dossierId !== dossierId || releasing) return;
    if (busy()) {
      ch.postMessage({ type: 'busy', dossierId } satisfies Message);
      return;
    }
    releasing = true;
    ch.postMessage({ type: 'releasing', dossierId } satisfies Message);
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
 * Asks the tab holding `dossierId` to let it go: `released` once it has (its
 * base closed), `busy` when it keeps it, `none` when no tab answered within
 * `answerMs` (or did not finish within `releaseMs`).
 */
export function askRelease(dossierId: string, answerMs = 3_000, releaseMs = 120_000): Promise<ReleaseOutcome> {
  const ch = channel();
  if (!ch) return Promise.resolve('none');
  return new Promise<ReleaseOutcome>((resolve) => {
    let timer = setTimeout(() => done('none'), answerMs);
    function done(outcome: ReleaseOutcome) {
      clearTimeout(timer);
      ch!.close();
      resolve(outcome);
    }
    ch.onmessage = (event: MessageEvent<Message>) => {
      const msg = event.data;
      if (msg?.dossierId !== dossierId) return;
      if (msg.type === 'busy') done('busy');
      else if (msg.type === 'released') done('released');
      else if (msg.type === 'releasing') {
        clearTimeout(timer);
        timer = setTimeout(() => done('none'), releaseMs);
      }
    };
    ch.postMessage({ type: 'release', dossierId } satisfies Message);
  });
}
