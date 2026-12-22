import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpToLine, RotateCw, Search, TriangleAlert, X } from 'lucide-react';
import { IconButton } from '../common';
import { KIND_COLUMN, LABEL_COLUMN, MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, PAGE_SIZES, clampWidth, type LakeTableSettings } from '../../db/lakeTableDoc';
import { DataLakeColumnsMenu } from './DataLakeColumnsMenu';
import { useLakeRows } from './useLakeRows';
import { useLakeTableSettings } from './useLakeTableSettings';
import { formatCellValue } from './cellFormat';
import { withReferentialBase } from '../../db/storageSelect';
import { browseRowsOf, type BrowseRow } from '../../services/referentialBrowse';
import {
  DEFAULT_KIND_WIDTH, DEFAULT_LABEL_WIDTH, HEADER_HEIGHT, ROW_HEIGHT, availableColumns, moveColumn, orderColumns, pageCount, pageOf, rowWindow, scrollToShow, visibleRows,
} from './tableWindow';

/** No tag: every row. */
const NO_TAGS: readonly string[] = [];

interface DataLakeTableProps {
  id: string;
  /** Changes when the rows change (a re-import, a merge into it): the table is read again from its start. */
  version: string;
  /** The tags the rows are limited to (none: all) */
  tags: readonly string[];
  onTags: (tags: readonly string[]) => void;
  /** Rows of the whole DataLake, shown when nothing narrows them */
  total?: number;
  /** Rows of the tags, when the statistics tell */
  tagTotal?: number;
  onCorrupt: () => void;
  /**
   * A query's answer, while one stands: the ids it found (undefined: not answered yet, nothing is read), a key
   * that changes with the answer, and whether the answer is partial
   */
  query?: { ids: readonly string[] | undefined; key: string; partial: boolean } | null;
  /** Typing in the search ends the query */
  onLeaveQuery?: () => void;
  /** The row open in the panel: shown first, under the header, and marked where it stands */
  pinned?: string | null;
  /** A row clicked: opened in the panel */
  onOpen?: (row: BrowseRow) => void;
}

const DEBOUNCE_MS = 300;

/**
 * The rows of a DataLake in one continuous list: they are read by chunks (the page size) when the view nears
 * the bottom (cursor of the engine), only the rows in view are drawn, and the far chunks are dropped from memory
 * and read again when scrolled back to. All of them, those a text search finds, those of some tags, those a query
 * finds (while it stands it replaces the search and the tag). Each read goes
 * through the pool and releases the base. Columns shown, their order and widths, and the page size are kept in
 * the DataLake's own base.
 */
