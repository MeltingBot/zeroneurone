/**
 * The text of a query once an autocomplete suggestion replaces the token being typed at `caret` (back to the
 * last space, parenthesis or operator character), followed by a space; `caret`: where the cursor goes after it.
 */
export function applySuggestion(text: string, caret: number, suggestion: string): { text: string; caret: number } {
  let start = caret;
  while (start > 0 && !/[\s(=<>!]/.test(text[start - 1])) start--;
  const before = text.slice(0, start);
  return { text: before + suggestion + ' ' + text.slice(caret).trimStart(), caret: before.length + suggestion.length + 1 };
}
