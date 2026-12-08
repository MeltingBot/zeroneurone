import { describe, it, expect } from 'vitest';
import { isRenderedPartOf, reportedLinkIds, edgeLinkIds } from './selectionEcho';

const set = (...ids: string[]) => new Set(ids);

describe('isRenderedPartOf', () => {
  it('recognises the echo of a selection partly off screen', () => {
    // Store: a, b, c selected; only a and b rendered; React Flow reports a, b
    expect(isRenderedPartOf(['a', 'b'], set('a', 'b', 'c'), set('a', 'b', 'x'))).toBe(true);
  });

  it('sees a new selection made on the canvas', () => {
    // The user selects x alone
    expect(isRenderedPartOf(['x'], set('a', 'b', 'c'), set('a', 'b', 'x'))).toBe(false);
  });

  it('sees a rendered item dropped from the selection', () => {
    expect(isRenderedPartOf(['a'], set('a', 'b'), set('a', 'b'))).toBe(false);
  });

  it('recognises an empty echo when nothing selected is rendered', () => {
    expect(isRenderedPartOf([], set('c'), set('a', 'b'))).toBe(true);
  });
});

describe('reportedLinkIds (merged lines)', () => {
  // One line for a and b, drawn under the id of a; c alone
  const merged = { id: 'a', data: { bundle: { ids: ['a', 'b'] } } };
  const lone = { id: 'c', data: {} };
  const rendered = new Set([merged, lone].flatMap(edgeLinkIds));

  it('recognises the echo of one link picked from a merged line, not the id of the line', () => {
    // b picked from the list: React Flow reports the line (a) still selected
    const reported = reportedLinkIds([merged], set('b'));
    expect(reported).toEqual(['b']);
    expect(isRenderedPartOf(reported, set('b'), rendered)).toBe(true);
  });

  it('recognises the echo of a merged line clicked (both its links selected)', () => {
    expect(isRenderedPartOf(reportedLinkIds([merged], set('a', 'b')), set('a', 'b'), rendered)).toBe(true);
  });

  it('sees a merged line newly selected on the canvas', () => {
    expect(isRenderedPartOf(reportedLinkIds([merged], set('c')), set('c'), rendered)).toBe(false);
  });

  it('reads a lone edge as its own link', () => {
    expect(reportedLinkIds([lone], set())).toEqual(['c']);
  });
});
