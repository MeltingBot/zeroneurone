import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { trimDecodedContent } from './trimDecoded';

/** A decoded document, its fields with lists of one value or several. */
function decoded(): Y.Doc {
  const source = new Y.Doc();
  const elements = source.getMap<Y.Map<unknown>>('elements');
  source.transact(() => {
    for (let i = 0; i < 200; i++) {
      const m = new Y.Map<unknown>();
      elements.set(`e${i}`, m);
      m.set('label', `Élément ${i}`);
      m.set('positionX', i);
      m.set('tags', ['a', 'b']);
      m.set('visual', { color: '#fff', size: 'medium' });
      if (i % 3 === 0) m.set('label', `Renommé ${i}`); // an overwritten field: a tombstone
    }
  });
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return doc;
}

describe('trimDecodedContent', () => {
  it('leaves the document identical: same encoding, same values, still editable and observed', () => {
    const doc = decoded();
    const before = Y.encodeStateAsUpdate(doc);
    const json = JSON.stringify(doc.getMap('elements').toJSON());
    expect(trimDecodedContent(doc)).toBe(800); // 200 elements × 4 live fields (an overwritten value keeps no list)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    expect(JSON.stringify(doc.getMap('elements').toJSON())).toBe(json);

    // Edits and observers work as before; another peer converges
    const seen: string[] = [];
    doc.getMap('elements').observeDeep((events) => events.forEach((e) => seen.push(String(e.path[0]))));
    const e0 = doc.getMap<Y.Map<unknown>>('elements').get('e0')!;
    e0.set('positionX', 42);
    expect(seen).toEqual(['e0']);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    expect(other.getMap<Y.Map<unknown>>('elements').get('e0')!.get('positionX')).toBe(42);
    expect(other.getMap<Y.Map<unknown>>('elements').get('e3')!.get('label')).toBe('Renommé 3');
  });
});
