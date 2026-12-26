import { describe, expect, it } from 'vitest';
import type { Element } from '../types';
import { formatNumber, hexColor, linkDirectionOf, resolveAbsolutePosition } from './graphFormat';

describe('linkDirectionOf', () => {
  it('reads direction, else the deprecated directed flag', () => {
    expect(linkDirectionOf({ direction: 'backward', directed: true })).toBe('backward');
    expect(linkDirectionOf({ direction: undefined as never, directed: true })).toBe('forward');
    expect(linkDirectionOf({ direction: undefined as never, directed: false })).toBe('none');
  });
});

describe('resolveAbsolutePosition', () => {
  const el = (id: string, x: number, y: number, parentGroupId: string | null = null) =>
    ({ id, position: { x, y }, parentGroupId }) as unknown as Element;

  it('adds the positions of the enclosing groups', () => {
    const outer = el('g1', 100, 200);
    const inner = el('g2', 10, 20, 'g1');
    const child = el('c', 1, 2, 'g2');
    const map = new Map([outer, inner, child].map((e) => [e.id, e]));
    expect(resolveAbsolutePosition(child, map)).toEqual({ x: 111, y: 222 });
  });

  it('counts groups in a loop once', () => {
    const a = el('a', 1, 2, 'b');
    const b = el('b', 10, 20, 'a');
    expect(resolveAbsolutePosition(a, new Map([a, b].map((e) => [e.id, e])))).toEqual({ x: 11, y: 22 });
  });

  it('keeps the position when the parent is missing', () => {
    const child = el('c', 5, 6, 'gone');
    expect(resolveAbsolutePosition(child, new Map())).toEqual({ x: 5, y: 6 });
  });
});

describe('formatNumber', () => {
  it('rounds to two decimals, 0 when not finite', () => {
    expect(formatNumber(1.23456)).toBe('1.23');
    expect(formatNumber(-4)).toBe('-4');
    expect(formatNumber(NaN)).toBe('0');
    expect(formatNumber(Infinity)).toBe('0');
  });
});

describe('hexColor', () => {
  it('normalizes hex colours, drops anything else', () => {
    expect(hexColor('#AbCdEf')).toBe('#abcdef');
    expect(hexColor('#F0a')).toBe('#ff00aa');
    expect(hexColor('var(--color-text-tertiary)')).toBeUndefined();
    expect(hexColor('#12345678')).toBeUndefined();
    expect(hexColor(null)).toBeUndefined();
  });
});
