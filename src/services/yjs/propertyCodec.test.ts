import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { propertiesFromYjs, propertyToYjs } from './propertyCodec';

describe('propertyCodec', () => {
  it('writes an ungraded property in the shape older versions write', () => {
    expect(propertyToYjs({ key: 'k', value: 'v' })).toEqual({ key: 'k', value: 'v', type: 'text' });
  });

  it('round-trips a dated, graded property through a Y.Doc', () => {
    const doc = new Y.Doc();
    const prop = { key: 'Born', value: new Date('1980-02-03T00:00:00Z'), type: 'date' as const, confidence: 60 };
    doc.getMap('m').set('properties', [propertyToYjs(prop)]);
    expect(propertiesFromYjs(doc.getMap('m').get('properties'))).toEqual([prop]);
  });

  it('reads a property a peer wrote as a Y.Map and drops an invalid grading', () => {
    const doc = new Y.Doc();
    const list = new Y.Array<Y.Map<unknown>>();
    doc.getMap('m').set('properties', list);
    const item = new Y.Map<unknown>();
    list.push([item]);
    item.set('key', 'Phone');
    item.set('value', '0600');
    item.set('evaluation', { scale: 'nato', source: 'A', info: '1' });
    expect(propertiesFromYjs(list)).toEqual([{ key: 'Phone', value: '0600', type: 'text' }]);
  });
});
