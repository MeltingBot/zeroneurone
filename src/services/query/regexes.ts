import { REGEX_LITERAL, type QueryNode, type QueryValue } from './types';

/** The regex a MATCHES value stands for (/pattern/, /pattern/i or a bare pattern); null if invalid */
export function queryRegex(value: QueryValue | null): RegExp | null {
  let pattern = String(value ?? '');
  let flags = '';
  const literal = REGEX_LITERAL.exec(pattern);
  if (literal) {
    pattern = literal[1];
    flags = literal[2];
  }
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

/** Every valid regex a query applies (its MATCHES conditions), sub-queries included */
export function queryRegexes(node: QueryNode): RegExp[] {
  switch (node.type) {
    case 'and':
    case 'or':
      return node.children.flatMap(queryRegexes);
    case 'not':
      return queryRegexes(node.child);
    case 'within':
      return queryRegexes(node.target);
    case 'condition': {
      if (node.operator !== 'matches') return [];
      const re = queryRegex(node.value);
      return re ? [re] : [];
    }
  }
}
