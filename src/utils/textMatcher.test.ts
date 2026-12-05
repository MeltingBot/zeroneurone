import { describe, expect, it } from 'vitest';
import { parseRegexQuery, textMatcher } from './textMatcher';

describe('parseRegexQuery', () => {
  it('plain text is no regex, unless in regex mode', () => {
    expect(parseRegexQuery('Jean')).toBeNull();
    const q = parseRegexQuery('^Je.n', true);
    expect(q?.kind === 'regex' && q.re.source).toBe('^Je.n');
  });

  it('reads /pattern/ and /pattern/i, the closing slash optional while typing', () => {
    const closed = parseRegexQuery('/^jean/i');
    expect(closed?.kind === 'regex' && closed.re.flags).toBe('i');
    const typing = parseRegexQuery('/^jea');
    expect(typing?.kind === 'regex' && typing.re.source).toBe('^jea');
    const escaped = parseRegexQuery('/a\\/b/');
    expect(escaped?.kind === 'regex' && escaped.re.test('a/b')).toBe(true);
  });

  it('a slash alone looks for nothing; a broken pattern or another flag is invalid', () => {
    expect(parseRegexQuery('/')?.kind).toBe('empty');
    expect(parseRegexQuery('/(a/')?.kind).toBe('invalid');
    expect(parseRegexQuery('/a/g')?.kind).toBe('invalid');
    expect(parseRegexQuery('(a', true)?.kind).toBe('invalid');
  });
});

describe('textMatcher', () => {
  it('finds plain text with case ignored', () => {
    expect(textMatcher('lyon')!('Rencontre à Lyon')).toEqual({ index: 12, length: 4 });
  });

  it('finds the regex match, its own length', () => {
    expect(textMatcher('/\\d+/')!('n° 4521 bis')).toEqual({ index: 3, length: 4 });
    expect(textMatcher('/x/')!('abc')).toBeNull();
  });

  it('nothing to look for: no matcher', () => {
    expect(textMatcher('  ')).toBeNull();
    expect(textMatcher('/(a/')).toBeNull();
  });
});
