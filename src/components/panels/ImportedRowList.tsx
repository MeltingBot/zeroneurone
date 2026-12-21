import { useRef, useState } from 'react';
import { placeInGraph } from '../../utils/graphPlacement';
import { useTranslation } from 'react-i18next';
import { useDossierStore, useTabStore, useViewStore } from '../../stores';
import { useHistoryStore } from '../../stores/historyStore';
import { useSelectionStore } from '../../stores/selectionStore';
import { ADD_LIMIT, addedNote, addRowsToGraph, type DataLakeRow, type RowsAdded } from '../../services/dataLakeRows';
import { copyImportedLinks, importedIdOf, type ImportedHit } from '../../services/importedPromotion';
import { recordCopies } from '../../services/referentialCopies';
import { targetOfLake } from '../../utils/dataLakeTarget';
import { pushLinkUpdates } from '../../services/dataLakeHistory';
import { withLakeBase } from '../../db/storageSelect';
import type { Element, Link, Position } from '../../types';
import { TagDot } from './TagDot';
import { useTagSetStore } from '../../stores/tagSetStore';

/**
 * A list of imported elements read page by page (a zone of the DataLake's
 * map, a query on the mass), with boxes to check: the rows checked are added
 * to the working graph (at most ADD_LIMIT at once, with their links, one
 * undo step); a label clicked opens its element. At most KEPT_ROWS rows are
 * listed: past them, what lists them is to be narrowed. Test ids:
 * `${testId}-row`, `-all`, `-add`, `-note`, `-more`, `-empty`, `-failed`.
 */

export const KEPT_ROWS = 2000;

/** Centre of the canvas on screen, in canvas units. */
function viewCentre(): Position {
  const { x, y, zoom } = useViewStore.getState().viewport;
  const box = document.querySelector('.react-flow')?.getBoundingClientRect();
  const w = box?.width ?? window.innerWidth / 2;
  const h = box?.height ?? window.innerHeight / 2;
  return { x: Math.round((w / 2 - x) / zoom), y: Math.round((h / 2 - y) / zoom) };
}

/**
 * Copies rows of the DataLake into the working graph (addRowsToGraph), then
 * the imported links between them or with imported elements already in the
 * graph, one per pair, direction and type (copyImportedLinks): the open tab gets the
 * elements, one undo step takes everything back, they are selected. A row
 * already there is not copied again. `lake`: the key of the DataLake the rows
 * were read from (lakeKey), the dossier's own or a referential's, taken when
 * the add was asked: the links are read there, the copies name it, and a
 * referential's copies are recorded (referentialCopies.ts).
 */
export async function addImportedRows(rows: readonly DataLakeRow[], lake: string): Promise<RowsAdded> {
  const from = targetOfLake(lake);
  const made = addRowsToGraph(useDossierStore.getState(), from, rows, placeInGraph(useDossierStore.getState().elements, viewCentre()), (tag) => {
    const dv = useTagSetStore.getState().getByName(tag)?.defaultVisual;
    return { ...(dv?.color ? { color: dv.color } : {}), ...(dv?.shape ? { shape: dv.shape } : {}), ...(dv?.icon ? { icon: dv.icon } : {}) };
  });
  let links: Link[] = [];
  let linksTotal = 0;
  const store = useDossierStore.getState();
  const dossierId = store.currentDossier?.id;
  if (made.length > 0 && dossierId) {
    const copied = new Map<string, Element>();
    for (const el of store.elements) {
      const id = importedIdOf(el, from);
      if (id !== null) copied.set(id, el);
    }
    const touched = new Set(made.map((el) => importedIdOf(el, from)).filter((id): id is string => id !== null));
    // The registry's entries are a cache the next opening reconciles: their failure stops nothing
    if (from.kind === 'referential') await recordCopies(dossierId, from.id, [...touched]).catch((err) => console.warn('[ZN] Referential copies not recorded', err));
    const res = await withLakeBase(lake, (base) => copyImportedLinks(useDossierStore.getState(), from, base, copied, touched));
    if (res) {
      ({ links, total: linksTotal } = res);
      pushLinkUpdates(res.updated);
    }
  }
  if (made.length > 0) {
    const { activeTabId, addMembers } = useTabStore.getState();
    if (activeTabId) await addMembers(activeTabId, made.map((e) => e.id));
    useHistoryStore.getState().pushAction({
      type: 'create-elements',
      undo: {},
      redo: { elements: made, links, elementIds: made.map((e) => e.id), linkIds: links.map((l) => l.id) },
    });
    useSelectionStore.getState().selectElements(made.map((e) => e.id));
  }
  return { elements: made.length, links: links.length, linksTotal };
}

