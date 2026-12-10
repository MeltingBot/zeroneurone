import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, ZoomOut } from 'lucide-react';
import { useDossierStore, useUIStore } from '../../stores';
import { withLakeBase } from '../../db/storageSelect';
import { useLake } from '../../hooks/useLake';
import { copiedIds } from '../../services/importedPromotion';
import { targetOfLake } from '../../utils/dataLakeTarget';
import { useImportedFocus } from '../../services/importedFocus';
import { DataLakeRowActions } from '../panels/DataLakeRowActions';
import { datedSources, timeExtent, timeHistogram, timeItems, type Span, type TimeItem, type TimeSource } from '../../services/dataLakeTime';
import { dateCandidates, dateDataLake } from '../../services/dataLakeDating';
import { ViewToolbar } from '../common/ViewToolbar';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import { ADD_LIMIT, addedNote, rowOf } from '../../services/dataLakeRows';
import { addImportedRows } from '../panels/ImportedRowList';
import { formatTime } from '../../utils/dayStamp';

/**
 * The DataLake's timeline: the imported mass over time, read by query from
 * the base (dataLakeTime.ts). One histogram per dated source (elements,
 * links) over the period shown; a bar clicked, or a range dragged over the
 * bars, narrows the period. Once the period holds few enough items, their
 * list by date, those carried to the working graph highlighted; one clicked
 * opens its element in the side panel.
 */

const BUCKETS = 120;
/** Items listed at most; beyond, the period is to be narrowed. */
const ITEMS_LIMIT = 2000;
const DAY = 86_400_000;
/** The period shown around a link shown (an hour). */
const LINK_WINDOW = 3_600_000;

type Hist = { counts: Uint32Array; total: number };

function useDayFormat(locale: string, span: Span | null) {
  return useMemo(() => {
    const withTime = span !== null && span[1] - span[0] < 3 * DAY;
    const f = new Intl.DateTimeFormat(locale, withTime ? { dateStyle: 'short', timeStyle: 'short' } : { dateStyle: 'medium' });
    return (t: number) => f.format(new Date(t));
  }, [locale, span]);
}

