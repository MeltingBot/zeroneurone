/**
 * Découpe un texte en mots comme le tokeniseur unicode61 de FTS5 : décomposition NFD, diacritiques
 * supprimés, minuscules, séparation sur tout ce qui n'est ni lettre ni chiffre ; sans doublon.
 */
export function tokenize(text: string): string[] {
  const words = text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);
  return [...new Set(words)];
}
