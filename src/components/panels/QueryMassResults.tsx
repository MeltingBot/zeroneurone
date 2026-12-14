import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDossierStore, useUIStore } from '../../stores';
import { withLakeBase } from '../../db/storageSelect';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import { dossierMassChanged, useDossierMass } from '../../hooks/useDossierMass';
import { ChartBar, Pencil, Timer, Trash2 } from 'lucide-react';
import { formatElapsed } from '../../utils/formatDuration';
import { DataLakeBulkEditModal } from './DataLakeBulkEditModal';
import { saveBulkEdit } from '../../services/dataLakeEditHistory';
import type { BulkEdit } from '../../services/dataLakeEdit';
import { deleteFromDataLake, emptyDataLake } from '../../services/dataLakeEmpty';
import { useImportedZone } from '../../services/importedZone';
import { useTabStore } from '../../stores/tabStore';
import { DataLakeDeleteModal } from './DataLakeDeleteModal';
import { rowOf, type DataLakeRow } from '../../services/dataLakeRows';
import { useImportedFocus } from '../../services/importedFocus';
import { copiedIds, type ImportedHit } from '../../services/importedPromotion';
import { targetOfLake } from '../../utils/dataLakeTarget';
import { useMassQuery } from '../../services/massQuery';
import { graphName, graphNodesOf } from '../../services/query/ndb/importedRun';
import type { IndexNeed } from '../../services/query/ndb/imported';
import { shareMatchText } from './shareMatchText';
import { ImportedRowList } from './ImportedRowList';
import { QueryMassLinks } from './QueryMassLinks';
import { QueryMassGroups } from './QueryMassGroups';
import { LINKS_LIMIT } from '../../services/query/ndb/importedLinks';
import { LakeRecoverLink } from '../common/LakeRecoverLink';

/**
 * The answer of a query on the imported mass (massQuery.ts), in the query
 * panel while the DataLake is open: what the query reads, what it needs (an
 * index to build, a scan, both on the user's click), how many it found, then
 * the elements found, read page by page, to add to the graph.
 */

const PAGE_ROWS = 200;

const SECONDARY = 'px-2 py-1 text-xs font-medium rounded border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary disabled:opacity-40';

/** A field as the user wrote it: the property, without the engine's path */
const fieldOf = (path: string) => (path.startsWith('properties.') ? path.slice('properties.'.length) : path);
const fieldsOf = (needs: readonly IndexNeed[]) => [...new Set(needs.map((n) => fieldOf(n.path)))].join(', ');

/**
 * `dossierId`: the key of the DataLake queried (lakeKey), the dossier's id or a referential's key; `shared`, a
 * referential's: its rows are listed, added to the graph and corrected, not deleted (their copies in other
 * dossiers would lose their row). `bare`: on the DataLake's own page, where the table lists the rows found: the
 * state of the run, the count and the grouping only (nothing to add to a graph, correct or delete from here).
 */