/** Bars of one source over the period; a bar clicked or a range dragged gives the slices to zoom on. */
function Bars({ hist, title, onZoom, format, span, testId }: { hist: Hist; title: string; onZoom: (from: number, to: number) => void; format: (t: number) => string; span: Span; testId: string }) {
  const max = Math.max(1, ...hist.counts);
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const slice = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(BUCKETS - 1, Math.floor(((clientX - r.left) / r.width) * BUCKETS)));
  };
  const step = (span[1] - span[0]) / BUCKETS;
  const lo = drag ? Math.min(drag.a, drag.b) : -1;
  const hi = drag ? Math.max(drag.a, drag.b) : -1;
  return (
    <div className="space-y-1" data-testid={testId}>
      <p className="text-xs text-text-secondary">{title}</p>
      <div
        ref={box}
        className="flex items-end h-24 border-b border-border-default cursor-crosshair select-none"
        style={{ gap: 1 }}
        onMouseDown={(e) => setDrag({ a: slice(e.clientX), b: slice(e.clientX) })}
        onMouseMove={(e) => drag && setDrag({ ...drag, b: slice(e.clientX) })}
        onMouseLeave={() => setDrag(null)}
        onMouseUp={() => {
          if (drag) onZoom(lo, hi);
          setDrag(null);
        }}
      >
        {Array.from(hist.counts, (n, i) => (
          <div
            key={i}
            className={`flex-1 h-full flex items-end ${i >= lo && i <= hi ? 'bg-accent-light' : ''}`}
            title={`${format(span[0] + i * step)} – ${format(span[0] + (i + 1) * step)} : ${n.toLocaleString()}`}
            data-testid="datalake-time-bar"
          >
            {n > 0 ? <div className="w-full bg-accent" style={{ height: `${Math.max(4, (100 * n) / max)}%`, borderRadius: '2px 2px 0 0' }} /> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

export function DataLakeTimeline() {
  const { t, i18n } = useTranslation('pages');
  const openDossierId = useDossierStore((s) => s.currentDossier?.id);
  // The DataLake shown: its key reads it (the dossier's id, or a referential's key)
  const lake = useLake(openDossierId ?? '');
  const dossierId = openDossierId ? lake.key : undefined;
  const elements = useDossierStore((s) => s.elements);
  // The copies of this DataLake only: a referential's rows and the dossier's may share ids
  const carried = useMemo(() => copiedIds(elements, targetOfLake(lake.key)), [elements, lake.key]);

  const [sources, setSources] = useState<TimeSource[] | null>(null);
  const [whole, setWhole] = useState<Span | null>(null);
  const [span, setSpan] = useState<Span | null>(null);
  const [hists, setHists] = useState<{ key: string; bySource: Partial<Record<TimeSource, Hist>> } | null>(null);
  const [listed, setListed] = useState<TimeSource>('elements');
  const [items, setItems] = useState<{ key: string; list: TimeItem[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Nothing dated: the elements dated after the import, from a property chosen among those that read as dates
  const [version, setVersion] = useState(0);
  const [candidates, setCandidates] = useState<string[] | null>(null);
  const [dateKey, setDateKey] = useState('');
  const [dating, setDating] = useState<string | null>(null);
  const format = useDayFormat(i18n.language, span);
  const key = span ? `${span[0]}:${span[1]}` : '';
  // Items checked, to add to the working graph at once; dropped with the period or the list
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [addNote, setAddNote] = useState<string | null>(null);
  const [checkedFor, setCheckedFor] = useState(`${key}|${listed}`);
  if (checkedFor !== `${key}|${listed}`) {
    setCheckedFor(`${key}|${listed}`);
    setChecked(new Set());
    setAddNote(null);
  }

  // What is dated, and its whole period
  useEffect(() => {
    if (!dossierId) return;
    let cancelled = false;
    void withLakeBase(dossierId, async (base) => {
      const found = await datedSources(base);
      let all: Span | null = null;
      for (const s of found) {
        const e = await timeExtent(base, s);
        if (e) all = all ? [Math.min(all[0], e[0]), Math.max(all[1], e[1])] : e;
      }
      return { found, all };
    })
      .then((r) => {
        if (cancelled || !r) return;
        setSources(r.found);
        setWhole(r.all);
        setSpan(r.all ? [r.all[0], Math.max(r.all[1], r.all[0] + 1)] : null);
        if (r.found.length > 0) setListed(r.found.includes('elements') ? 'elements' : 'links');
      })
      .catch((err) => !cancelled && setFailed(String(err?.message ?? err)));
    return () => {
      cancelled = true;
    };
  }, [dossierId, version]);

  const undated = sources !== null && whole === null;
  useEffect(() => {
    if (!dossierId || !undated) return;
    let cancelled = false;
    void withLakeBase(dossierId, (base) => dateCandidates(base))
      .then((found) => {
        if (cancelled || !found) return;
        setCandidates(found);
        setDateKey((k) => (k && found.includes(k) ? k : found[0] ?? ''));
      })
      .catch(() => !cancelled && setCandidates([]));
    return () => {
      cancelled = true;
    };
  }, [dossierId, undated]);

  const dateNow = async () => {
    if (!dossierId || !dateKey) return;
    setDating(t('dataLakeTimeline.dating', { read: '0', total: '…' }));
    try {
      await withLakeBase(dossierId, (base) =>
        dateDataLake(base, dateKey, (read, total) => setDating(t('dataLakeTimeline.dating', { read: read.toLocaleString(i18n.language), total: total.toLocaleString(i18n.language) }))));
      setDating(null);
      setVersion((v) => v + 1);
    } catch (err) {
      setDating(null);
      setFailed(String((err as Error)?.message ?? err));
    }
  };

  // The histograms of the period, then its items when few enough
  useEffect(() => {
    if (!dossierId || !span || !sources) return;
    let cancelled = false;
    void withLakeBase(dossierId, async (base) => {
      const bySource: Partial<Record<TimeSource, Hist>> = {};
      for (const s of sources) bySource[s] = await timeHistogram(base, s, span, BUCKETS);
      const total = bySource[listed]?.total ?? 0;
      const list = total > 0 && total <= ITEMS_LIMIT ? (await timeItems(base, listed, span, ITEMS_LIMIT)).items : null;
      return { bySource, list };
    })
      .then((r) => {
        if (cancelled || !r) return;
        setHists({ key, bySource: r.bySource });
        setItems(r.list ? { key: `${key}|${listed}`, list: r.list } : null);
      })
      .catch((err) => !cancelled && setFailed(String(err?.message ?? err)));
    return () => {
      cancelled = true;
    };
    // `span` is read through its key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dossierId, key, sources, listed]);

  const zoomTo = (from: number, to: number) => {
    if (!span) return;
    const step = (span[1] - span[0]) / BUCKETS;
    const next: Span = [span[0] + from * step, span[0] + (to + 1) * step];
    if (next[1] - next[0] >= 1) setSpan(next);
  };
  const widen = () => {
    if (!span || !whole) return;
    const w = (span[1] - span[0]) * 3;
    const mid = (span[0] + span[1]) / 2;
    setSpan([Math.max(whole[0], mid - w / 2), Math.min(Math.max(whole[1], whole[0] + 1), mid + w / 2)]);
  };
  const shift = (by: number) => span && setSpan([span[0] + by * (span[1] - span[0]), span[1] + by * (span[1] - span[0])]);
  const open = (id: string, label: string) => {
    useImportedFocus.getState().open({ id, label, kind: null });
    useUIStore.getState().setSidePanelTab('imported');
  };

  // A link shown (a plugin locating a message): the links of the hour around it, its line marked and in view
  const shownLink = useImportedFocus((st) => st.currentLink);
  const [linkTaken, setLinkTaken] = useState<string | null>(null);
  if (shownLink && shownLink.at !== null && shownLink.id !== linkTaken && sources?.includes('links')) {
    setLinkTaken(shownLink.id);
    setListed('links');
    setSpan([shownLink.at - LINK_WINDOW / 2, shownLink.at + LINK_WINDOW / 2]);
  }
  const listRef = useRef<HTMLUListElement>(null);
  const shownLinkId = shownLink?.id ?? null;
  // The line of the link shown brought into view once listed
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-shown="1"]')?.scrollIntoView?.({ block: 'center' });
  }, [items, shownLinkId]);


  const shown = hists && hists.key === key ? hists.bySource : null;
  const list = items && items.key === `${key}|${listed}` ? items.list : null;
  const total = shown?.[listed]?.total ?? 0;
  /** The elements an item brings to the graph: itself, or a link's two ends */
  const endsOf = (item: TimeItem) => (listed === 'elements' ? [item.id] : [item.from?.id, item.to?.id].filter((x): x is string => !!x));
  const toAdd = new Set((list ?? []).filter((item) => checked.has(item.id)).flatMap(endsOf).filter((id) => !carried.has(id)));
  const listChecked = (list ?? []).filter((item) => endsOf(item).some((id) => !carried.has(id)));
  const allChecked = listChecked.length > 0 && listChecked.every((item) => checked.has(item.id));
  const toggle = (id: string) => setChecked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const addChecked = async () => {
    if (!dossierId || toAdd.size === 0 || toAdd.size > ADD_LIMIT) return;
    setAdding(true);
    try {
      const docs = await withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, [...toAdd]));
      const rows = (docs ?? []).filter((d): d is NonNullable<typeof d> => d !== null).map(rowOf);
      setAddNote(addedNote((k, o) => t(k, o), await addImportedRows(rows, dossierId)));
      setChecked(new Set());
    } catch (err) {
      setFailed(String((err as Error)?.message ?? err));
    } finally {
      setAdding(false);
    }
  };
  const button = 'p-1.5 rounded text-text-secondary hover:bg-bg-secondary disabled:opacity-40';

  return (
    <div className="h-full flex flex-col bg-bg-secondary" data-testid="datalake-timeline">
      <ViewToolbar
        showMediaToggle={false}
        showCommentBadgesToggle={false}
        leftContent={
          <span className="text-xs text-text-secondary" data-testid="datalake-time-period">
            {span ? `${format(span[0])} – ${format(span[1])}` : ''}
          </span>
        }
        rightContent={
          span ? (
            <div className="flex items-center gap-1 mr-2">
              <button className={button} onClick={() => shift(-0.5)} title={t('dataLakeTimeline.earlier')} aria-label={t('dataLakeTimeline.earlier')}><ChevronLeft size={14} /></button>
              <button className={button} onClick={() => shift(0.5)} title={t('dataLakeTimeline.later')} aria-label={t('dataLakeTimeline.later')}><ChevronRight size={14} /></button>
              <button className={button} onClick={widen} title={t('dataLakeTimeline.widen')} aria-label={t('dataLakeTimeline.widen')}><ZoomOut size={14} /></button>
              <button
                className="px-2 py-1 text-xs rounded border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary"
                onClick={() => whole && setSpan([whole[0], Math.max(whole[1], whole[0] + 1)])}
                data-testid="datalake-time-all"
              >
                {t('dataLakeTimeline.all')}
              </button>
            </div>
          ) : null
        }
      />
      {/* The bars and the list's header stay in place: only the items scroll */}
      <div className="flex-1 min-h-0 flex flex-col p-4 gap-4">
        {failed ? <p className="shrink-0 text-xs text-error">{t('dataLakeTimeline.failed', { message: failed })}</p> : null}
        {undated ? (
          <div className="shrink-0 flex flex-wrap items-center gap-2 text-sm text-text-tertiary" data-testid="datalake-time-none">
            <span>{t('dataLakeTimeline.noDates')}</span>
            {candidates && candidates.length > 0 ? (
              <>
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  {t('dataLakeTimeline.dateWith')}
                  <select
                    value={dateKey}
                    onChange={(e) => setDateKey(e.target.value)}
                    disabled={dating !== null}
                    className="px-2 py-1 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
                    data-testid="datalake-time-key"
                  >
                    {candidates.map((k) => <option key={k} value={k}>{k}</option>)}
                  </select>
                </label>
                <button
                  onClick={() => void dateNow()}
                  disabled={dating !== null || !dateKey}
                  className="px-3 py-1 text-xs font-medium rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40"
                  data-testid="datalake-time-date"
                >
                  {t('dataLakeTimeline.date')}
                </button>
                {dating ? <span className="text-xs text-text-secondary" role="status">{dating}</span> : null}
              </>
            ) : null}
          </div>
        ) : null}
        {span && shown ? (
          <div className="shrink-0 bg-bg-primary border border-border-default rounded p-3 space-y-3">
            {sources!.map((s) => (shown[s] ? (
              <Bars key={s} hist={shown[s]!} span={span} format={format} onZoom={zoomTo}
                title={t(`dataLakeTimeline.${s}`, { count: shown[s]!.total, formatted: shown[s]!.total.toLocaleString(i18n.language) })}
                testId={`datalake-time-${s}`} />
            ) : null))}
          </div>
        ) : null}
        {span && shown ? (
          <div className="flex-1 min-h-0 flex flex-col bg-bg-primary border border-border-default rounded">
            <div className="shrink-0 flex items-center gap-3 px-3 py-2 border-b border-border-default">
              {sources!.length > 1 ? (
                <div className="flex items-center gap-3 text-xs" role="radiogroup">
                  {sources!.map((s) => (
                    <label key={s} className="flex items-center gap-1 text-text-primary">
                      <input type="radio" checked={listed === s} onChange={() => setListed(s)} data-testid={`datalake-time-list-${s}`} />
                      {t(`dataLakeTimeline.list.${s}`)}
                    </label>
                  ))}
                </div>
              ) : null}
              {list && list.length > 0 ? (
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={allChecked}
                    disabled={listChecked.length === 0}
                    onChange={() => setChecked(allChecked ? new Set() : new Set(listChecked.map((item) => item.id)))}
                    data-testid="datalake-time-all-check"
                  />
                  {t('dataLakeTimeline.selectAll')}
                </label>
              ) : null}
              <span className="ml-auto text-xs text-text-tertiary">
                {total > ITEMS_LIMIT ? t('dataLakeTimeline.narrow', { count: total, formatted: total.toLocaleString(i18n.language), limit: ITEMS_LIMIT.toLocaleString(i18n.language) }) : null}
              </span>
              {list && list.length > 0 ? (
                <button
                  onClick={() => void addChecked()}
                  disabled={adding || toAdd.size === 0 || toAdd.size > ADD_LIMIT}
                  className="px-2 py-0.5 text-xs font-medium rounded border border-border-default bg-bg-primary text-text-primary hover:bg-bg-secondary disabled:opacity-40"
                  title={listed === 'links' ? t('dataLakeTimeline.addLinksHint') : undefined}
                  data-testid="datalake-time-add"
                >
                  {t('dataLakeTimeline.add', { count: toAdd.size })}
                </button>
              ) : null}
            </div>
            {toAdd.size > ADD_LIMIT ? <p className="shrink-0 px-3 py-1.5 text-xs text-warning border-b border-border-default">{t('dataLakeTimeline.addLimit', { max: ADD_LIMIT })}</p> : null}
            {addNote ? <p className="shrink-0 px-3 py-1.5 text-xs text-text-secondary border-b border-border-default" data-testid="datalake-time-note">{addNote}</p> : null}
            {list ? (
              <ul ref={listRef} className="flex-1 min-h-0 overflow-y-auto divide-y divide-border-default" data-testid="datalake-time-items">
                {list.map((item) => {
                  const isCarried = listed === 'elements' ? carried.has(item.id) : !!item.from && !!item.to && carried.has(item.from.id) && carried.has(item.to.id);
                  const isShown = item.id === shownLinkId;
                  return (
                    <li key={item.id} className={`flex items-baseline gap-3 px-3 py-1.5 text-sm ${isCarried ? 'bg-accent-light' : ''} ${isShown ? 'ring-2 ring-inset ring-accent' : ''}`} data-testid="datalake-time-item" data-carried={isCarried ? '1' : undefined} data-shown={isShown ? '1' : undefined}>
                      <input
                        type="checkbox"
                        className="self-center"
                        checked={checked.has(item.id)}
                        disabled={isCarried}
                        onChange={() => toggle(item.id)}
                        aria-label={listed === 'elements' ? item.label : `${item.from?.label ?? ''} → ${item.to?.label ?? ''}`}
                        data-testid="datalake-time-check"
                      />
                      <span className="text-xs text-text-tertiary shrink-0 w-36">{item.day ? formatTime(item.t, true, i18n.language) : format(item.t)}</span>
                      {listed === 'elements' ? (
                        <button className="text-text-primary hover:underline truncate text-left" onClick={() => open(item.id, item.label)}>{item.label}</button>
                      ) : (
                        <span className="truncate">
                          <button className="text-text-primary hover:underline" onClick={() => item.from && open(item.from.id, item.from.label)}>{item.from?.label}</button>
                          <span className="text-text-tertiary"> → </span>
                          <button className="text-text-primary hover:underline" onClick={() => item.to && open(item.to.id, item.to.label)}>{item.to?.label}</button>
                          {item.label ? <span className="text-xs text-text-tertiary"> · {item.label}</span> : null}
                        </span>
                      )}
                      {isCarried ? <span className="ml-auto text-xs text-accent shrink-0">{t('dataLakeTimeline.carried')}</span> : null}
                      {dossierId ? <span className={`${isCarried ? '' : 'ml-auto '}self-center`}><DataLakeRowActions lake={dossierId} rowType={listed === 'elements' ? 'element' : 'link'} row={item.row} /></span> : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
