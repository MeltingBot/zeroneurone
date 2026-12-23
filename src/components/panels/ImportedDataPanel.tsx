import { useCallback, useEffect, useMemo, useState } from 'react';
import { placeInGraph } from '../../utils/graphPlacement';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ChevronDown, ChevronRight, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { emptyDataLake } from '../../services/dataLakeEmpty';
import { dossierMassChanged, onDossierMassEdited } from '../../hooks/useDossierMass';
import { DataLakeElementEditor } from './DataLakeElementEditor';
import { useMassQuery } from '../../services/massQuery';
import { addTargetTabId, useTabStore } from '../../stores/tabStore';
import { useLakeCorrupt } from '../../hooks/useLakeCorrupt';
import { LakeRecoverLink } from '../common/LakeRecoverLink';
import { useDossierStore, useUIStore, useViewStore } from '../../stores';
import { useQueryStore } from '../../stores/queryStore';
import { useHistoryStore } from '../../stores/historyStore';
import { useSelectionStore } from '../../stores/selectionStore';
import { withLakeBase } from '../../db/storageSelect';
import { useDebounce } from '../../hooks/useDebounce';
import { importedContacts, importedContactTypes, importedHistogram, importedDetails, copiedIds, importedLinksBetween, importedNear, linkDateText, promoteImported, type ImportedNear, type ImportedLinkDoc, searchImportedWithFilters, searchImportedLinks, type ImportedLinkHit, type LinksHistogram, type ImportedContact, type FacetFilter, type ImportedDetails, type ImportedHit, type Period } from '../../services/importedPromotion';
import type { Position } from '../../types';
import { useImportedFocus } from '../../services/importedFocus';
import { PLACE_RADIUS_M, useImportedZone } from '../../services/importedZone';
import { ImportedZoneSection } from './ImportedZoneSection';
import { addImportedRows } from './ImportedRowList';
import { formatCellValue } from '../datalake/cellFormat';
import { addImportedLink, linkInGraph, linksInGraphOf } from './importedGraphAdd';
import { ImportedPickSection } from './ImportedPickSection';
import { useDataLakePick } from '../../services/dataLakePick';
import { recordCopies } from '../../services/referentialCopies';
import { targetOfLake } from '../../utils/dataLakeTarget';
import { TagDot } from './TagDot';
import { ImportedLinkItem } from './ImportedLinkItem';
import { pushLinkUpdates } from '../../services/dataLakeHistory';
import { DataLakeRowActions } from './DataLakeRowActions';
import { actionRowOfLink } from '../../services/dataLakeRowActions';
import { DataLakeDeleteModal } from './DataLakeDeleteModal';
import { ADD_LIMIT, addedNote, rowOf } from '../../services/dataLakeRows';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import { DOSSIER_LAKE } from '../../utils/dataLakeTarget';
import { formatTime, ELEMENT_DAY_FIELD } from '../../utils/dayStamp';

/**
 * The dossier's imported mass, worked on by hand, whatever it holds (calls,
 * transfers, messages…): an element found by the beginning of a word of its
 * label, the elements it is linked to (links out and in, first and last, over
 * a chosen period, with their histogram), and the element with the chosen
 * ones added to the working graph around the centre of the view (one undo
 * step). Nothing is added without the user's click.
 */

const CONTACTS_SHOWN = 200;
/** Slices of the calls histogram. */
const BUCKETS = 48;
/** Bounds of JavaScript dates: an open end of the period. */
const MIN_DATE = -8.64e15;
const MAX_DATE = 8.64e15;

/** The period of two date fields (yyyy-mm-dd, local days, both included); null when both are empty. */
function periodOf(from: string, to: string): Period {
  if (from === '' && to === '') return null;
  const start = from === '' ? MIN_DATE : new Date(`${from}T00:00:00`).getTime();
  const end = to === '' ? MAX_DATE : new Date(`${to}T23:59:59.999`).getTime();
  return Number.isFinite(start) && Number.isFinite(end) && start <= end ? [start, end] : null;
}

/**
 * Imported links of the opened element over time: from it, then to it (named),
 * two small bar charts on the same slices and the same height scale (one
 * series each, named by its title: no colour tells them apart). Each bar says
 * its dates and count on hover; the list of linked elements is the table.
 */
function LinksChart({ h, name, locale }: { h: LinksHistogram; name: string; locale: string }) {
  const { t } = useTranslation('panels');
  const max = Math.max(1, ...h.outgoing, ...h.incoming);
  const step = (h.to - h.from) / h.outgoing.length;
  // A span of less than two days: its dates with their time (otherwise two links ten minutes apart
  // read as « 12/03/2024 » at both ends of the chart, as if far apart)
  const short = h.to - h.from < 2 * 86_400_000;
  const day = (ms: number) =>
    short ? new Date(ms).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) : new Date(ms).toLocaleDateString(locale);
  const total = (xs: Uint32Array) => xs.reduce((a, b) => a + b, 0);
  const row = (series: Uint32Array, title: string, testId: string) => (
    <div data-testid={testId}>
      <p className="text-xs text-text-secondary">{title}</p>
      <div className="flex items-end h-8 border-b border-border-default" style={{ gap: 2 }}>
        {Array.from(series, (n, i) => (
          <div
            key={i}
            className="flex-1 h-full flex items-end"
            title={t('imported.bucket', { from: day(h.from + i * step), to: day(h.from + (i + 1) * step), count: n })}
          >
            {n > 0 ? <div className="w-full bg-accent" style={{ height: `${Math.max(8, (100 * n) / max)}%`, borderRadius: '2px 2px 0 0' }} /> : null}
          </div>
        ))}
      </div>
    </div>
  );
  return (
    <div className="px-3 py-2 space-y-1.5 border-b border-border-default" data-testid="imported-histogram">
      {row(h.outgoing, t('imported.outgoing', { name, count: total(h.outgoing) }), 'imported-outgoing')}
      {row(h.incoming, t('imported.incoming', { name, count: total(h.incoming) }), 'imported-incoming')}
      <div className="flex justify-between text-[10px] text-text-tertiary">
        <span>{day(h.from)}</span>
        <span>{day(h.to)}</span>
      </div>
    </div>
  );
}

/** Centre of the canvas on screen, in canvas units. */
function viewCentre(): Position {
  const { x, y, zoom } = useViewStore.getState().viewport;
  const box = document.querySelector('.react-flow')?.getBoundingClientRect();
  const w = box?.width ?? window.innerWidth / 2;
  const h = box?.height ?? window.innerHeight / 2;
  return { x: Math.round((w / 2 - x) / zoom), y: Math.round((h / 2 - y) / zoom) };
}

/** Links of a contact unfolded under it, at most */
const LINKS_SHOWN = 50;

/**
 * `dossierId`: the key of the DataLake shown (lakeKey), the dossier's id or a referential's key; `shared`, a
 * referential's: its rows are added to the graph, corrected and handed to the plugins' actions, not emptied.
 */
