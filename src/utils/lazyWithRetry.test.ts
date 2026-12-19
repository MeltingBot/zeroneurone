// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { reloadForStaleChunk } from './lazyWithRetry';

describe('reloadForStaleChunk', () => {
  const reload = vi.fn();
  beforeEach(() => {
    sessionStorage.clear();
    reload.mockClear();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true });
  });

  it('reloads once, then lets the error show', () => {
    expect(reloadForStaleChunk()).toBe(true);
    expect(reloadForStaleChunk()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads again after 10 s', () => {
    sessionStorage.setItem('zn_chunk_retry', String(Date.now() - 11_000));
    expect(reloadForStaleChunk()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
