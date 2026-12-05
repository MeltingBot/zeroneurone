/**
 * A search typed as /pattern/ or /pattern/i is a regular expression, as is
 * any text in regex mode; other text is looked for as is, case ignored. The
 * closing slash may be missing while the pattern is being typed.
 */
export type RegexQuery =
  | { kind: 'regex'; re: RegExp }
  /** Not a valid expression (yet): nothing found */
  | { kind: 'invalid' }
  /** A slash alone: nothing to look for */
  | { kind: 'empty' };

/** The regex a search asks for, or null when it is plain text */
export function parseRegexQuery(query: string, regexMode = false): RegexQuery | null {
  const text = query.trim();
  if (!text.startsWith('/')) {
    if (!regexMode) return null;
    if (!text) return { kind: 'empty' };
    try {
      return { kind: 'regex', re: new RegExp(text) };
    } catch {
      return { kind: 'invalid' };
    }
  }
  const body = text.slice(1);
  // The closing slash: the first one not escaped by a backslash
  let end = -1;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') { i++; continue; }
    if (body[i] === '/') { end = i; break; }
  }
  const pattern = end === -1 ? body : body.slice(0, end);
  const flags = end === -1 ? '' : body.slice(end + 1);
  if (flags !== '' && flags !== 'i') return { kind: 'invalid' };
  if (!pattern) return { kind: 'empty' };
  try {
    return { kind: 'regex', re: new RegExp(pattern, flags) };
  } catch {
    return { kind: 'invalid' };
  }
}

export interface TextMatch {
  index: number;
  length: number;
}

/**
 * Where a search is found in a text: the first match of its regex, or of the
 * plain text with case ignored. Null when the search finds nothing to look for.
 */
export function textMatcher(query: string, regexMode = false): ((text: string) => TextMatch | null) | null {
  const regex = parseRegexQuery(query, regexMode);
  if (regex) {
    if (regex.kind !== 'regex') return null;
    const { re } = regex;
    return (text) => {
      const m = re.exec(text);
      return m ? { index: m.index, length: m[0].length } : null;
    };
  }
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  return (text) => {
    const index = text.toLowerCase().indexOf(needle);
    return index === -1 ? null : { index, length: needle.length };
  };
}
