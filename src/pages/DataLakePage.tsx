import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Code2, Download, Folder, Info, Map as MapIcon, Merge, Network, Shapes, Link2, Table2, Tags, Trash2, Upload } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { AccordionMemory, IconButton } from '../components/common';
import { HeaderUtilities } from '../components/common/HeaderUtilities';
import { TagSetManagerModal } from '../components/modals';
import { DataLakeTable } from '../components/datalake/DataLakeTable';
import { DataLakeTagBars } from '../components/datalake/DataLakeTagBars';
import { DataLakeProfile } from '../components/datalake/DataLakeProfile';
import { DataLakeInfo } from '../components/datalake/DataLakeInfo';
import { LakeQueryPanel } from '../components/datalake/LakeQueryPanel';
import { DataLakeSidePanel } from '../components/datalake/DataLakeSidePanel';
import { DataLakeMap } from '../components/datalake/DataLakeMap';
import { DataLakeGraph } from '../components/datalake/DataLakeGraph';
import { DataLakeSelection } from '../components/datalake/DataLakeSelection';
import { useLakeView } from '../components/datalake/useLakeView';
import { LakeBusy } from '../components/datalake/LakeBusy';
import { useImportedFocus } from '../services/importedFocus';
import { useImportedZone } from '../services/importedZone';
import { useDossierMass, useDossierMassCounts } from '../hooks/useDossierMass';
import type { ImportedHit } from '../services/importedPromotion';
import { useQueryStore } from '../stores/queryStore';
import { useTagSetStore } from '../stores/tagSetStore';
import { holdReferentialBase } from '../db/storageSelect';
import { useMassQuery } from '../services/massQuery';
import { lakeKey } from '../utils/dataLakeTarget';
import { useDataLakeStats } from '../components/datalake/useDataLakeStats';
import { SideSection } from '../components/datalake/SideSection';
import { ReferentialRecovery } from '../components/modals/ReferentialRecovery';
import { DataLakeActions } from '../components/datalake/DataLakeActions';
import { useDataLakeActions } from '../hooks/useDataLakeActions';
import { useDiscreetMode } from '../hooks/useDiscreetMode';
import { REFERENTIALS_CHANGED, useReferentials } from '../hooks/useReferentials';
import { referentialUses, type ReferentialUse } from '../services/referentialArchive';
import { TAGS_SHOWN_MAX } from '../services/dataLakeTagFilter';
import type { LakeStats } from '../db/lakeStatsDoc';

const LIST = '/?tab=datalakes';
/** No tag: every row. */
const NO_TAGS: readonly string[] = [];

/** The rows of these tags, when the statistics count each of them (undefined otherwise). */
function tagsTotal(stats: LakeStats | null | undefined, tags: readonly string[]): number | undefined {
  if (tags.length === 0) return undefined;
  let n = 0;
  for (const tag of tags) {
    const found = stats?.tags?.find((x) => x.tag === tag);
    if (!found) return undefined;
    n += found.count;
  }
  return n;
}

function Count({ icon: Icon, label, value, testId }: { icon: LucideIcon; label: string; value: string; testId: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap" title={label}>
      <Icon size={14} aria-hidden="true" />
      <span className="sr-only">{label}</span>
      <span className="tabular-nums" data-testid={testId}>{value}</span>
    </span>
  );
}

/**
 * The page of a DataLake shared by the dossiers (`/datalake/:id`): its name edited in place, its actions, its
 * rows in a table over the full width (paged, searchable, limited to a tag), and a narrow column with its
 * counts, facts, tags, properties and the dossiers using it. No base is held: each reading goes through the pool
 * and releases it (a page is never read whole, nor kept). The
 * page returns to the list when the DataLake is gone (deleted here or elsewhere), to its target when merged away.
 */
