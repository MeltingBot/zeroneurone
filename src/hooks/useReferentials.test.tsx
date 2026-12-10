// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const listReferentials = vi.fn();
vi.mock('../db/storageSelect', () => ({ listReferentials: () => listReferentials() }));

import { useReferentials, emitReferentialsChanged } from './useReferentials';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lake = (name: string) => ({ id: name, name, createdAt: 1, dossiers: 0 });

describe('useReferentials', () => {
  let root: Root | null = null;
  beforeEach(() => listReferentials.mockReset());
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
  });

  async function mount() {
    const seen: { rows: { name: string }[] | null } = { rows: null };
    function Probe() {
      seen.rows = useReferentials().rows;
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => root!.render(<Probe />));
    return seen;
  }

  it('reads on mount, then again after an action and when the tab is visible again', async () => {
    listReferentials.mockResolvedValue([lake('A')]);
    const seen = await mount();
    expect(seen.rows?.map((r) => r.name)).toEqual(['A']);

    listReferentials.mockResolvedValue([lake('A'), lake('B')]);
    await act(async () => emitReferentialsChanged());
    expect(seen.rows?.map((r) => r.name)).toEqual(['A', 'B']);

    listReferentials.mockResolvedValue([lake('B')]);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(seen.rows?.map((r) => r.name)).toEqual(['B']);
  });
});
