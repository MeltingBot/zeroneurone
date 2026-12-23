import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search } from 'lucide-react';
import { useDossierStore, useUIStore } from '../../stores';
import { withLakeBase } from '../../db/storageSelect';
import { useDebounce } from '../../hooks/useDebounce';
import { useDossierMass } from '../../hooks/useDossierMass';
import { copiedIds } from '../../services/importedPromotion';
import { targetOfLake } from '../../utils/dataLakeTarget';
import { useImportedFocus } from '../../services/importedFocus';
import { filterField, filtersToQuery, readFoundRows, useDataLakeFilter } from '../../services/dataLakeFilter';
import {
  ADD_LIMIT, addedNote, cellText, emptyWindow, pageAbove, pageBelow, propertyKeys, readRows, windowRows, windowStart, withPage,
  type DataLakeRow, type RowWindow,
} from '../../services/dataLakeRows';
import { ViewToolbar } from '../common/ViewToolbar';
import { DataLakeTagSelect } from '../panels/DataLakeTagSelect';
import { addImportedRows } from '../panels/ImportedRowList';
import { useDataLakeTagFilter } from '../../services/dataLakeTagFilter';
import type { QueryNode } from '../../services/query/types';

/**
 * The matrix in the DataLake: the dossier's imported mass as a table, read
 * from its base page by page as the table scrolls (dataLakeRows.ts), a bounded
 * window of rows kept. A search reads the mass's text index instead. The rows
 * already carried to the working graph are highlighted; rows checked are added
 * to it (elements only, one undo step); a label clicked opens its element in
 * the side panel. Filters per column (dataLakeFilter.ts): a query on the mass,
 * its ids found then read page by page the same way; the search is off while
 * they are set. No sort.
 */

const ROW_HEIGHT = 32;
const HEADER_HEIGHT = 28;
const FILTER_HEIGHT = 28;
/** Rows drawn beyond the visible ones, each side. */
const BUFFER_ROWS = 10;
/** Rows left before an end of the window that start reading the next page. */
const READ_AHEAD = 60;

const COL_CHECK = 36;
const COL_LABEL = 224;
const COL_KIND = 112;
const COL_GEO = 176;
const COL_PROPERTY = 144;

/** A value hidden in anonymous mode: a bar of about its length. */
function Redacted({ text }: { text: string }) {
  return <span className="inline-block bg-text-primary rounded-sm" style={{ width: `${Math.max(1.5, Math.min(text.length * 0.45, 7))}em`, height: '0.8em' }} />;
}

