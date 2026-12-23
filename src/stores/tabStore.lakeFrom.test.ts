import { describe, it, expect, beforeEach } from 'vitest';
import type { CanvasTab } from '../types';
import { useTabStore, addTargetTabId } from './tabStore';

const tab = (id: string): CanvasTab => ({
  id, dossierId: 'd', name: id, order: 0, memberElementIds: [], excludedElementIds: [],
  viewport: { x: 0, y: 0, zoom: 1 }, createdAt: new Date(), updatedAt: new Date(),
});

const state = () => useTabStore.getState();
const LAKE = { kind: 'dossier' } as const;
const REF = { kind: 'referential', id: 'r1' } as const;

describe('the DataLake opened from a tab', () => {
  beforeEach(() => {
    useTabStore.setState({ tabs: [tab('A'), tab('B')], extraTabIds: [], dataLake: null, lakeFromTabId: null });
    state().setActiveTab('A');
  });

  it('adds go into the tab it was opened from, and closing it comes back there', () => {
    state().setDataLake(LAKE);
    expect(state().activeTabId).toBeNull();
    expect(addTargetTabId()).toBe('A');
    // From one DataLake to another: still that tab
    state().setDataLake(REF);
    expect(addTargetTabId()).toBe('A');
    state().setDataLake(null);
    expect(state().dataLake).toBeNull();
    expect(state().activeTabId).toBe('A');
  });

  it('from "All": nothing but "All"', () => {
    state().setActiveTab(null);
    state().setDataLake(LAKE);
    expect(addTargetTabId()).toBeNull();
    state().setDataLake(null);
    expect(state().activeTabId).toBeNull();
  });

  it('another tab chosen, or the tab deleted: that one is forgotten', () => {
    state().setDataLake(LAKE);
    state().setActiveTab('B');
    expect(state().lakeFromTabId).toBeNull();
    expect(addTargetTabId()).toBe('B');
    state().setDataLake(LAKE);
    useTabStore.setState({ tabs: [tab('A')] });
    expect(addTargetTabId()).toBeNull();
    state().setDataLake(null);
    expect(state().activeTabId).toBeNull();
  });
});
