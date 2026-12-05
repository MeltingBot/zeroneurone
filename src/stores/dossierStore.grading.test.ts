// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as Y from 'yjs';
import type { Element, ElementEvent, Link, Property } from '../types';

/**
 * The optional grading of a property or an event goes through the Y.Doc: the
 * store writes it there and reads the dossier back from it, so a grading the
 * mappers dropped would vanish at the next sync.
 */

let ydoc = new Y.Doc();

vi.mock('../services/syncService', async () => (await import('../test/storeMocks')).syncServiceMock(() => ydoc));
vi.mock('../services/fileService', async () => (await import('../test/storeMocks')).fileServiceMock());
vi.mock('../plugins/pluginEventBus', async () => (await import('../test/storeMocks')).pluginEventBusMock());

const { useDossierStore, setupYDocObserver } = await import('./dossierStore');
const { elementToYMap } = await import('../services/yjs/elementMapper');
const { linkToYMap } = await import('../services/yjs/linkMapper');

const DOSSIER = { id: 'd1', name: 'Case', description: '', settings: { existingTags: [], suggestedProperties: [] } };

const element = (id: string): Element => ({
  id, dossierId: 'd1', label: id, notes: '', tags: [], properties: [], confidence: null, source: '',
  date: null, dateRange: null, position: { x: 0, y: 0 }, isPositionLocked: false, geo: null, events: [],
  visual: { color: '#ffffff', borderColor: '#e5e7eb', shape: 'rectangle', size: 'medium', icon: null, image: null },
  assetIds: [], parentGroupId: null, isGroup: false, isAnnotation: false, childIds: [],
  createdAt: new Date(), updatedAt: new Date(),
} as Element);

const link = (id: string): Link => ({
  id, dossierId: 'd1', fromId: 'a', toId: 'b', sourceHandle: null, targetHandle: null, label: '', notes: '',
  tags: [], properties: [], directed: false, direction: 'none', confidence: null, source: '', date: null,
  dateRange: null, visual: { color: '#6b7280', style: 'solid', thickness: 2 }, curveOffset: { x: 0, y: 0 },
  createdAt: new Date(), updatedAt: new Date(),
} as Link);

const phone: Property = { key: 'Phone', value: '0600', type: 'text', evaluation: { scale: 'admiralty', source: 'B', info: '2' } };
const born: Property = { key: 'Born', value: new Date('1980-02-03T00:00:00Z'), type: 'date', confidence: 70 };
const plain: Property = { key: 'Note', value: 'x', type: 'text' };
const meeting: ElementEvent = {
  id: 'ev1', date: new Date('2026-01-02T10:00:00Z'), label: 'Meeting',
  evaluation: { scale: 'europol', source: 'A', info: '1' },
};
const call: ElementEvent = { id: 'ev2', date: new Date('2026-01-03T10:00:00Z'), label: 'Call', confidence: 40 };

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
let stopObserving: () => void = () => {};

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  ydoc = new Y.Doc();
  ydoc.transact(() => {
    ydoc.getMap('elements').set('a', elementToYMap(element('a')));
    ydoc.getMap('elements').set('b', elementToYMap(element('b')));
    ydoc.getMap('links').set('l', linkToYMap(link('l')));
  });
  useDossierStore.setState({
    currentDossier: DOSSIER as never,
    elements: [element('a'), element('b')],
    links: [link('l')],
    comments: [],
    assets: [],
    isReadOnly: false,
  });
  stopObserving = setupYDocObserver(ydoc, () => useDossierStore.getState()._syncFromYDoc());
});

afterEach(() => {
  stopObserving();
  vi.unstubAllGlobals();
});

describe('grading of properties and events', () => {
  it('survives a sync from the Y.Doc, on elements, events and links', async () => {
    await useDossierStore.getState().updateElement('a', { properties: [phone, born, plain], events: [meeting, call] });
    await useDossierStore.getState().updateLink('l', { properties: [phone] });
    await settle();
    // Read the whole dossier back from the Y.Doc, as a reload or a peer would
    useDossierStore.getState()._syncFromYDoc();
    await settle();

    const { elements, links } = useDossierStore.getState();
    const a = elements.find((e) => e.id === 'a')!;
    expect(a.properties).toEqual([phone, born, plain]);
    expect(a.properties[2]).not.toHaveProperty('evaluation');
    expect(a.properties[2]).not.toHaveProperty('confidence');
    expect(a.events.map(({ id, evaluation, confidence }) => ({ id, evaluation, confidence }))).toEqual([
      { id: 'ev1', evaluation: meeting.evaluation, confidence: undefined },
      { id: 'ev2', evaluation: undefined, confidence: 40 },
    ]);
    expect(links[0].properties).toEqual([phone]);
  });

  it('removes a grading the user cleared', async () => {
    await useDossierStore.getState().updateElement('a', { properties: [phone], events: [call] });
    await useDossierStore.getState().updateElement('a', {
      properties: [{ ...phone, evaluation: undefined }],
      events: [{ ...call, confidence: undefined }],
    });
    useDossierStore.getState()._syncFromYDoc();
    await settle();

    const a = useDossierStore.getState().elements.find((e) => e.id === 'a')!;
    expect(a.properties[0]).not.toHaveProperty('evaluation');
    expect(a.events[0]).not.toHaveProperty('confidence');
  });
});