export function ImportedRowList({ testId, lake, listKey, rows, loaded, more, reading, empty, inGraph, onOpen, initialChecked, onCheckedChange, detail }: {
  testId: string;
  /** The key of the DataLake listed (lakeKey): the rows checked are added from it */
  lake: string;
  /** What is listed: when it changes, the checks and the note are dropped */
  listKey: string;
  rows: readonly DataLakeRow[];
  /** The first page was read */
  loaded: boolean;
  /** Reads the next page; null when there is none */
  more: (() => Promise<void>) | null;
  reading: boolean;
  /** Said when nothing is listed once read (null: nothing said, e.g. the read failed) */
  empty: string | null;
  inGraph: ReadonlySet<string>;
  onOpen: (hit: ImportedHit) => void;
  initialChecked?: ReadonlySet<string>;
  onCheckedChange?: (checked: Set<string>) => void;
  /** The line under a row's label (default: its coordinates) */
  detail?: (row: DataLakeRow) => string;
}) {
  const { t, i18n } = useTranslation('panels');
  const [checked, setCheckedState] = useState<Set<string>>(() => new Set(initialChecked ?? []));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const setChecked = (next: Set<string>) => {
    setCheckedState(next);
    onCheckedChange?.(next);
  };

  // Another list: the checks and the note dropped
  const [seen, setSeen] = useState(listKey);
  if (seen !== listKey) {
    setSeen(listKey);
    setCheckedState(new Set());
    setNote(null);
    setFailed(null);
  }

  const free = rows.filter((r) => !inGraph.has(r.id));
  const allChecked = free.length > 0 && free.slice(0, ADD_LIMIT).every((r) => checked.has(r.id)) && (checked.size >= ADD_LIMIT || more === null);
  // The latest rows and next page, read across the pages loaded by « select all »
  const latest = useRef({ rows, more, inGraph });
  latest.current = { rows, more, inGraph };
  const [filling, setFilling] = useState(false);
  /** « Select all »: the first ADD_LIMIT not in the graph yet, the pages still unread loaded first */
  const checkAll = async () => {
    setFilling(true);
    try {
      const freeOf = () => latest.current.rows.filter((r) => !latest.current.inGraph.has(r.id));
      while (freeOf().length < ADD_LIMIT && latest.current.more !== null) {
        const before = latest.current.rows;
        await latest.current.more();
        // The page in the parent's state, then here: rendered later in some engines (WebKit), so
        // waited for, else the same page is asked again; none (the read failed): stopped there
        for (let i = 0; i < 100 && latest.current.rows === before && latest.current.more !== null; i++) {
          await new Promise((r) => setTimeout(r, 10));
        }
        if (latest.current.rows === before) break;
      }
      setChecked(new Set(freeOf().slice(0, ADD_LIMIT).map((r) => r.id)));
    } finally {
      setFilling(false);
    }
  };
  const tooMany = checked.size > ADD_LIMIT;

  const add = async () => {
    const chosen = rows.filter((r) => checked.has(r.id));
    if (chosen.length === 0 || tooMany) return;
    setBusy(true);
    try {
      const made = await addImportedRows(chosen, lake);
      setNote(addedNote(t, made));
      setFailed(null);
      setChecked(new Set());
    } catch (err) {
      setFailed(t('imported.readFailed', { message: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) => {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChecked(next);
  };

  const full = rows.length >= KEPT_ROWS;
  return (
    <>
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-default min-h-9">
        <label className="flex items-center gap-1.5 text-xs text-text-secondary" title={t('imported.zoneSelectAllHint', { max: ADD_LIMIT })}>
          <input
            type="checkbox"
            checked={allChecked}
            disabled={free.length === 0 || filling}
            onChange={() => (allChecked ? setChecked(new Set()) : void checkAll())}
            data-testid={`${testId}-all`}
          />
          {t('imported.selectAll')}
        </label>
        <button
          data-testid={`${testId}-add`}
          onClick={add}
          disabled={busy || checked.size === 0 || tooMany}
          className="ml-auto px-2 py-0.5 text-xs font-medium rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40"
        >
          {t('imported.zoneAdd', { count: checked.size })}
        </button>
      </div>
      {tooMany ? <p className="px-3 py-1.5 text-xs text-warning border-b border-border-default">{t('imported.zoneAddLimit', { max: ADD_LIMIT })}</p> : null}
      {note ? <p className="px-3 py-1.5 text-xs text-text-secondary border-b border-border-default" data-testid={`${testId}-note`}>{note}</p> : null}
      {failed ? <p className="px-3 py-1.5 text-xs text-error border-b border-border-default" data-testid={`${testId}-failed`}>{failed}</p> : null}
      {loaded && empty !== null && rows.length === 0 && more === null ? <p className="text-center py-8 px-4 text-sm text-text-tertiary" data-testid={`${testId}-empty`}>{empty}</p> : null}
      <ul className="flex-1 overflow-y-auto divide-y divide-border-default">
        {rows.map((r) => {
          const carried = inGraph.has(r.id);
          return (
            <li key={r.id} className="flex items-start gap-2 px-3 py-2 hover:bg-bg-secondary" data-testid={`${testId}-row`}>
              <input type="checkbox" className="mt-1" checked={checked.has(r.id)} disabled={carried} onChange={() => toggle(r.id)} aria-label={r.label} />
              <div className="min-w-0">
                <button className="text-sm text-text-primary hover:underline truncate max-w-full text-left" onClick={() => onOpen({ id: r.id, label: r.label, kind: r.kind })}>
                  <TagDot tag={r.kind} />
                  {r.label}
                </button>
                <p className="text-xs text-text-tertiary break-words">
                  {[detail ? detail(r) : r.geo ? `${r.geo.lat.toFixed(5)}, ${r.geo.lng.toFixed(5)}` : '', carried ? t('imported.inGraph') : '']
                    .filter((x) => x !== '')
                    .join(' · ')}
                </p>
              </div>
            </li>
          );
        })}
        {more !== null && !full ? (
          <li className="px-3 py-2">
            <button
              onClick={() => void more()}
              disabled={reading || filling}
              className="w-full px-3 py-1.5 text-xs font-medium rounded border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary disabled:opacity-40"
              data-testid={`${testId}-more`}
            >
              {t('imported.zoneMore', { shown: rows.length.toLocaleString(i18n.language) })}
            </button>
          </li>
        ) : null}
        {full && more !== null ? <li className="px-3 py-2 text-xs text-text-tertiary">{t('imported.zoneFull', { max: KEPT_ROWS.toLocaleString(i18n.language) })}</li> : null}
        {!loaded ? <li className="px-3 py-2 text-xs text-text-tertiary">{t('imported.zoneReading')}</li> : null}
      </ul>
    </>
  );
}
