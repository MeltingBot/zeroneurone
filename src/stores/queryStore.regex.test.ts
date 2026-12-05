// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { useQueryStore } from './queryStore';
import { useDossierStore } from './dossierStore';
import { searchService } from '../services/searchService';
import type { Dossier, Element } from '../types';

const el = (id: string, label: string) => ({
  id, label, notes: '', tags: [], properties: [], events: [], confidence: null, geo: null,
  date: null, dateRange: null, isGroup: false, isAnnotation: false,
}) as unknown as Element;

/** A query with MATCHES runs once its regexes are tried (off the page, inline here) */
describe('queryStore: MATCHES regexes are tried before the query runs', () => {
  let dossier = 0;
  beforeEach(() => {
    // A fresh dossier each time: verdicts are kept per dossier
    useDossierStore.setState({
      currentDossier: { id: `d-${++dossier}` } as Dossier,
      elements: [el('a', 'Jean Dupont'), el('b', 'Marie Curie')],
      links: [],
    });
    useQueryStore.getState().clear();
  });
  afterEach(() => vi.restoreAllMocks());

  it('a safe regex: the query runs once tried, then at once', async () => {
    const probe = vi.spyOn(searchService, 'probeRegex');
    useQueryStore.getState().setText('label MATCHES /^jean/i');
    await vi.waitFor(() => expect([...(useQueryStore.getState().results?.elementIds ?? [])]).toEqual(['a']));
    expect(probe).toHaveBeenCalledTimes(1);

    // Same regex again: no new try, the result comes at once
    useQueryStore.getState().setText('label MATCHES /^marie/i OR label MATCHES /^jean/i');
    await vi.waitFor(() => expect(useQueryStore.getState().results?.elementIds.size).toBe(2));
    expect(probe).toHaveBeenCalledTimes(2);
    useQueryStore.getState().setText('label MATCHES /^jean/i');
    expect([...useQueryStore.getState().results!.elementIds]).toEqual(['a']);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('a slow regex: the query is not run, and says why', async () => {
    vi.spyOn(searchService, 'probeRegex').mockResolvedValue('slow');
    useQueryStore.getState().setText('label MATCHES /(a+)+$/');
    await vi.waitFor(() => expect(useQueryStore.getState().slowRegex).toBe('/(a+)+$/'));
    expect(useQueryStore.getState().results).toBeNull();
    expect(useQueryStore.getState().isFilterActive).toBe(false);

    // Another query takes its place
    useQueryStore.getState().setText('label = "Marie Curie"');
    expect(useQueryStore.getState().slowRegex).toBeNull();
    expect([...useQueryStore.getState().results!.elementIds]).toEqual(['b']);
  });
});
