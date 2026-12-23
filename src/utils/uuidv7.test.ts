import { describe, expect, it } from 'vitest';
import { uuidv7Generator } from './uuidv7';

const SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('uuidv7Generator', () => {
  it('makes version 7 ids, with the time of their making in the first 48 bits', () => {
    const id = uuidv7Generator(() => 0x0190_1234_5678)();
    expect(id).toMatch(SHAPE);
    expect(id.slice(0, 13)).toBe('01901234-5678');
  });

  it('rises strictly as text in the order they are made, within a millisecond and beyond its 4 096 counts', () => {
    let t = 1_700_000_000_000;
    const next = uuidv7Generator(() => t);
    const ids: string[] = [];
    for (let i = 0; i < 10_000; i++) ids.push(next()); // more than 4 096 in one millisecond
    t += 5;
    for (let i = 0; i < 100; i++) ids.push(next());
    t -= 1_000; // a clock gone back
    for (let i = 0; i < 100; i++) ids.push(next());
    for (const id of ids) expect(id).toMatch(SHAPE);
    for (let i = 1; i < ids.length; i++) expect(ids[i - 1]! < ids[i]!).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps different random bits for ids of the same count', () => {
    const a = uuidv7Generator(() => 1)();
    const b = uuidv7Generator(() => 1)();
    expect(a.slice(0, 18)).toBe(b.slice(0, 18));
    expect(a).not.toBe(b);
  });
});
