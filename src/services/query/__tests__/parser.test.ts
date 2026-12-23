import { describe, it, expect } from 'vitest';
import { parseQuery } from '../parser';
import type { QueryNode, QueryCondition, QueryAnd, QueryOr, QueryNot } from '../types';

// Helper: expect a successful parse and return the AST
function parse(input: string): QueryNode {
  const result = parseQuery(input);
  expect(result.error).toBeNull();
  return result.ast!;
}

// Helper: expect a parse error
function parseError(input: string) {
  const result = parseQuery(input);
  expect(result.ast).toBeNull();
  expect(result.error).not.toBeNull();
  return result.error!;
}

// ── Simple conditions ──

describe('parser — simple conditions', () => {
  it('field = "string"', () => {
    const ast = parse('tag = "personne"') as QueryCondition;
    expect(ast.type).toBe('condition');
    expect(ast.field).toBe('tag');
    expect(ast.operator).toBe('eq');
    expect(ast.value).toBe('personne');
  });

  it('field != "string"', () => {
    const ast = parse('tag != "archivé"') as QueryCondition;
    expect(ast.operator).toBe('neq');
    expect(ast.value).toBe('archivé');
  });

  it('field > number', () => {
    const ast = parse('confidence > 60') as QueryCondition;
    expect(ast.operator).toBe('gt');
    expect(ast.value).toBe(60);
  });

  it('field >= number', () => {
    const ast = parse('confidence >= 50') as QueryCondition;
    expect(ast.operator).toBe('gte');
    expect(ast.value).toBe(50);
  });

  it('field < number', () => {
    const ast = parse('confidence < 30') as QueryCondition;
    expect(ast.operator).toBe('lt');
    expect(ast.value).toBe(30);
  });

  it('field <= number', () => {
    const ast = parse('confidence <= 100') as QueryCondition;
    expect(ast.operator).toBe('lte');
    expect(ast.value).toBe(100);
  });

  it('field = date', () => {
    const ast = parse('date = 2024-01-15') as QueryCondition;
    expect(ast.operator).toBe('eq');
    expect(ast.value).toBeInstanceOf(Date);
    expect((ast.value as Date).getFullYear()).toBe(2024);
    expect((ast.value as Date).getMonth()).toBe(0);
    expect((ast.value as Date).getDate()).toBe(15);
  });

  it('field >= date', () => {
    const ast = parse('date >= 2024-01-01') as QueryCondition;
    expect(ast.operator).toBe('gte');
    expect(ast.value).toBeInstanceOf(Date);
  });

  it('field = boolean true', () => {
    const ast = parse('has_geo = true') as QueryCondition;
    expect(ast.operator).toBe('eq');
    expect(ast.value).toBe(true);
  });

  it('field = boolean false', () => {
    const ast = parse('group = false') as QueryCondition;
    expect(ast.operator).toBe('eq');
    expect(ast.value).toBe(false);
  });

  it('field with negative number', () => {
    const ast = parse('score > -5') as QueryCondition;
    expect(ast.operator).toBe('gt');
    expect(ast.value).toBe(-5);
  });

  it('field with decimal number', () => {
    const ast = parse('ratio = 3.14') as QueryCondition;
    expect(ast.value).toBe(3.14);
  });
});

// ── String operators ──

describe('parser — string operators', () => {
  it('CONTAINS', () => {
    const ast = parse('notes CONTAINS "blanchiment"') as QueryCondition;
    expect(ast.operator).toBe('contains');
    expect(ast.value).toBe('blanchiment');
  });

  it('STARTS', () => {
    const ast = parse('label STARTS "Jean"') as QueryCondition;
    expect(ast.operator).toBe('starts');
    expect(ast.value).toBe('Jean');
  });

  it('ENDS', () => {
    const ast = parse('label ENDS "SA"') as QueryCondition;
    expect(ast.operator).toBe('ends');
    expect(ast.value).toBe('SA');
  });

  it('MATCHES regex', () => {
    const ast = parse('"Numero SIREN" MATCHES /^[0-9]{9}$/') as QueryCondition;
    expect(ast.operator).toBe('matches');
    expect(ast.value).toBe('/^[0-9]{9}$/');
  });

  it('MATCHES regex with the i flag', () => {
    const ast = parse('label MATCHES /^jean/i AND tag = "x"');
    expect(ast.type).toBe('and');
    const first = (ast as { children: QueryCondition[] }).children[0];
    expect(first.value).toBe('/^jean/i');
  });
});

// ── Existence operators ──

