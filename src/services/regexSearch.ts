import type { SearchDocument, SearchResult } from '../types';

/** Fields searched, and the weight of a match in each (1 when not listed) */
export const SEARCH_FIELDS = ['label', 'notes', 'tags', 'properties', 'extractedText', 'comments', 'events'] as const;
export const FIELD_BOOST: Partial<Record<typeof SEARCH_FIELDS[number], number>> = { label: 3, tags: 2, notes: 1 };

/**
 * Search documents with a regular expression, which the index cannot answer:
 * every document is read, field by field. A document scores the weight of the
 * fields it matches in (the index's boosts), best first, then by label.
 */
export function searchDocumentsRegex(docs: Iterable<SearchDocument>, re: RegExp, limit: number): SearchResult[] {
  const found: (SearchResult & { label: string })[] = [];
  for (const doc of docs) {
    let score = 0;
    const matches: Record<string, string[]> = {};
    for (const field of SEARCH_FIELDS) {
      const m = re.exec(doc[field]);
      if (!m) continue;
      score += FIELD_BOOST[field] ?? 1;
      (matches[m[0]] ??= []).push(field);
    }
    if (score > 0) found.push({ id: doc.id, type: doc.type, score, matches, label: doc.label });
  }
  found.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  return found.slice(0, limit).map(({ label: _label, ...result }) => result);
}
