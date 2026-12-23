import { describe, expect, it } from 'vitest';
import { applySuggestion } from './applySuggestion';

describe('applySuggestion', () => {
  it('replaces the token being typed and moves the caret after the space', () => {
    expect(applySuggestion('vil', 3, 'ville')).toEqual({ text: 'ville ', caret: 6 });
  });
  it('keeps what comes before, stopping at spaces, parentheses and operators', () => {
    expect(applySuggestion('tag = "a" AND (vi', 17, 'ville')).toEqual({ text: 'tag = "a" AND (ville ', caret: 21 });
    expect(applySuggestion('ville=Par', 9, '"Paris"')).toEqual({ text: 'ville="Paris" ', caret: 14 });
  });
  it('drops the spaces that followed the caret', () => {
    expect(applySuggestion('vi   AND x', 2, 'ville')).toEqual({ text: 'ville AND x', caret: 6 });
  });
});