/** `dossierId`: the key of the DataLake shown (lakeKey), the dossier's id or a referential's key. */
export function DataLakeMatrix({ dossierId }: { dossierId: string }) {
  const { t, i18n } = useTranslation('pages');
  const mass = useDossierMass(dossierId);
  const anonymousMode = useUIStore((s) => s.anonymousMode);
  const elements = useDossierStore((s) => s.elements);
  // The copies of this DataLake only: a referential's rows and the dossier's may share ids
  const carried = useMemo(() => copiedIds(elements, targetOfLake(dossierId)), [elements, dossierId]);

  const [text, setText] = useState('');
  const searched = useDebounce(text.trim(), 250);
  // Filters per column: a query on the mass; the search is off while they are set
  const [filters, setFilters] = useState<Record<string, string>>({});
  const settledFilters = useDebounce(filters, 250);
  // The tags the DataLake's views are kept to: exact conditions (one of them) on top of the column filters
  const filterTags = useDataLakeTagFilter((s) => s.tags);
  const filterQuery = useMemo((): QueryNode | null => {
    const columns = filtersToQuery(settledFilters);
    if (filterTags.length === 0) return columns;
    const conds: QueryNode[] = filterTags.map((value) => ({ type: 'condition', field: 'tag', operator: 'eq', value }));
    const tag: QueryNode = conds.length === 1 ? conds[0]! : { type: 'or', children: conds };
    return columns === null ? tag : { type: 'and', children: [tag, columns] };
  }, [settledFilters, filterTags]);
  const filtersTyped = filterTags.length > 0 || Object.values(filters).some((v) => v.trim() !== '');
  const query = filterQuery === null ? searched : '';
  // Columns: met once, kept in place for the whole reading of the mass (filters come and go)
  const colsKey = `${dossierId}\u0000${mass?.elements ?? -1}`;
  const [columns, setColumns] = useState<{ key: string; props: readonly string[]; kind: boolean; geo: boolean }>({ key: colsKey, props: [], kind: false, geo: false });
  const cols = useMemo(() => (columns.key === colsKey ? columns : { key: colsKey, props: [] as readonly string[], kind: false, geo: false }), [columns, colsKey]);
  const filter = useDataLakeFilter(dossierId, filterQuery, cols.props, mass ? mass.elements : null);
  const foundIds = filter !== null && filter.phase === 'done' ? filter.ids : null;
  // What is read: the dossier, the search, the mass as it stands (a new import starts over), the filters' answer
  const readKey = `${dossierId}\u0000${query}\u0000${mass?.elements ?? -1}\u0000${filter?.key ?? ''}`;

  const [win, setWin] = useState<{ key: string; w: RowWindow }>(() => ({ key: readKey, w: emptyWindow() }));
  const w = useMemo(() => (win.key === readKey ? win.w : emptyWindow()), [win, readKey]);
  const rows = useMemo(() => windowRows(w), [w]);
  const start = windowStart(w);
  const [failed, setFailed] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  // Checked rows, kept with their data (a row checked may leave the window)
  const [checked, setChecked] = useState<Map<string, DataLakeRow>>(() => new Map());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState<{ key: string; top: number }>({ key: readKey, top: 0 });
  const scrollTop = scroll.key === readKey ? scroll.top : 0;
  const [height, setHeight] = useState(600);
  /** The reading in course: a page read for another one is dropped. */
  const keyRef = useRef(readKey);
  /** Scroll to give the table once drawn (rows added or dropped above, a new reading). */
  const scrollTo = useRef<number | null>(null);
  /** The page being read, one at a time. */
  const inFlight = useRef<string | null>(null);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A new reading starts at the top
  useLayoutEffect(() => {
    keyRef.current = readKey;
    const el = containerRef.current;
    if (el) el.scrollTop = 0;
  }, [readKey]);

  // Rows added or dropped above: the same rows stay on the screen
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || scrollTo.current === null) return;
    el.scrollTop = scrollTo.current;
    scrollTo.current = null;
  }, [win]);

  const read = useCallback((key: string, at: RowWindow, index: number) => {
    const flight = `${key}\u0000${index}`;
    if (inFlight.current !== null) return;
    inFlight.current = flight;
    setReading(true);
    const cursor = at.cursors[index] ?? null;
    void withLakeBase(dossierId, (base) => (foundIds !== null ? readFoundRows(base, foundIds, cursor) : readRows(base, query, cursor)))
      .then((page) => {
        if (page === null || keyRef.current !== key) return;
        // One page read at a time: the window it was asked for is still the one shown
        const { window: next, shift } = withPage(at, index, page);
        if (next !== at) {
          if (shift !== 0) {
            const top = Math.max(0, (containerRef.current?.scrollTop ?? 0) + shift * ROW_HEIGHT);
            scrollTo.current = top;
            setScroll({ key, top });
          }
          setWin({ key, w: next });
        }
        setColumns((prev) => {
          const base = prev.key === colsKey ? prev : { key: colsKey, props: [] as readonly string[], kind: false, geo: false };
          const props = propertyKeys(base.props, page.rows);
          const kind = base.kind || page.rows.some((r) => r.kind !== null);
          const geo = base.geo || page.rows.some((r) => r.geo !== null);
          return props === base.props && kind === base.kind && geo === base.geo && prev.key === colsKey ? prev : { key: colsKey, props, kind, geo };
        });
        setFailed(null);
      })
      .catch((err) => setFailed(t('matrix.dataLake.readFailed', { message: err instanceof Error ? err.message : String(err) })))
      .finally(() => {
        if (inFlight.current === flight) inFlight.current = null;
        setReading(false);
      });
  }, [dossierId, query, foundIds, colsKey, t]);

  // Read the page the scroll is near: below the window, or above it
  const firstVisible = Math.floor(scrollTop / ROW_HEIGHT);
  const lastVisible = Math.ceil((scrollTop + height) / ROW_HEIGHT);
  useEffect(() => {
    if (mass === null || reading || failed !== null) return;
    // Filters set: the rows found, once found
    if (filter !== null && foundIds === null) return;
    if (rows.length === 0 || lastVisible >= rows.length - READ_AHEAD) {
      const below = pageBelow(w);
      if (below !== null) {
        read(readKey, w, below);
        return;
      }
    }
    if (firstVisible < READ_AHEAD) {
      const above = pageAbove(w);
      if (above !== null) read(readKey, w, above);
    }
  }, [mass, reading, failed, filter, foundIds, rows.length, firstVisible, lastVisible, w, readKey, read]);

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => setScroll({ key: keyRef.current, top: e.currentTarget.scrollTop }), []);

  const openRow = (row: DataLakeRow) => {
    useImportedFocus.getState().open({ id: row.id, label: row.label, kind: row.kind });
    useUIStore.getState().setSidePanelTab('imported');
  };

  const toggle = (row: DataLakeRow) =>
    setChecked((prev) => {
      const next = new Map(prev);
      if (next.has(row.id)) next.delete(row.id);
      else next.set(row.id, row);
      return next;
    });

  const open = rows.filter((r) => !carried.has(r.id));
  const allChecked = open.length > 0 && open.every((r) => checked.has(r.id));
  const toggleAll = () =>
    setChecked((prev) => {
      const next = new Map(prev);
      if (allChecked) for (const r of open) next.delete(r.id);
      else for (const r of open) if (next.size < ADD_LIMIT) next.set(r.id, r);
      return next;
    });

  const toAdd = [...checked.values()].filter((r) => !carried.has(r.id));
  const tooMany = toAdd.length > ADD_LIMIT;
  const add = async () => {
    if (toAdd.length === 0 || tooMany) return;
    setBusy(true);
    try {
      // As every list of the DataLake: their tag and its look, one undo step, the open tab
      const made = await addImportedRows(toAdd, dossierId);
      setNote(addedNote(t, made));
      setChecked(new Map());
    } catch (err) {
      setFailed(t('matrix.dataLake.readFailed', { message: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  const columnsShown = useMemo(() => [
    { key: 'kind', label: t('matrix.dataLake.kind'), width: COL_KIND, shown: cols.kind },
    { key: 'geo', label: t('matrix.dataLake.geo'), width: COL_GEO, shown: cols.geo },
    ...cols.props.map((k) => ({ key: `p:${k}`, label: k, width: COL_PROPERTY, shown: true })),
  ].filter((c) => c.shown), [cols, t]);
  const rowWidth = COL_CHECK + COL_LABEL + columnsShown.reduce((n, c) => n + c.width, 0);
  const valueOf = (row: DataLakeRow, key: string): string => {
    if (key === 'kind') return row.kind ?? '';
    if (key === 'geo') return row.geo ? `${row.geo.lat.toFixed(5)}, ${row.geo.lng.toFixed(5)}` : '';
    return cellText(row.properties[key.slice(2)]);
  };

  const from = Math.max(0, firstVisible - BUFFER_ROWS);
  const to = Math.min(rows.length, lastVisible + BUFFER_ROWS);
  const n = (x: number) => x.toLocaleString(i18n.language);
  const searching = query !== '' || filter !== null;
  const range = rows.length === 0 ? '' : t(searching ? 'matrix.dataLake.resultsRange' : 'matrix.dataLake.rowsRange', { from: n(start + 1), to: n(start + rows.length) });
  const filterStatus = filter === null ? null
    : filter.phase === 'indexing' ? t('matrix.dataLake.indexing', { fields: filter.fields.join(', ') })
    : filter.phase === 'scanning' ? t('matrix.dataLake.scanned', { read: n(filter.read ?? 0), total: mass ? n(mass.elements) : '…' })
    : filter.phase === 'done' ? [
      t('matrix.dataLake.found', { found: n(filter.total) }),
      filter.total > filter.ids.length ? t('matrix.dataLake.kept', { kept: n(filter.ids.length) }) : null,
      filter.stopped ? t('matrix.dataLake.stopped') : null,
    ].filter((x): x is string => x !== null).join(' · ')
    : filter.phase === 'failed' ? null
    : t('matrix.dataLake.filtering');
  const setFilter = (column: string, value: string) =>
    setFilters((prev) => {
      const next = { ...prev };
      if (value === '') delete next[column];
      else next[column] = value;
      return next;
    });
  const filterCell = (column: string) => {
    const off = filterField(column) === null;
    return (
      <input
        type="text"
        data-testid={`datalake-filter-${column}`}
        value={filters[column] ?? ''}
        onChange={(e) => setFilter(column, e.target.value)}
        disabled={off}
        placeholder={off ? '' : t('matrix.filter')}
        title={off ? t('matrix.dataLake.filterOff') : undefined}
        aria-label={column === 'label' ? t('matrix.label') : column}
        className="w-full h-full px-2 text-xs bg-transparent outline-none text-text-primary placeholder:text-text-tertiary disabled:cursor-not-allowed"
      />
    );
  };

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden" data-testid="datalake-matrix" data-rows-from={rows.length === 0 ? 0 : start + 1} data-rows-to={start + rows.length}>
      <ViewToolbar
        showMediaToggle={false}
        showCommentBadgesToggle={false}
        leftContent={
          <div className="flex items-center gap-3">
            <DataLakeTagSelect dossierId={dossierId} size={mass?.elements ?? 0} />
            <div className="relative w-64">
              <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-tertiary" />
              <input
                data-testid="datalake-search"
                value={text}
                onChange={(e) => setText(e.target.value)}
                disabled={filtersTyped}
                placeholder={t('matrix.dataLake.searchPlaceholder')}
                aria-label={t('matrix.dataLake.searchPlaceholder')}
                title={filtersTyped ? t('matrix.dataLake.searchOff') : undefined}
                className="w-full pl-6 pr-2 py-1 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent disabled:opacity-40 disabled:cursor-not-allowed"
              />
            </div>
            <span className="text-xs text-text-secondary shrink-0" data-testid="datalake-count">
              {mass ? t('matrix.dataLake.total', { total: n(mass.elements) }) : ''}
              {range ? ` · ${range}` : ''}
            </span>
            {filterStatus ? (
              <span className={`text-xs shrink-0 ${filter?.phase === 'done' ? 'font-medium text-text-primary' : 'text-text-secondary'}`} data-testid="datalake-filter-status" data-phase={filter?.phase}>
                {filter?.phase === 'done' ? <span data-testid="datalake-found" data-found={filter.total}>{filterStatus}</span> : filterStatus}
              </span>
            ) : null}
            {filter?.phase === 'scanning' ? (
              <button
                data-testid="datalake-filter-stop"
                onClick={filter.stop}
                className="px-2 py-0.5 text-xs font-medium rounded border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary"
              >
                {t('matrix.dataLake.stop')}
              </button>
            ) : null}
          </div>
        }
        rightContent={
          <button
            data-testid="datalake-add"
            onClick={add}
            disabled={busy || toAdd.length === 0 || tooMany}
            title={tooMany ? t('matrix.dataLake.addLimit', { max: n(ADD_LIMIT) }) : undefined}
            className="px-3 py-1 text-xs font-medium rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40"
          >
            {t('matrix.dataLake.add', { count: toAdd.length })}
          </button>
        }
      />
      {note ? (
        <div className="flex items-center gap-3 px-3 py-1 border-b border-border-default bg-bg-secondary text-xs">
          <span className="ml-auto text-text-secondary" data-testid="datalake-added">{note}</span>
        </div>
      ) : null}
      {failed ? <p className="px-3 py-1.5 text-xs text-error border-b border-border-default" data-testid="datalake-failed">{failed}</p> : null}
      {filter?.phase === 'failed' ? <p className="px-3 py-1.5 text-xs text-error border-b border-border-default" data-testid="datalake-failed">{t('matrix.dataLake.readFailed', { message: filter.error ?? '' })}</p> : null}

      <div
        ref={containerRef}
        role="grid"
        aria-label={t('dossier.views.matrix')}
        className="flex-1 overflow-auto"
        onScroll={handleScroll}
      >
        <div style={{ minWidth: rowWidth }}>
          <div className="sticky top-0 z-10" style={{ width: rowWidth }}>
          <div role="row" className="flex bg-bg-secondary border-b border-border-default text-xs font-medium text-text-secondary" style={{ height: HEADER_HEIGHT, width: rowWidth }}>
            <div className="shrink-0 sticky left-0 z-20 flex items-center justify-center bg-bg-secondary border-r border-border-default" style={{ width: COL_CHECK }}>
              <input
                type="checkbox"
                data-testid="datalake-check-all"
                checked={allChecked}
                disabled={open.length === 0}
                onChange={toggleAll}
                title={t('matrix.dataLake.checkAll', { max: n(ADD_LIMIT) })}
                aria-label={t('matrix.dataLake.checkAll', { max: n(ADD_LIMIT) })}
              />
            </div>
            <div role="columnheader" className="shrink-0 sticky z-20 flex items-center px-3 bg-bg-secondary border-r border-border-default" style={{ width: COL_LABEL, left: COL_CHECK }}>
              {t('matrix.label')}
            </div>
            {columnsShown.map((c) => (
              <div key={c.key} role="columnheader" className="shrink-0 flex items-center px-3 border-r border-border-default truncate" style={{ width: c.width }} title={c.label}>
                <span className="truncate">{c.label}</span>
              </div>
            ))}
          </div>
          {/* Filter row: kept while the filters keep no row, to correct them */}
          <div className="flex bg-bg-primary border-b border-border-default" style={{ height: FILTER_HEIGHT, width: rowWidth }} data-testid="datalake-filters">
            <div className="shrink-0 sticky left-0 z-20 bg-bg-primary border-r border-border-default" style={{ width: COL_CHECK }} />
            <div className="shrink-0 sticky z-20 bg-bg-primary border-r border-border-default" style={{ width: COL_LABEL, left: COL_CHECK }}>
              {filterCell('label')}
            </div>
            {columnsShown.map((c) => (
              <div key={c.key} className="shrink-0 border-r border-border-default" style={{ width: c.width }}>
                {c.key === 'geo' ? null : filterCell(c.key)}
              </div>
            ))}
          </div>
          </div>

          {rows.length === 0 ? (
            <div className="sticky left-0 px-3 py-6 text-sm text-text-tertiary" data-testid="datalake-empty">
              {/* A filter at work: its state is in the toolbar, not said twice */}
              {reading || mass === null ? t('matrix.dataLake.reading') : filter !== null && filter.phase !== 'done' ? '' : searching ? t('matrix.noResults') : t('matrix.dataLake.empty')}
            </div>
          ) : null}

          <div style={{ height: rows.length * ROW_HEIGHT, position: 'relative', width: rowWidth }}>
            {rows.slice(from, to).map((row, i) => {
              const index = from + i;
              const inGraph = carried.has(row.id);
              const isChecked = checked.has(row.id);
              return (
                <div
                  key={row.id}
                  role="row"
                  data-testid="datalake-row"
                  data-id={row.id}
                  data-carried={inGraph ? 'true' : 'false'}
                  className={`flex border-b border-border-default text-sm ${inGraph ? 'bg-accent-light' : isChecked ? 'bg-bg-secondary' : 'bg-bg-primary hover:bg-bg-secondary'}`}
                  style={{ position: 'absolute', top: index * ROW_HEIGHT, height: ROW_HEIGHT, width: rowWidth }}
                >
                  <div className="shrink-0 sticky left-0 z-10 flex items-center justify-center bg-inherit border-r border-border-default" style={{ width: COL_CHECK }}>
                    <input
                      type="checkbox"
                      data-testid="datalake-check"
                      checked={inGraph || isChecked}
                      disabled={inGraph}
                      onChange={() => toggle(row)}
                      aria-label={row.label}
                    />
                  </div>
                  <div className="shrink-0 sticky z-10 flex items-center gap-1.5 px-3 bg-inherit border-r border-border-default font-medium text-text-primary" style={{ width: COL_LABEL, left: COL_CHECK }}>
                    {inGraph ? <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-accent" title={t('matrix.dataLake.carried')} aria-label={t('matrix.dataLake.carried')} data-testid="datalake-carried" /> : null}
                    <button
                      data-testid="datalake-open"
                      onClick={() => openRow(row)}
                      className="min-w-0 text-left truncate hover:underline"
                      title={anonymousMode ? t('matrix.dataLake.open') : `${row.label} · ${t('matrix.dataLake.open')}`}
                    >
                      {anonymousMode ? <Redacted text={row.label} /> : row.label}
                    </button>
                  </div>
                  {columnsShown.map((c) => {
                    const value = valueOf(row, c.key);
                    return (
                      <div key={c.key} role="gridcell" className="shrink-0 flex items-center px-3 border-r border-border-default text-text-primary" style={{ width: c.width }} title={value !== '' && !anonymousMode ? value : undefined}>
                        {value === '' ? <span className="text-text-tertiary">—</span> : anonymousMode ? <Redacted text={value} /> : <span className="truncate">{value}</span>}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
