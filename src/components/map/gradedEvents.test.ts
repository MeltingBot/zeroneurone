import { describe, it, expect } from 'vitest';
import type { Element } from '../../types';
import { withGradedEvents } from './gradedEvents';

const none = { minConfidence: null, evaluationSources: null, evaluationInfos: null };
const d = new Date(2024, 0, 1);
const el = (id: string, events: unknown[]) => ({ id, events }) as unknown as Element;

describe('withGradedEvents', () => {
  const a = el('a', [
    { id: 'low', date: d, confidence: 10 },
    { id: 'high', date: d, confidence: 90 },
    { id: 'plain', date: d },
  ]);
  const b = el('b', [{ id: 'x', date: d }]);
  const c = el('c', []);

  it('keeps the same array when no filter drops anything', () => {
    const list = [a, b, c];
    expect(withGradedEvents(list, none, 'zeroneurone')).toBe(list);
  });

  it('drops graded events under the minimum confidence, keeps references of untouched elements', () => {
    const out = withGradedEvents([a, b, c], { ...none, minConfidence: 50 }, 'zeroneurone');
    expect(out[0].events.map((e) => e.id)).toEqual(['high', 'plain']);
    expect(out[1]).toBe(b);
    expect(out[2]).toBe(c);
    expect(a.events).toHaveLength(3);
  });

  it('applies the grid filters of a two-axis model', () => {
    const g = el('g', [
      { id: 'a1', date: d, evaluation: { scale: 'admiralty', source: 'A', info: '1' } },
      { id: 'e5', date: d, evaluation: { scale: 'admiralty', source: 'E', info: '5' } },
    ]);
    const out = withGradedEvents([g], { ...none, evaluationSources: ['A', 'B'] }, 'admiralty');
    expect(out[0].events.map((e) => e.id)).toEqual(['a1']);
  });
});
