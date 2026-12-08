// Expressions de valeur des conditions (src/planner/values.ts) : repli, choix dans des objets (imbriqué,
// premier par parent), conversions (texte, nombre, instant, civil, jour), dates écrites { $date },
// présence ; puis dans query (conditions sur expression).

import { describe, expect, it } from 'vitest';
import { compileValue, extract, present, type ValueSpec } from '../../src/planner/values';
import { compileQuery, matches } from '../../src/planner/query';
import type { Doc } from '../../src/engine';

const vals = (doc: Doc, spec: ValueSpec) => extract(doc, compileValue(spec)).values;
const local = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).getTime();

describe('expressions de valeur', () => {
  const doc: Doc = {
    id: 'x',
    date: null,
    range: { start: '2024-03-05T10:00:00.000Z' },
    tags: ['A', 'b'],
    score: '12 rue',
    created: '2024-01-01T00:00:00.000Z',
    props: [
      { key: 'Ville', value: 'Lyon' },
      { key: 'ville', value: 'Paris' },
      { key: 'Naissance', value: { $date: '1980-05-01T22:00:00.000Z' } },
      { key: 'Jour', value: '2024-03-12T00:00:00Z' },
      { key: 'Heure', value: '2024-03-12 09:30' },
      { key: 'Liste', value: [1, 2] },
    ],
    events: [
      { label: 'RDV', props: [{ key: 'lieu', value: 'Lyon' }, { key: 'Lieu', value: 'Nice' }] },
      { label: 'Fin', geo: { center: { lat: 1, lng: 2 } }, props: [{ key: 'LIEU', value: 'Brest' }] },
    ],
  };

  it('repli : le premier chemin qui a une valeur', () => {
    expect(vals(doc, { path: 'date', fallback: ['range.start'], cast: 'instant' })).toEqual([Date.parse('2024-03-05T10:00:00.000Z')]);
    expect(vals(doc, { path: 'absent', fallback: ['also.absent'] })).toEqual([]);
  });

  it('choix : par un champ (avec ou sans majuscules), toutes les valeurs, ou la première par parent', () => {
    expect(vals(doc, { path: 'props', pick: { field: 'key', equals: 'ville', fold: 'case', take: 'value' } })).toEqual(['Lyon', 'Paris']);
    expect(vals(doc, { path: 'props', pick: { field: 'key', equals: 'ville', take: 'value' } })).toEqual(['Paris']);
    expect(vals(doc, { path: 'props', pick: { field: 'key', equals: 'liste', fold: 'case', take: 'value' } })).toEqual([1, 2]);
    expect(vals(doc, { path: 'events', pick: { take: 'label' } })).toEqual(['RDV', 'Fin']);
    // La première propriété « lieu » de chaque événement
    expect(vals(doc, { path: 'events', pick: { take: 'props', then: { field: 'key', equals: 'lieu', fold: 'case', take: 'value', first: true } } })).toEqual(['Lyon', 'Brest']);
    expect(vals(doc, { path: 'events', pick: { take: ['geo.lat', 'geo.center.lat'] } })).toEqual([1]);
  });

  it('conversions', () => {
    expect(vals(doc, { path: 'tags', cast: 'text' })).toEqual(['A', 'b']);
    expect(vals(doc, { path: 'score', cast: 'number' })).toEqual([12]);
    expect(vals(doc, { path: 'created', cast: 'number' })).toEqual([2024]); // un texte : son nombre de tête
    expect(vals(doc, { path: 'created', cast: 'instant' })).toEqual([Date.parse('2024-01-01T00:00:00.000Z')]);
    const pick = (k: string) => ({ path: 'props', pick: { field: 'key', equals: k, fold: 'case' as const, take: 'value' } });
    expect(vals(doc, { ...pick('naissance'), cast: 'number' })).toEqual([Date.parse('1980-05-01T22:00:00.000Z')]); // { $date } : en ms
    expect(vals(doc, { ...pick('naissance'), cast: 'text' })).toEqual(['1980-05-01T22:00:00.000Z']);
    expect(vals(doc, pick('naissance'))).toEqual(['1980-05-01T22:00:00.000Z']);
    expect(vals(doc, { ...pick('jour'), cast: 'civil' })).toEqual([Date.parse('2024-03-12T00:00:00Z')]); // avec fuseau : l'instant
    expect(vals(doc, { ...pick('jour'), cast: 'instant' })).toEqual([Date.parse('2024-03-12T00:00:00Z')]);
    expect(vals(doc, { ...pick('heure'), cast: 'civil' })).toEqual([local(2024, 3, 12, 9, 30)]); // sans fuseau : local
    expect(vals(doc, { ...pick('heure'), cast: ['civil', 'day'] })).toEqual([Date.UTC(2024, 2, 12) / 86_400_000]);
    expect(vals(doc, { path: 'tags', cast: 'civil' })).toEqual([]); // pas une date
  });

  it('présence', () => {
    const p = (d: Doc, spec: ValueSpec, mode: 'present' | 'truthyList') => {
      const r = extract(d, compileValue(spec));
      return present(r.values, r.list, mode);
    };
    expect(p({ id: 'a', v: '' }, { path: 'v' }, 'present')).toBe(false);
    expect(p({ id: 'a', v: 0 }, { path: 'v' }, 'truthyList')).toBe(true); // une valeur seule : présente
    expect(p({ id: 'a', v: [0, false, ''] }, { path: 'v' }, 'truthyList')).toBe(false); // une liste : une valeur vraie
    expect(p({ id: 'a', v: [0, 3] }, { path: 'v' }, 'truthyList')).toBe(true);
  });

  it('dans une requête : conditions sur expression', () => {
    const q = (e: unknown) => matches(doc, compileQuery(e));
    expect(q({ path: 'props', pick: { field: 'key', equals: 'ville', fold: 'case', take: 'value' }, cast: 'text', op: 'eq', value: 'paris', fold: 'case' })).toBe(true);
    expect(q({ path: 'date', fallback: ['range.start'], cast: ['instant', 'day'], op: 'eq', value: Date.UTC(2024, 2, 5) / 86_400_000 })).toBe(true);
    expect(q({ path: 'props', pick: { field: 'key', equals: 'absent', take: 'value' }, op: 'exists', exists: 'present' })).toBe(false);
    expect(() => compileQuery({ path: 'x', op: 'eq', value: 1, cast: 'roman' })).toThrow();
    expect(() => compileQuery({ path: 'x', op: 'eq', value: 1, exists: 'present' })).toThrow();
    expect(() => compileQuery({ path: 'x', op: 'eq', value: 1, pick: { field: 'k', take: 'v' } })).toThrow();
  });
});
