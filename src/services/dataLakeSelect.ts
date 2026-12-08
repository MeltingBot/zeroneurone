import { IMPORTED_ELEMENTS } from '../db/importedData';
import { withLakeBase } from '../db/storageSelect';
import { readsReferential } from './readableReferentials';
import { useDossierStore } from '../stores/dossierStore';
import { useQueryStore } from '../stores/queryStore';
import { useTabStore } from '../stores/tabStore';
import { useUIStore } from '../stores/uiStore';
import { DOSSIER_LAKE, lakeKey, sameTarget, type DataLakeTarget } from '../utils/dataLakeTarget';
import { useDataLakePick } from './dataLakePick';
import { queryLake } from './dataLakeQuery';
import { ADD_LIMIT } from './dataLakeRows';
import { massSampleOf } from './massQuery';
import { parseQuery } from './query/parser';

/**
 * Rows a plugin selects in a DataLake of the open dossier (contract 10), on the analyst's click: the rows
 * `ids` and those a ZNQuery text finds. ADD_LIMIT rows at most become the DataLake's selection (as a
 * rectangle drawn picks them), the view switched to that DataLake; more than that, the query is opened in
 * the query panel instead, aimed at that DataLake, its answer put forward in the views (as a larger
 * rectangle opens a zone).
 */
export type DataLakeSelectResult =
  /** `count` rows selected (those of `ids` the DataLake holds, and the query's) */
  | { status: 'picked'; count: number }
  /** More than ADD_LIMIT rows (or links): the query opened in the query panel; `total` its answer's rows */
  | { status: 'query'; total: number | null }
  /** Not a ZNQuery text */
  | { status: 'invalid'; message: string }
  /** Not the open dossier, a referential it neither is attached to nor shows, or nothing to select */
  | { status: 'refused' };

type Doc = { id: string; label?: unknown };

/** The query panel showing `text`, aimed at `lake` (the view on it), on the Query tab. */
function openInQueryPanel(lake: DataLakeTarget, text: string): void {
  if (!sameTarget(useTabStore.getState().dataLake, lake)) useTabStore.getState().setDataLake(lake);
  const query = useQueryStore.getState();
  query.setMassTarget(lake);
  query.setEditorMode('text');
  query.setText(text);
  useUIStore.getState().setSidePanelTab('query');
}

export async function selectInLake(
  dossierId: string,
  target: { referential?: string | null; ids?: readonly string[]; query?: string },
): Promise<DataLakeSelectResult> {
  const open = () => useDossierStore.getState().currentDossier?.id === dossierId;
  if (!open()) return { status: 'refused' };
  const ref = target.referential ?? null;
  if (ref !== null && !(await readsReferential(dossierId, ref))) return { status: 'refused' };
  const lake: DataLakeTarget = ref === null ? DOSSIER_LAKE : { kind: 'referential', id: ref };
  const key = lakeKey(dossierId, lake);
  const asked = [...new Set((target.ids ?? []).filter((id): id is string => typeof id === 'string' && id !== ''))];

  let found: string[] = [];
  const text = typeof target.query === 'string' ? target.query.trim() : '';
  if (text !== '') {
    const { ast, error } = parseQuery(text);
    if (error || !ast) return { status: 'invalid', message: error?.message ?? 'Empty query' };
    const { byCase } = await massSampleOf(key);
    const res = await withLakeBase(key, (base) => queryLake(base, ast, byCase, { limit: ADD_LIMIT + 1, build: true }));
    if (!open()) return { status: 'refused' };
    // Links, more rows than a selection holds, or a query the panel alone answers (a scan): in the query panel
    if (res === null || res.status !== 'done' || res.kind === 'links' || res.total + asked.length > ADD_LIMIT) {
      openInQueryPanel(lake, text);
      return { status: 'query', total: res !== null && res.status === 'done' ? res.total : null };
    }
    found = res.rows.map((r) => r.id);
  }

  const ids = [...new Set([...found, ...asked])].slice(0, ADD_LIMIT);
  if (ids.length === 0) return { status: 'refused' };
  const docs = await withLakeBase(key, async (base) => (await base.getMany(IMPORTED_ELEMENTS, ids)) as (Doc | null)[]);
  const points = (docs ?? []).filter((d): d is Doc => d !== null).map((d) => ({ id: d.id, label: typeof d.label === 'string' ? d.label : d.id }));
  if (points.length === 0 || !open()) return { status: 'refused' };
  // The view on that DataLake first (leaving another one empties the selection), then the rows picked
  if (!sameTarget(useTabStore.getState().dataLake, lake)) useTabStore.getState().setDataLake(lake);
  useDataLakePick.getState().clear();
  useDataLakePick.getState().addMany(key, points);
  useUIStore.getState().setSidePanelTab('imported');
  return { status: 'picked', count: points.length };
}
