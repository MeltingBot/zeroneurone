// Expressions régulières en temps linéaire (linearRegex.ts) :
// - même réponse que le RegExp natif, sur des motifs et des textes tirés au hasard (courts : le natif y
//   reste sûr), pour toutes les combinaisons des drapeaux i, m, s, u ;
// - les motifs à retour arrière exponentiel répondent vite ;
// - refus (INVALID) de ce qu'un automate ne sait pas évaluer, et des motifs trop grands.

import { describe, expect, it } from 'vitest';
import { createRng, randInt, type Rng } from '../../generator/rng';
import { compileLinearRegex, MAX_PATTERN } from '../../src/planner/linearRegex';
import { compileQuery, matches } from '../../src/planner/query';

const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[randInt(rng, xs.length)]!;

const ATOMS = ['a', 'b', 'A', 'é', 'É', 'ſ', 'K', '1', ' ', '.', '\\.', '-', '[ab]', '[^a]', '[a-c]', '[^]', '[]', '[\\d_]', '[\\]a]', '\\d', '\\D', '\\w', '\\W', '\\s', '\\S', '\\n', '\\x41', '\\u00e9', '\\t', '\\0', '\\-', '😀', '{', '}', ']', '\\k', '\\cJ'];
const UNICODE_ATOMS = ['\\u{1F600}', '\\p{L}', '\\P{L}', '\\p{Lu}', '[\\p{N}x]', '\\uD83D\\uDE00'];
const ASSERTS = ['^', '$', '\\b', '\\B'];
const QUANT = ['*', '+', '?', '{2}', '{0,2}', '{1,}', '*?', '+?', '??', '{1,3}?'];
const TEXT = ['a', 'b', 'A', 'B', 'é', 'É', 'S', 's', 'ſ', 'K', 'k', 'K', '1', '_', ' ', '-', '.', '\n', '\r', ' ', '\t', 'x', 'z', '😀', '\uD83D', '\u0000', '{', ']', 'J', '\n'];

function pattern(rng: Rng, unicode: boolean, depth = 0): string {
  const n = 1 + randInt(rng, 4);
  let out = '';
  for (let k = 0; k < n; k++) {
    const r = randInt(rng, 10);
    let atom: string;
    if (r === 0 && depth < 2) atom = `(${pick(rng, ['', '?:', '?<g' + depth + k + '>'])}${pattern(rng, unicode, depth + 1)})`;
    else if (r === 1) atom = pick(rng, ASSERTS);
    else if (r === 2 && unicode) atom = pick(rng, UNICODE_ATOMS);
    else atom = pick(rng, unicode ? ATOMS.filter((a) => !['{', '}', ']', '\\k', '\\-'].includes(a)) : ATOMS);
    if (!ASSERTS.includes(atom) && randInt(rng, 3) === 0) atom += pick(rng, QUANT);
    out += atom;
    if (randInt(rng, 6) === 0) out += '|';
  }
  return out;
}

function text(rng: Rng): string {
  let s = '';
  const n = randInt(rng, 9);
  for (let k = 0; k < n; k++) s += pick(rng, TEXT);
  return s;
}