describe('parser — EXISTS / NOT EXISTS', () => {
  it('EXISTS', () => {
    const ast = parse('email EXISTS') as QueryCondition;
    expect(ast.operator).toBe('exists');
    expect(ast.value).toBeNull();
  });

  it('NOT EXISTS', () => {
    const ast = parse('date NOT EXISTS') as QueryCondition;
    expect(ast.operator).toBe('not_exists');
    expect(ast.value).toBeNull();
  });
});

// ── Quoted fields ──

describe('parser — quoted fields', () => {
  it('quoted field with spaces', () => {
    const ast = parse('"Numero SIREN" = "123456789"') as QueryCondition;
    expect(ast.field).toBe('Numero SIREN');
    expect(ast.value).toBe('123456789');
  });

  it('quoted field with escape', () => {
    const ast = parse('"champ \\"complexe\\"" = "val"') as QueryCondition;
    expect(ast.field).toBe('champ "complexe"');
  });
});

// ── Dotted fields ──

describe('parser — dotted fields', () => {
  it('from.label', () => {
    const ast = parse('from.label = "Alice"') as QueryCondition;
    expect(ast.field).toBe('from.label');
  });

  it('date.start', () => {
    const ast = parse('date.start >= 2024-01-01') as QueryCondition;
    expect(ast.field).toBe('date.start');
  });

  it('to.tag', () => {
    const ast = parse('to.tag = "entreprise"') as QueryCondition;
    expect(ast.field).toBe('to.tag');
  });
});

// ── Logical operators ──

describe('parser — AND', () => {
  it('two conditions ANDed', () => {
    const ast = parse('tag = "personne" AND ville = "Paris"') as QueryAnd;
    expect(ast.type).toBe('and');
    expect(ast.children).toHaveLength(2);
    expect((ast.children[0] as QueryCondition).field).toBe('tag');
    expect((ast.children[1] as QueryCondition).field).toBe('ville');
  });

  it('three conditions ANDed', () => {
    const ast = parse('a = "1" AND b = "2" AND c = "3"') as QueryAnd;
    expect(ast.type).toBe('and');
    expect(ast.children).toHaveLength(3);
  });
});

describe('parser — OR', () => {
  it('two conditions ORed', () => {
    const ast = parse('tag = "personne" OR tag = "entreprise"') as QueryOr;
    expect(ast.type).toBe('or');
    expect(ast.children).toHaveLength(2);
  });
});

describe('parser — NOT', () => {
  it('NOT condition', () => {
    const ast = parse('NOT tag = "archivé"') as QueryNot;
    expect(ast.type).toBe('not');
    expect((ast.child as QueryCondition).field).toBe('tag');
  });

  it('NOT parenthesized group', () => {
    const ast = parse('NOT (tag = "archivé")') as QueryNot;
    expect(ast.type).toBe('not');
    expect(ast.child.type).toBe('condition');
  });
});

// ── Operator precedence ──

describe('parser — operator precedence', () => {
  it('AND binds tighter than OR', () => {
    // a OR b AND c  →  OR(a, AND(b, c))
    const ast = parse('a = "1" OR b = "2" AND c = "3"') as QueryOr;
    expect(ast.type).toBe('or');
    expect(ast.children).toHaveLength(2);
    expect(ast.children[0].type).toBe('condition');
    expect(ast.children[1].type).toBe('and');
  });

  it('parentheses override precedence', () => {
    // (a OR b) AND c  →  AND(OR(a, b), c)
    const ast = parse('(a = "1" OR b = "2") AND c = "3"') as QueryAnd;
    expect(ast.type).toBe('and');
    expect(ast.children).toHaveLength(2);
    expect(ast.children[0].type).toBe('or');
    expect(ast.children[1].type).toBe('condition');
  });
});

// ── Complex queries from spec ──

describe('parser — spec examples', () => {
  it('tag = "personne" AND ville = "Paris"', () => {
    const ast = parse('tag = "personne" AND ville = "Paris"');
    expect(ast.type).toBe('and');
  });

  it('date range with confidence', () => {
    const ast = parse('date >= 2024-01-01 AND date < 2025-01-01 AND confidence > 60') as QueryAnd;
    expect(ast.type).toBe('and');
    expect(ast.children).toHaveLength(3);
  });

  it('link type filter', () => {
    const ast = parse('type = "link" AND from.tag = "personne" AND to.tag = "entreprise"') as QueryAnd;
    expect(ast.children).toHaveLength(3);
  });

  it('combined with parentheses', () => {
    const ast = parse('(tag = "personne" OR tag = "entreprise") AND ville = "Paris" AND confidence >= 50');
    expect(ast.type).toBe('and');
    expect((ast as QueryAnd).children).toHaveLength(3);
    expect((ast as QueryAnd).children[0].type).toBe('or');
  });
});

