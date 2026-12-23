/**
 * Collections of a dossier's NeuroneDB base that are neither tables of the
 * working graph nor imported mass.
 */

/**
 * Query projection of earlier versions, kept beside the rows (`_q`): queries
 * now run on the rows themselves, so these are emptied at opening and never
 * written again. Their names stay reserved.
 */
export const RETIRED_QUERY_COLLECTIONS: readonly string[] = ['elementsQuery', 'linksQuery'];

/** The base's own bookkeeping: the format of its rows (`{ id: 'rowFormat', version }`). */
export const META_COLLECTION = 'znMeta';

/** Names a mass collection may not take. */
export const INTERNAL_COLLECTION_NAMES: readonly string[] = [...RETIRED_QUERY_COLLECTIONS, META_COLLECTION];