describe('compileLinearRegex', () => {
  it('répond comme le RegExp natif (motifs et textes au hasard, tous les drapeaux)', () => {
    const rng = createRng('linear-regex', 'native');
    const FLAGS = ['', 'i', 'm', 's', 'u', 'im', 'is', 'iu', 'ms', 'mu', 'su', 'ims', 'imu', 'isu', 'msu', 'imsu'];
    let compared = 0;
    let refused = 0;
    for (let k = 0; k < 4000; k++) {
      const flags = pick(rng, FLAGS);
      const p = pattern(rng, flags.includes('u'));
      let native: RegExp;
      try {
        native = new RegExp(p, flags);
      } catch {
        expect(() => compileLinearRegex(p, flags), `${p} /${flags}`).toThrow(/invalide/);
        continue;
      }
      let linear;
      try {
        linear = compileLinearRegex(p, flags);
      } catch (err) {
        // Refus prudent : seulement ce qui est documenté
        expect(String(err), `${p} /${flags}`).toMatch(/référence arrière|octal|\\c sans lettre/);
        refused++;
        continue;
      }
      for (let t = 0; t < 12; t++) {
        const s = text(rng);
        expect(linear.test(s), `${JSON.stringify(p)} /${flags} sur ${JSON.stringify(s)}`).toBe(native.test(s));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(30_000);
    expect(refused).toBeLessThan(400);
  });

  it('cas choisis', () => {
    const t = (p: string, s: string, f = '') => compileLinearRegex(p, f).test(s);
    expect(t('^ab$', 'ab')).toBe(true);
    expect(t('^ab$', 'xab')).toBe(false);
    expect(t('^b', 'a\nb', 'm')).toBe(true);
    expect(t('^b', 'a\nb')).toBe(false);
    expect(t('a.c', 'a\nc')).toBe(false);
    expect(t('a.c', 'a\nc', 's')).toBe(true);
    expect(t('\\bcat\\b', 'a cat!')).toBe(true);
    expect(t('\\bcat\\b', 'concat')).toBe(false);
    expect(t('^.$', '😀')).toBe(false);
    expect(t('^.$', '😀', 'u')).toBe(true);
    expect(t('^\\p{Lu}+$', 'ÉCOLE', 'u')).toBe(true);
    expect(t('émilie', 'ÉMILIE', 'i')).toBe(true);
    expect(t('(a*)*b', 'aaab')).toBe(true);
    expect(t('(|a)+$', 'aaa')).toBe(true);
    expect(t('x{2,3}', 'axxb')).toBe(true);
    expect(t('x{2,3}', 'axb')).toBe(false);
    expect(t('a{', 'a{')).toBe(true);
    expect(t('(?<y>\\d{4})-\\d{2}', 'le 2024-05')).toBe(true);
    expect(t('', '')).toBe(true);
    expect(t('[]', 'a')).toBe(false);
    expect(t('[^]', '\n')).toBe(true);
  });

  it('les motifs à retour arrière exponentiel répondent en temps linéaire', () => {
    const bad = 'a'.repeat(60) + 'z';
    const long = 'a'.repeat(100_000) + 'z';
    for (const p of ['(a+)+$', '(a|a)*$', '(a|aa)+$', '(\\w+\\s?)+$', '^(a?){60}a{60}$', '(.*a){20}$']) {
      const re = compileLinearRegex(p);
      const t0 = performance.now();
      for (let k = 0; k < 2000; k++) re.test(bad);
      re.test(long);
      expect(performance.now() - t0, p).toBeLessThan(5_000);
    }
  });

  it('refuse ce qu\'un automate ne sait pas évaluer', () => {
    const refused = (p: string, f = '') => expect(() => compileLinearRegex(p, f), p).toThrow(expect.objectContaining({ code: 'INVALID' }));
    refused('(a)\\1');
    refused('(?<n>a)\\k<n>');
    refused('\\k<n>', 'u');
    refused('a(?=b)');
    refused('a(?!b)');
    refused('(?<=a)b');
    refused('(?<!a)b');
    refused('\\01');
    refused('\\7');
    refused('\\c1');
    refused('(');
    refused('a'.repeat(MAX_PATTERN + 1));
    refused('(a{100}){200}');
    // Sans `u` ni groupe nommé, \k est la lettre k
    expect(compileLinearRegex('\\k').test('k')).toBe(true);
  });

  it('query : regex évaluée par le moteur linéaire, flags validés', () => {
    const c = compileQuery({ path: 'txt', op: 'regex', value: '(a+)+$' });
    const t0 = performance.now();
    let n = 0;
    for (let k = 0; k < 2000; k++) if (matches({ id: String(k), txt: 'a'.repeat(60) + 'z' }, c)) n++;
    expect(n).toBe(0);
    expect(performance.now() - t0).toBeLessThan(5_000);
    expect(() => compileQuery({ path: 'txt', op: 'regex', value: '(a)\\1' })).toThrow(expect.objectContaining({ code: 'INVALID' }));
  });
});
