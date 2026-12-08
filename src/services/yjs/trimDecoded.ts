import * as Y from 'yjs';

/**
 * Gives back the memory Yjs leaves unused once a document is decoded: it
 * builds the value list of each field (`ContentAny.arr`) by pushes, which
 * leaves room for 17 values where there is one (about 64 bytes per field, a
 * quarter of a loaded Y.Doc). Each list is replaced by an exact copy of
 * itself: same values, same order, nothing else changes (the document, its
 * encoding, its observers). Reads Yjs's internal store; values decoded later
 * (a peer's updates) keep Yjs's own lists. Returns the number of lists.
 */
export function trimDecodedContent(doc: Y.Doc): number {
  let trimmed = 0;
  for (const structs of doc.store.clients.values()) {
    for (const struct of structs) {
      const content = (struct as { content?: unknown }).content;
      if (content instanceof Y.ContentAny && content.arr.length > 0) {
        content.arr = content.arr.slice();
        trimmed++;
      }
    }
  }
  return trimmed;
}
