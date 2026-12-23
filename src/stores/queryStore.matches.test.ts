// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { useQueryStore } from './queryStore';
import { useDossierStore } from './dossierStore';
import type { Element } from '../types';
import type { QueryNode } from '../services/query/types';

const el = (id: string, txt: string) => ({
  id, label: id, notes: '', tags: [], properties: [{ key: 'txt', value: txt }], events: [], confidence: null,
  geo: null, date: null, dateRange: null, isGroup: false, isAnnotation: false,
}) as unknown as Element;

const matches = (value: string) => ({ type: 'condition', field: 'txt', operator: 'matches', value }) as QueryNode;

describe('queryStore: a MATCHES pattern the engine refuses', () => {
  beforeEach(() => {
    useDossierStore.setState({ elements: [el('e1', 'aa'), el('e2', 'b')], links: [] });
    useQueryStore.getState().clear();
  });

  it('typed: an error, nothing run', () => {
    useQueryStore.getState().setText('txt MATCHES /(a)\\1/');
    const s = useQueryStore.getState();
    expect(s.parseError?.message).toContain('back references');
    expect(s.matchingElementIds.size).toBe(0);
    expect(s.isFilterActive).toBe(false);
  });

  it('built visually: kept for editing, an error, nothing run', () => {
    useQueryStore.getState().setAst(matches('/(a)\\1/'));
    const s = useQueryStore.getState();
    expect(s.currentAst).not.toBeNull();
    expect(s.parseError?.message).toContain('back references');
    expect(s.results).toBeNull();
    expect(s.matchingElementIds.size).toBe(0);
  });

  it('built visually and fixed: the error goes, the query runs', () => {
    useQueryStore.getState().setAst(matches('/(a)\\1/'));
    useQueryStore.getState().setAst(matches('/^a+$/'));
    const s = useQueryStore.getState();
    expect(s.parseError).toBeNull();
    expect([...s.matchingElementIds]).toEqual(['e1']);
  });
});
