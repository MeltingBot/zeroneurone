/**
 * Which DataLake a view or a query reads: the open dossier's own, or a referential (a DataLake shared by
 * the dossiers, docs/datalake-commun-v1.md §5.4).
 */
export type DataLakeTarget = { kind: 'dossier' } | { kind: 'referential'; id: string };

/** The dossier's own DataLake (one object: a target compares by identity in the stores). */
export const DOSSIER_LAKE: DataLakeTarget = Object.freeze({ kind: 'dossier' });

const REFERENTIAL_LAKE_PREFIX = 'ref:';

/**
 * The key of a DataLake for what reads it and caches what it read: the dossier's id for its own, `ref:<id>`
 * for a referential (no dossier id starts so: they are UUIDs).
 */
export function lakeKey(dossierId: string, target: DataLakeTarget | null | undefined): string {
  return target?.kind === 'referential' ? `${REFERENTIAL_LAKE_PREFIX}${target.id}` : dossierId;
}

/** The referential a DataLake key names, or null for a dossier's. */
export function referentialOfLake(key: string): string | null {
  return key.startsWith(REFERENTIAL_LAKE_PREFIX) ? key.slice(REFERENTIAL_LAKE_PREFIX.length) : null;
}

/** The DataLake a key names (lakeKey): a referential, or the dossier's own. */
export function targetOfLake(key: string): DataLakeTarget {
  const id = referentialOfLake(key);
  return id === null ? DOSSIER_LAKE : { kind: 'referential', id };
}

export function sameTarget(a: DataLakeTarget | null | undefined, b: DataLakeTarget | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.kind === b.kind && (a.kind === 'dossier' || a.id === (b as { id: string }).id);
}

/** A DataLake was left: closed, or another one shown in its place (what was read from it goes). */
export function leftLake(prev: DataLakeTarget | null | undefined, next: DataLakeTarget | null | undefined): boolean {
  return !!prev && !sameTarget(prev, next);
}
