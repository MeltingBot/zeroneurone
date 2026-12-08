import { describe, it, expect } from 'vitest';
import { simplify, type EngineQuery } from './translate';

const NEVER: EngineQuery = { path: '_q.never', op: 'exists' };
const EVERY: EngineQuery = { not: NEVER };
const A: EngineQuery = { path: 'a', op: 'eq', value: 1 };
const B: EngineQuery = { path: 'b', op: 'eq', value: 2 };

describe('simplify', () => {
  it('folds nothing and everything, keeps the rest', () => {
    expect(simplify({ and: [A, NEVER] })).toEqual(NEVER);
    expect(simplify({ and: [A, EVERY] })).toEqual(A);
    expect(simplify({ and: [EVERY, EVERY] })).toEqual(EVERY);
    expect(simplify({ or: [A, EVERY] })).toEqual(EVERY);
    expect(simplify({ or: [NEVER, B] })).toEqual(B);
    expect(simplify({ or: [NEVER, NEVER] })).toEqual(NEVER);
    expect(simplify({ not: { and: [A, NEVER] } })).toEqual(EVERY);
    expect(simplify({ not: { not: A } })).toEqual(A);
    expect(simplify({ and: [A, { or: [B, { and: [NEVER] }] }] })).toEqual({ and: [A, B] });
    expect(simplify({ and: [A, B] })).toEqual({ and: [A, B] });
  });
});
