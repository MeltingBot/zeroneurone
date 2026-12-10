import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Code2, Download, Folder, Info, Merge, Shapes, Link2, Trash2, Upload } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { IconButton } from '../components/common';
import { DataLakeTable } from '../components/datalake/DataLakeTable';
import { DataLakeTagBars } from '../components/datalake/DataLakeTagBars';
import { DataLakeProfile } from '../components/datalake/DataLakeProfile';
import { DataLakeInfo } from '../components/datalake/DataLakeInfo';
import { LakeQueryPanel } from '../components/datalake/LakeQueryPanel';
import { DataLakeSidePanel } from '../components/datalake/DataLakeSidePanel';
import { useQueryStore } from '../stores/queryStore';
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

const LIST = '/?tab=datalakes';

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
  // A read refused as damaged: the recovery takes the place of the table
  const [corrupt, setCorrupt] = useState<string | null>(null);
  const onCorrupt = useCallback(() => setCorrupt(id), [id]);
  const [tagState, setTagState] = useState<{ id: string; tag: string | null }>({ id, tag: null });
  const tag = tagState.id === id ? tagState.tag : null;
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
  // A tag chosen ends the query: it would replace the tag
  const setTag = (next: string | null) => {
    if (next !== null && asked) leaveQuery();
    setTagState({ id, tag: next });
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
        <div className="flex items-center gap-2 min-w-0">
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
        <div className="flex items-center gap-1 shrink-0">
          {actions.busy ? <span className="text-xs text-text-secondary mr-1" role="status" aria-live="polite">{actions.busy}</span> : null}
          <IconButton onClick={() => actions.pickFile({ id: lake.id, name: lake.name })} disabled={!idle} data-testid="referential-reimport" aria-label={t('modals:referentials.reimport')} title={t('modals:referentials.reimport')}>
            <Download size={16} />
          </IconButton>
          <IconButton onClick={() => actions.openExport(lake)} disabled={!idle} data-testid="referential-export" aria-label={t('modals:referentialArchive.export')} title={t('modals:referentialArchive.export')}>
            <Upload size={16} />
          </IconButton>
          <IconButton onClick={() => actions.openMerge(lake)} disabled={!idle || (rows?.length ?? 0) < 2} data-testid="referential-merge" aria-label={t('modals:referentialMerge.merge')} title={t('modals:referentialMerge.merge')}>
            <Merge size={16} />
          </IconButton>
          <IconButton onClick={() => actions.openDelete(lake)} disabled={!idle} data-testid="referential-delete" aria-label={t('modals:referentialArchive.delete')} title={t('modals:referentialArchive.delete')}>
            <Trash2 size={16} />
          </IconButton>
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
          ) : (
            <DataLakeTable id={id} version={version} tag={tag} onTag={setTag} total={lake.elements} tagTotal={tag === null ? undefined : statistics.stats?.tags?.find((x) => x.tag === tag)?.count} onCorrupt={onCorrupt} query={query} onLeaveQuery={leaveQuery} />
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
          <p className="flex flex-wrap items-center gap-x-4 gap-y-0.5 px-3 py-2 border-b border-border-default text-sm text-text-secondary">
            <Count icon={Shapes} label={t('modals:referentials.elements')} value={count(lake.elements)} testId="referential-elements-count" />
            <Count icon={Link2} label={t('modals:referentials.links')} value={count(lake.links)} testId="referential-links-count" />
            <Count icon={Folder} label={t('modals:referentials.dossiers')} value={count(lake.dossiers)} testId="referential-dossiers-count" />
          </p>
          <DataLakeInfo id={id} version={version} statistics={statistics} />
          {corrupt === id ? null : (
            <>
              <DataLakeTagBars stats={statistics.stats} tag={tag} onTag={setTag} />
              <DataLakeProfile stats={statistics.stats} />
            </>
          )}
          {list.length > 0 ? (
            <SideSection title={t('modals:referentials.dossiers')}>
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
    </div>
  );
}
