// Trigrammes d'un texte, pour l'index de morceaux de mots (storage/ngrams.ts) : en points de code
// (jamais en unités UTF-16), le texte borné par une marque de début et une de fin, pour qu'un début ou
// une fin de deux caractères ait déjà ses trigrammes (« ab » au début : `\u0002ab`).

/** Longueur d'un morceau, en points de code. */
export const NGRAM = 3;
export const GRAM_START = '\u0002';
export const GRAM_END = '\u0003';

function grams(cps: readonly string[], out: Set<string>): void {
  for (let i = 0; i + NGRAM <= cps.length; i++) out.add(cps.slice(i, i + NGRAM).join(''));
}

/** Trigrammes (sans doublon) d'une valeur rangée, bornée par les marques de début et de fin. */
export function gramsOf(text: string, out: Set<string> = new Set()): Set<string> {
  grams([GRAM_START, ...Array.from(text), GRAM_END], out);
  return out;
}

/**
 * Trigrammes qu'une valeur contient forcément si elle satisfait `op` avec ce texte (déjà replié comme
 * l'index) : `contains` le texte, `starts` la marque de début puis le texte, `ends` le texte puis la
 * marque de fin. null : texte trop court pour en avoir un (l'index ne restreint rien).
 */
export function gramsNeeded(op: 'contains' | 'starts' | 'ends', text: string): string[] | null {
  const cps = Array.from(text);
  const bounded = op === 'starts' ? [GRAM_START, ...cps] : op === 'ends' ? [...cps, GRAM_END] : cps;
  if (bounded.length < NGRAM) return null;
  const out = new Set<string>();
  grams(bounded, out);
  return [...out];
}

/**
 * Exigence d'une condition sur les trigrammes d'une valeur : pour chaque groupe, au moins `min` de ses
 * trigrammes (tous, pour un texte contenu). Une valeur qui satisfait la condition la remplit
 * forcément ; l'inverse n'est pas vrai (candidats à revérifier).
 */
export interface GramGroup {
  grams: string[];
  min: number;
}

/**
 * Morceaux de texte qu'une valeur contient forcément si l'expression régulière la reconnaît (sans le
 * drapeau `i`) : les suites de caractères littéraux du motif, avec la marque de début après `^` en
 * tête et celle de fin avant `$` en fin (sans le drapeau `m`). Prudent : une alternative au premier
 * niveau, et tout ce qui n'est pas un littéral sûr (classe, groupe, échappement d'une lettre, point,
 * quantificateur) coupe la suite ; un caractère rendu facultatif (`?`, `*`, `{0,`) en est retiré.
 * null : aucune exigence.
 */
