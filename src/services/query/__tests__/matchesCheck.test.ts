import { describe, it, expect } from 'vitest';
import { refusedMatches, findRefusedMatches } from '../matchesCheck';
import type { QueryNode } from '../types';

describe('refusedMatches', () => {
  it('accepts what the linear engine runs, with or without slashes', () => {
    expect(refusedMatches('/^[0-9]{9}$/')).toBeNull();
    expect(refusedMatches('/delmas/i')).toBeNull();
    expect(refusedMatches('a+b')).toBeNull();
  });

  it('refuses back references and lookaround, and says why', () => {
    expect(refusedMatches('/(a)\\1/')).toContain('back references');
    expect(refusedMatches('/(?<n>a)\\k<n>/')).toContain('back references');
    expect(refusedMatches('/a(?!b)/')).toContain('lookaround');
  });

  it('refuses an invalid pattern', () => {
    expect(refusedMatches('/a(/')).toContain('Invalid regular expression');
  });
});

describe('findRefusedMatches', () => {
  const cond = (value: string, operator = 'matches') =>
    ({ type: 'condition', field: 'txt', operator, value }) as QueryNode;

  it('finds a refused pattern deep in the query', () => {
    const ast = {
      type: 'and',
      children: [cond('x', 'eq'), { type: 'not', child: { type: 'or', children: [cond('/ok/'), cond('/(a)\\1/')] } }],
    } as unknown as QueryNode;
    expect(findRefusedMatches(ast)).toContain('back references');
  });

  it('ignores other operators and supported patterns', () => {
    expect(findRefusedMatches(cond('(a)\\1', 'contains'))).toBeNull();
    expect(findRefusedMatches(cond('/^a$/'))).toBeNull();
  });
});
