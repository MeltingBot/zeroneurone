// Plugin writes carried into the Y.Doc: only the fields the write changed, so
// that a newer edit in the Y.Doc (yours, a collaborator's) is kept; a row new
// to the Y.Doc goes in whole, a row gone from the copy leaves it; pending rows
// of a closed dossier add their fields up until its opening.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import * as Y from 'yjs';
import { storageDb } from '../db/storageDatabase';
import { storage } from '../db/storage';
import { element } from '../db/storage.contract';
import { getYMaps } from '../types/yjs';
import { elementToYMap, yMapToElement } from './yjs';
import { applyPendingRows, markPending, pushRowsToYDoc } from './rowsToYDoc';
import type { DossierId } from '../types';

const D = 'd1' as DossierId;
const read = (ydoc: Y.Doc, id: string) => yMapToElement(getYMaps(ydoc).elements.get(id) as Y.Map<unknown>);

describe('plugin writes into the Y.Doc', () => {
  let ydoc: Y.Doc;
  beforeEach(async () => {
    await storage().clear();
    await storageDb.pendingRows.clear();
    ydoc = new Y.Doc();
    // The Y.Doc holds a newer edit (notes) than the copy
    getYMaps(ydoc).elements.set('a', elementToYMap(element('a', 'd1', { notes: 'plus récent', position: { x: 1, y: 1 } })));
    await storage().insertByDossier({ elements: [element('a', 'd1', { notes: 'ancien', tags: ['suspect'], position: { x: 1, y: 1 } }), element('b', 'd1', { label: 'Nouveau' })] });
  });

  it('writes only the changed fields of an entry already in the Y.Doc', async () => {
    await pushRowsToYDoc(ydoc, D, [{ table: 'elements', id: 'a', fields: ['tags', 'updatedAt'] }]);
    const a = read(ydoc, 'a');
    expect(a.tags).toEqual(['suspect']);
    expect(a.notes).toBe('plus récent');
  });

  it('adds a row new to the Y.Doc whole, removes a row gone from the copy', async () => {
    await storage().dossier(D).elements.delete(['a']);
    await pushRowsToYDoc(ydoc, D, [{ table: 'elements', id: 'b', fields: ['label'] }, { table: 'elements', id: 'a', fields: ['tags'] }]);
    expect(read(ydoc, 'b').label).toBe('Nouveau');
    expect(getYMaps(ydoc).elements.has('a')).toBe(false);
  });

  it('a closed dossier: pending fields add up, then reach the Y.Doc at its opening, once', async () => {
    await markPending(D, [{ table: 'elements', id: 'a', fields: ['tags'] }]);
    await markPending(D, [{ table: 'elements', id: 'a', fields: ['position'] }]);
    expect((await storageDb.pendingRows.toArray()).map((r) => r.fields)).toEqual([['tags', 'position']]);
    expect(await applyPendingRows(ydoc, D)).toBe(1);
    expect(read(ydoc, 'a').tags).toEqual(['suspect']);
    expect(read(ydoc, 'a').notes).toBe('plus récent');
    expect(await applyPendingRows(ydoc, D)).toBe(0);
  });
});