export function QueryMassResults({ dossierId, shared = false, bare = false }: { dossierId: string; shared?: boolean; bare?: boolean }) {
  const { t, i18n } = useTranslation('panels');
  const fmt = (n: number) => n.toLocaleString(i18n.language);
  const mass = useDossierMass(dossierId);
  const q = useMassQuery();
  const elements = useDossierStore((s) => s.elements);
  // The copies of this DataLake only: a referential's rows and the dossier's may share ids
  const inGraph = useMemo(() => copiedIds(elements, targetOfLake(dossierId)), [elements, dossierId]);

  // The elements found, read from the base page by page
  const [rows, setRows] = useState<{ key: string; rows: DataLakeRow[] } | null>(null);
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const listKey = q.key ?? '';
  const shown = rows !== null && rows.key === listKey ? rows.rows : null;
  const answered = q.phase === 'done' || (q.phase === 'scanning' && q.ids.length > 0);

  // SHARES CONTACT: the labels of the contacts and anchors of the rows shown, read from the base
  const [matchLabels, setMatchLabels] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    const matches = q.shareMatches;
    if (!matches || !shown) return;
    const wanted = [...new Set(shown.flatMap((r) => (matches.get(r.id) ?? []).flatMap((m) => [m.contact, m.anchor])))].filter((id) => !matchLabels.has(id));
    if (wanted.length === 0) return;
    let cancelled = false;
    void withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, wanted))
      .then((docs) => {
        if (cancelled || !docs) return;
        setMatchLabels((prev) => {
          const next = new Map(prev);
          wanted.forEach((id, i) => next.set(id, typeof docs[i]?.label === 'string' ? (docs[i]!.label as string) : id));
          return next;
        });
      })
      .catch((err) => console.warn('[ZN] Labels of SHARES CONTACT matches not read', err));
    return () => {
      cancelled = true;
    };
  }, [q.shareMatches, shown, dossierId, matchLabels]);
  const matchDetail = q.shareMatches
    ? (r: DataLakeRow) => {
        const m = q.shareMatches!.get(r.id);
        if (!m || m.length === 0) return r.geo ? `${r.geo.lat.toFixed(5)}, ${r.geo.lng.toFixed(5)}` : '';
        return shareMatchText(m, r.label, (id) => matchLabels.get(id) ?? id, t, i18n.language);
      }
    : undefined;

  // The elements found deleted from the DataLake, once confirmed in a modal (irreversible; the graph keeps its copies)
  const [deleting, setDeleting] = useState<{ key: string; progress: string | null } | null>(null);
  const confirming = deleting !== null && deleting.key === listKey;
  // The elements found corrected the same way, once confirmed in a modal (one undo step); their ids read first
  const [editing, setEditing] = useState<{ key: string; ids: string[] | null; copies: number; progress: string | null } | null>(null);
  const editOpen = editing !== null && editing.key === listKey;
  // The elements found grouped by a field (QueryMassGroups), while asked
  const [grouping, setGrouping] = useState(false);
  const openEdit = async () => {
    const key = listKey;
    setEditing({ key, ids: null, copies: 0, progress: null });
    try {
      const ids = await useMassQuery.getState().allFoundIds();
      if (ids === null) throw new Error('ids');
      let copies = 0;
      for (const id of ids) if (inGraph.has(id)) copies++;
      setEditing((prev) => (prev && prev.key === key ? { ...prev, ids, copies } : prev));
    } catch (err) {
      setEditing(null);
      setFailed(t('imported.readFailed', { message: err instanceof Error ? err.message : String(err) }));
    }
  };
  const editFound = async (op: BulkEdit, copy: boolean) => {
    const ids = editing?.ids;
    if (!ids) return;
    const progress = (done: number) => t('query.mass.editing', { done: fmt(done), total: fmt(ids.length) });
    setEditing((prev) => (prev ? { ...prev, progress: progress(0) } : prev));
    try {
      await saveBulkEdit(dossierId, ids, op, copy, (done) => setEditing((prev) => (prev ? { ...prev, progress: progress(done) } : prev)));
      setEditing(null);
    } catch (err) {
      setEditing(null);
      setFailed(t('imported.readFailed', { message: err instanceof Error ? err.message : String(err) }));
    }
  };

  const deleteFound = async () => {
    const total = q.total ?? 0;
    setDeleting({ key: listKey, progress: t('query.mass.deleting', { done: fmt(0), total: fmt(total) }) });
    try {
      if (mass && total >= mass.elements) {
        // Every element of the DataLake: emptied at once
        await withLakeBase(dossierId, (base) => emptyDataLake(base));
        useImportedZone.getState().close();
        useMassQuery.getState().clear();
        useTabStore.getState().setDataLake(null);
      } else {
        const ids = await useMassQuery.getState().allFoundIds();
        if (ids === null) throw new Error('ids');
        await withLakeBase(dossierId, (base) =>
          deleteFromDataLake(base, ids, (done, all) => setDeleting({ key: listKey, progress: t('query.mass.deleting', { done: fmt(done), total: fmt(all) }) })));
      }
      setDeleting(null);
      // The size of the DataLake read again, the query planned again (now nothing)
      dossierMassChanged(dossierId);
    } catch (err) {
      setDeleting(null);
      setFailed(t('imported.readFailed', { message: err instanceof Error ? err.message : String(err) }));
    }
  };

  /** One page of the elements found, from `from` */
  const readPage = useCallback(async (ids: readonly string[], from: number) => {
    const docs = await withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, ids.slice(from, from + PAGE_ROWS)));
    return (docs ?? []).filter((d): d is NonNullable<typeof d> => d !== null).map(rowOf);
  }, [dossierId]);
  const readFailed = useCallback((err: unknown) => t('imported.readFailed', { message: err instanceof Error ? err.message : String(err) }), [t]);

  // The next page, asked for
  const readMore = async (key: string, ids: readonly string[], from: number) => {
    setReading(true);
    try {
      const page = await readPage(ids, from);
      // Added only where the list ends: a page asked twice (a click again, « select all » before the
      // list rendered) is not listed twice
      setRows((prev) => (prev === null || prev.key !== key ? { key, rows: page } : prev.rows.length === from ? { key, rows: [...prev.rows, ...page] } : prev));
      setFailed(null);
    } catch (err) {
      setFailed(readFailed(err));
    } finally {
      setReading(false);
    }
  };

  // A new answer: its first page read once (a scan continued keeps the rows read). Read once per
  // answer, failed or not: a refused read (a damaged DataLake) is said, never asked again in a loop.
  const firstAsked = useRef<string | null>(null);
  const [firstFailed, setFirstFailed] = useState<string | null>(null);
  const firstMissing = shown === null || (shown.length === 0 && q.ids.length > 0);
  const firstReading = !bare && answered && q.links === null && firstMissing && q.key !== null && firstFailed !== q.key;
  useEffect(() => {
    // Planned again (the DataLake changed): its first page read again
    if (q.key === null) firstAsked.current = null;
    if (bare || !answered || q.links !== null || !firstMissing || q.key === null || firstAsked.current === q.key) return;
    const key = q.key;
    firstAsked.current = key;
    readPage(q.ids, 0).then(
      (page) => {
        setRows({ key, rows: page });
        setFailed(null);
        setFirstFailed(null);
      },
      (err: unknown) => {
        setFailed(readFailed(err));
        setFirstFailed(key);
      },
    );
  }, [bare, answered, q.links, q.key, q.ids, firstMissing, readPage, readFailed]);

  const openRow = (hit: ImportedHit) => {
    // « Back » from it reopens the query and its results
    useImportedFocus.getState().open(hit, undefined, undefined, 'query');
    useUIStore.getState().setSidePanelTab('imported');
  };

  if (q.phase === 'idle' || q.phase === 'incomplete') return null;
  const scanNext = q.scan !== null && q.scan.next !== null;
  const canScan = q.scan === null && (q.phase === 'scanOnly' || q.phase === 'noIndex');
  const fields = (items: readonly { field: string }[]) => [...new Set(items.map((x) => x.field).filter((f) => f !== ''))].join(', ');
  const unknown = q.scanOnly.filter((x) => x.reason === 'unknownKey');
  const indexing = q.phase === 'needsIndex' || q.phase === 'building';
  const busy = q.phase === 'planning' || q.phase === 'running';
  // The graph predicates of the query, named in their messages
  const graphWhat = q.ast ? [...new Set(graphNodesOf(q.ast).map(graphName))].join(', ') || 'WITHIN' : 'WITHIN';

  return (
    <div className="flex flex-col flex-1 min-h-0 border-t border-border-default" data-testid="query-mass">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs text-text-secondary border-b border-border-default bg-bg-secondary min-h-9">
        {busy ? <span>{t('query.mass.running')}</span> : null}
        {indexing ? <span data-testid="query-mass-indexing">{t('query.mass.building', { fields: fieldsOf(q.missing) })}</span> : null}
        {q.phase === 'refused' && q.refused.some((x) => x.reason !== 'within' && x.reason !== 'via') ? (
          <span className="text-warning" data-testid="query-mass-refused">{t('query.mass.refused', { fields: fields(q.refused.filter((x) => x.reason !== 'within' && x.reason !== 'via')) })}</span>
        ) : null}
        {q.phase === 'refused' && q.refused.some((x) => x.reason === 'via') ? (
          <span className="text-warning" data-testid="query-mass-refused-via">{t('query.mass.viaRefused', { fields: fields(q.refused.filter((x) => x.reason === 'via')) })}</span>
        ) : null}
        {q.phase === 'refused' && q.linksOver ? (
          <span className="text-warning" data-testid="query-mass-links-over">
            {t('dataLakeTimeline.narrow', { ns: 'pages', count: LINKS_LIMIT + 1, formatted: `> ${fmt(LINKS_LIMIT)}`, limit: fmt(LINKS_LIMIT) })}
          </span>
        ) : null}
        {q.phase === 'refused' && q.withinReached !== null ? (
          <span className="text-warning" data-testid="query-mass-within-large">
            {t(q.withinReached.unit === 'pairs' ? 'query.mass.pathPairs' : q.withinReached.unit === 'starts' ? 'query.mass.graphStarts' : 'query.mass.withinLarge', { what: q.withinReached.what, reached: fmt(q.withinReached.reached), max: fmt(q.withinReached.max) })}
          </span>
        ) : null}
        {q.phase === 'refused' && q.refused.some((x) => x.reason === 'within') ? (
          <span className="text-warning" data-testid="query-mass-refused-within">{t('query.mass.withinRefused', { what: graphWhat, fields: fields(q.refused.filter((x) => x.reason === 'within')) })}</span>
        ) : null}
        {unknown.length > 0 && q.phase === 'scanOnly' ? <span data-testid="query-mass-scanonly">{t('query.mass.unknownField', { fields: fields(unknown) })}</span> : null}
        {canScan ? (
          <button className={SECONDARY} onClick={() => void q.scanMore()} title={t('query.mass.scanHint')} data-testid="query-mass-scan">
            {t('query.mass.scan')}
          </button>
        ) : null}
        {q.scan !== null ? (
          <span data-testid="query-mass-scan-progress">
            {t('query.mass.scanned', { read: fmt(q.scan.read), total: mass ? fmt(mass.elements) : '…' })}
          </span>
        ) : null}
        {q.phase === 'scanning' ? (
          <button className={SECONDARY} onClick={() => q.stopScan()} data-testid="query-mass-stop">
            {t('query.mass.stop')}
          </button>
        ) : null}
        {scanNext && q.phase !== 'scanning' ? (
          <button className={SECONDARY} onClick={() => void q.scanMore()} data-testid="query-mass-continue">
            {t('query.mass.continue')}
          </button>
        ) : null}
        {q.phase === 'failed' ? <span className="text-error" data-testid="query-mass-failed">{t('query.mass.failed', { message: q.error ?? '' })}</span> : null}
        {q.phase === 'failed' ? <LakeRecoverLink lake={dossierId} shared={shared} /> : null}
        {failed ? <span className="text-error" data-testid="imported-failed">{failed}</span> : null}
        {/* Every element found, read to the end, all kept: they may go */}
        {q.phase === 'done' && q.links === null && !scanNext && q.total !== null && q.total > 0 && (q.total <= q.ids.length || q.served === 'indexes') ? (
          <button
            className={`p-1 rounded hover:text-text-primary hover:bg-bg-tertiary ${grouping ? 'text-text-primary bg-bg-tertiary' : 'text-text-tertiary'}`}
            onClick={() => setGrouping((v) => !v)}
            title={t('query.mass.group')}
            aria-label={t('query.mass.group')}
            aria-pressed={grouping}
            data-testid="query-mass-group-toggle"
          >
            <ChartBar size={13} />
          </button>
        ) : null}
        {!bare && q.phase === 'done' && q.links === null && !scanNext && q.total !== null && q.total > 0 && (q.total <= q.ids.length || q.served === 'indexes') ? (
          <button
            className="p-1 rounded text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary"
            onClick={() => void openEdit()}
            title={t('query.mass.edit')}
            aria-label={t('query.mass.edit')}
            data-testid="query-mass-edit"
          >
            <Pencil size={13} />
          </button>
        ) : null}
        {!bare && !shared && q.phase === 'done' && q.links === null && !scanNext && q.total !== null && q.total > 0 && (q.total <= q.ids.length || q.served === 'indexes') ? (
          <button
            className="p-1 rounded text-text-tertiary hover:text-error hover:bg-bg-tertiary"
            onClick={() => setDeleting({ key: listKey, progress: null })}
            title={t('query.mass.delete')}
            aria-label={t('query.mass.delete')}
            data-testid="query-mass-delete"
          >
            <Trash2 size={13} />
          </button>
        ) : null}
        {answered && q.total !== null ? (
          <span className="ml-auto shrink-0 font-medium text-text-primary" data-testid="query-mass-count">
            {t(scanNext || q.linksPartial ? 'query.mass.foundSoFar' : 'query.mass.found', { formatted: fmt(q.total) })}
            {q.total > (q.links?.length ?? q.ids.length) ? ` · ${t('query.mass.kept', { kept: fmt(q.links?.length ?? q.ids.length) })}` : ''}
          </span>
        ) : null}
        {answered && q.total !== null && q.ms !== null ? (
          <span className="shrink-0 flex items-center gap-1 text-text-secondary tabular-nums" title={t('query.mass.duration')} data-testid="query-mass-duration">
            <Timer size={12} aria-hidden="true" />
            <span className="sr-only">{t('query.mass.duration')}</span>
            {formatElapsed(q.ms, i18n.language)}
          </span>
        ) : null}
      </div>
      {grouping && q.phase === 'done' && q.links === null && !scanNext && q.total !== null && q.total > 0 && (q.total <= q.ids.length || q.served === 'indexes') ? (
        <QueryMassGroups dossierId={dossierId} />
      ) : null}
      <DataLakeBulkEditModal
        isOpen={editOpen}
        count={fmt(editing?.ids?.length ?? q.total ?? 0)}
        copies={editing?.copies ?? 0}
        progress={editing?.ids ? editing.progress : t('query.mass.editReading')}
        onConfirm={(op, copy) => void editFound(op, copy)}
        onClose={() => setEditing(null)}
      />
      <DataLakeDeleteModal
        isOpen={confirming}
        title={t('query.mass.delete')}
        message={t('query.mass.deleteConfirm', { formatted: fmt(q.total ?? 0) })}
        confirmLabel={t('query.mass.deleteGo')}
        progress={deleting?.progress ?? null}
        onConfirm={() => void deleteFound()}
        onClose={() => setDeleting(null)}
      />

      {!bare && answered && q.links !== null ? <QueryMassLinks dossierId={dossierId} listKey={listKey} links={q.links} inGraph={inGraph} /> : null}
      {!bare && answered && q.links === null ? (
        <ImportedRowList
          lake={dossierId}
          testId="query-mass"
          listKey={listKey}
          rows={shown ?? []}
          loaded={shown !== null || failed !== null}
          more={shown !== null && shown.length < q.ids.length ? () => readMore(listKey, q.ids, shown.length) : null}
          reading={reading || firstReading}
          empty={failed || scanNext ? null : t('query.mass.empty')}
          inGraph={inGraph}
          onOpen={openRow}
          detail={matchDetail}
        />
      ) : null}
    </div>
  );
}
