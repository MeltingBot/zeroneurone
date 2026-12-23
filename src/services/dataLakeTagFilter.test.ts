// @vitest-environment jsdom
// The DataLake's views kept to several tags (dataLakeTagFilter.ts): the choice itself (their union read
// on a base: dataLakeTagDensity.test.ts).
import { describe, it, expect, beforeEach } from 'vitest';
import { chosenIndexes, TAGS_SHOWN_MAX, useDataLakeTagFilter, wantedTags } from './dataLakeTagFilter';

describe('the tags the DataLake is kept to', () => {
  beforeEach(() => useDataLakeTagFilter.setState({ tags: [], recent: [] }));

  it('checked and unchecked, never more than the indexes read at once; one tag alone replaces them', () => {
    const f = () => useDataLakeTagFilter.getState();
    f().toggleTag('a');
    f().toggleTag('b');
    expect(f().tags).toEqual(['a', 'b']);
    const before = f().tags;
    f().setTags(['a', 'b']);
    // The same choice: the same list (the views do not read again)
    expect(f().tags).toBe(before);
    f().toggleTag('a');
    expect(f().tags).toEqual(['b']);
    for (let i = 0; i < TAGS_SHOWN_MAX + 3; i++) f().toggleTag(`t${i}`);
    expect(f().tags).toHaveLength(TAGS_SHOWN_MAX);
    f().setTag('z');
    expect(f().tags).toEqual(['z']);
    f().setTag(null);
    expect(f().tags).toEqual([]);
  });

  it('the indexes of the tags chosen come first, and a view reads them only once all are built', () => {
    useDataLakeTagFilter.getState().setTags(['b', 'c']);
    expect(wantedTags(['a', 'b', 'c'], (t) => (t === 'a' ? '#f00' : null)).map((x) => x.tag)).toEqual(['b', 'c', 'a']);
    const idx = [{ tag: 'b', name: 'tag-canvas:b' }];
    expect(chosenIndexes([], idx)).toBeUndefined();
    expect(chosenIndexes(['b', 'c'], idx)).toBeNull();
    expect(chosenIndexes(['b'], idx)).toEqual(idx);
  });
});