// ── Case insensitivity of keywords ──

describe('parser — keyword case insensitivity', () => {
  it('and/or/not lowercase', () => {
    // Keywords should be case-insensitive
    const ast = parse('tag = "a" and tag = "b"') as QueryAnd;
    expect(ast.type).toBe('and');
  });

  it('CONTAINS any case', () => {
    const ast = parse('notes contains "test"') as QueryCondition;
    expect(ast.operator).toBe('contains');
  });

  it('exists any case', () => {
    const ast = parse('email exists') as QueryCondition;
    expect(ast.operator).toBe('exists');
  });

  it('not exists any case', () => {
    const ast = parse('date not exists') as QueryCondition;
    expect(ast.operator).toBe('not_exists');
  });
});

// ── Error cases ──

describe('parser — errors', () => {
  it('empty query', () => {
    const err = parseError('');
    expect(err.message).toContain('Empty');
  });

  it('unterminated string', () => {
    const err = parseError('tag = "unclosed');
    expect(err.message).toContain('Unterminated string');
  });

  it('unterminated regex', () => {
    const err = parseError('tag MATCHES /unclosed');
    expect(err.message).toContain('Unterminated regex');
  });

  it('missing value after operator', () => {
    const err = parseError('tag =');
    expect(err).toBeDefined();
  });

  it('missing operator after field', () => {
    const err = parseError('tag');
    expect(err).toBeDefined();
  });

  it('unmatched parenthesis', () => {
    const err = parseError('(tag = "a"');
    expect(err).toBeDefined();
  });

  it('unexpected token after valid query', () => {
    const err = parseError('tag = "a" "extra"');
    expect(err).toBeDefined();
  });

  it('MATCHES: a pattern the linear engine refuses is an error on the pattern', () => {
    const err = parseError('tag = "a" AND txt MATCHES /(a)\\1/');
    expect(err.message).toContain('back references');
    expect(err.position).toBe('tag = "a" AND txt MATCHES '.length);
    expect(parseError('txt MATCHES /(?<!x)a/i').message).toContain('lookaround');
  });

  it('MATCHES: an invalid pattern is an error', () => {
    expect(parseError('txt MATCHES /a(/').message).toContain('Invalid regular expression');
  });

  it('MATCHES: a supported pattern parses', () => {
    expect(parseQuery('txt MATCHES /^[0-9]{9}$/i').error).toBeNull();
  });
});

// ── NEAR operator ──

describe('parser — NEAR', () => {
  it('geo NEAR lat,lng radiusKm', () => {
    const ast = parse('geo NEAR 43.3,5.4 10km') as QueryCondition;
    expect(ast.type).toBe('condition');
    expect(ast.field).toBe('geo');
    expect(ast.operator).toBe('near');
    expect(ast.value).toBe('43.3,5.4,10');
  });

  it('NEAR with meters', () => {
    const ast = parse('geo NEAR 48.85,2.35 500m') as QueryCondition;
    expect(ast.operator).toBe('near');
    expect(ast.value).toBe('48.85,2.35,0.5');
  });

  it('event.geo NEAR', () => {
    const ast = parse('event.geo NEAR 43.3,5.4 25km') as QueryCondition;
    expect(ast.field).toBe('event.geo');
    expect(ast.operator).toBe('near');
    expect(ast.value).toBe('43.3,5.4,25');
  });

  it('NEAR with negative longitude', () => {
    const ast = parse('geo NEAR 40.7,-74.0 5km') as QueryCondition;
    expect(ast.value).toBe('40.7,-74,5');
  });

  it('NEAR combined with AND', () => {
    const ast = parse('tag = "navire" AND geo NEAR 43.3,5.4 10km') as QueryAnd;
    expect(ast.type).toBe('and');
    expect(ast.children).toHaveLength(2);
    expect((ast.children[1] as QueryCondition).operator).toBe('near');
  });

  it('NEAR with number then separate unit', () => {
    const ast = parse('geo NEAR 43.3,5.4 10 km') as QueryCondition;
    expect(ast.value).toBe('43.3,5.4,10');
  });
});

// ── Comments ──

describe('parser — comments', () => {
  it('ignores -- comments', () => {
    const ast = parse('-- ceci est un commentaire\ntag = "personne"') as QueryCondition;
    expect(ast.field).toBe('tag');
  });
});

// ── WITHIN n HOPS OF ──

