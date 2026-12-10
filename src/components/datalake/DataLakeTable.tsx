import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Search, TriangleAlert, X } from 'lucide-react';
import { IconButton } from '../common';
import { browseRows, type BrowseRow } from '../../services/referentialBrowse';
import { isCorrupt } from './isCorrupt';

interface DataLakeTableProps {
  id: string;
  /** Changes when the rows change (a re-import, a merge into it): the table is read again from its start. */
  version: string;
  /** The tag the rows are limited to */
  tag: string | null;
  onTag: (tag: string | null) => void;
  /** Rows of the whole DataLake, shown when nothing narrows them */
  total?: number;
  onCorrupt: () => void;
}

interface Shown {
  key: string;
  rows: BrowseRow[];
  columns: string[];
  next: string | null;
  capped: boolean;
  /** Cursor position of the page, rank of its first row */
  at: number;
  from: number;
}

/** Pages of the engine read in a row when a filter leaves a page empty but the end is not reached. */
const EMPTY_HOPS = 30;
const DEBOUNCE_MS = 300;

/**
 * The rows of a DataLake, a page at a time (cursor of the engine, no row kept beyond the page shown): all of
 * them, those a text search finds, those of a tag. Each page is read through the pool and releases the base.
 */
export function DataLakeTable({ id, version, tag, onTag, total, onCorrupt }: DataLakeTableProps) {
  const { t, i18n } = useTranslation('modals');
  const num = (n: number) => n.toLocaleString(i18n.language);
  const [typed, setTyped] = useState('');
  const [text, setText] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setText(typed.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const key = `${id}\u0000${version}\u0000${text}\u0000${tag ?? ''}`;
  // The pages already reached: the cursor that starts each, and the rank of its first row ([0] starts the query)
  const [cursors, setCursors] = useState<{ key: string; list: Array<string | null>; starts: number[]; at: number }>({ key, list: [null], starts: [1], at: 0 });
  const position = cursors.key === key ? cursors : { key, list: [null], starts: [1], at: 0 };
  const [shown, setShown] = useState<Shown | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Property names seen by the pages of this query: a page may bring new ones, the order of the first stays
  const seen = useRef<{ key: string; columns: string[] }>({ key, columns: [] });
  const shownAt = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const scroller = useRef<HTMLDivElement>(null);

  const after = position.list[position.at] ?? null;
  const at = position.at;
  const start = position.starts[at] ?? 1;
  useEffect(() => {
    let alive = true;
    (async () => {
      let cursor = after;
      let page = await browseRows(id, { text, tag, after: cursor });
      for (let hop = 0; hop < EMPTY_HOPS && alive && page.rows.length === 0 && page.next !== null; hop++) {
        cursor = page.next;
        page = await browseRows(id, { text, tag, after: cursor });
      }
      if (!alive) return;
      if (seen.current.key !== key) seen.current = { key, columns: [] };
      const known = new Set(seen.current.columns);
      for (const c of page.columns) if (!known.has(c)) seen.current.columns.push(c);
      setShown({ key, rows: page.rows, columns: seen.current.columns.slice(), next: page.next, capped: page.capped, at, from: start });
      shownAt.current = { key, at };
      setFailed(null);
      scroller.current?.scrollTo({ top: 0 });
    })().catch((err: unknown) => {
      if (!alive) return;
      if (isCorrupt(err)) onCorrupt();
      else {
        console.warn('[ZN] DataLake rows not read', err);
        setFailed(key);
        // Back to the page still shown, so that the next click reads the page after it and not twice the same
        const back = shownAt.current;
        if (back.key === key) setCursors((c) => (c.key === key && c.at !== back.at ? { ...c, at: back.at } : c));
      }
    });
    return () => { alive = false; };
  }, [id, text, tag, key, after, at, start, onCorrupt]);

  // The page shown stays, dimmed, while the next is read
  const current = shown;
  const loading = failed !== key && !(shown?.key === key && shown.at === at);
  const go = (delta: 1 | -1) => {
    if (delta === 1) {
      if (!current || loading || current.next === null) return;
      const next = current.next;
      setCursors({ key, list: [...position.list.slice(0, at + 1), next], starts: [...position.starts.slice(0, at + 1), start + current.rows.length], at: at + 1 });
    } else if (at > 0) setCursors({ ...position, at: at - 1 });
  };

  const rows = current?.rows ?? [];
  const columns = current?.columns ?? [];
  const from = current?.from ?? 1;
  const to = rows.length > 0 ? from + rows.length - 1 : 0;
  const unfiltered = text === '' && tag === null;

  return (
    <div className="flex flex-col min-h-0 min-w-0 h-full bg-bg-primary" data-testid="datalake-table">
      <div className="flex items-center gap-2 px-2 h-9 border-b border-border-default shrink-0">
        <label className="flex items-center gap-1.5 flex-1 min-w-0 max-w-sm px-1.5 h-6 border border-border-default rounded text-text-secondary focus-within:border-accent">
          <Search size={14} aria-hidden="true" className="shrink-0" />
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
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
        {tag !== null ? (
          <span className="inline-flex items-center gap-1 h-6 pl-2 pr-1 border border-accent text-accent rounded text-xs max-w-48" data-testid="datalake-tag-chip">
            <span className="truncate" title={tag}>{tag}</span>
            <button type="button" onClick={() => onTag(null)} aria-label={t('dataLakePage.removeTag')} title={t('dataLakePage.removeTag')} className="shrink-0 hover:text-text-primary" data-testid="datalake-tag-chip-clear">
              <X size={12} />
            </button>
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1 shrink-0 text-xs text-text-secondary">
          {current?.capped && current.key === key ? (
            <span className="text-warning" title={t('dataLakePage.capped')} data-testid="datalake-capped">
              <TriangleAlert size={16} aria-label={t('dataLakePage.capped')} />
            </span>
          ) : null}
          <span className="tabular-nums whitespace-nowrap" data-testid="datalake-range">
            {rows.length > 0 ? `${num(from)}–${num(to)}${unfiltered && total !== undefined ? ` / ${num(total)}` : ''}` : ''}
          </span>
          <IconButton onClick={() => go(-1)} disabled={at === 0 || loading} aria-label={t('dataLakePage.previous')} title={t('dataLakePage.previous')} data-testid="datalake-prev">
            <ChevronLeft size={16} />
          </IconButton>
          <IconButton onClick={() => go(1)} disabled={!current || current.next === null || loading} aria-label={t('dataLakePage.next')} title={t('dataLakePage.next')} data-testid="datalake-next">
            <ChevronRight size={16} />
          </IconButton>
        </div>
      </div>
      <div ref={scroller} tabIndex={0} role="region" aria-label={t('dataLakePage.tableLabel')} className={`flex-1 min-h-0 overflow-auto ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
        <table aria-label={t('dataLakePage.tableLabel')} className="text-xs border-separate border-spacing-0 min-w-full" data-testid="datalake-rows">
          <thead>
            <tr className="text-text-secondary">
              <Th>{t('dataLakePage.label')}</Th>
              <Th>{t('dataLakePage.kind')}</Th>
              {columns.map((c) => <Th key={c} title={c}>{c}</Th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="text-text-primary hover:bg-bg-secondary" data-testid="datalake-row">
                <Td title={row.label} strong>{row.label}</Td>
                <Td title={row.kind ?? undefined} muted>{row.kind ?? ''}</Td>
                {columns.map((c) => <Td key={c} title={row.properties[c]}>{row.properties[c] ?? ''}</Td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Th({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <th scope="col" title={title} className="sticky top-0 z-10 bg-bg-secondary text-left font-medium px-2 py-1 border-b border-border-default whitespace-nowrap max-w-56 truncate">
      {children}
    </th>
  );
}

function Td({ children, title, strong, muted }: { children: React.ReactNode; title?: string; strong?: boolean; muted?: boolean }) {
  return (
    <td title={title} className={`px-2 py-0.5 border-b border-border-default whitespace-nowrap max-w-56 truncate ${strong ? 'font-medium' : ''} ${muted ? 'text-text-secondary' : ''}`}>
      {children}
    </td>
  );
}
