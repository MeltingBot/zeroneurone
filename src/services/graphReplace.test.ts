import { describe, it, expect } from 'vitest';
import { planReplace, replacePattern } from './graphReplace';
import type { Element, Link } from '../types';

const el = (id: string, label: string, extra: Partial<Element> = {}) => ({ id, label, notes: '', properties: [], ...extra }) as unknown as Element;
const lk = (id: string, label: string, extra: Partial<Link> = {}) => ({ id, label, notes: '', properties: [], ...extra }) as unknown as Link;

describe('planReplace', () => {
  it('replaces plain text in labels, notes and text properties, case ignored, every occurrence', () => {
    const elements = [
      el('a', 'Société Alpha', {
        notes: 'Alpha puis ALPHA',
        properties: [
          { key: 'raison', value: 'alpha sarl' },
          { key: 'site', value: 'https://alpha.example', type: 'link' },
          { key: 'pays', value: 'FR', type: 'country' },
          { key: 'n', value: 3, type: 'number' },
        ],
      }),
      el('b', 'Beta'),
    ];
    const plan = planReplace(elements, [], 'alpha', 'Omega')!;
    expect(plan.total).toBe(4);
    expect(plan.elements).toHaveLength(1);
    const [change] = plan.elements;
    expect(change.after.label).toBe('Société Omega');
    expect(change.after.notes).toBe('Omega puis Omega');
    expect(change.after.properties!.map((p) => p.value)).toEqual(['Omega sarl', 'https://alpha.example', 'FR', 3]);
    expect(change.before).toEqual({ label: 'Société Alpha', notes: 'Alpha puis ALPHA', properties: elements[0].properties });
  });

  it('leaves reference properties alone', () => {
    const plan = planReplace([el('a', 'x', { properties: [
      { key: 'DataLake', value: 'alpha-1' },
      { key: 'DataLakeRef', value: 'alpha' },
      { key: 'device_key', value: 'alpha-phone' },
    ] })], [], 'alpha', 'beta');
    expect(plan!.total).toBe(0);
  });

  it('leaves untouched fields out of the change', () => {
    const plan = planReplace([el('a', 'Gamma', { notes: 'rien' })], [], 'gam', 'Kap')!;
    expect(plan.elements[0].after).toEqual({ label: 'Kapma' });
    expect(plan.elements[0].before).toEqual({ label: 'Gamma' });
  });

  it('reads the replacement literally in plain text', () => {
    const plan = planReplace([el('a', 'prix 10')], [], '10', '$1 & $&')!;
    expect(plan.elements[0].after.label).toBe('prix $1 & $&');
  });

  it('uses regex groups, flags and anchors', () => {
    const elements = [el('a', '06 39 98 00 01'), el('b', 'x 06 39 98 00 02')];
    const plan = planReplace(elements, [], '/^06 (\\d\\d)/', '+33 6 $1', false)!;
    expect(plan.elements.map((c) => c.after.label)).toEqual(['+33 6 39 98 00 01']);
    const named = planReplace([el('a', 'Dupont Jean')], [], '(?<nom>\\w+) (?<prenom>\\w+)', '$<prenom> $<nom> $$', true)!;
    expect(named.elements[0].after.label).toBe('Jean Dupont $');
    const cased = planReplace([el('a', 'ABC abc')], [], '/abc/i', 'x')!;
    expect(cased.elements[0].after.label).toBe('x x');
  });

  it('ignores empty matches', () => {
    const plan = planReplace([el('a', 'abc')], [], 'x*', 'Y', true)!;
    expect(plan.total).toBe(0);
  });

  it('keeps to the scope when given, links included', () => {
    const elements = [el('a', 'nom'), el('b', 'nom')];
    const links = [lk('l1', 'nom'), lk('l2', 'nom')];
    const plan = planReplace(elements, links, 'nom', 'N', false, { elementIds: new Set(['b']), linkIds: new Set(['l1']) })!;
    expect(plan.elements.map((c) => c.id)).toEqual(['b']);
    expect(plan.links.map((c) => c.id)).toEqual(['l1']);
    expect(plan.total).toBe(2);
  });

  it('finds nothing to look for in an empty or invalid search', () => {
    expect(planReplace([el('a', 'x')], [], '  ', 'y')).toBeNull();
    expect(planReplace([el('a', 'x')], [], '/(/', 'y')).toBeNull();
    expect(replacePattern('a.b')!.re.test('aXb')).toBe(false);
  });
});

describe('planReplace options', () => {
  const elements = [el('a', 'Marc et Marcel au marché', { notes: 'marc, MARC' })];

  it('keeps to whole words, accented letters counted as letters', () => {
    const plan = planReplace(elements, [], 'marc', 'Paul', false, undefined, { wholeWord: true })!;
    expect(plan.elements[0].after.label).toBe('Paul et Marcel au marché');
    expect(plan.elements[0].after.notes).toBe('Paul, Paul');
    const accent = planReplace([el('b', 'été étés')], [], 'été', 'x', false, undefined, { wholeWord: true })!;
    expect(accent.elements[0].after.label).toBe('x étés');
  });

  it('matches capitals as typed', () => {
    const plan = planReplace(elements, [], 'Marc', 'Paul', false, undefined, { wholeWord: true, matchCase: true })!;
    expect(plan.elements[0].after).toEqual({ label: 'Paul et Marcel au marché' });
    expect(plan.total).toBe(1);
  });

  it('leaves a regex as written', () => {
    const plan = planReplace(elements, [], '/marc/i', 'P', false, undefined, { wholeWord: true, matchCase: true })!;
    expect(plan.total).toBe(5);
  });
});