describe('WITHIN n HOPS OF', () => {
  it('parses a simple within predicate', () => {
    const ast = parse('WITHIN 2 HOPS OF tag = "suspect"');
    expect(ast.type).toBe('within');
    if (ast.type === 'within') {
      expect(ast.hops).toBe(2);
      expect(ast.target.type).toBe('condition');
    }
  });

  it('accepts singular HOP', () => {
    const ast = parse('WITHIN 1 HOP OF tag = "x"');
    expect(ast.type).toBe('within');
  });

  it('parses a parenthesized compound target', () => {
    const ast = parse('WITHIN 3 HOPS OF (tag = "a" AND label = "b")');
    expect(ast.type).toBe('within');
    if (ast.type === 'within') expect(ast.target.type).toBe('and');
  });

  it('combines with AND at the clause level', () => {
    const ast = parse('type = "element" AND WITHIN 2 HOPS OF tag = "x"');
    expect(ast.type).toBe('and');
  });

  it('is case-insensitive', () => {
    const ast = parse('within 2 hops of tag = "x"');
    expect(ast.type).toBe('within');
  });

  it('rejects a missing hop count', () => {
    parseError('WITHIN HOPS OF tag = "x"');
  });

  it('rejects a negative hop count', () => {
    parseError('WITHIN -1 HOPS OF tag = "x"');
  });

  it('rejects a missing OF', () => {
    parseError('WITHIN 2 HOPS tag = "x"');
  });
});

// ── A date written as the interface language shows it ──

describe('local dates', () => {
  const day = (v: unknown) => {
    const d = v as Date;
    return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours()];
  };
  const withLang = (input: string, lang: string) => parseQuery(input, lang);

  it('reads day/month/year in French', () => {
    const r = withLang('"Date de naissance" = 15/01/1982', 'fr');
    expect(r.error).toBeNull();
    expect(day((r.ast as QueryCondition).value)).toEqual([1982, 1, 15, 0]);
  });
  it('reads month/day/year in English (US)', () => {
    const r = withLang('born = 01/15/1982', 'en-US');
    expect(day((r.ast as QueryCondition).value)).toEqual([1982, 1, 15, 0]);
  });
  it('accepts the separators / . - and short days and months', () => {
    for (const t of ['5/1/1982', '05.01.1982', '05-01-1982']) {
      expect(day((withLang(`d >= ${t}`, 'fr').ast as QueryCondition).value)).toEqual([1982, 1, 5, 0]);
    }
  });
  it('is the same value as the ISO date', () => {
    const a = withLang('d = 15/01/1982', 'fr').ast as QueryCondition;
    const b = withLang('d = 1982-01-15', 'fr').ast as QueryCondition;
    expect((a.value as Date).getTime()).toBe((b.value as Date).getTime());
  });
  it('works after other clauses, in a group', () => {
    const r = withLang('a = 1 AND (d >= 15/01/1982 AND d < 16/01/1982)', 'fr').ast as QueryAnd;
    const inner = r.children[1] as QueryAnd;
    expect(inner.children.map((c) => ((c as QueryCondition).value as Date).getDate())).toEqual([15, 16]);
  });
  it('leaves a quoted one as text', () => {
    expect((withLang('d = "15/01/1982"', 'fr').ast as QueryCondition).value).toBe('15/01/1982');
  });
  it('gives a clear error for a day that does not exist', () => {
    const r = withLang('d = 32/13/1982', 'fr');
    expect(r.ast).toBeNull();
    expect(r.error!.message).toContain("Invalid date: '32/13/1982'");
    expect(r.error!.expected).toBe('DD/MM/YYYY');
    expect(withLang('d = 15/01/1982', 'en-US').error?.message).toContain('Invalid date');
  });
  it('does not change numbers, regexes or ISO dates', () => {
    expect((withLang('x = 3.5', 'fr').ast as QueryCondition).value).toBe(3.5);
    expect((withLang('x = 12', 'fr').ast as QueryCondition).value).toBe(12);
    expect((withLang('x MATCHES /a+/', 'fr').ast as QueryCondition).operator).toBe('matches');
    expect(day((withLang('d = 2024-01-15', 'fr').ast as QueryCondition).value)).toEqual([2024, 1, 15, 0]);
  });
  it('the serializer writes the ISO day, so text and visual agree', async () => {
    const { serializeQuery } = await import('../serializer');
    const ast = withLang('d = 15/01/1982', 'fr').ast!;
    expect(serializeQuery(ast)).toBe('d = 1982-01-15');
    expect(parseQuery(serializeQuery(ast), 'en-US').ast).toEqual(ast);
  });
});