export function ImportedDataPanel({ dossierId, total, shared = false }: { dossierId: string; total: { elements: number; links: number }; shared?: boolean }) {
  const { t, i18n } = useTranslation('panels');
  // The dossier's DataLake refused a read as damaged: its recovery offered in place of the list
  const lakeCorrupt = useLakeCorrupt(shared ? undefined : dossierId);
  const [text, setText] = useState('');
  const query = useDebounce(text.trim(), 200);
  // The DataLake's zone of selection: its elements listed in place of the search's
  const zone = useImportedZone((s) => (s.zone?.dossierId === dossierId ? s.zone : null));
  // The points picked on the DataLake's canvas or map: listed at the top, above the search's results
  const pickedPoints = useDataLakePick((s) => (s.dossierId === dossierId && s.points.length > 0 ? s.points : null));
  const [hits, setHits] = useState<{ query: string; list: ImportedHit[]; filters: FacetFilter[]; links: ImportedLinkHit[] } | null>(null);
  const [origin, setOrigin] = useState<ImportedHit | null>(null);
  const [contacts, setContacts] = useState<{ id: string; list: ImportedContact[]; total: number } | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [fromDay, setFromDayState] = useState('');
  const [toDay, setToDayState] = useState('');
  // A period to the instant (a link's, from its start to its end), in place of the days while it stands
  const [exact, setExact] = useState<[number, number] | null>(null);
  const setFromDay = (v: string) => {
    setExact(null);
    setFromDayState(v);
  };
  const setToDay = (v: string) => {
    setExact(null);
    setToDayState(v);
  };
  const period = useMemo(() => exact ?? periodOf(fromDay, toDay), [exact, fromDay, toDay]);
  const periodKey = period ? period.join(':') : 'all';
  const [histogram, setHistogram] = useState<{ key: string; h: LinksHistogram | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [props, setProps] = useState<{ id: string; d: ImportedDetails } | null>(null);
  // The links between the opened element and one of its contacts, unfolded under it (null: being read)
  // `focus`: the link unfolded and shown (found by the search, or alone between two ends clicked on the canvas)
  // `otherLabel`: the other end's, to show the links when it is not among the contacts listed
  const [contactLinks, setContactLinks] = useState<{ key: string; links: ImportedLinkDoc[] | null; focus?: string | null; otherLabel?: string } | null>(null);
  // Another period: the links unfolded under a contact are of the one before, folded
  const [linksPeriod, setLinksPeriod] = useState(periodKey);
  if (linksPeriod !== periodKey) {
    setLinksPeriod(periodKey);
    setContactLinks(null);
  }
  /** A mass without links (a referential of sites, of subscribers…): an element shows its properties only. */
  const linked = total.links > 0;
  const fail = useCallback((err: unknown) => setFailed(t('imported.readFailed', { message: err instanceof Error ? err.message : String(err) })), [t]);
  /** A field's value as shown: a date in local time, as the links' dates */
  const shownValue = (v: unknown) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : formatCellValue(String(v), i18n.language));
  const elements = useDossierStore((s) => s.elements);
  // A referential gives no copy to the graph (not yet): none of its rows is in it, whatever ids they share with the dossier's
  const inGraph = useMemo(() => copiedIds(elements, targetOfLake(dossierId)), [elements, dossierId]);
  const originInGraph = origin !== null && inGraph.has(origin.id);
  // The DataLake links in the graph: copied alone, or the groups standing for them
  const graphLinks = useDossierStore((s) => s.links);
  const linksInGraph = useMemo(() => linksInGraphOf(graphLinks, elements, targetOfLake(dossierId)), [graphLinks, elements, dossierId]);
  const addLink = useCallback((l: ImportedLinkDoc) => {
    addImportedLink(l, dossierId).then((made) => setNote(addedNote(t, made)), fail);
  }, [dossierId, fail, t]);

  useEffect(() => {
    if (query === '' || zone) return;
    let cancelled = false;
    // Elements, then links (one request at a time: the engine reads them in turn)
    void withLakeBase(dossierId, async (base) => ({ ...(await searchImportedWithFilters(base, query)), links: await searchImportedLinks(base, query) }))
      .then((r) => {
        if (!cancelled && r) {
          setHits({ query, list: r.hits, filters: r.filters, links: r.links });
          setFailed(null);
        }
      })
      .catch((err) => {
        if (!cancelled) fail(err);
      });
    return () => {
      cancelled = true;
    };
  }, [dossierId, query, fail, zone]);

  // The DataLake written (a correction, its undo): the card read again
  const [written, setWritten] = useState(0);
  useEffect(() => onDossierMassEdited(dossierId, () => setWritten((n) => n + 1)), [dossierId]);
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => {
    if (!origin) return;
    let cancelled = false;
    void withLakeBase(dossierId, (base) => importedDetails(base, origin.id))
      .then((d) => {
        if (!cancelled && d) setProps({ id: origin.id, d });
      })
      .catch((err) => {
        if (!cancelled) fail(err);
      });
    return () => {
      cancelled = true;
    };
  }, [dossierId, origin, fail, written]);

  useEffect(() => {
    if (!origin || !linked) return;
    let cancelled = false;
    const key = `${origin.id}|${periodKey}`;
    void withLakeBase(dossierId, async (base) => ({
      contacts: await importedContacts(base, origin.id, CONTACTS_SHOWN, period),
      histogram: await importedHistogram(base, origin.id, BUCKETS, period),
    }))
      .then((r) => {
        if (cancelled || !r) return;
        setContacts({ id: key, list: r.contacts.contacts, total: r.contacts.total });
        setHistogram({ key, h: r.histogram });
      })
      .catch((err) => {
        if (!cancelled) fail(err);
      });
    return () => {
      cancelled = true;
    };
    // `period` is read through its key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dossierId, origin, periodKey, linked, fail]);

  const date = (d: Date | null) => (d ? d.toLocaleDateString(i18n.language) : null);
  const shownKey = origin ? `${origin.id}|${periodKey}` : '';
  const shown = !linked ? { id: shownKey, list: [] as ImportedContact[], total: 0 } : contacts !== null && contacts.id === shownKey ? contacts : null;
  const shownHistogram = histogram !== null && histogram.key === shownKey ? histogram.h : null;

  const toggleLinks = (c: ImportedContact) => {
    if (!origin) return;
    const key = `${origin.id}|${c.id}`;
    if (contactLinks?.key === key) {
      setContactLinks(null);
      return;
    }
    setContactLinks({ key, links: null });
    void withLakeBase(dossierId, (base) => importedLinksBetween(base, origin.id, c.id, LINKS_SHOWN, null, period))
      .then((links) => setContactLinks((u) => (u?.key === key ? { key, links: links ?? [] } : u)))
      .catch(fail);
  };
  // Elements linked to much the same elements, unfolded on demand
  const [near, setNear] = useState<{ key: string; list: ImportedNear[] | null } | null>(null);
  const toggleNear = () => {
    if (!origin) return;
    const key = `${origin.id}|${periodKey}`;
    if (near?.key === key) {
      setNear(null);
      return;
    }
    setNear({ key, list: null });
    void withLakeBase(dossierId, (base) => importedNear(base, origin.id, period))
      .then((list) => setNear((u) => (u?.key === key ? { key, list: list ?? [] } : u)))
      .catch(fail);
  };
  const nearShown = origin && near?.key === `${origin.id}|${periodKey}` ? near : null;
  // Elements linked to the same ones, checked to be added at once (they need not be linked to the one opened)
  const [nearChecked, setNearChecked] = useState<Set<string>>(new Set());
  const [nearNote, setNearNote] = useState<string | null>(null);
  const [nearBusy, setNearBusy] = useState(false);
  const addNear = async () => {
    if (nearChecked.size === 0) return;
    setNearBusy(true);
    try {
      const docs = await withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, [...nearChecked]));
      const rows = (docs ?? []).filter((d): d is NonNullable<typeof d> => d !== null).map(rowOf);
      setNearNote(addedNote(t, await addImportedRows(rows, dossierId)));
      setNearChecked(new Set());
    } catch (err) {
      fail(err);
    } finally {
      setNearBusy(false);
    }
  };

  // The types of the links with each element linked, read after the list (a few links each, see importedContactTypes)
  const [types, setTypes] = useState<{ key: string; byId: Map<string, { names: string[]; partial: boolean }> } | null>(null);
  const contactIds = contacts?.list.map((c) => c.id).join('\u0000') ?? '';
  useEffect(() => {
    if (!origin || !contacts || contacts.id !== `${origin.id}|${periodKey}` || contacts.list.length === 0) return;
    let cancelled = false;
    const key = contacts.id;
    // Types of another list (or period) kept until these come: shown only under their own key
    void withLakeBase(dossierId, (base) =>
      importedContactTypes(base, origin.id, contacts.list.map((c) => c.id), period, (id, names, partial) => {
        setTypes((prev) => ({ key, byId: new Map(prev?.key === key ? prev.byId : []).set(id, { names, partial }) }));
      }, () => cancelled))
      .catch((err) => {
        if (!cancelled) console.warn('[ZN] Types of the DataLake links not read', err);
      });
    return () => {
      cancelled = true;
    };
    // The contacts are read through their ids, `period` through its key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dossierId, origin, contactIds, periodKey]);

  // The elements linked, sorted by a column of their table (by number of links, most first, by default)
  type SortBy = 'count' | 'label' | 'out' | 'in' | 'last';
  const [sort, setSort] = useState<{ by: SortBy; desc: boolean }>({ by: 'count', desc: true });
  const sortBy = (by: SortBy) => setSort((prev) => (prev.by === by ? { by, desc: !prev.desc } : { by, desc: by !== 'label' }));

  // The path walked from the search, element by element: back goes to the one before
  const [trail, setTrail] = useState<ImportedHit[]>([]);
  // The period before a link's other end was opened over the link's own: given back when the path returns there
  const [restore, setRestore] = useState<{ at: number; from: string; to: string; exact: [number, number] | null } | null>(null);
  const restoreAt = (length: number) => {
    if (!restore || length > restore.at) return;
    setFromDayState(restore.from);
    setToDayState(restore.to);
    setExact(restore.exact);
    setRestore(null);
  };
  const show = (hit: ImportedHit | null) => {
    setOrigin(hit);
    setChecked(new Set());
    setNearChecked(new Set());
    setNote(null);
    setNearNote(null);
    setFailed(null);
  };
  /** An element opened: from the search (`from: 'search'`) the path starts again, from an element it goes on */
  const open = (hit: ImportedHit, from: 'search' | 'element' = 'search') => {
    if (from === 'search') restoreAt(0);
    setTrail((prev) => {
      if (from === 'search') return [hit];
      // Already on the path: back to it
      const at = prev.findIndex((h) => h.id === hit.id);
      return at >= 0 ? prev.slice(0, at + 1) : [...prev, hit];
    });
    show(hit);
  };
  // The tab a path started from (the query's results): « back » at its start reopens it
  const [backTab, setBackTab] = useState<'query' | null>(null);
  const back = () => {
    restoreAt(trail.length - 1);
    if (trail.length > 1) {
      const prev = trail[trail.length - 2]!;
      setTrail(trail.slice(0, -1));
      show(prev);
    } else {
      setTrail([]);
      show(null);
      if (backTab) {
        setBackTab(null);
        useUIStore.getState().setSidePanelTab(backTab);
      }
    }
  };
  const goTo = (index: number) => {
    restoreAt(index + 1);
    if (index < 0) {
      setTrail([]);
      show(null);
      return;
    }
    setTrail(trail.slice(0, index + 1));
    show(trail[index]!);
  };
  /** A link's other end opened over the link's period (its start to its end), the period of before kept for the way back */
  const openOver = (link: ImportedLinkDoc, label: string) => {
    if (!origin || !link.at || !link.end) return;
    const other = link.fromId === origin.id ? link.toId : link.fromId;
    if (!restore) setRestore({ at: trail.length, from: fromDay, to: toDay, exact });
    setExact([link.at.getTime(), link.end.getTime()]);
    open({ id: other, label, kind: null }, 'element');
  };

  // A new zone: its list, in place of an element opened before
  const [zoneShown, setZoneShown] = useState<number | null>(zone?.id ?? null);
  if ((zone?.id ?? null) !== zoneShown) {
    setZoneShown(zone?.id ?? null);
    if (zone) {
      setOrigin(null);
      setTrail([]);
    }
  }
  // The element shown, drawn selected on the canvas and the map; none once the panel goes
  useEffect(() => {
    useImportedFocus.getState().setCurrent(origin?.id ?? null);
  }, [origin]);
  useEffect(() => () => useImportedFocus.getState().setCurrent(null), []);

  // An element asked from another view (a site clicked on the map, an item of the timeline…),
  // taken once, also when the request is what mounted this panel
  const asked = useImportedFocus((s) => s.hit);
  const [takenHit, setTakenHit] = useState<ImportedHit | null>(null);
  if (asked && asked !== takenHit) {
    setTakenHit(asked);
    // Asked from the query's results: a new path, whose « back » reopens them
    const returnTab = useImportedFocus.getState().returnTab;
    if (returnTab) setBackTab(returnTab);
    else if (!origin) setBackTab(null); // a new path from elsewhere (the canvas, the map…): back as before
    // Asked while an element is shown (a point clicked next): the path goes on
    open(asked, origin && !returnTab ? 'element' : 'search');
  }
  useEffect(() => {
    if (!asked) return;
    // A link clicked on the canvas: its links with the other end unfolded, with their fields
    // A link found by the search: that one among them, unfolded, whatever their number
    const { unfold: other, link: wanted } = useImportedFocus.getState();
    useImportedFocus.getState().taken();
    if (!other) return;
    const key = `${asked.id}|${other}`;
    void withLakeBase(dossierId, (base) => importedLinksBetween(base, asked.id, other, LINKS_SHOWN, wanted?.id ?? null))
      .then((links) => setContactLinks({
        key,
        links: links ?? [],
        focus: wanted?.id ?? (links?.length === 1 ? links[0]!.id : null),
        ...(wanted ? { otherLabel: wanted.otherLabel } : {}),
      }))
      .catch(fail);
  }, [asked, dossierId, fail]);

  const add = async () => {
    if (!origin || !shown) return;
    setBusy(true);
    try {
      const chosen = shown.list.filter((c) => checked.has(c.id));
      // In the graph, not where a view left on the DataLake is
      const centre = placeInGraph(useDossierStore.getState().elements, viewCentre());
      const from = targetOfLake(dossierId);
      const made = await withLakeBase(dossierId, (base) =>
        // Every link, whatever the period shown
        promoteImported(useDossierStore.getState(), from, base, origin, chosen, centre));
      if (made === null) return;
      // Into the tab the DataLake was opened from, those already in the graph too
      const tabId = addTargetTabId();
      if (tabId) await useTabStore.getState().addMembers(tabId, made.shown);
      const here = useDossierStore.getState().currentDossier?.id;
      // The new copies only: one already there keeps when it was last aligned
      if (from.kind === 'referential' && here) await recordCopies(here, from.id, [...copiedIds(made.elements, from)]).catch((err) => console.warn('[ZN] Referential copies not recorded', err));
      if (made.elements.length > 0 || made.links.length > 0) {
        useHistoryStore.getState().pushAction({
          type: 'create-elements',
          undo: {},
          redo: {
            elements: made.elements,
            links: made.links,
            ...(made.elements.length > 0 ? { elementIds: made.elements.map((e) => e.id) } : {}),
            linkIds: made.links.map((l) => l.id),
          },
        });
        if (made.elements.length > 0) useSelectionStore.getState().selectElements(made.elements.map((e) => e.id));
      }
      pushLinkUpdates(made.updated);
      setNote(addedNote(t, { elements: made.elements.length, links: made.links.length, linksTotal: made.linksTotal }));
      setChecked(new Set());
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  /** The DataLake's elements whose `key` holds `value`, in the query panel (aimed at the DataLake) */
  // Emptying the DataLake, once confirmed in the panel (irreversible; the graph keeps what it copied)
  const [emptying, setEmptying] = useState(false);
  const [emptyBusy, setEmptyBusy] = useState(false);
  const emptyNow = async () => {
    setEmptyBusy(true);
    try {
      await withLakeBase(dossierId, (base) => emptyDataLake(base));
      useImportedZone.getState().close();
      useMassQuery.getState().clear();
      useTabStore.getState().setDataLake(null);
      dossierMassChanged(dossierId);
      setEmptying(false);
    } catch (err) {
      fail(err);
    } finally {
      setEmptyBusy(false);
    }
  };

  // Search results checked, to add to the graph at once (ADD_LIMIT at most)
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Links found, checked: their two ends added (and the links between them)
  const [pickedLinks, setPickedLinks] = useState<Map<string, [string, string]>>(new Map());
  const [pickNote, setPickNote] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // New words: the checks and the note dropped
  const [pickedFor, setPickedFor] = useState(query);
  if (pickedFor !== query) {
    setPickedFor(query);
    setPicked(new Set());
    setPickedLinks(new Map());
    setPickNote(null);
  }
  const togglePick = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const togglePickLink = (h: ImportedLinkHit) =>
    setPickedLinks((prev) => {
      const next = new Map(prev);
      if (next.has(h.link.id)) next.delete(h.link.id);
      else next.set(h.link.id, [h.from.id, h.to.id]);
      return next;
    });
  /** The elements to add: those checked, and the ends of the links checked, not in the graph yet */
  const toAdd = new Set([...picked, ...[...pickedLinks.values()].flat()].filter((id) => !inGraph.has(id)));
  const addPicked = async () => {
    if (toAdd.size === 0 || toAdd.size > ADD_LIMIT) return;
    setAdding(true);
    try {
      const docs = await withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, [...toAdd]));
      const rows = (docs ?? []).filter((d): d is NonNullable<typeof d> => d !== null).map(rowOf);
      const made = await addImportedRows(rows, dossierId);
      setPickNote(addedNote(t, made));
      setPicked(new Set());
      setPickedLinks(new Map());
    } catch (err) {
      fail(err);
    } finally {
      setAdding(false);
    }
  };

  // Search results unfolded in place (accordion): their properties, read when unfolded
  const [unfolded, setUnfolded] = useState<Map<string, ImportedDetails | null>>(new Map());
  const toggleHit = (id: string) => {
    if (unfolded.has(id)) {
      setUnfolded((prev) => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      return;
    }
    setUnfolded((prev) => new Map(prev).set(id, null));
    void withLakeBase(dossierId, (base) => importedDetails(base, id))
      .then((d) => {
        if (d) setUnfolded((prev) => (prev.has(id) ? new Map(prev).set(id, d) : prev));
      })
      .catch(fail);
  };

  const sameValue = (key: string, value: unknown) => {
    const v = typeof value === 'number' || typeof value === 'boolean' ? value : typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
    const query = useQueryStore.getState();
    // The DataLake this row is read from
    query.setMassTarget(useTabStore.getState().dataLake ?? DOSSIER_LAKE);
    query.setEditorMode('text');
    query.setAst({ type: 'condition', field: key, operator: 'eq', value: v }, { run: true });
    useUIStore.getState().setSidePanelTab('query');
  };

  /** The DataLake's elements within PLACE_RADIUS_M of `geo`, in the query panel (aimed at the DataLake), run at once */
  const samePlace = (geo: { lat: number; lng: number }) => {
    const query = useQueryStore.getState();
    query.setMassTarget(useTabStore.getState().dataLake ?? DOSSIER_LAKE);
    query.setEditorMode('text');
    query.setAst({ type: 'condition', field: 'geo', operator: 'near', value: `${geo.lat},${geo.lng},${PLACE_RADIUS_M / 1000}` }, { run: true });
    useUIStore.getState().setSidePanelTab('query');
  };

  // One element and the elements linked to it
  if (origin) {
    const when = (ms: number, day = false) => formatTime(ms, day, i18n.language);
    /** Under a field corrected by hand: its value of origin and the date of its correction */
    const traceOf = (field: string) => {
      const tr = props && props.id === origin.id ? props.d.edited[field] : undefined;
      if (!tr) return null;
      const b = tr.before as unknown;
      const g = b as { lat?: unknown; lng?: unknown } | null;
      const value = tr.absent
        ? t('imported.traceAbsent')
        : field === 't' && typeof b === 'number'
          ? when(b, props?.d.edited[ELEMENT_DAY_FIELD]?.before === true)
          : field === 'geo' && typeof g?.lat === 'number' && typeof g.lng === 'number'
            ? `${g.lat.toFixed(5)}, ${g.lng.toFixed(5)}`
            : typeof b === 'object' && b !== null ? JSON.stringify(b) : String(b);
      return <span className="block text-xs text-text-tertiary break-words" data-testid="imported-trace">{t('imported.trace', { value, date: when(tr.at) })}</span>;
    };
    const all = shown?.list ?? [];
    const sorted = [...all].sort((a, b) => {
      const by = sort.by;
      const d = by === 'label' ? a.label.localeCompare(b.label, i18n.language)
        : by === 'out' ? a.out.count - b.out.count
        : by === 'in' ? a.in.count - b.in.count
        : by === 'last' ? (a.last?.getTime() ?? -Infinity) - (b.last?.getTime() ?? -Infinity)
        : a.count - b.count;
      return sort.desc ? -d : d;
    });
    const allChecked = all.length > 0 && all.every((c) => checked.has(c.id));
    const shownTypes = types && types.key === shownKey ? types.byId : null;
    const monthYear = (d: Date) => d.toLocaleDateString(i18n.language, { month: '2-digit', year: '2-digit' });
    const spanOf = (c: ImportedContact) => {
      if (!c.first || !c.last) return t('imported.undated');
      const a = monthYear(c.first);
      const b = monthYear(c.last);
      return a === b ? a : `${a} – ${b}`;
    };
    const cols = { gridTemplateColumns: '1rem minmax(0, 1.5fr) 2.25rem 2.25rem minmax(0, 1fr) 4.75rem' };
    const head = (by: SortBy, label: string, title: string, align = 'text-left') => (
      <button
        onClick={() => sortBy(by)}
        className={`${align} truncate hover:text-text-primary ${sort.by === by ? 'text-text-primary font-medium' : ''}`}
        title={title}
        aria-sort={sort.by === by ? (sort.desc ? 'descending' : 'ascending') : undefined}
        data-testid={`imported-sort-${by}`}
      >
        {label}{sort.by === by ? (sort.desc ? ' ↓' : ' ↑') : ''}
      </button>
    );
    // The add, at the top: already in the graph said, nothing to add unless correspondents are checked
    const addLabel = originInGraph && checked.size === 0
      ? t('imported.inGraph')
      : linked ? `${t('imported.add', { count: checked.size })}\n${t('imported.addHint')}` : t('imported.addOne');
    // The path, cut in its middle when long: the search, the first element, …, the last three
    const crumbs = trail.map((h, i) => ({ h, i })).filter(({ i }) => trail.length <= 5 || i === 0 || i >= trail.length - 3);
    return (
      <div className="flex flex-col h-full" data-testid="imported-panel">
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-default bg-bg-secondary min-h-9">
          <button
            onClick={back}
            className="p-1 rounded text-text-secondary hover:bg-bg-tertiary"
            title={trail.length > 1 ? t('imported.backTo', { name: trail[trail.length - 2]!.label }) : backTab ? t('imported.backToQuery') : t('imported.back')}
            aria-label={trail.length > 1 ? t('imported.backTo', { name: trail[trail.length - 2]!.label }) : backTab ? t('imported.backToQuery') : t('imported.back')}
            data-testid="imported-back"
          >
            <ArrowLeft size={14} />
          </button>
          <span className="text-sm font-medium text-text-primary truncate"><TagDot tag={origin.kind} />{origin.label}</span>
          <DataLakeRowActions lake={dossierId} rowType="element" id={origin.id} />
          {editing !== origin.id ? (
            <button
              onClick={() => setEditing(origin.id)}
              className="p-1 rounded text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary shrink-0"
              title={t('imported.edit')}
              aria-label={t('imported.edit')}
              data-testid="imported-edit"
            >
              <Pencil size={13} />
            </button>
          ) : null}
          <span className="ml-auto text-xs text-text-tertiary shrink-0">{linked && shown ? t('imported.contactsTotal', { shown: all.length, total: shown.total }) : ''}</span>
          <button
            data-testid="imported-add"
            onClick={add}
            disabled={busy || !shown || (originInGraph && checked.size === 0)}
            className="p-1 rounded text-text-secondary hover:text-text-primary hover:bg-bg-tertiary disabled:opacity-40 shrink-0"
            title={addLabel}
            aria-label={addLabel}
          >
            <Plus size={14} />
          </button>
        </div>
        {trail.length > 1 ? (
          <nav className="flex items-center gap-1 px-3 py-1 border-b border-border-default text-xs text-text-tertiary overflow-hidden" aria-label={t('imported.trail')} data-testid="imported-trail">
            <button onClick={() => goTo(-1)} className="shrink-0 hover:text-text-primary hover:underline">{t('imported.trailSearch')}</button>
            {crumbs.map(({ h, i }, k) => (
              <span key={`${h.id}-${i}`} className="flex items-center gap-1 min-w-0">
                <span className="shrink-0">›</span>
                {k > 0 && crumbs[k - 1]!.i !== i - 1 ? <span className="shrink-0">… ›</span> : null}
                {i === trail.length - 1 ? (
                  <span className="truncate font-medium text-text-primary" aria-current="page">{h.label}</span>
                ) : (
                  <button onClick={() => goTo(i)} className="truncate max-w-32 hover:text-text-primary hover:underline" title={h.label}>{h.label}</button>
                )}
              </span>
            ))}
          </nav>
        ) : null}
        {failed ? <p className="px-3 py-1.5 text-xs text-error border-b border-border-default" data-testid="imported-failed">{failed}</p> : null}
        {editing === origin.id ? (
          <DataLakeElementEditor
            dossierId={dossierId}
            id={origin.id}
            onCancel={() => setEditing(null)}
            onDone={(after) => {
              setEditing(null);
              if (!after) return;
              // Its label and tag as corrected, in the header and on the path
              const hit = { ...origin, label: typeof after.label === 'string' ? after.label : origin.label, kind: typeof after.kind === 'string' ? after.kind : null };
              setTrail((prev) => prev.map((h) => (h.id === hit.id ? hit : h)));
              setOrigin(hit);
            }}
          />
        ) : props && props.id === origin.id && (props.d.properties || props.d.geo || props.d.source || props.d.notes || props.d.t !== null || Object.keys(props.d.edited).length > 0) ? (
          <dl
            className={`px-3 py-2 border-b border-border-default grid gap-x-3 gap-y-1 text-xs content-start overflow-y-auto ${linked ? 'max-h-40' : 'flex-1 min-h-0'}`}
            style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)' }}
            data-testid="imported-properties"
          >
            {props.d.edited.label ? (
              <div className="contents">
                <dt className="text-text-tertiary truncate">{t('imported.editLabel')}</dt>
                <dd className="text-text-primary break-words">{origin.label}{traceOf('label')}</dd>
              </div>
            ) : null}
            {props.d.edited.kind ? (
              <div className="contents">
                <dt className="text-text-tertiary truncate">{t('imported.editTag')}</dt>
                <dd className="text-text-primary break-words">{origin.kind ?? ''}{traceOf('kind')}</dd>
              </div>
            ) : null}
            {props.d.source || props.d.edited.source ? (
              <div className="contents">
                <dt className="text-text-tertiary truncate">{t('imported.source')}</dt>
                <dd className="text-text-primary break-words" data-testid="imported-source">{props.d.source}{traceOf('source')}</dd>
              </div>
            ) : null}
            {props.d.notes || props.d.edited.notes ? (
              <div className="contents">
                <dt className="text-text-tertiary truncate">{t('imported.notes')}</dt>
                <dd className="text-text-primary break-words whitespace-pre-line">{props.d.notes}{traceOf('notes')}</dd>
              </div>
            ) : null}
            {props.d.t !== null || props.d.edited.t ? (
              <div className="contents">
                <dt className="text-text-tertiary truncate">{t('imported.date')}</dt>
                {/* To the second, in ZN's time: as the links' dates, to read them together */}
                <dd className="text-text-primary tabular-nums" data-testid="imported-date">{props.d.t !== null ? when(props.d.t, props.d.tDay) : ''}{traceOf('t')}</dd>
              </div>
            ) : null}
            {props.d.geo || props.d.edited.geo ? (
              <div className="contents">
                <dt className="text-text-tertiary truncate">{t('imported.position')}</dt>
                <dd className="min-w-0">
                  {/* The elements at this place: a query on the DataLake, as a place clicked on the map */}
                  {props.d.geo ? (
                    <button
                      onClick={() => samePlace(props.d.geo!)}
                      className="text-left text-text-primary hover:text-accent hover:underline"
                      title={t('imported.sameValue')}
                      data-testid="imported-same-place"
                    >
                      {`${props.d.geo.lat.toFixed(5)}, ${props.d.geo.lng.toFixed(5)}`}
                    </button>
                  ) : null}
                  {traceOf('geo')}
                </dd>
              </div>
            ) : null}
            {Object.entries(props.d.properties ?? {}).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-text-tertiary truncate" title={k}>{k}</dt>
                <dd className="min-w-0">
                  {/* The elements sharing this value: a query on the DataLake */}
                  <button
                    onClick={() => sameValue(k, v)}
                    className="text-left text-text-primary break-words hover:text-accent hover:underline"
                    title={t('imported.sameValue')}
                    data-testid="imported-same-value"
                  >
                    {shownValue(v)}
                  </button>
                  {traceOf(`properties.${k}`)}
                </dd>
              </div>
            ))}
            {/* Properties removed by hand: their value of origin */}
            {Object.keys(props.d.edited)
              .filter((f) => f.startsWith('properties.') && !(f.slice('properties.'.length) in (props.d.properties ?? {})))
              .map((f) => (
                <div key={f} className="contents">
                  <dt className="text-text-tertiary truncate line-through" title={f.slice('properties.'.length)}>{f.slice('properties.'.length)}</dt>
                  <dd className="min-w-0">{traceOf(f)}</dd>
                </div>
              ))}
          </dl>
        ) : null}
        {linked ? (
        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-border-default text-xs text-text-secondary" data-testid="imported-period">
          <span>{t('imported.period')}</span>
          {exact ? (
            <span className="text-text-primary tabular-nums" data-testid="imported-period-exact">
              {linkDateText({ at: new Date(exact[0]), end: new Date(exact[1]) }, i18n.language)}
            </span>
          ) : (
            <>
              <input type="date" aria-label={t('imported.periodFrom')} value={fromDay} onChange={(e) => setFromDay(e.target.value)} data-testid="imported-from"
                className="px-1 py-0.5 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent" />
              <span>–</span>
              <input type="date" aria-label={t('imported.periodTo')} value={toDay} onChange={(e) => setToDay(e.target.value)} data-testid="imported-to"
                className="px-1 py-0.5 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent" />
            </>
          )}
          {period ? (
            <button onClick={() => { setFromDay(''); setToDay(''); }} className="ml-auto text-xs text-text-tertiary hover:text-text-secondary" data-testid="imported-all-time">
              {t('imported.allTime')}
            </button>
          ) : null}
        </div>
        ) : null}
        {shownHistogram ? <LinksChart h={shownHistogram} name={origin.label} locale={i18n.language} /> : null}
        {linked ? (
          <div className="border-b border-border-default">
            <button
              onClick={toggleNear}
              aria-expanded={nearShown !== null}
              className="flex items-center gap-1 w-full px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-secondary"
              data-testid="imported-near-toggle"
            >
              {nearShown ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {t('imported.near')}
            </button>
            {nearShown?.list ? (
              <>
                {nearShown.list.length > 0 ? (
                  <div className="flex items-center gap-2 px-3 pb-1">
                    <button
                      onClick={() => void addNear()}
                      disabled={nearBusy || nearChecked.size === 0}
                      className="ml-auto px-2 py-0.5 text-xs font-medium rounded border border-border-default bg-bg-primary text-text-primary hover:bg-bg-tertiary disabled:opacity-40"
                      data-testid="imported-near-add"
                    >
                      {t('imported.zoneAdd', { count: nearChecked.size })}
                    </button>
                  </div>
                ) : null}
                {nearNote ? <p className="px-3 pb-1 text-xs text-text-secondary" data-testid="imported-near-note">{nearNote}</p> : null}
                <ul className="pb-1 max-h-48 overflow-y-auto" data-testid="imported-near">
                  {nearShown.list.length === 0 ? <li className="px-3 py-1 text-xs text-text-tertiary">{t('imported.noContacts')}</li> : null}
                  {nearShown.list.map((x) => (
                    <li key={x.id} className="flex items-start gap-2 px-3 py-1 hover:bg-bg-secondary" data-testid="imported-near-item">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={nearChecked.has(x.id)}
                        disabled={inGraph.has(x.id)}
                        aria-label={x.label}
                        onChange={() => setNearChecked((prev) => {
                          const next = new Set(prev);
                          if (next.has(x.id)) next.delete(x.id);
                          else next.add(x.id);
                          return next;
                        })}
                      />
                      <button onClick={() => open(x, 'element')} className="min-w-0 flex-1 text-left">
                        <span className="block text-sm text-text-primary truncate hover:underline">{x.label}</span>
                        <span className="block text-xs text-text-tertiary">
                          {t('imported.nearCommon', { count: x.common })}
                          {inGraph.has(x.id) ? ` · ${t('imported.inGraph')}` : ''}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}
        {linked ? (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-default min-h-9">
          <label className="flex items-center gap-1.5 text-xs text-text-secondary">
            <input
              type="checkbox"
              checked={allChecked}
              disabled={all.length === 0}
              onChange={() => setChecked(allChecked ? new Set() : new Set(all.map((c) => c.id)))}
            />
            {t('imported.selectAll')}
          </label>
          {/* The add, in words: the + of the header alone went unseen */}
          <button
            onClick={() => void add()}
            disabled={busy || !shown || (originInGraph && checked.size === 0)}
            className="ml-auto px-2 py-0.5 text-xs font-medium rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40"
            title={t('imported.addHint')}
            data-testid="imported-add-checked"
          >
            {originInGraph
              ? checked.size === 0 ? t('imported.inGraph') : t('imported.zoneAdd', { count: checked.size })
              : checked.size === 0 ? t('imported.addOne') : t('imported.add', { count: checked.size })}
          </button>
        </div>
        ) : null}
        {note ? <p className="px-3 py-1.5 text-xs text-text-secondary border-b border-border-default" data-testid="imported-note">{note}</p> : null}
        {(() => {
          // Links unfolded with an end not among the contacts listed (past CONTACTS_SHOWN, or out of the period)
          if (!linked || !shown || contactLinks?.links == null || !contactLinks.key.startsWith(`${origin.id}|`)) return null;
          const other = contactLinks.key.slice(origin.id.length + 1);
          if (all.some((c) => c.id === other)) return null;
          const names = { [origin.id]: origin.label, [other]: contactLinks.otherLabel ?? other };
          return (
            <div className="px-3 py-2 border-b border-border-default" data-testid="imported-links-with">
              <p className="text-xs text-text-secondary">{t('imported.linksWith', { name: contactLinks.otherLabel ?? other })}</p>
              <ul className="mt-1 space-y-1 border-l border-border-default pl-2" data-testid="imported-contact-links">
                {contactLinks.links.map((l) => (
                  <ImportedLinkItem key={l.id} link={l} originId={origin.id} names={names} focused={contactLinks.focus === l.id} actions={<DataLakeRowActions lake={dossierId} rowType="link" row={actionRowOfLink(l)} />} inGraph={linkInGraph(l, linksInGraph)} onAdd={() => addLink(l)} onOver={(label) => openOver(l, label)} />
                ))}
              </ul>
            </div>
          );
        })()}
        {linked && shown && all.length === 0 ? <p className="text-center py-8 px-4 text-sm text-text-tertiary">{t('imported.noContacts')}</p> : null}
        {linked && all.length > 0 ? (
        <div className="flex-1 min-h-0 overflow-y-auto" data-testid="imported-contacts">
          {/* The table's head stays in place while its rows scroll */}
          <div className="sticky top-0 z-10 grid items-center gap-x-2 px-3 py-1 border-b border-border-default bg-bg-secondary text-[11px] text-text-tertiary" style={cols}>
            <span />
            {head('label', t('imported.colLinked'), t('imported.colLinkedHint'))}
            {head('out', t('imported.colOut'), t('imported.colOutHint', { name: origin.label }), 'text-right')}
            {head('in', t('imported.colIn'), t('imported.colInHint', { name: origin.label }), 'text-right')}
            <span className="truncate" title={t('imported.colTypesHint')}>{t('imported.colTypes')}</span>
            {head('last', t('imported.colPeriod'), t('imported.colPeriodHint'), 'text-right')}
          </div>
          <ul className="divide-y divide-border-default">
          {sorted.map((c) => {
            const isOpen = contactLinks?.key === `${origin.id}|${c.id}`;
            const typed = shownTypes?.get(c.id);
            const typesText = typed === undefined ? '' : typed.names.length > 0 ? `${typed.names.join(', ')}${typed.partial ? ' …' : ''}` : typed.partial ? '…' : '–';
            const typesTitle = typed === undefined ? undefined : typed.partial
              ? (typed.names.length > 0 ? `${typed.names.join(', ')}\n${t('imported.typesPartial')}` : t('imported.typesUnread'))
              : typed.names.join(', ');
            return (
            <li key={c.id} className={isOpen ? 'bg-bg-secondary' : ''} data-testid="imported-contact">
              <div
                className="grid items-center gap-x-2 px-3 py-1.5 cursor-pointer hover:bg-bg-secondary"
                style={cols}
                onClick={() => toggleLinks(c)}
                title={t('imported.showLinks')}
              >
                <input
                  type="checkbox"
                  checked={checked.has(c.id)}
                  aria-label={c.label}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() =>
                    setChecked((prev) => {
                      const next = new Set(prev);
                      if (next.has(c.id)) next.delete(c.id);
                      else next.add(c.id);
                      return next;
                    })
                  }
                />
                <span className="flex items-center gap-0.5 min-w-0">
                  <button
                    className="shrink-0 p-0.5 -ml-1 rounded text-text-tertiary hover:bg-bg-tertiary hover:text-text-secondary"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleLinks(c);
                    }}
                    aria-label={t('imported.showLinks')}
                    aria-expanded={isOpen}
                    data-testid="imported-contact-links-toggle"
                  >
                    {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                  <span className="min-w-0 flex flex-col">
                    <button
                      className="min-w-0 text-left text-sm text-text-primary hover:underline truncate"
                      onClick={(e) => {
                        e.stopPropagation();
                        open({ id: c.id, label: c.label, kind: null }, 'element');
                      }}
                      title={t('imported.openLinked', { name: c.label })}
                      data-testid="imported-contact-open"
                    >
                      {c.label}
                    </button>
                    {/* Under the name, which keeps the width */}
                    {inGraph.has(c.id) ? <span className="text-[11px] leading-tight text-text-tertiary truncate">{t('imported.inGraph')}</span> : null}
                  </span>
                </span>
                <span className={`text-right text-xs tabular-nums ${c.out.count > 0 ? 'text-text-primary' : 'text-text-tertiary'}`} data-testid="imported-contact-out">{c.out.count > 0 ? c.out.count.toLocaleString(i18n.language) : '–'}</span>
                <span className={`text-right text-xs tabular-nums ${c.in.count > 0 ? 'text-text-primary' : 'text-text-tertiary'}`} data-testid="imported-contact-in">{c.in.count > 0 ? c.in.count.toLocaleString(i18n.language) : '–'}</span>
                <span className="text-xs text-text-secondary truncate" title={typesTitle} data-testid="imported-contact-types" data-partial={typed?.partial ? '1' : undefined}>{typesText}</span>
                <span
                  className="text-right text-[11px] text-text-tertiary tabular-nums truncate"
                  title={c.first ? `${date(c.first)} – ${date(c.last)}` : t('imported.undated')}
                >
                  {spanOf(c)}
                </span>
              </div>
              {isOpen && contactLinks?.links ? (
                <ul className="ml-7 mr-3 mb-2 space-y-1 border-l border-border-default pl-2" data-testid="imported-contact-links">
                  {contactLinks.links.map((l) => (
                    <ImportedLinkItem key={l.id} link={l} originId={origin.id} names={{ [origin.id]: origin.label, [c.id]: c.label }} focused={contactLinks.focus === l.id} actions={<DataLakeRowActions lake={dossierId} rowType="link" row={actionRowOfLink(l)} />} inGraph={linkInGraph(l, linksInGraph)} onAdd={() => addLink(l)} onOver={(label) => openOver(l, label)} />
                  ))}
                  {c.count > contactLinks.links.length ? <li className="text-xs text-text-tertiary">{t('imported.linksMore', { count: c.count - contactLinks.links.length, formatted: (c.count - contactLinks.links.length).toLocaleString(i18n.language) })}</li> : null}
                </ul>
              ) : null}
            </li>
            );
          })}
          </ul>
        </div>
        ) : null}
      </div>
    );
  }

  // Search
  const list = query !== '' && hits?.query === query ? hits.list : null;
  const filters = query !== '' && hits?.query === query ? hits.filters : [];
  const linkHits = query !== '' && hits?.query === query ? hits.links : [];
  // A link found: one end opened, its links with the other unfolded on this one
  const openLink = (h: ImportedLinkHit) => useImportedFocus.getState().open(h.from, h.to.id, { id: h.link.id, otherLabel: h.to.label });
  if (lakeCorrupt) {
    return (
      <div className="flex flex-col items-center gap-2 px-3 py-4 text-center" data-testid="imported-corrupt">
        <span className="text-sm text-error">{t('dossier.recovery.lakeUnreadable', { ns: 'pages' })}</span>
        <LakeRecoverLink lake={dossierId} />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full" data-testid="imported-panel">
      <div className="px-3 py-2 border-b border-border-default space-y-1.5">
        <div className="flex items-center gap-1">
          <div className="relative flex-1">
            <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-tertiary" />
            <input
              data-testid="imported-search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('imported.searchPlaceholder')}
              className="w-full pl-6 pr-2 py-1 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
            />
          </div>
          {shared ? null : <button
            onClick={() => setEmptying(true)}
            disabled={emptying || emptyBusy}
            className="p-1 rounded text-text-tertiary hover:text-error hover:bg-bg-secondary disabled:opacity-40"
            title={t('imported.empty')}
            aria-label={t('imported.empty')}
            data-testid="imported-empty"
          >
            <Trash2 size={14} />
          </button>}
        </div>
        <DataLakeDeleteModal
          isOpen={emptying}
          title={t('imported.empty')}
          message={t('imported.emptyConfirm', { formatted: total.elements.toLocaleString(i18n.language) })}
          confirmLabel={t('imported.emptyGo')}
          progress={emptyBusy ? t('imported.emptying') : null}
          onConfirm={() => void emptyNow()}
          onClose={() => setEmptying(false)}
        />
      </div>
      {zone ? <ImportedZoneSection dossierId={dossierId} zone={zone} query={query} inGraph={inGraph} onOpen={open} /> : null}
      {!zone && pickedPoints ? <ImportedPickSection dossierId={dossierId} points={pickedPoints} inGraph={inGraph} onOpen={open} withSearch={query !== ''} /> : null}
      {!zone && failed ? <p className="px-3 py-1.5 text-xs text-error border-b border-border-default" data-testid="imported-failed">{failed}</p> : null}
      {!zone && filters.length > 0 ? (
        <p className="px-3 py-1.5 text-xs text-text-secondary border-b border-border-default" data-testid="imported-filters">
          {t('imported.filtered', { filters: filters.map((f) => t('imported.filter', { word: f.word, fields: f.fields.join(', ') })).join(' ; ') })}
        </p>
      ) : null}
      {!zone && list !== null && list.length === 0 && linkHits.length === 0 ? <p className="text-center py-8 px-4 text-sm text-text-tertiary">{t('imported.noResult')}</p> : null}
      {zone ? null : (
      <>
      {(list && list.length > 0) || linkHits.length > 0 ? (() => {
        const free = (list ?? []).filter((h) => !inGraph.has(h.id));
        const allPicked = free.length > 0 && free.slice(0, ADD_LIMIT).every((h) => picked.has(h.id));
        return (
          <>
            <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-default min-h-9">
              <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                <input
                  type="checkbox"
                  checked={allPicked}
                  disabled={free.length === 0}
                  onChange={() => setPicked(allPicked ? new Set() : new Set(free.slice(0, ADD_LIMIT).map((h) => h.id)))}
                  data-testid="imported-hits-all"
                />
                {t('imported.selectAll')}
              </label>
              <button
                onClick={() => void addPicked()}
                disabled={adding || toAdd.size === 0 || toAdd.size > ADD_LIMIT}
                className="ml-auto px-2 py-0.5 text-xs font-medium rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40"
                title={pickedLinks.size > 0 ? t('imported.addLinksHint') : undefined}
                data-testid="imported-hits-add"
              >
                {t('imported.zoneAdd', { count: toAdd.size })}
              </button>
            </div>
            {toAdd.size > ADD_LIMIT ? <p className="px-3 py-1.5 text-xs text-warning border-b border-border-default">{t('imported.zoneAddLimit', { max: ADD_LIMIT })}</p> : null}
            {pickNote ? <p className="px-3 py-1.5 text-xs text-text-secondary border-b border-border-default" data-testid="imported-hits-note">{pickNote}</p> : null}
          </>
        );
      })() : null}
      <div className="flex-1 overflow-y-auto">
      {linkHits.length > 0 && list && list.length > 0 ? <p className="px-3 py-1 text-xs font-semibold text-text-secondary bg-bg-secondary border-b border-border-default" data-testid="imported-group-elements">{t('imported.groupElements')}</p> : null}
      <ul className="divide-y divide-border-default">
        {(list ?? []).map((hit) => {
          const isOpen = unfolded.has(hit.id);
          const d = unfolded.get(hit.id);
          return (
            <li key={hit.id}>
              <div className="flex items-center hover:bg-bg-secondary">
                <button
                  onClick={() => toggleHit(hit.id)}
                  aria-expanded={isOpen}
                  aria-label={t(isOpen ? 'imported.fold' : 'imported.unfold')}
                  data-testid="imported-hit-toggle"
                  className="self-stretch pl-2 pr-1 text-text-tertiary hover:text-text-primary"
                >
                  {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                <input
                  type="checkbox"
                  checked={picked.has(hit.id)}
                  disabled={inGraph.has(hit.id)}
                  onChange={() => togglePick(hit.id)}
                  aria-label={hit.label}
                  data-testid="imported-hit-check"
                  className="ml-1"
                />
                <button data-testid="imported-hit" onClick={() => open(hit)} className="flex-1 min-w-0 text-left pl-1 pr-3 py-2">
                  <TagDot tag={hit.kind} />
                  <span className="text-sm text-text-primary">{hit.label}</span>
                  {inGraph.has(hit.id) ? <span className="ml-2 text-xs text-text-tertiary">{t('imported.inGraph')}</span> : null}
                </button>
                <span className="pr-2"><DataLakeRowActions lake={dossierId} rowType="element" id={hit.id} /></span>
              </div>
              {isOpen ? (
                <dl className="pl-7 pr-3 pb-2 grid gap-x-3 gap-y-0.5 text-xs" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)' }} data-testid="imported-hit-properties">
                  {d === null || d === undefined ? (
                    <dd className="col-span-2 text-text-tertiary">…</dd>
                  ) : (
                    Object.entries(d.properties ?? {}).map(([k, v]) => (
                      <div key={k} className="contents">
                        <dt className="text-text-tertiary truncate" title={k}>{k}</dt>
                        <dd className="min-w-0">
                          <button
                            onClick={() => sameValue(k, v)}
                            className="text-left text-text-primary break-words line-clamp-3 hover:text-accent hover:underline"
                            title={`${typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)}\n${t('imported.sameValue')}`}
                          >
                            {shownValue(v)}
                          </button>
                        </dd>
                      </div>
                    ))
                  )}
                </dl>
              ) : null}
            </li>
          );
        })}
      </ul>
      {linkHits.length > 0 ? (
        <>
          <p className="px-3 py-1 text-xs font-semibold text-text-secondary bg-bg-secondary border-y border-border-default" data-testid="imported-group-links">{t('imported.groupLinks')}</p>
          <ul className="divide-y divide-border-default" data-testid="imported-link-hits">
            {linkHits.map((h) => (
              <li key={h.link.id} className="flex items-start hover:bg-bg-secondary">
                <input
                  type="checkbox"
                  checked={pickedLinks.has(h.link.id)}
                  disabled={inGraph.has(h.from.id) && inGraph.has(h.to.id)}
                  onChange={() => togglePickLink(h)}
                  aria-label={`${h.from.label} → ${h.to.label}`}
                  title={t('imported.addLinksHint')}
                  data-testid="imported-link-hit-check"
                  className="mt-2.5 ml-3"
                />
                <button data-testid="imported-link-hit" onClick={() => openLink(h)} className="flex-1 min-w-0 text-left pl-2 pr-3 py-2">
                  <span className="block text-sm text-text-primary truncate">
                    {h.from.label} {'→'} {h.to.label}
                  </span>
                  <span className="block text-xs text-text-tertiary break-words">
                    {[h.link.at ? date(h.link.at) : null, h.link.label ?? h.link.type].filter(Boolean).join(' · ')}
                  </span>
                  {h.excerpt ? <span className="block text-xs text-text-secondary break-words line-clamp-2" data-testid="imported-link-hit-excerpt">{h.excerpt}</span> : null}
                </button>
                <span className="pr-2 pt-2"><DataLakeRowActions lake={dossierId} rowType="link" row={actionRowOfLink(h.link)} /></span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      </div>
      </>
      )}
    </div>
  );
}
