import { describe, it, expect } from 'vitest';
import { confidenceOptions, confidencePatch, evaluationPatch, nullableGrading, isElementGraded } from './grading';
import { withGrading } from '../utils/propertyRows';

describe('companion grading helpers', () => {
  it('offers steps of 10, plus an off-step current value', () => {
    expect(confidenceOptions(null)).toHaveLength(11);
    expect(confidenceOptions(70)).toHaveLength(11);
    expect(confidenceOptions(75)).toContain(75);
    expect(confidenceOptions(75).indexOf(75)).toBe(8);
  });

  it('turns a picked percentage into a patch, empty clearing it', () => {
    expect(confidencePatch('40')).toEqual({ confidence: 40 });
    expect(confidencePatch('0')).toEqual({ confidence: 0 });
    const cleared = confidencePatch('');
    expect('confidence' in cleared && cleared.confidence === undefined).toBe(true);
  });

  it('builds the evaluation of a grid axis by axis', () => {
    const first = evaluationPatch(undefined, 'europol', 'source', 'B');
    expect(first.evaluation).toEqual({ scale: 'europol', source: 'B', info: null });
    const second = evaluationPatch(first.evaluation, 'europol', 'info', '2');
    expect(second.evaluation).toEqual({ scale: 'europol', source: 'B', info: '2' });
  });

  it('clears the evaluation when both axes are emptied', () => {
    const one = { scale: 'europol' as const, source: 'B', info: null };
    const patch = evaluationPatch(one, 'europol', 'source', '');
    expect('evaluation' in patch && patch.evaluation === undefined).toBe(true);
  });

  it('replaces a grading made in another scale', () => {
    const old = { scale: 'admiralty' as const, source: 'C', info: '3' };
    expect(evaluationPatch(old, 'europol', 'info', '1').evaluation).toEqual({ scale: 'europol', source: null, info: '1' });
  });

  it('maps cleared fields to null for elements and links, only the touched ones', () => {
    expect(nullableGrading({ confidence: undefined })).toEqual({ confidence: null });
    expect(nullableGrading({ confidence: 50 })).toEqual({ confidence: 50 });
    expect(nullableGrading({ evaluation: undefined })).toEqual({ evaluation: null });
    expect(nullableGrading({})).toEqual({});
  });

  it('removes a cleared grading key from a property instead of storing undefined', () => {
    const prop = { key: 'k', type: 'text' as const, value: 'v', confidence: 30 };
    const next = withGrading(prop, { confidence: undefined });
    expect('confidence' in next).toBe(false);
  });

  it('shows an element as graded only in the field of the model, or in another scale muted', () => {
    expect(isElementGraded({ confidence: 50, evaluation: null }, 'zeroneurone')).toBe(true);
    expect(isElementGraded({ confidence: 50, evaluation: null }, 'europol')).toBe(false);
    expect(isElementGraded({ confidence: null, evaluation: { scale: 'europol', source: 'A', info: '1' } }, 'admiralty')).toBe(true);
  });
});
