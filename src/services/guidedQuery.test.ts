import { describe, it, expect } from 'vitest';
import { GUIDED_EMPTY, guidedAst } from './guidedQuery';
import { serializeQuery } from './query/serializer';
import { parseQuery } from './query/parser';
import { planLinkQuery } from './query/ndb/importedLinks';

describe('guided search: the ZNQuery of its blocks', () => {
  it('nothing chosen: no query; a type or someone alone: a query', () => {
    expect(guidedAst(GUIDED_EMPTY)).toBeNull();
    expect(serializeQuery(guidedAst({ ...GUIDED_EMPTY, what: { kind: 'links', type: 'message' } })!)).toBe('type = "link" AND label = "message"');
    expect(serializeQuery(guidedAst({ ...GUIDED_EMPTY, who: 'X', direction: 'out' })!)).toBe('type = "link" AND from.label = "X"');
  });

  it('messages sent by someone near a point over days: a link query its planner reads', () => {
    const ast = guidedAst({
      ...GUIDED_EMPTY,
      what: { kind: 'links', type: 'message' },
      who: 'Téléphone A',
      direction: 'out',
      where: { kind: 'point', lat: 48.8566, lng: 2.3522, radiusM: 500 },
      from: '2024-03-12',
      to: '2024-03-12',
    })!;
    const text = serializeQuery(ast);
    expect(text).toBe('type = "link" AND label = "message" AND from.label = "Téléphone A" AND geo NEAR 48.8566,2.3522 500m 10min AND date >= 2024-03-12 AND date < 2024-03-13');
    // Read back the same
    expect(serializeQuery(parseQuery(text).ast!)).toBe(text);
    const plan = planLinkQuery(ast)!;
    expect(plan.near).toMatchObject({ kind: 'near', radiusKm: 0.5, marginMs: 600_000 });
    expect(plan.span).not.toBeNull();
  });

  it('elements of a tag linked to someone, in a zone', () => {
    const ast = guidedAst({
      ...GUIDED_EMPTY,
      what: { kind: 'elements', tag: 'personne' },
      who: 'Téléphone A',
      where: { kind: 'zone', ring: [[48, 2], [49, 2], [48, 3]] },
    })!;
    const text = serializeQuery(ast);
    expect(text).toContain('tag = "personne"');
    expect(text).toContain('WITHIN 1');
    expect(text).toContain('geo INSIDE (48 2, 49 2, 48 3)');
    expect(parseQuery(text).error).toBeNull();
  });

  it('both directions: either end', () => {
    const text = serializeQuery(guidedAst({ ...GUIDED_EMPTY, who: 'X', from: '2024-01-01' })!);
    expect(text).toContain('(from.label = "X" OR to.label = "X")');
  });
});