export function DataLakeTable({ id, version, tags, onTags, total, tagTotal, onCorrupt, query, onLeaveQuery, pinned = null, onOpen }: DataLakeTableProps) {
  const { t, i18n } = useTranslation('modals');
  const num = (n: number) => n.toLocaleString(i18n.language);
  const [typed, setTyped] = useState('');
  const [text, setText] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setText(typed.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  // A query (the panel beside) replaces the search and the tag while it stands
  const queryOn = query != null;
  const found = query?.ids;
  const searchText = queryOn ? '' : text;
  const searchTags = queryOn ? NO_TAGS : tags;

  const { settings, update } = useLakeTableSettings(id, onCorrupt);
  const pageSize = settings?.pageSize ?? 100;
  // A query not answered yet reads nothing (its own key: the table starts again from the top once it is)
  const which = queryOn ? `q${query.key}` : `${searchText}\u0000${searchTags.join('\u0001')}`;
  const key = `${id}\u0000${version}\u0000${which}\u0000${pageSize}`;
  const lang = i18n.language;
  const format = useCallback((v: string) => formatCellValue(v, lang), [lang]);
  const rows = useLakeRows({ id, key, text: searchText, tags: searchTags, ids: found, pageSize, enabled: settings !== null && (!queryOn || found !== undefined), format, onCorrupt });

  // Scroll state of the viewport
  const scroller = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 600 });
  const frame = useRef<number | null>(null);
  const measure = useCallback(() => {
    frame.current = null;
    const el = scroller.current;
    if (!el) return;
    setScroll((s) => (s.top === el.scrollTop && s.height === el.clientHeight ? s : { top: el.scrollTop, height: el.clientHeight }));
  }, []);
  const onScroll = useCallback(() => {
    if (frame.current === null) frame.current = requestAnimationFrame(measure);
  }, [measure]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, [measure]);
  // A new query starts from the top
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [key]);

  // The row open in the panel, read on its own (wherever it stands in the table)
  const [pinRead, setPinRead] = useState<{ id: string; version: string; row: BrowseRow | null } | null>(null);
  useEffect(() => {
    if (!pinned) return;
    let alive = true;
    withReferentialBase(id, (base) => browseRowsOf(base, { ids: [pinned], after: null })).then(
      (page) => {
        if (alive) setPinRead({ id: pinned, version, row: page?.rows[0] ?? null });
      },
      (err: unknown) => console.warn('[ZN] DataLake pinned row not read', err),
    );
    return () => {
      alive = false;
    };
  }, [id, version, pinned]);
  const pinRow = pinned && pinRead?.id === pinned && pinRead.version === version ? pinRead.row : null;
  // A row clicked is pinned at once (its row already read): the rows do not jump while it is read again; the first
  // pin pushes the rows down by one, scrolled back so that the row clicked stays under the pointer
  const pinGrows = useRef(false);
  const open = (row: BrowseRow) => {
    if (!onOpen) return;
    if (!pinRow) pinGrows.current = true;
    setPinRead({ id: row.id, version, row });
    onOpen(row);
  };
  useLayoutEffect(() => {
    if (!pinRow || !pinGrows.current) return;
    pinGrows.current = false;
    if (scroller.current) scroller.current.scrollTop += ROW_HEIGHT;
  }, [pinRow]);

  const known = rows.known;
  const view = visibleRows(scroll.top, scroll.height, known, ROW_HEIGHT, HEADER_HEIGHT + (pinRow ? ROW_HEIGHT : 0));
  const { setView } = rows;
  const first = view?.first ?? 0;
  const last = view?.last ?? 0;
  useEffect(() => {
    // The view of a query that was left stays out: the table starts from the top
    setView(first, last);
  }, [first, last, setView, key]);
  const win = rowWindow(scroll.top, scroll.height, known);

  // The row the keyboard is on: the arrows move the focus from row to row (scrolled into view), Enter opens it.
  // Bound to the rows shown (a search, a tag or a query starts again)
  const [activeState, setActiveState] = useState<{ key: string; rank: number } | null>(null);
  const active = activeState?.key === key ? activeState.rank : null;
  // The focus to give to the active row once it is drawn (it may be read or drawn after the arrow)
  const focusPending = useRef(false);
  // The active row had the focus at the last render: scrolled out of the drawn rows, the focus goes back to the table
  const rowFocused = useRef(false);
  const moveTo = (rank: number) => {
    setActiveState({ key, rank });
    focusPending.current = true;
    const el = scroller.current;
    if (!el) return;
    const to = scrollToShow(el.scrollTop, el.clientHeight, rank, HEADER_HEIGHT + (pinRow ? ROW_HEIGHT : 0));
    if (to !== null) el.scrollTop = to;
  };
  const onRowsKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onOpen || known === 0) return;
    const target = e.target as HTMLElement;
    const rank = target.dataset.rank === undefined ? null : Number(target.dataset.rank);
    // The headers' own keys (columns moved and resized) stay theirs
    if (target !== e.currentTarget && rank === null) return;
    if (e.key === 'Enter' && rank !== null) {
      const row = rows.rowAt(rank);
      if (!row) return;
      e.preventDefault();
      open(row);
      return;
    }
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    // From the active row while it is in view, else from the first row shown; read from the scroller itself (the
    // scroll state follows a frame later, behind keys pressed in a row)
    const el = e.currentTarget;
    const shown = visibleRows(el.scrollTop, el.clientHeight, known, ROW_HEIGHT, HEADER_HEIGHT + (pinRow ? ROW_HEIGHT : 0));
    const from = active !== null && shown && active >= shown.first && active <= shown.last ? active : null;
    moveTo(from === null ? shown?.first ?? 0 : Math.min(known - 1, Math.max(0, from + (e.key === 'ArrowDown' ? 1 : -1))));
  };
  useEffect(() => {
    const el = scroller.current;
    if (!el || active === null) return;
    const tr = el.querySelector<HTMLElement>(`tr[data-rank="${active}"]`);
    if (tr && focusPending.current) {
      focusPending.current = false;
      tr.focus({ preventScroll: true });
    } else if (!tr && rowFocused.current && document.activeElement === document.body) el.focus({ preventScroll: true });
    rowFocused.current = tr !== null && document.activeElement === tr;
  });

  // Columns: kind and the properties met, in the order kept; the hidden ones are not drawn
  const config: LakeTableSettings | null = settings;
  const shownKeys = useMemo(() => orderColumns(availableColumns(rows.columns), config?.order ?? []), [rows.columns, config?.order]);
  const hidden = useMemo(() => new Set(config?.hidden ?? []), [config?.hidden]);
  const visible = useMemo(() => shownKeys.filter((k) => !hidden.has(k)), [shownKeys, hidden]);
  const nameOf = useCallback((k: string) => (k === KIND_COLUMN ? t('dataLakePage.kind') : k === LABEL_COLUMN ? t('dataLakePage.label') : k), [t]);

  // Width of a column: the one chosen, else the one that fit its first rows (fixed, so that it does not move as the rows scroll)
  const widthOf = (k: string): number => config?.widths[k] ?? (k === LABEL_COLUMN ? DEFAULT_LABEL_WIDTH : k === KIND_COLUMN ? DEFAULT_KIND_WIDTH : rows.fit.get(k) ?? 160);
  const labelWidth = widthOf(LABEL_COLUMN);
  const widths = visible.map(widthOf);
  const tableWidth = labelWidth + widths.reduce((a, b) => a + b, 0);

  const change = (fn: (s: LakeTableSettings) => LakeTableSettings) => update(fn);
  const toggle = (k: string) => change((s) => ({ ...s, hidden: s.hidden.includes(k) ? s.hidden.filter((x) => x !== k) : [...s.hidden, k] }));
  const setWidth = (k: string, w: number | null) =>
    change((s) => {
      const next = { ...s.widths };
      if (w === null) delete next[k];
      else next[k] = clampWidth(w);
      return { ...s, widths: next };
    });
  const reorder = (from: string, to: string) => change((s) => ({ ...s, order: moveColumn(shownKeys, s.order, from, to) }));
  const shift = (list: string[], k: string, dir: -1 | 1) => {
    const to = list[list.indexOf(k) + dir];
    if (to !== undefined) reorder(k, to);
  };
  const setPageSize = (size: number) => change((s) => ({ ...s, pageSize: size }));

  // Marker: the page and the rows the view shows
  const filtered = queryOn ? found?.length : text !== '' ? undefined : tags.length === 0 ? total : tagTotal;
  const count = rows.end ? known : filtered;
  const pages = pageCount(count, pageSize);
  const marker = view
    ? pages === null
      ? t('dataLakePage.markerOpen', { page: num(pageOf(view.first, pageSize)), from: num(view.first + 1), to: num(view.last + 1) })
      : t('dataLakePage.marker', { page: num(pageOf(view.first, pageSize)), pages: num(pages), from: num(view.first + 1), to: num(view.last + 1) })
    : '';

  const dateOf = format;
  /** The cells of a row, as the table draws them (label, then the columns shown) */
  const cells = (row: BrowseRow): { text: string; title?: string; strong?: boolean; muted?: boolean }[] => [
    { text: row.label, title: row.label, strong: true },
    ...visible.map((k) => {
      if (k === KIND_COLUMN) return { text: row.kind ?? '', title: row.kind ?? undefined, muted: true };
      const raw = row.properties[k];
      return { text: raw === undefined ? '' : dateOf(raw), title: raw };
    }),
  ];
  const rowsDrawn = [];
  for (let i = win.start; i < win.end; i++) rowsDrawn.push(i);
  const colSpan = 1 + visible.length;

  return (
    <div className="flex flex-col min-h-0 min-w-0 h-full bg-bg-primary" data-testid="datalake-table" data-known={known} data-loaded={rows.loaded}>
      <div className="flex items-center gap-2 px-2 h-9 border-b border-border-default shrink-0">
        <label className="flex items-center gap-1.5 flex-1 min-w-0 max-w-sm px-1.5 h-6 border border-border-default rounded text-text-secondary focus-within:border-accent">
          <Search size={14} aria-hidden="true" className="shrink-0" />
          <input
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              if (e.target.value !== '') onLeaveQuery?.();
            }}
            onKeyDown={(e) => { if (e.key === 'Escape') setTyped(''); }}
            placeholder={t('dataLakePage.search')}
            aria-label={t('dataLakePage.search')}
            title={t('dataLakePage.search')}
            className="flex-1 min-w-0 bg-transparent text-sm text-text-primary placeholder:text-text-tertiary outline-none"
            data-testid="datalake-search"
          />
          {typed !== '' ? (
            <button type="button" onClick={() => setTyped('')} aria-label={t('dataLakePage.clear')} title={t('dataLakePage.clear')} className="shrink-0 hover:text-text-primary" data-testid="datalake-search-clear">
              <X size={14} />
            </button>
          ) : null}
        </label>
        {!queryOn ? tags.map((tag) => (
          <span key={tag} className="inline-flex items-center gap-1 h-6 pl-2 pr-1 border border-accent text-accent rounded text-xs max-w-48" data-testid="datalake-tag-chip" data-tag={tag}>
            <span className="truncate" title={tag}>{tag}</span>
            <button type="button" onClick={() => onTags(tags.filter((x) => x !== tag))} aria-label={t('dataLakePage.removeTag')} title={t('dataLakePage.removeTag')} className="shrink-0 hover:text-text-primary" data-testid="datalake-tag-chip-clear">
              <X size={12} />
            </button>
          </span>
        )) : null}
        <div className="ml-auto flex items-center gap-1 shrink-0 text-xs text-text-secondary">
          {rows.failed ? (
            <IconButton size="sm" onClick={rows.retry} aria-label={t('dataLakePage.retry')} title={t('dataLakePage.retry')} data-testid="datalake-retry">
              <RotateCw size={16} className="text-error" />
            </IconButton>
          ) : null}
          {rows.capped ? (
            <span className="text-warning" title={t('dataLakePage.capped')} data-testid="datalake-capped">
              <TriangleAlert size={16} aria-label={t('dataLakePage.capped')} />
            </span>
          ) : null}
          {query?.partial ? (
            <span className="text-warning" title={t('dataLakePage.capped')} data-testid="datalake-query-partial">
              <TriangleAlert size={16} aria-label={t('dataLakePage.capped')} />
            </span>
          ) : null}
          <span className="tabular-nums whitespace-nowrap" data-testid="datalake-range">{marker}</span>
          <IconButton size="sm" onClick={() => scroller.current?.scrollTo({ top: 0 })} disabled={scroll.top === 0} aria-label={t('dataLakePage.toTop')} title={t('dataLakePage.toTop')} data-testid="datalake-top">
            <ArrowUpToLine size={16} />
          </IconButton>
          <select
            value={pageSize}
            onChange={(e) => setPageSize(Number(e.target.value))}
            disabled={settings === null}
            aria-label={t('dataLakePage.pageSize')}
            title={t('dataLakePage.pageSize')}
            className="h-6 px-1 bg-bg-primary border border-border-default rounded text-xs text-text-primary"
            data-testid="datalake-page-size"
          >
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <DataLakeColumnsMenu columns={shownKeys} hidden={hidden} name={nameOf} onToggle={toggle} onShift={(k, dir) => shift(shownKeys, k, dir)} />
        </div>
      </div>
      <div
        ref={scroller}
        onScroll={onScroll}
        onKeyDown={onRowsKey}
        tabIndex={0}
        role="region"
        aria-label={t('dataLakePage.tableLabel')}
        className={`flex-1 min-h-0 overflow-auto ${rows.busy && known === 0 ? 'opacity-60' : ''}`}
        aria-busy={rows.busy}
        data-testid="datalake-scroller"
      >
        <table aria-label={t('dataLakePage.tableLabel')} aria-rowcount={rows.end ? known : count ?? -1} className="text-xs border-separate border-spacing-0 table-fixed" style={{ width: tableWidth }} data-testid="datalake-rows">
          <colgroup>
            <col style={{ width: labelWidth }} />
            {visible.map((k, i) => <col key={k} style={{ width: widths[i] }} />)}
          </colgroup>
          <thead>
            <tr className="text-text-secondary" style={{ height: HEADER_HEIGHT }}>
              <HeadCell k={LABEL_COLUMN} name={nameOf(LABEL_COLUMN)} width={labelWidth} onWidth={setWidth} resizeLabel={t('dataLakePage.resizeColumn')} />
              {visible.map((k, i) => (
                <HeadCell key={k} k={k} name={nameOf(k)} width={widths[i]} onWidth={setWidth} onMove={reorder} onShift={(dir) => shift(visible, k, dir)} resizeLabel={t('dataLakePage.resizeColumn')} />
              ))}
            </tr>
            {pinRow ? (
              <tr className="text-text-primary" style={{ height: ROW_HEIGHT }} data-testid="datalake-row-pinned">
                {cells(pinRow).map((c, i) => (
                  <td key={i} title={c.title} style={{ top: HEADER_HEIGHT }} className={`sticky z-10 px-2 bg-accent-light border-b border-border-default whitespace-nowrap overflow-hidden text-ellipsis ${c.strong ? 'font-medium' : ''} ${c.muted ? 'text-text-secondary' : ''}`}>{c.text}</td>
                ))}
              </tr>
            ) : null}
          </thead>
          <tbody>
            {win.before > 0 ? <tr aria-hidden="true" style={{ height: win.before }}><td colSpan={colSpan} /></tr> : null}
            {rowsDrawn.map((i) => {
              const row = rows.rowAt(i);
              if (!row) return <tr key={`g${i}`} aria-hidden="true" style={{ height: ROW_HEIGHT }}><td colSpan={colSpan} /></tr>;
              return (
                <tr
                  key={row.id}
                  aria-rowindex={i + 2}
                  // Text selected in a cell (to copy it) does not open the row
                  onClick={onOpen ? () => {
                    if (window.getSelection()?.toString()) return;
                    setActiveState({ key, rank: i });
                    open(row);
                  } : undefined}
                  tabIndex={onOpen ? -1 : undefined}
                  className={`text-text-primary ${onOpen ? 'cursor-pointer focus-visible:-outline-offset-2' : ''} ${row.id === pinned ? 'bg-accent-light' : 'hover:bg-bg-secondary'}`} style={{ height: ROW_HEIGHT }} data-testid="datalake-row" data-rank={i} data-pinned={row.id === pinned ? '' : undefined}>
                  <Td title={row.label} strong>{row.label}</Td>
                  {visible.map((k) => {
                    if (k === KIND_COLUMN) return <Td key={k} title={row.kind ?? undefined} muted>{row.kind ?? ''}</Td>;
                    const raw = row.properties[k];
                    return <Td key={k} title={raw}>{raw === undefined ? '' : dateOf(raw)}</Td>;
                  })}
                </tr>
              );
            })}
            {win.after > 0 ? <tr aria-hidden="true" style={{ height: win.after }}><td colSpan={colSpan} /></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface HeadCellProps {
  k: string;
  name: string;
  width: number;
  onWidth: (key: string, width: number | null) => void;
  /** Absent on the label, which stays first */
  onMove?: (from: string, to: string) => void;
  /** Alt + arrows on the focused header */
  onShift?: (dir: -1 | 1) => void;
  resizeLabel: string;
}

/** A column header: dragged to move the column, its right edge dragged to resize it (double-click: fit again). */
function HeadCell({ k, name, width, onWidth, onMove, onShift, resizeLabel }: HeadCellProps) {
  const [over, setOver] = useState(false);
  const live = useRef<{ x: number; width: number } | null>(null);
  const movable = onMove !== undefined;
  return (
    <th
      scope="col"
      title={name}
      onDragOver={movable ? (e) => { if (e.dataTransfer.types.includes('application/x-zn-column')) { e.preventDefault(); setOver(true); } } : undefined}
      onDragLeave={movable ? () => setOver(false) : undefined}
      onDrop={movable ? (e) => {
        setOver(false);
        const from = e.dataTransfer.getData('application/x-zn-column');
        if (from !== '') { e.preventDefault(); onMove(from, k); }
      } : undefined}
      style={{ height: HEADER_HEIGHT }}
      className={`sticky top-0 z-10 bg-bg-secondary text-left font-medium p-0 border-b border-border-default ${over ? 'border-l-2 border-l-accent' : ''}`}
      data-testid="datalake-head"
    >
      <div
        draggable={movable}
        tabIndex={movable ? 0 : undefined}
        onKeyDown={movable && onShift ? (e) => {
          if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); onShift(e.key === 'ArrowLeft' ? -1 : 1); }
        } : undefined}
        onDragStart={movable ? (e) => { e.dataTransfer.setData('application/x-zn-column', k); e.dataTransfer.effectAllowed = 'move'; } : undefined}
        className={`px-2 py-1 whitespace-nowrap overflow-hidden text-ellipsis ${movable ? 'cursor-grab' : ''}`}
      >
        {name}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-valuenow={Math.round(width)}
        aria-valuemin={MIN_COLUMN_WIDTH}
        aria-valuemax={MAX_COLUMN_WIDTH}
        tabIndex={0}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 50 : 10;
          if (e.key === 'ArrowLeft') { e.preventDefault(); onWidth(k, width - step); }
          else if (e.key === 'ArrowRight') { e.preventDefault(); onWidth(k, width + step); }
          else if (e.key === 'Enter') { e.preventDefault(); onWidth(k, null); }
        }}
        aria-label={resizeLabel}
        title={resizeLabel}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          live.current = { x: e.clientX, width };
        }}
        onPointerMove={(e) => {
          const s = live.current;
          if (s && e.clientX !== s.x) onWidth(k, s.width + e.clientX - s.x);
        }}
        onPointerUp={(e) => {
          live.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        }}
        onDoubleClick={() => onWidth(k, null)}
        className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-accent focus:bg-accent"
        data-testid="datalake-resize"
      />
    </th>
  );
}

function Td({ children, title, strong, muted }: { children: React.ReactNode; title?: string; strong?: boolean; muted?: boolean }) {
  return (
    <td title={title} className={`px-2 py-0 border-b border-border-default whitespace-nowrap overflow-hidden text-ellipsis ${strong ? 'font-medium' : ''} ${muted ? 'text-text-secondary' : ''}`}>
      {children}
    </td>
  );
}
