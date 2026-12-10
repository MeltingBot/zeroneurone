// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { parseHomeTab, useHomeTab, type HomeTab } from './useHomeTab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('parseHomeTab', () => {
  it('knows datalakes, and falls back to dossiers', () => {
    expect(parseHomeTab('datalakes')).toBe('datalakes');
    expect(parseHomeTab('dossiers')).toBe('dossiers');
    expect(parseHomeTab('other')).toBe('dossiers');
    expect(parseHomeTab(null)).toBe('dossiers');
  });
});

describe('useHomeTab', () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
  });

  function mount(url: string) {
    const seen: { tab: HomeTab; search: string; setTab: (t: HomeTab) => void } = { tab: 'dossiers', search: '', setTab: () => {} };
    function Probe() {
      const [tab, setTab] = useHomeTab();
      const { search } = useLocation();
      Object.assign(seen, { tab, search, setTab });
      return null;
    }
    const el = document.createElement('div');
    root = createRoot(el);
    act(() => root!.render(<MemoryRouter initialEntries={[url]}><Probe /></MemoryRouter>));
    return seen;
  }

  it('reads the tab from the URL', () => {
    expect(mount('/?tab=datalakes').tab).toBe('datalakes');
  });
  it('writes it to the URL, and removes it for the dossiers', () => {
    const seen = mount('/');
    expect(seen.tab).toBe('dossiers');
    act(() => seen.setTab('datalakes'));
    expect(seen.tab).toBe('datalakes');
    expect(seen.search).toBe('?tab=datalakes');
    act(() => seen.setTab('dossiers'));
    expect(seen.tab).toBe('dossiers');
    expect(seen.search).toBe('');
  });
});
