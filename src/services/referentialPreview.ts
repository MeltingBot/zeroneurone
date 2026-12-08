import { IMPORTED_ELEMENTS, IMPORTED_TEXT } from '../db/importedData';
import { withReferentialBase } from '../db/storageSelect';
import { countRows } from './dataLakeReads';
import { dataLakeTags } from './dataLakeTagDensity';

/**
 * What a referential holds, read without changing it (the referentials window): its first rows with
 * their most frequent properties, its categories (the rows' kind) with their counts, and the fields its
 * search reads.
 */

/** Rows shown. */
export const PREVIEW_ROWS = 10;
/** Properties shown as columns, the most frequent among the rows shown. */
const PREVIEW_PROPS = 3;
/** Categories counted at most. */
const PREVIEW_KINDS = 30;

export interface ReferentialPreview {
  rows: Array<{ id: string; label: string; kind: string | null; properties: Record<string, string> }>;
  /** The properties shown, most frequent first */
  columns: string[];
  /** Categories by count, the largest first; `more`: categories left out past PREVIEW_KINDS */
  kinds: Array<{ kind: string; count: number }>;
  moreKinds: number;
  /** `label`, then the property names the search reads */
  searched: string[];
}

const text = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

export async function referentialPreview(id: string): Promise<ReferentialPreview> {
  return withReferentialBase(id, async (base) => {
    const info = (await base.collections()).find((c) => c.name === IMPORTED_ELEMENTS);
    if (!info) return { rows: [], columns: [], kinds: [], moreKinds: 0, searched: [] };
    const page = await base.scan(IMPORTED_ELEMENTS, { limit: PREVIEW_ROWS, after: null });
    const docs = page.docs as Array<Record<string, unknown> & { id: string }>;
    const freq = new Map<string, number>();
    for (const d of docs) {
      const p = d.properties && typeof d.properties === 'object' ? (d.properties as Record<string, unknown>) : {};
      for (const [k, v] of Object.entries(p)) if (text(v) !== '') freq.set(k, (freq.get(k) ?? 0) + 1);
    }
    const columns = [...freq].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, PREVIEW_PROPS).map(([k]) => k);
    const rows = docs.map((d) => {
      const p = d.properties && typeof d.properties === 'object' ? (d.properties as Record<string, unknown>) : {};
      return {
        id: d.id,
        label: typeof d.label === 'string' ? d.label : d.id,
        kind: typeof d.kind === 'string' && d.kind !== '' ? d.kind : null,
        properties: Object.fromEntries(columns.map((k) => [k, text(p[k])])),
      };
    });

    const tags = await dataLakeTags(base);
    const kinds: Array<{ kind: string; count: number }> = [];
    for (const kind of tags.slice(0, PREVIEW_KINDS)) {
      const { elements } = await countRows(base, { kind });
      if (elements > 0) kinds.push({ kind, count: elements });
    }
    kinds.sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));

    const spec = info.indexes.find((x) => x.kind === 'text' && x.name === IMPORTED_TEXT) as { paths: string[] } | undefined;
    const searched = (spec?.paths ?? []).flatMap((p) => (p === 'label' ? ['label'] : p.startsWith('properties.') ? [p.slice('properties.'.length)] : []));
    return { rows, columns, kinds, moreKinds: Math.max(0, tags.length - PREVIEW_KINDS), searched };
  });
}
