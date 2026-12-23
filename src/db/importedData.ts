/**
 * Data imported in bulk into a dossier (call records, extractions): it lives
 * only in the dossier's NeuroneDB base, in collections of its own, never in
 * the Y.Doc nor in the working graph's tables; the views that show it read it
 * by query (the visible part only). An imported row the analyst works on is
 * copied into the working graph (promotion), linked to its origin.
 */

/** Imported elements (a phone number, an account…), placed on the canvas. */
export const IMPORTED_ELEMENTS = 'importedElements';
/** Imported links (a call, a message…), between imported elements, dated. */
export const IMPORTED_LINKS = 'importedLinks';
/** Point index of the imported elements on the canvas. */
export const CANVAS_INDEX = 'canvas';
/**
 * The imported elements laid out by their links (the DataLake's « links »
 * layout, dataLakeLinksLayout.ts): the most linked elements in the middle,
 * their neighbours in rings around them. Computed on demand, its places live
 * in a collection of their own, one document per element placed ({ id, x, y,
 * kind }: the element's id and tag, for the tag filter), loaded in bulk the
 * first time, written over the former places after (the view never reads an
 * empty layout): the elements' documents are never rewritten for it (which
 * reindexed each of them: 10.6 s for 100 000, against 0.4 s here, one
 * measurement). LINKS_LAYOUT_INDEX: its point index on (x, y).
 */
export const LINKS_LAYOUT_COLLECTION = 'importedLayout';
export const LINKS_LAYOUT_INDEX = 'linksLayout';
export const LINKS_LAYOUT_FIELDS = { x: 'x', y: 'y' } as const;
export interface LinksLayoutDoc {
  id: string;
  x: number;
  y: number;
  kind?: string;
}
/** What the « links » layout was computed from (IMPORTED_META): to know when it is out of date. */
export const LINKS_LAYOUT_DOC = 'linksLayout';
/**
 * The elements laid out in islands (the DataLake's « islands » layout,
 * dataLakeIslands.ts): its communities, each laid out by its links. Stored
 * as the links layout (same documents, fields and way of writing), in a
 * collection of its own; ISLANDS_LAYOUT_DOC (IMPORTED_META): what it was
 * computed from.
 */
export const ISLANDS_LAYOUT_COLLECTION = 'importedIslands';
export const ISLANDS_LAYOUT_INDEX = 'islandsLayout';
export const ISLANDS_LAYOUT_DOC = 'islandsLayout';
/** Point index of the imported elements on the map: longitude as x, latitude as y. */
export const GEO_INDEX = 'geo';
export const GEO_FIELDS = { x: 'geo.lng', y: 'geo.lat' } as const;
/**
 * Time index of the imported elements and of the imported links: a point
 * index on (t, t), whose one-row grid counts give the histogram of the
 * timeline and whose boxes give the items of a period. On a link, `t` copies
 * its date (`at` lives in the graph's structure, which a point index cannot
 * read).
 */
export const TIME_INDEX = 'time';
/**
 * Interval index of the imported elements and links on their date `t`
 * (NeuroneDB inWindow): read by date then id, page by page with a cursor
 * (the plugin API's inPeriod, contract 5). The point index (TIME_INDEX)
 * counts and finds by date, but its pages are not in date order. Built at
 * the first inPeriod on the collection only (one read of the whole mass):
 * declared at the import, it cost a quarter more to write the links and a
 * sixth more room (1 M calls, docs/bench/2026-11-29-serie-datalake.md), for
 * a read few DataLakes get.
 */
export const TIME_ORDER_INDEX = 'timeOrder';
export const TIME_ORDER_FIELDS = { start: 't' } as const;
/** Point index of the imported links with a place (contract 3): longitude as x, latitude as y, as GEO_INDEX. */
export const LINK_GEO_INDEX = 'geo';
/** What the mass knows of itself, beside its documents: one document per kind of knowledge. */
export const IMPORTED_META = 'importedMeta';

/**
 * The document (IMPORTED_META) holding a referential's statistics over its whole rows (tags, properties:
 * lakeStatsDoc.ts), computed at import and stored in the base itself (encrypted with it): tag and property
 * names are data.
 */
export const STATS_DOC = 'stats';

/** The document (IMPORTED_META) listing the tags of the DataLake's elements. */
export const TAGS_DOC = 'tags';

/**
 * The document (IMPORTED_META) of the tags renamed in the DataLake (dataLakeTagRenames.ts): `map`, an old
 * name to the name it took. A row written after under the old name takes the new one.
 */
export const TAG_RENAMES_DOC = 'tagRenames';

