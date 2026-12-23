import { IMPORTED_META, TABLE_DOC } from './importedData';
import type { NeuroneDBHandle } from './neuronedbStorage';

/**
 * How the table of a DataLake is shown, kept in its own base (IMPORTED_META, TABLE_DOC) so that it is encrypted
 * with it: column names are data, never in localStorage nor in the registry. A write goes to IMPORTED_META, not to
 * the elements: it leaves the statistics as they are (staleOnWrite only reacts to the elements).
 */

/** Rows a chunk of the table reads: the choices, the first one is the shortest. */
export const PAGE_SIZES = [50, 100, 250, 500] as const;
export const DEFAULT_PAGE_SIZE = 100;

/** The columns that are not properties; the property names cannot start with a NUL character in practice. */
export const LABEL_COLUMN = '\u0000label';
export const KIND_COLUMN = '\u0000kind';

export const MIN_COLUMN_WIDTH = 48;
export const MAX_COLUMN_WIDTH = 1200;
const MAX_LISTED = 5000;

export interface LakeTableSettings {
  /** The columns in the order the user gave them (the property names, and KIND_COLUMN); those not listed follow */
  order: string[];
  /** The columns hidden (never LABEL_COLUMN) */
  hidden: string[];
  /** Widths in px of the columns the user resized; the others fit their content */
  widths: Record<string, number>;
  pageSize: number;
}

export const defaultTableSettings = (): LakeTableSettings => ({ order: [], hidden: [], widths: {}, pageSize: DEFAULT_PAGE_SIZE });

const names = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string'))].slice(0, MAX_LISTED) : []);

/** What a stored document holds, made sound: anything unexpected falls back to the default. */
export function normalizeTableSettings(raw: unknown): LakeTableSettings {
  const out = defaultTableSettings();
  if (raw === null || typeof raw !== 'object') return out;
  const doc = raw as Record<string, unknown>;
  out.order = names(doc.order).filter((k) => k !== LABEL_COLUMN);
  out.hidden = names(doc.hidden).filter((k) => k !== LABEL_COLUMN);
  if (doc.widths !== null && typeof doc.widths === 'object' && !Array.isArray(doc.widths)) {
    for (const [k, w] of Object.entries(doc.widths as Record<string, unknown>).slice(0, MAX_LISTED)) {
      if (typeof w === 'number' && Number.isFinite(w)) out.widths[k] = clampWidth(w);
    }
  }
  if (typeof doc.pageSize === 'number' && (PAGE_SIZES as readonly number[]).includes(doc.pageSize)) out.pageSize = doc.pageSize;
  return out;
}

export const clampWidth = (w: number): number => Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, w)));

/** The stored settings, null when none were kept. */
export async function readTableDoc(base: Pick<NeuroneDBHandle, 'getMany' | 'collections'>): Promise<LakeTableSettings | null> {
  if (!(await base.collections()).some((c) => c.name === IMPORTED_META)) return null;
  const [doc] = await base.getMany(IMPORTED_META, [TABLE_DOC]);
  return doc ? normalizeTableSettings(doc) : null;
}

export async function writeTableDoc(base: Pick<NeuroneDBHandle, 'ensureCollection' | 'putMany'>, settings: LakeTableSettings): Promise<void> {
  await base.ensureCollection(IMPORTED_META);
  await base.putMany(IMPORTED_META, [{ id: TABLE_DOC, ...normalizeTableSettings(settings) } as never]);
}