export function DataLakePage() {
  const { id = '' } = useParams<{ id: string }>();
  const { t } = useTranslation(['modals', 'pages', 'panels']);
  const navigate = useNavigate();
  const [discreet] = useDiscreetMode();
  // The DataLake of this page is gone and the page already goes elsewhere (its target): the list must not take over
  const leaving = useRef<string | null>(null);
  const actions = useDataLakeActions({
    onGone: (gone, into) => {
      if (gone !== id) return;
      leaving.current = id;
      navigate(into ? `/datalake/${into}` : LIST, { replace: true });
    },
  });
  const { rows, reload } = useReferentials();
  const lake = rows?.find((r) => r.id === id) ?? null;
  const [draft, setDraft] = useState<{ value: string; base: string } | null>(null);
  const [kept, setKept] = useState(0);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  // A read refused as damaged: the recovery takes the place of the table
  const [corrupt, setCorrupt] = useState<string | null>(null);
  const onCorrupt = useCallback(() => setCorrupt(id), [id]);
  const [tagState, setTagState] = useState<{ id: string; tags: readonly string[] }>({ id, tags: NO_TAGS });
  const tags = tagState.id === id ? tagState.tags : NO_TAGS;
  // The side panel's tabs, as a dossier's: Detail (the DataLake's figures) and Query. The query panel, once
  // opened, stays mounted (its query lives on under the Detail tab); the query it holds answers in the table
  const [sideTab, setSideTab] = useState<'detail' | 'query'>('detail');
  const [queryOpen, setQueryOpen] = useState(false);
  const showTab = (tab: string) => {
    if (tab === 'query') setQueryOpen(true);
    setSideTab(tab === 'query' ? 'query' : 'detail');
  };
  const mass = useMassQuery();
  const lakeId = lakeKey('', { kind: 'referential', id });
  const asked = queryOpen && mass.dossierId === lakeId && mass.ast !== null && mass.phase !== 'idle' && mass.phase !== 'incomplete';
  const answered = asked && mass.phase === 'done';
  const query = asked
    ? {
        ids: answered ? (mass.links === null ? mass.ids : []) : undefined,
        key: `${mass.key}|${mass.ids.length}|${mass.total}|${answered}`,
        partial: answered && mass.links === null && ((mass.total ?? 0) > mass.ids.length || (mass.scan !== null && mass.scan.next !== null)),
      }
    : null;
  const leaveQuery = useCallback(() => useQueryStore.getState().clear(), []);
  // The TagSets give the tags' colours (map, graph, tags): read here, outside a dossier
  useEffect(() => {
    if (!useTagSetStore.getState().isLoaded) void useTagSetStore.getState().load();
  }, []);
  // Table, map or graph in place of the table; the map only when rows are placed on it, the graph when there are rows (kept on this device)
  // The graph needs the row count only (stats, no pass); the count of rows on the map is read (a pass over the geographic index) for the map alone
  // The base kept open while the page is shown: no reopening (seconds on a large DataLake) after a pause
  useEffect(() => holdReferentialBase(id), [id]);
  const [chosenView, setView] = useLakeView();
  // The base's own count once read (deletions do not reach the registry), the registry's until then
  const counts = useDossierMassCounts(lakeId);
  const rowCount = counts === null ? 0 : counts?.elements ?? lake?.elements ?? 0;
  const mappable = counts?.geo ?? false;
  // The exact count, known only once read (the map view): undefined before, which the extent's upper bound (`mappable`) stands for
  const exactPlaced = useDossierMass(chosenView === 'map' ? lakeId : undefined)?.geo;
  // While it is read, the extent stands for it: the map stays shown (no switch to the table and back)
  const placed = exactPlaced ?? (mappable ? 1 : 0);
  // The counts not read yet (the base opening): the view chosen stays, the table is not shown in between
  const view = chosenView === 'map' && (placed > 0 || counts === undefined) ? 'map' : chosenView === 'graph' && rowCount > 0 ? 'graph' : 'table';
  // A row opened in the Detail tab (a point or a table row clicked): its card in place of the DataLake's figures, kept from one view to another
  const [cardState, setCardState] = useState<{ id: string; hit: ImportedHit } | null>(null);
  const card = cardState?.id === id ? cardState.hit : null;
  const cardRef = useRef(card);
  useEffect(() => {
    cardRef.current = card;
  });
  // Another view with a card open: the map or graph opens on its row, ringed, close enough to click it
  const chooseView = (next: 'table' | 'map' | 'graph') => {
    if (card && next !== 'table') useImportedFocus.setState({ current: card.id, flyTo: next === 'graph' ? card.id : null });
    setView(next);
  };
  // A place clicked, or on the graph a rectangle drawn (Shift + drag): the rows listed
  const place = useImportedZone((s) => (view !== 'table' && s.zone?.dossierId === lakeId && (s.zone.kind === 'place' || s.zone.kind === 'box') ? s.zone : null));
  const showCard = useCallback((hit: ImportedHit | null) => {
    setCardState(hit ? { id, hit } : null);
    useImportedFocus.getState().setCurrent(hit?.id ?? null);
  }, [id]);
  // A point clicked on the map asks for its row (importedFocus.ts); rows drawn on top of each other open their list
  useEffect(() => {
    if (view === 'table') return;
    const take = (hit: ImportedHit | null) => {
      if (!hit) return;
      const focus = useImportedFocus.getState();
      focus.taken();
      focus.flown();
      // A single point clicked: its card alone, the place listed before gone
      const zone = useImportedZone.getState();
      if (zone.zone?.kind === 'place' || zone.zone?.kind === 'box') zone.close();
      showCard(hit);
      setSideTab('detail');
    };
    take(useImportedFocus.getState().hit);
    const stopFocus = useImportedFocus.subscribe((st, prev) => {
      if (st.hit !== prev.hit) take(st.hit);
    });
    const stopZone = useImportedZone.subscribe((st, prev) => {
      // Another place clicked: its list, in place of the card opened from the one before
      if (st.zone !== prev.zone && (st.zone?.kind === 'place' || st.zone?.kind === 'box')) {
        showCard(null);
        setSideTab('detail');
      }
    });
    return () => {
      stopFocus();
      stopZone();
    };
  }, [view, showCard]);
  // The map or graph left: the place listed goes (drawn in its own space), the ring only without a card
  useEffect(() => {
    if (view === 'table') return;
    return () => {
      useImportedFocus.setState(cardRef.current ? { hit: null } : { hit: null, current: null, flyTo: null });
      useImportedZone.getState().close();
    };
  }, [view]);
  // Another DataLake (or the page left): nothing of this one kept
  useEffect(() => () => {
    useImportedFocus.setState({ hit: null, current: null, flyTo: null });
    useImportedZone.getState().close();
  }, [id]);
  // A tag chosen ends the query: it would replace the tags
  const setTags = (next: readonly string[]) => {
    if (next.length > 0 && asked) leaveQuery();
    setTagState({ id, tags: next.length === 0 ? NO_TAGS : [...new Set(next)].slice(0, TAGS_SHOWN_MAX) });
  };
  // Bumped by every change of the referentials: the page reads the base again even when the counts are equal
  const [changes, setChanges] = useState(0);
  const cancelled = useRef(false);
  useEffect(() => {
    const bump = () => setChanges((c) => c + 1);
    window.addEventListener(REFERENTIALS_CHANGED, bump);
    return () => window.removeEventListener(REFERENTIALS_CHANGED, bump);
  }, []);
  const [uses, setUses] = useState<{ id: string; list: ReferentialUse[] } | null>(null);

  // Gone: deleted in another tab, or its id never existed
  const absent = rows !== null && lake === null;
  useEffect(() => {
    if (absent && leaving.current !== id) navigate(LIST, { replace: true });
  }, [absent, navigate, id]);

  // The dossiers using it: read again when the list changes (Dexie only: no base opened)
  const usesVersion = rows === null ? null : `${lake?.dossiers ?? ''}:${rows.length}`;
  useEffect(() => {
    if (usesVersion === null) return;
    let alive = true;
    referentialUses(id).then(
      (list) => { if (alive) setUses({ id, list }); },
      (err: unknown) => console.warn('[ZN] DataLake uses not read', err),
    );
    return () => { alive = false; };
  }, [id, usesVersion]);

  // Its counts, and what changed since: the statistics are read again with them (none while the lake is not known)
  const version = `${lake?.elements ?? ''}:${lake?.links ?? ''}:${kept}:${changes}`;
  const statistics = useDataLakeStats(lake ? id : '', version, onCorrupt);

  if (!lake) return <div className="h-screen bg-bg-secondary" data-testid="datalake-page" />;

  const idle = actions.busy === null;
  const count = (n: number | undefined) => (n === undefined ? '–' : actions.num(n));
  const list = uses?.id === id ? uses.list : [];
  // The typed name stays shown until the list holds the new one (the draft is bound to the name it edits)
  const typed = draft && draft.base === lake.name ? draft.value : null;
  const commit = () => {
    const value = typed;
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(null);
      return;
    }
    if (value === null) return;
    void actions.rename(lake, value).then((done) => {
      if (!done) setDraft(null);
    });
  };

  return (
    <div className="h-screen flex flex-col bg-bg-secondary" data-testid="datalake-page">
      <header className="h-10 flex items-center justify-between px-3 border-b border-border-default bg-bg-primary gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <IconButton onClick={() => navigate(LIST)} data-testid="datalake-back" aria-label={t('modals:referentials.backToList')} title={t('modals:referentials.backToList')}>
            <ArrowLeft size={16} />
          </IconButton>
          <input
            value={typed ?? lake.name}
            onChange={(e) => setDraft({ value: e.target.value, base: lake.name })}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') {
                cancelled.current = true;
                e.currentTarget.blur();
              }
            }}
            disabled={!idle}
            aria-label={t('modals:rename.renameDataLake')}
            title={t('modals:rename.renameDataLake')}
            className="min-w-0 w-72 max-w-full px-1.5 py-0.5 text-sm font-semibold text-text-primary bg-transparent border border-transparent rounded hover:border-border-default focus:border-accent focus:bg-bg-primary outline-none"
            data-testid="datalake-title"
          />
        </div>
        {/* View switcher, as a dossier's */}
        <div className="flex items-center gap-0.5 px-1 py-0.5 bg-bg-secondary rounded shrink-0" role="group">
          {([
            { mode: 'graph' as const, icon: Network, label: t('modals:referentials.viewGraph'), disabled: rowCount === 0 },
            { mode: 'map' as const, icon: MapIcon, label: t('modals:referentials.viewMap'), disabled: !mappable || exactPlaced === 0 },
            { mode: 'table' as const, icon: Table2, label: t('modals:referentials.viewTable'), disabled: false },
          ]).map((option) => {
            const Icon = option.icon;
            const isActive = view === option.mode;
            return (
              <button
                key={option.mode}
                type="button"
                onClick={() => chooseView(option.mode)}
                disabled={option.disabled}
                aria-pressed={isActive}
                data-testid={`datalake-view-${option.mode}`}
                className={`flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                  isActive ? 'bg-bg-primary text-text-primary shadow-sm font-medium' : 'text-text-secondary hover:text-text-primary'
                }`}
                title={option.disabled && option.mode === 'map' ? t('modals:referentials.viewMapNone') : option.label}
              >
                <Icon size={14} />
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>
        <LakeBusy id={id} />

        <div className="flex items-center gap-0.5 shrink-0 flex-1 justify-end">
          {actions.busy ? <span className="text-xs text-text-secondary mr-1" role="status" aria-live="polite">{actions.busy}</span> : null}
          <button type="button" onClick={() => actions.pickFile({ id: lake.id, name: lake.name })} disabled={!idle} data-testid="referential-reimport" aria-label={t('modals:referentials.reimport')} title={t('modals:referentials.reimport')} className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded disabled:opacity-40 disabled:cursor-not-allowed">
            <Download size={14} />
          </button>
          <button type="button" onClick={() => actions.openExport(lake)} disabled={!idle} data-testid="referential-export" aria-label={t('modals:referentialArchive.export')} title={t('modals:referentialArchive.export')} className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded disabled:opacity-40 disabled:cursor-not-allowed">
            <Upload size={14} />
          </button>
          <button type="button" onClick={() => actions.openMerge(lake)} disabled={!idle || (rows?.length ?? 0) < 2} data-testid="referential-merge" aria-label={t('modals:referentialMerge.merge')} title={t('modals:referentialMerge.merge')} className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded disabled:opacity-40 disabled:cursor-not-allowed">
            <Merge size={14} />
          </button>
          <button type="button" onClick={() => actions.openDelete(lake)} disabled={!idle} data-testid="referential-delete" aria-label={t('modals:referentialArchive.delete')} title={t('modals:referentialArchive.delete')} className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded disabled:opacity-40 disabled:cursor-not-allowed">
            <Trash2 size={14} />
          </button>
          <button type="button" onClick={() => setTagManagerOpen(true)} data-testid="datalake-tag-manager" aria-label={t('pages:home.manageTags')} title={t('pages:home.manageTags')} className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded">
            <Tags size={14} />
          </button>
          <HeaderUtilities />
        </div>
      </header>

      <main className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          {corrupt === id ? (
            <div className="p-3 overflow-auto bg-bg-primary h-full">
              <ReferentialRecovery
                id={id}
                onKept={() => {
                  setCorrupt(null);
                  setKept((k) => k + 1);
                  reload();
                }}
              />
            </div>
          ) : view === 'map' ? (
            // A query replaces the tag, as in the table; the map only asks whether rows are placed (the exact count, read later, does not redraw it)
            <DataLakeMap key={id} lake={lakeId} geoCount={placed > 0 ? 1 : 0} tags={asked ? NO_TAGS : tags} focus={card?.id ?? null} />
          ) : view === 'graph' ? (
            <DataLakeGraph key={id} lake={lakeId} tags={asked ? NO_TAGS : tags} onTags={setTags} />
          ) : (
            <DataLakeTable id={id} version={version} tags={tags} onTags={setTags} total={lake.elements} tagTotal={tagsTotal(statistics.stats, tags)} onCorrupt={onCorrupt} query={query} onLeaveQuery={leaveQuery}
              pinned={card?.id ?? null}
              onOpen={(row) => {
                showCard({ id: row.id, label: row.label, kind: row.kind ?? null });
                setSideTab('detail');
              }}
            />
          )}
        </div>
        <DataLakeSidePanel
          active={sideTab}
          onActive={showTab}
          tabs={[
            {
              id: 'detail',
              label: t('panels:tabs.detail'),
              icon: Info,
              content: (
                <div className="flex-1 min-h-0 overflow-auto" data-testid="datalake-detail">
                <AccordionMemory scope="datalake">
          {card || place ? (
            <DataLakeSelection
              lake={lakeId}
              name={lake.name}
              place={place}
              card={card}
              onCard={showCard}
              onClose={() => {
                showCard(null);
                useImportedZone.getState().close();
              }}
            />
          ) : (
          <>
          <p className="flex flex-wrap items-center gap-x-4 gap-y-0.5 px-3 py-2 border-b border-border-default text-sm text-text-secondary">
            <Count icon={Shapes} label={t('modals:referentials.elements')} value={count(lake.elements)} testId="referential-elements-count" />
            <Count icon={Link2} label={t('modals:referentials.links')} value={count(lake.links)} testId="referential-links-count" />
            <Count icon={Folder} label={t('modals:referentials.dossiers')} value={count(lake.dossiers)} testId="referential-dossiers-count" />
          </p>
          <DataLakeInfo id={id} version={version} statistics={statistics} />
          {corrupt === id ? null : (
            <>
              <DataLakeTagBars stats={statistics.stats} tags={tags} onTags={setTags} />
              <DataLakeProfile stats={statistics.stats} />
            </>
          )}
          {list.length > 0 ? (
            <SideSection id="dossiers" title={t('modals:referentials.dossiers')} icon={<Folder size={12} />}>
              <ul className="text-sm space-y-0.5" data-testid="datalake-uses">
                {list.map((u) => (
                  <li key={u.dossierId} className="flex items-baseline gap-2">
                    {discreet && u.hidden ? (
                      <>
                        <Link to={`/dossier/${u.dossierId}`} aria-label={t('pages:home.discreet.hiddenDossier')} className="block h-3 w-28 bg-bg-tertiary border border-border-default rounded" data-testid="datalake-use-link" data-redacted="true" />
                        <span className="text-xs text-text-tertiary tabular-nums ml-auto">{actions.num(u.copies)}</span>
                      </>
                    ) : (
                      <>
                        <Link to={`/dossier/${u.dossierId}`} className="text-accent hover:underline truncate" data-testid="datalake-use-link">{u.name}</Link>
                        <span className="text-xs text-text-tertiary tabular-nums ml-auto" title={t('modals:referentialArchive.deleteUse', { name: u.name, count: u.copies })}>{actions.num(u.copies)}</span>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </SideSection>
          ) : null}
          </>
          )}
                </AccordionMemory>
                </div>
              ),
            },
            {
              id: 'query',
              label: t('panels:tabs.query'),
              icon: Code2,
              badge: asked,
              keepMounted: true,
              content: queryOpen ? <LakeQueryPanel id={id} /> : null,
            },
          ]}
        />
      </main>

      <DataLakeActions actions={actions} />
      <TagSetManagerModal isOpen={tagManagerOpen} onClose={() => setTagManagerOpen(false)} usedTags={statistics.stats?.tags?.map((x) => x.tag)} />
    </div>
  );
}
