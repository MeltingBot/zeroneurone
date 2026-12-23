/**
 * Items in the order of their ids (as `<` orders them): a computation that
 * takes them in this order gives the same result whatever the order it was
 * given them in (the Y.Doc's, an import's, the storage's), and the same order
 * the storage engine reads them in.
 */
export function byId<T extends { id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
