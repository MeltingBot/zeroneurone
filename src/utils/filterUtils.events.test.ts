import { describe, it, expect } from 'vitest';
import { eventMatchesGradingFilters } from './filterUtils';

const none = { minConfidence: null, evaluationSources: null, evaluationInfos: null };
const reliable = { ...none, evaluationSources: ['A', 'B'] };

describe('eventMatchesGradingFilters', () => {
  it('lets an ungraded event follow its element', () => {
    expect(eventMatchesGradingFilters({}, reliable, 'europol')).toBe(true);
    expect(eventMatchesGradingFilters({}, { ...none, minConfidence: 80 }, 'zeroneurone')).toBe(true);
  });

  it('judges a graded event on its own grading', () => {
    expect(eventMatchesGradingFilters({ evaluation: { scale: 'europol', source: 'B', info: '3' } }, reliable, 'europol')).toBe(true);
    expect(eventMatchesGradingFilters({ evaluation: { scale: 'europol', source: 'C', info: '1' } }, reliable, 'europol')).toBe(false);
    expect(eventMatchesGradingFilters({ confidence: 50 }, { ...none, minConfidence: 60 }, 'zeroneurone')).toBe(false);
    expect(eventMatchesGradingFilters({ confidence: 60 }, { ...none, minConfidence: 60 }, 'zeroneurone')).toBe(true);
  });

  it('hides an event graded in another scale while a grading filter is on', () => {
    const admiralty = { evaluation: { scale: 'admiralty' as const, source: 'A', info: '1' } };
    expect(eventMatchesGradingFilters(admiralty, reliable, 'europol')).toBe(false);
    expect(eventMatchesGradingFilters(admiralty, none, 'europol')).toBe(true);
  });

  it('ignores the grading of the other model', () => {
    expect(eventMatchesGradingFilters({ confidence: 10 }, { ...reliable, minConfidence: 90 }, 'europol')).toBe(true);
    expect(eventMatchesGradingFilters({ evaluation: { scale: 'europol', source: 'C', info: '4' } }, { ...reliable, minConfidence: null }, 'zeroneurone')).toBe(true);
  });
});
