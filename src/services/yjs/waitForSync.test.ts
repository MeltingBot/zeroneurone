import { describe, it, expect } from 'vitest';
import { waitForInitialSync, type SyncWaitSource } from './waitForSync';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const source = (s: Partial<SyncWaitSource> = {}) => ({ synced: false, lastDataAt: 0, peerCount: 0, gone: false, ...s });
const fast = { timeoutMs: 100, quietMs: 80, pollMs: 10 };

describe('waitForInitialSync', () => {
  it('resolves once synced and nothing more arrives', async () => {
    expect(await waitForInitialSync(source({ synced: true }), fast)).toBe('synced');
  });

  it('keeps waiting past the timeout while chunks arrive, then resolves', async () => {
    const s = source({ peerCount: 1 });
    const t0 = Date.now();
    // Des morceaux arrivent pendant 400 ms (quatre fois le délai), synced dès le premier
    const feeder = (async () => {
      for (let i = 0; i < 20; i++) {
        s.lastDataAt = Date.now();
        if (i === 0) s.synced = true;
        await sleep(20);
      }
    })();
    const result = await waitForInitialSync(s, fast);
    await feeder;
    expect(result).toBe('synced');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(400);
  });

  it('says blocked when peers are there but nothing ever came', async () => {
    expect(await waitForInitialSync(source({ peerCount: 2 }), fast)).toBe('blocked');
  });

  it('a plain timeout when alone', async () => {
    expect(await waitForInitialSync(source(), fast)).toBe('timeout');
  });

  it('stops when the connection goes away', async () => {
    const s = source({ peerCount: 1 });
    setTimeout(() => { s.gone = true; }, 30);
    expect(await waitForInitialSync(s, { ...fast, timeoutMs: 5000 })).toBe('gone');
  });

  it('never waits past the maximum', async () => {
    const s = source({ peerCount: 1 });
    const timer = setInterval(() => { s.lastDataAt = Date.now(); }, 5);
    const result = await waitForInitialSync(s, { ...fast, maxMs: 200 });
    clearInterval(timer);
    expect(result).toBe('timeout');
  });
});
