// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { requestPersistence, resetPersistenceAsked } from './persistentStorage';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('requestPersistence', () => {
  let persisted: boolean;
  const persist = vi.fn(async () => false);

  beforeEach(() => {
    resetPersistenceAsked();
    persisted = false;
    persist.mockClear();
    vi.stubGlobal('navigator', { ...navigator, storage: { persisted: async () => persisted, persist } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks once per session, and again in the next session when it was refused', async () => {
    requestPersistence();
    requestPersistence();
    await settle();
    expect(persist).toHaveBeenCalledTimes(1);
    resetPersistenceAsked();
    requestPersistence();
    await settle();
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it('asks nothing when the storage is already persistent', async () => {
    persisted = true;
    requestPersistence();
    await settle();
    expect(persist).not.toHaveBeenCalled();
  });
});