export function regexGrams(pattern: string, flags = ''): string[] | null {
  if (flags.includes('i')) return null;
  const anchors = !flags.includes('m');
  const cps = Array.from(pattern);
  // Une alternative au premier niveau : aucune suite n'est obligatoire
  let depth = 0;
  for (let i = 0; i < cps.length; i++) {
    const ch = cps[i]!;
    if (ch === '\\') i++;
    else if (ch === '[') {
      for (i++; i < cps.length && cps[i] !== ']'; i++) if (cps[i] === '\\') i++;
    } else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === '|' && depth === 0) return null;
  }
  const runs: string[][] = [];
  let run: string[] = [];
  const cut = () => {
    if (run.length > 0) runs.push(run);
    run = [];
  };
  let i = 0;
  if (anchors && cps[0] === '^') {
    run.push(GRAM_START);
    i = 1;
  }
  for (; i < cps.length; i++) {
    const ch = cps[i]!;
    const next = cps[i + 1];
    // Un quantificateur porte sur le dernier caractère : facultatif, il sort de la suite ; répété, il la coupe après lui
    if (ch === '?' || ch === '*' || ch === '+' || ch === '{') {
      if (ch === '{' && !/^\{\d+(,\d*)?\}/.test(cps.slice(i).join(''))) {
        cut(); // accolade littérale (sans le drapeau u) : prudence
        continue;
      }
      const optional = ch === '?' || ch === '*' || (ch === '{' && /^\{0[,}]/.test(cps.slice(i).join('')));
      if (optional) run.pop();
      cut();
      if (ch === '{') while (i < cps.length && cps[i] !== '}') i++;
      if (cps[i + 1] === '?') i++; // quantificateur paresseux
      continue;
    }
    if (ch === '$' && anchors && i === cps.length - 1) {
      run.push(GRAM_END);
      cut();
      continue;
    }
    if (ch === '\\') {
      // Échappement d'un signe (\. \/ \\ …) : ce signe, littéral
      if (next !== undefined && !/[\p{L}\p{N}]/u.test(next)) {
        i++;
        run.push(next);
        continue;
      }
      // D'une lettre ou d'un chiffre : coupe, et tout son corps est sauté (\u1234, \u{…}, \x41, \cJ,
      // \p{…}, \k<…>, \12), pour qu'aucun de ses caractères ne passe pour un littéral
      cut();
      i++;
      if (next === 'u' && cps[i + 1] === '{') while (i < cps.length && cps[i] !== '}') i++;
      else if (next === 'u') i += 4;
      else if (next === 'x') i += 2;
      else if (next === 'c') i += 1;
      else if ((next === 'p' || next === 'P') && cps[i + 1] === '{') while (i < cps.length && cps[i] !== '}') i++;
      else if (next === 'k' && cps[i + 1] === '<') while (i < cps.length && cps[i] !== '>') i++;
      else if (next !== undefined && /\d/.test(next)) while (i + 1 < cps.length && /\d/.test(cps[i + 1]!)) i++;
      continue;
    }
    if (ch === '[') {
      cut();
      for (i++; i < cps.length && cps[i] !== ']'; i++) if (cps[i] === '\\') i++;
      continue;
    }
    if (ch === '(') {
      // Groupe : son contenu n'est pas sûr (alternative, facultatif…) ; il coupe la suite
      cut();
      let d = 1;
      for (i++; i < cps.length && d > 0; i++) {
        if (cps[i] === '\\') i++;
        else if (cps[i] === '[') {
          for (i++; i < cps.length && cps[i] !== ']'; i++) if (cps[i] === '\\') i++;
        } else if (cps[i] === '(') d++;
        else if (cps[i] === ')') d--;
      }
      i--;
      // Un quantificateur après le groupe ne touche pas la suite suivante
      continue;
    }
    if (ch === '.' || ch === '^' || ch === '$' || ch === ')' || ch === ']' || ch === '}' || ch === '|') {
      cut();
      continue;
    }
    run.push(ch);
  }
  cut();
  const out = new Set<string>();
  for (const r of runs) grams(r, out);
  return out.size === 0 ? null : [...out];
}

/** Mots d'un texte approché, comme l'opérateur fuzzy (lettres et chiffres). */
const fuzzyWords = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Exigence d'un texte approché (opérateur fuzzy, texte déjà sans accents ni majuscules) : pour chaque
 * mot w de la requête, avec `typos(w)` fautes admises, une valeur qui le reconnaît contient au moins
 * (trigrammes distincts de w) − 3 × typos de ses trigrammes (une faute en détruit au plus trois ; un
 * mot pris comme début d'un mot de la valeur, ou la requête entière contenue, les a tous). null :
 * aucun mot n'en exige.
 */
export function fuzzyGroups(query: string, typos: (length: number) => number): GramGroup[] | null {
  const out: GramGroup[] = [];
  for (const w of fuzzyWords(query.trim())) {
    const set = new Set<string>();
    grams(Array.from(w), set);
    const min = set.size - 3 * typos(w.length);
    if (min > 0) out.push({ grams: [...set], min });
  }
  return out.length === 0 ? null : out;
}
