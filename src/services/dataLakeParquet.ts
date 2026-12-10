import { ByteWriter, ParquetWriter, schemaFromColumnData } from 'hyparquet-writer';
import type { MassBase } from './massArchive';
import type { NeuroneDBHandle } from '../db/neuronedbStorage';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../db/importedData';
import { ISO_INSTANT } from './importedPromotion';
import { dayStampOf, ELEMENT_DAY_FIELD, LINK_DAY_FIELD } from '../utils/dayStamp';

/**
 * The DataLake as Parquet files, for a tool that reads them (DuckDB, pandas,
 * a spreadsheet): one file for its elements, one for its links. Fixed
 * columns first (id, label, tag, place, date…), then one column per property
 * seen in the collection, empty where a row has none, so that a property is
 * queried by its name. A property whose values are all numbers is a number
 * column, all booleans a boolean one, all instants (ISO) a timestamp one;
 * any other is text (an object or a list as JSON). A column named like
 * another one (letter case aside, as SQL reads them) takes a number after it.
 *
 * Each collection is read twice, in stream (an image frozen at each read):
 * its columns and their types first, then its rows, written by row groups and
 * handed over in pieces (a Blob), never one buffer of the whole file. A row
 * written between the two reads with a property not seen in the first is
 * written without it; a value that does not fit its column's type is written
 * as text in a text column, as empty otherwise.
 */

type Base = Pick<MassBase, 'collections' | 'exportCollection'> & Pick<NeuroneDBHandle, 'stats'>;
type Doc = Record<string, unknown>;
type ColumnType = 'STRING' | 'DOUBLE' | 'BOOLEAN' | 'TIMESTAMP';

interface Column {
  name: string;
  type: ColumnType;
  read: (doc: Doc) => unknown;
}

/** Rows per row group: memory held while one is encoded */
const GROUP_ROWS = 50_000;
const BATCH = 5000;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' ? v : null);
const geoOf = (doc: Doc) => doc.geo as { lat?: unknown; lng?: unknown } | undefined;

const ELEMENT_COLUMNS: Column[] = [
  { name: 'id', type: 'STRING', read: (d) => str(d.id) },
  { name: 'label', type: 'STRING', read: (d) => str(d.label) },
  { name: 'tag', type: 'STRING', read: (d) => str(d.kind) },
  { name: 'lat', type: 'DOUBLE', read: (d) => num(geoOf(d)?.lat) },
  { name: 'lng', type: 'DOUBLE', read: (d) => num(geoOf(d)?.lng) },
  { name: 'date', type: 'TIMESTAMP', read: (d) => num(d.t) },
  // True when `date` is a calendar day (its UTC midnight), not an instant: only the marker tells the two apart
  { name: 'date_only', type: 'BOOLEAN', read: (d) => (d[ELEMENT_DAY_FIELD] === true ? true : null) },
  { name: 'source', type: 'STRING', read: (d) => str(d.source) },
  { name: 'notes', type: 'STRING', read: (d) => str(d.notes) },
  { name: 'scope', type: 'STRING', read: (d) => str(d.scope) },
];

const LINK_COLUMNS: Column[] = [
  { name: 'id', type: 'STRING', read: (d) => str(d.id) },
  { name: 'from', type: 'STRING', read: (d) => str(d.fromId) },
  { name: 'to', type: 'STRING', read: (d) => str(d.toId) },
  { name: 'type', type: 'STRING', read: (d) => str(d.type) },
  { name: 'date', type: 'TIMESTAMP', read: (d) => num(d.at) ?? num(d.t) },
  { name: 'date_only', type: 'BOOLEAN', read: (d) => (d[LINK_DAY_FIELD] === true ? true : null) },
  { name: 'lat', type: 'DOUBLE', read: (d) => num(geoOf(d)?.lat) },
  { name: 'lng', type: 'DOUBLE', read: (d) => num(geoOf(d)?.lng) },
  { name: 'source', type: 'STRING', read: (d) => str(d.source) },
  { name: 'notes', type: 'STRING', read: (d) => str(d.notes) },
  { name: 'scope', type: 'STRING', read: (d) => str(d.scope) },
];

/** What the first read learns of a property: which types all its values share */
interface Seen {
  number: boolean;
  boolean: boolean;
  instant: boolean;
  any: boolean;
}

function typeOf(s: Seen): ColumnType {
  if (!s.any) return 'STRING';
  if (s.number) return 'DOUBLE';
  if (s.boolean) return 'BOOLEAN';
  if (s.instant) return 'TIMESTAMP';
  return 'STRING';
}

/** A value as text: a string as it is, an object or a list as JSON */
function asText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** A value in a column of this type (null when it does not fit) */
function fit(type: ColumnType, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  switch (type) {
    case 'STRING': return asText(v);
    case 'DOUBLE': return num(v);
    case 'BOOLEAN': return typeof v === 'boolean' ? v : null;
    case 'TIMESTAMP':
      if (typeof v === 'number') return Number.isFinite(v) ? v : null;
      if (typeof v === 'string' && ISO_INSTANT.test(v)) return Date.parse(v);
      // A day alone (its form is the source text): its UTC midnight, the same in every zone
      if (typeof v === 'string') return dayStampOf(v);
      return null;
  }
}

