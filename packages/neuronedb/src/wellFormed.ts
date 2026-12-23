// Demi-paires de substitution isolées (UTF-16 mal formé, un emoji coupé par un slice) : l'UTF-8 des
// segments, des clés d'index et des ids les écrit U+FFFD. Le moteur les remplace par U+FFFD dès
// l'entrée, dans les documents comme dans les ids et valeurs cherchés : ce qu'on lit est le même avant
// le vidage du delta et après, et une recherche faite avec la chaîne d'origine retrouve le document.

/** Une unité UTF-16 de substitution hors d'une paire valide (mode u : une paire valide est un seul point de code). */
const LONE = /\p{Cs}/u;
const LONE_ALL = /\p{Cs}/gu;

/** La chaîne, ses demi-paires isolées remplacées par U+FFFD ; toute autre valeur, telle quelle. */
export function wellFormed<T>(s: T): T {
  return typeof s === 'string' && LONE.test(s) ? (s.replace(LONE_ALL, '�') as T) : s;
}

/**
 * Une valeur JSON (objet simple, tableau, chaîne…) dont les chaînes, clés comprises, sont nettoyées
 * comme par `wellFormed` ; la même référence si rien ne change. Les autres objets (tableaux typés…)
 * sont rendus tels quels.
 */
export function wellFormedValue<T>(v: T): T {
  if (typeof v === 'string') return wellFormed(v);
  if (Array.isArray(v)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < v.length; i++) {
      const x = wellFormedValue(v[i] as unknown);
      if (x !== v[i]) (out ??= v.slice())[i] = x;
    }
    return (out ?? v) as T;
  }
  if (typeof v !== 'object' || v === null) return v;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return v;
  const src = v as Record<string, unknown>;
  const out: Record<string, unknown> = proto === null ? Object.create(null) : {};
  let changed = false;
  for (const k of Object.keys(src)) {
    const key = wellFormed(k);
    const x = wellFormedValue(src[k]);
    out[key] = x;
    if (key !== k || x !== src[k]) changed = true;
  }
  return changed ? (out as T) : v;
}

/**
 * Le texte de `JSON.stringify`, ses demi-paires isolées remplacées par U+FFFD. `JSON.stringify` les
 * écrit échappées (`\udXXX`), une paire valide en clair : chaque échappement est lu en bloc (`\\` aussi),
 * pour ne pas prendre un antislash du texte pour le début d'un échappement.
 */
export function wellFormedJson(text: string): string {
  if (!text.includes('\\ud')) return text;
  return text.replace(/\\(?:u(d[89a-f][0-9a-f]{2})|[^])/g, (m, half: string | undefined) => (half === undefined ? m : '\\ufffd'));
}
