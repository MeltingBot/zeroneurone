// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as Y from 'yjs';
import type { Element } from '../types';

/** What leaves or joins a group itself in another group stays where it is drawn. */

const ydoc = new Y.Doc();

vi.mock('../services/syncService', async () => (await import('../test/storeMocks')).syncServiceMock(() => ydoc));

vi.mock('../services/fileService', async () => (await import('../test/storeMocks')).fileServiceMock());

vi.mock('../plugins/pluginEventBus', async () => (await import('../test/storeMocks')).pluginEventBusMock());

let dossierStore: typeof import('./dossierStore');
const state = () => dossierStore.useDossierStore.getState();
const byId = (id: string) => state().elements.find((el) => el.id === id)!;

let outer: Element, inner: Element, leaf: Element, free: Element;

beforeEach(async () => {
  dossierStore ??= await import('./dossierStore');
  dossierStore.useDossierStore.setState({
    currentDossier: { id: 'd1', name: 'Case', description: '', settings: { existingTags: [], suggestedProperties: [] }, createdAt: new Date(), updatedAt: new Date() } as never,
    elements: [],
    links: [],
    comments: [],
    assets: [],
    isReadOnly: false,
  });
  outer = await state().createElement('Outer', { x: 1000, y: 2000 }, { isGroup: true });
  inner = await state().createElement('Inner', { x: 100, y: 200 }, { isGroup: true, parentGroupId: outer.id });
  leaf = await state().createElement('Leaf', { x: 10, y: 20 }, { parentGroupId: inner.id });
  free = await state().createElement('Free', { x: 1150, y: 2250 });
  inner = { ...inner, childIds: [leaf.id] };
  dossierStore.useDossierStore.setState({ elements: [{ ...outer, childIds: [inner.id] }, inner, leaf, free] });
});

describe('a group in a group', () => {
  it('dissolved, leaves its elements at their place', async () => {
    await state().dissolveGroup(inner.id);
    expect(byId(leaf.id)).toMatchObject({ parentGroupId: null, position: { x: 1110, y: 2220 } });
  });

  it('an element taken out keeps its place', async () => {
    await state().removeFromGroup([leaf.id]);
    expect(byId(leaf.id)).toMatchObject({ parentGroupId: null, position: { x: 1110, y: 2220 } });
  });

  it('an element that joins keeps its place', () => {
    state().addToGroup([free.id], inner.id);
    expect(byId(free.id)).toMatchObject({ parentGroupId: inner.id, position: { x: 50, y: 50 } });
  });
});