/** The names given, unique letter case aside: a second « Ville » after « ville » becomes « Ville (2) » */
function uniqueName(name: string, taken: Set<string>): string {
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${name} (${n})`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

/** Documents read so far in this collection, both reads together */
type OnDocs = (docs: number) => void | Promise<void>;

/** First read: the properties of the collection, in the order first seen, and the types their values share */
async function propertyColumns(base: Base, collection: string, fixed: readonly Column[], onDocs: OnDocs): Promise<{ columns: Column[]; read: number }> {
  const seen = new Map<string, Seen>();
  let read = 0;
  for await (const docs of base.exportCollection(collection, { batch: BATCH })) {
    await onDocs((read += docs.length));
    for (const doc of docs as Doc[]) {
      const props = doc.properties;
      if (!props || typeof props !== 'object') continue;
      for (const [key, v] of Object.entries(props as Doc)) {
        let s = seen.get(key);
        if (!s) seen.set(key, (s = { number: true, boolean: true, instant: true, any: false }));
        if (v === null || v === undefined || v === '') continue;
        s.any = true;
        if (num(v) === null) s.number = false;
        if (typeof v !== 'boolean') s.boolean = false;
        if (!(typeof v === 'string' && (ISO_INSTANT.test(v) || dayStampOf(v) !== null))) s.instant = false;
      }
    }
  }
  const taken = new Set(fixed.map((c) => c.name.toLowerCase()));
  const columns = [...seen].map(([key, s]) => {
    const type = typeOf(s);
    return { name: uniqueName(key, taken), type, read: (d: Doc) => fit(type, (d.properties as Doc | undefined)?.[key]) };
  });
  return { columns, read };
}

/** A Parquet writer whose bytes are handed over after each row group, as pieces of a Blob */
function pieceWriter(): { writer: ByteWriter; pieces: BlobPart[] } {
  const writer = new ByteWriter() as ByteWriter & { flush: () => void };
  const pieces: BlobPart[] = [];
  writer.flush = () => {
    if (writer.index === 0) return;
    pieces.push(writer.buffer.slice(0, writer.index));
    writer.index = 0;
  };
  writer.finish = () => writer.flush();
  return { writer, pieces };
}

/** One collection as a Parquet file; null when it is absent or empty */
async function collectionToParquet(base: Base, collection: string, fixed: readonly Column[], onDocs: OnDocs): Promise<{ file: Blob | null; rows: number }> {
  if (!(await base.collections()).some((c) => c.name === collection)) return { file: null, rows: 0 };
  const first = await propertyColumns(base, collection, fixed, onDocs);
  const columns = [...fixed, ...first.columns];
  const schema = schemaFromColumnData({ columnData: columns.map((c) => ({ name: c.name, data: [], type: c.type, nullable: true })) });
  const { writer, pieces } = pieceWriter();
  const parquet = new ParquetWriter({ writer, schema, createdBy: 'ZeroNeurone DataLake' });
  let group: unknown[][] = columns.map(() => []);
  let inGroup = 0;
  let rows = 0;
  const writeGroup = async () => {
    if (inGroup === 0) return;
    await parquet.write({ columnData: columns.map((c, i) => ({ name: c.name, data: group[i]!, type: c.type, nullable: true })), rowGroupSize: inGroup });
    group = columns.map(() => []);
    inGroup = 0;
  };
  for await (const docs of base.exportCollection(collection, { batch: BATCH })) {
    for (const doc of docs as Doc[]) {
      for (let i = 0; i < columns.length; i++) group[i]!.push(columns[i]!.read(doc));
      inGroup++;
    }
    rows += docs.length;
    if (inGroup >= GROUP_ROWS) await writeGroup();
    // The second read goes on from where the first one ended
    await onDocs(first.read + rows);
  }
  await writeGroup();
  if (rows === 0) return { file: null, rows: 0 };
  await parquet.finish();
  return { file: new Blob(pieces, { type: 'application/vnd.apache.parquet' }), rows };
}

/**
 * The DataLake's elements and links as Parquet files. `onProgress`: the
 * documents read so far out of the total (each collection is read twice,
 * so twice its documents, as the base counts them when the export starts).
 */
export async function dataLakeToParquet(base: Base, onProgress: (done: number, total: number) => void | Promise<void> = () => {}): Promise<{ elements: Blob | null; links: Blob | null }> {
  const all = (await base.stats()).collections;
  const total = 2 * ((all[IMPORTED_ELEMENTS]?.docs ?? 0) + (all[IMPORTED_LINKS]?.docs ?? 0));
  // A row written meanwhile: never past the total
  const report = (done: number) => onProgress(Math.min(done, total), total);
  let elementsRead = 0;
  const elements = await collectionToParquet(base, IMPORTED_ELEMENTS, ELEMENT_COLUMNS, (n) => report((elementsRead = n)));
  const links = await collectionToParquet(base, IMPORTED_LINKS, LINK_COLUMNS, (n) => report(elementsRead + n));
  return { elements: elements.file, links: links.file };
}