/**
 * The document (IMPORTED_META) holding how a referential's table is shown (visible columns, their order and
 * widths, the page size: lakeTableDoc.ts). Kept in the base itself, encrypted with it: column names are data.
 * Not a write to the elements: it never marks the statistics stale.
 */
export const TABLE_DOC = 'table';

/**
 * The document (IMPORTED_META) that makes a referential's base known without the registry (export,
 * repair): `{ id: REFERENTIAL_DOC, referentialId, name, format: 1 }` (docs/datalake-commun-v1.md §3.1).
 */
export const REFERENTIAL_DOC = 'referential';
/** Longest name of a referential: given at its creation or renaming, or read from its archive. */
export const REFERENTIAL_NAME_MAX = 200;
/**
 * Fields of the imported elements with few values (an operator, a technology,
 * a status), not in the text index, and their values: a word of a search
 * that is one of these values filters on its field (searchImported).
 */
export const FACETS_DOC = 'facets';
export interface ImportedFacets {
  id: typeof FACETS_DOC;
  /** Property name → its values, as imported */
  fields: Record<string, string[]>;
}
export const TIME_FIELDS = { x: 't', y: 't' } as const;
/**
 * Text index of the imported elements, for the search: their label and the
 * properties chosen at import (those that tell records apart), widened at
 * each import that brings new ones.
 */
export const IMPORTED_TEXT = 'text';
/**
 * Property of a working graph element copied from an imported one (promotion):
 * the id of its origin, readable (« sites#30007 »). A fixed key, whatever the language.
 */
export const IMPORTED_ID_PROPERTY = 'DataLake';
/**
 * Property of a working graph element or link copied from a referential (a DataLake shared by the dossiers,
 * docs/datalake-commun-v1.md §3.3): the referential's id. A copy of the dossier's own DataLake has none; its
 * IMPORTED_ID_PROPERTY keeps the row's id either way. A fixed key, whatever the language.
 */
export const REFERENTIAL_ID_PROPERTY = 'DataLakeRef';
/** Edge fields of the imported links. */
export const IMPORTED_EDGES = { from: 'fromId', to: 'toId', at: 'at' } as const;
/**
 * Origin of a row written through the plugin API (api.datalake): a generic
 * name its writer gives (one of its imports, one of its sources), indexed on
 * both collections, so that the writer replaces or removes its own rows and
 * no other. Rows imported by ZN have none.
 */
export const SCOPE_FIELD = 'scope';
/**
 * An element shared by several writers (`shared: true`): it has no scope, so
 * neither replacing nor removing a scope takes it; it goes once no link
 * touches it any more (pruneOrphans). Indexed.
 */
export const SHARED_FIELD = 'shared';
/**
 * An element corrected by hand (dataLakeEdit.ts): per field corrected, its
 * value of origin and the date of its last correction. Out of the
 * properties: no query reads it.
 */
export const EDITED_FIELD = 'edited';
/**
 * When a row was last written, in ms (docs/datalake-commun-v1.md §3.1): import, re-import, correction,
 * undo, dating, a writer's rows. A dossier's copies of a referential's rows are checked again when it is
 * past the time they were aligned (§7). Not indexed: rows are read by id. Out of the properties.
 */
export const REV_FIELD = 'rev';

export interface ImportedElement {
  id: string;
  label: string;
  position: { x: number; y: number };
  /** Place on the map (WGS 84 degrees), from the coordinates mapped at import. */
  geo?: { lat: number; lng: number };
  /** Date in ms, from the table's time field (timeFieldOf), for the timeline. */
  t?: number;
  /** `t` is a calendar day (its UTC midnight), not an instant (dayStamp.ts). */
  tDay?: true;
  /** Metadata of the element, as the canvas import fills them: the fields mapped as source (or the import's source), as notes. */
  source?: string;
  notes?: string;
  kind?: string;
  properties?: Record<string, unknown>;
  /** Writer's origin (SCOPE_FIELD); absent on a shared element and on what ZN imports. */
  scope?: string;
  /** Shared by several writers (SHARED_FIELD). */
  shared?: true;
  /** When it was last written (REV_FIELD). */
  rev?: number;
}

export interface ImportedLink {
  id: string;
  fromId: string;
  toId: string;
  /** Date, in ms. */
  at?: number;
  /** The same date, read by the time index (TIME_INDEX). */
  t?: number;
  /** `at` and `t` are a calendar day (their UTC midnight), not an instant (dayStamp.ts). */
  atDay?: true;
  source?: string;
  notes?: string;
  type?: string;
  properties?: Record<string, unknown>;
  /** Writer's origin (SCOPE_FIELD); absent on what ZN imports. */
  scope?: string;
}
