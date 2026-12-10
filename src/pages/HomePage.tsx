import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, FolderOpen, Download, Tags, Home, Info, HardDrive, BookOpen, Search, X, ChevronDown, Lock, Archive, GraduationCap, Check, EyeOff, Eye, LayoutGrid, List } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Layout, Button, EmptyState, LanguageSwitcher, DropdownPortal } from '../components/common';
import { DossierCard, DossierRow, LandingSection } from '../components/home';
import { HomeTabs } from '../components/home/HomeTabs';
import { DataLakesTab } from '../components/home/DataLakesTab';
import { DataLakeActions } from '../components/datalake/DataLakeActions';
import { NewDataLakeModal } from '../components/datalake/NewDataLakeModal';
import { useDataLakeActions } from '../hooks/useDataLakeActions';
import { useHomeTab } from '../hooks/useHomeTab';
import { useHomeView } from '../hooks/useHomeView';
import { useReferentials } from '../hooks/useReferentials';
import { useDiscreetMode } from '../hooks/useDiscreetMode';
import { filterDossiers, isListedFavorite, isRedacted, sortDossiers, visibleTags } from '../utils/discreetRedaction';
import {
  CreateDossierModal,
  ConfirmDeleteModal,
  RenameModal,
  ImportModal,
  TagSetManagerModal,
  AboutModal,
  StorageModal,
  StorageMoveModal,
  StorageMoveButton,
  LocalStorageDisclaimerModal,
  hasAcknowledgedLocalStorage,
  DossierTagsModal,
  EncryptionModal,
} from '../components/modals';
import { useEncryptionStore } from '../stores/encryptionStore';
import { EncryptionUnfinishedNotice } from '../components/modals/EncryptionUnfinishedNotice';
import { useDossierStore, useViewStore, useTutorialStore, useSyncStore, toast } from '../stores';
import { syncService } from '../services/syncService';
import { storageErrorText } from '../utils/storageErrorText';
import { dossiersInOldStorage } from '../db/storageSelect';
import { useStorageMove } from '../stores/storageMoveStore';
import type { DossierId } from '../types';
import { usePlugins } from '../plugins/usePlugins';
import { importService } from '../services/importService';
import { buildSampleZipFile } from '../components/onboarding/sampleDossier';
import { WriteLockBanner } from '../components/common/WriteLockBanner';
import { useShallow } from 'zustand/react/shallow';
import { useThemeToggle } from '../components/common/useThemeToggle';
import { useDossierMass } from '../hooks/useDossierMass';
import { exportDossierZip, exportReady, type DeleteExportState } from '../services/dossierZipExport';
import { DeleteExportChoice } from '../components/home/DeleteExportChoice';

type ViewMode = 'landing' | 'list';
type SortMode = 'updated' | 'created' | 'name';

// Remembers the onboarding example dossier so repeated clicks open it
// instead of creating duplicates.
const EXAMPLE_ID_KEY = 'zeroneurone:onboarding-example-id';

export function HomePage() {
  const { t, i18n } = useTranslation('pages');
  const navigate = useNavigate();
  const {
    dossiers,
    isLoading,
    loadDossiers,
    createDossier,
    updateDossier,
    deleteDossier,
    setDossierHiddenInDiscreet,
  } = useDossierStore(useShallow((s) => ({ setDossierHiddenInDiscreet: s.setDossierHiddenInDiscreet, dossiers: s.dossiers, isLoading: s.isLoading, loadDossiers: s.loadDossiers, createDossier: s.createDossier, updateDossier: s.updateDossier, deleteDossier: s.deleteDossier })));

  // Dossiers still in the former storage: a marker and a move on their cards
  const storageVersion = useStorageMove((s) => s.version);
  const askStorageMove = useStorageMove((s) => s.ask);
  const [oldStorage, setOldStorage] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    dossiersInOldStorage().then(
      (ids) => { if (!cancelled) setOldStorage(new Set(ids)); },
      (err) => console.warn('[HomePage] Former storage not read', err),
    );
    return () => { cancelled = true; };
  }, [dossiers, storageVersion]);
  const moveStorage = useCallback((id: string) => askStorageMove({ dossierId: id as DossierId }), [askStorageMove]);

  const { Icon: ThemeIcon, labelKey: themeLabelKey, toggle: toggleThemeMode } = useThemeToggle();
  const tutorialActive = useTutorialStore((s) => s.active);
  const suggestedTutorialName = useTutorialStore((s) => s.suggestedDossierName);
  const homePlugins = usePlugins('home:actions');
  const bannerPlugins = usePlugins('home:banner');

  const [viewMode, setViewMode] = useState<ViewMode | null>(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isTagSetModalOpen, setIsTagSetModalOpen] = useState(false);
  const [isAboutModalOpen, setIsAboutModalOpen] = useState(false);
  const [isStorageModalOpen, setIsStorageModalOpen] = useState(false);
  const [isNewDataLakeOpen, setIsNewDataLakeOpen] = useState(false);
  const [tab, setTab] = useHomeTab();
  const [homeView, setHomeView] = useHomeView();
  // Counted for the tab; the DataLakes tab reads its own list
  const { rows: lakeRows } = useReferentials();
  const lakeActions = useDataLakeActions();
  const [isEncryptionModalOpen, setIsEncryptionModalOpen] = useState(false);
  const { isEnabled: isEncryptionEnabled } = useEncryptionStore(useShallow((s) => ({ isEnabled: s.isEnabled })));
  const [isDisclaimerModalOpen, setIsDisclaimerModalOpen] = useState(false);
  const [creatingExample, setCreatingExample] = useState(false);
  const [pendingExample, setPendingExample] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [tagsTarget, setTagsTarget] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [sortMode, setSortMode] = useState<SortMode>('updated');
  const [discreet, toggleDiscreet] = useDiscreetMode();
  const [isTagFilterOpen, setIsTagFilterOpen] = useState(false);
  const tagFilterButtonRef = useRef<HTMLButtonElement>(null);
  const closeTagFilter = useCallback(() => setIsTagFilterOpen(false), []);
  const [showArchived, setShowArchived] = useState(false);

  // Back from a dossier by the browser's history, not its Home button: its connection is still open, and
  // its storage with it, which keeps the dossier from every other tab. Closed as the Home button does; a
  // shared session is left to its own leave warning.
  useEffect(() => {
    if (syncService.getDossierId() !== null && useSyncStore.getState().mode !== 'shared') void syncService.close();
  }, []);

  // Tags used across dossiers (in discreet mode, those of the hidden dossiers only are left out)
  const allTags = useMemo(() => visibleTags(dossiers, discreet), [dossiers, discreet]);
  // A selected tag no longer listed (discreet mode turned on) filters no more
  const activeTags = useMemo(() => selectedTags.filter((tag) => allTags.includes(tag)), [selectedTags, allTags]);

  // Handle opening create modal with disclaimer check
  const handleOpenCreateModal = () => {
    if (hasAcknowledgedLocalStorage()) {
      setIsCreateModalOpen(true);
    } else {
      setIsDisclaimerModalOpen(true);
    }
  };

  // Create the sample dossier (onboarding) and open it
  const runExample = useCallback(async () => {
    // Don't duplicate: if the example dossier still exists, just open it.
    const existingId = localStorage.getItem(EXAMPLE_ID_KEY);
    if (existingId && useDossierStore.getState().dossiers.some((d) => d.id === existingId)) {
      // Always re-center the demo when opened from onboarding, even if a
      // viewport was saved from a previous visit.
      useViewStore.getState().requestFitView();
      navigate(`/dossier/${existingId}`);
      return;
    }
    if (existingId) localStorage.removeItem(EXAMPLE_ID_KEY); // stale → recreate

    setCreatingExample(true);
    try {
      const name = t('home.onboarding.sampleName');
      const dossier = await createDossier(name, t('home.onboarding.sampleDescription'));
      const file = await buildSampleZipFile({
        name,
        description: t('home.onboarding.sampleDescription'),
        tag: {
          person: t('home.onboarding.tags.person'),
          org: t('home.onboarding.tags.org'),
          place: t('home.onboarding.tags.place'),
          account: t('home.onboarding.tags.account'),
          document: t('home.onboarding.tags.document'),
        },
        link: {
          worksAt: t('home.onboarding.links.worksAt'),
          locatedIn: t('home.onboarding.links.locatedIn'),
          owns: t('home.onboarding.links.owns'),
          contacts: t('home.onboarding.links.contacts'),
          signed: t('home.onboarding.links.signed'),
        },
      });
      const res = await importService.importFromZip(file, dossier.id);
      if (res.success) {
        localStorage.setItem(EXAMPLE_ID_KEY, dossier.id);
        useViewStore.getState().requestFitView();
        navigate(`/dossier/${dossier.id}`);
      } else {
        // Roll back the empty dossier so the user isn't left with a broken one
        await deleteDossier(dossier.id).catch(() => { /* best-effort */ });
        console.warn('[onboarding] sample import failed', res.errors);
      }
    } finally {
      setCreatingExample(false);
    }
  }, [createDossier, deleteDossier, navigate, t]);

  // "Try example" entry point — gated by the storage disclaimer like create
  const handleTryExample = useCallback(() => {
    if (hasAcknowledgedLocalStorage()) {
      runExample();
    } else {
      setPendingExample(true);
      setIsDisclaimerModalOpen(true);
    }
  }, [runExample]);

  // Handle disclaimer acceptance - proceed to the pending action
  const handleDisclaimerAccept = () => {
    setIsDisclaimerModalOpen(false);
    if (pendingExample) {
      setPendingExample(false);
      runExample();
    } else {
      setIsCreateModalOpen(true);
    }
  };

  useEffect(() => {
    loadDossiers();
  }, [loadDossiers]);

  // Set initial view mode based on whether there are dossiers
  useEffect(() => {
    if (!isLoading && viewMode === null) {
      // A link to the DataLakes tab (/?tab=datalakes) opens the list even with no dossier
      setViewMode(dossiers.length > 0 || tab === 'datalakes' ? 'list' : 'landing');
    }
  }, [isLoading, dossiers.length, viewMode, tab]);

  // "/" puts the cursor in the search of the tab shown (not while typing, nor over a window)
  useEffect(() => {
    if (viewMode !== 'list') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el && (el.isContentEditable || el.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]'))) return;
      const search = document.querySelector<HTMLInputElement>('[data-home-search]');
      if (!search) return;
      e.preventDefault();
      search.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewMode]);

  const openDataLakes = () => {
    setTab('datalakes');
    setViewMode('list');
  };

  const handleCreate = async (name: string, description: string) => {
    const dossier = await createDossier(name, description);
    navigate(`/dossier/${dossier.id}`);
  };

  // The DataLake of the dossier about to be deleted (null: none)
  const deleteMass = useDossierMass(deleteTarget ?? undefined);
  // How the export offered first is written: encrypted by default when ZN's own storage is
  const [deleteExport, setDeleteExport] = useState<DeleteExportState>({ encrypted: false, password: '', confirm: '' });
  const openDelete = useCallback((id: string) => {
    setDeleteExport({ encrypted: isEncryptionEnabled, password: '', confirm: '' });
    setDeleteTarget(id);
  }, [isEncryptionEnabled]);

  const handleDelete = async () => {
    if (deleteTarget) {
      try {
        const receipt = await deleteDossier(deleteTarget);
        if (!receipt.ok) toast.warning(t('modals:confirmDelete.purgeIncomplete'), 8000);
      } catch (err) {
        // Open in another tab (its storage held there): refused before anything was deleted
        console.error('[HomePage] Delete:', err);
        toast.error(storageErrorText(err), 8000);
      }
    }
  };

  const handleRename = async (newName: string) => {
    if (renameTarget) {
      await updateDossier(renameTarget, { name: newName });
    }
  };

  const handleToggleFavorite = useCallback(async (id: string) => {
    const inv = dossiers.find((i) => i.id === id);
    if (inv) {
      await updateDossier(id, { isFavorite: !inv.isFavorite });
    }
  }, [dossiers, updateDossier]);

  const handleToggleHidden = useCallback(async (id: string) => {
    const inv = dossiers.find((i) => i.id === id);
    if (inv) {
      await setDossierHiddenInDiscreet(id, !inv.hiddenInDiscreet);
    }
  }, [dossiers, setDossierHiddenInDiscreet]);

  const handleToggleArchive = useCallback(async (id: string) => {
    const inv = dossiers.find((i) => i.id === id);
    if (inv) {
      await updateDossier(id, { isArchived: !inv.isArchived });
    }
  }, [dossiers, updateDossier]);

  const handleSaveTags = useCallback(async (tags: string[]) => {
    if (tagsTarget) {
      await updateDossier(tagsTarget, { tags });
    }
  }, [tagsTarget, updateDossier]);

  const handleTagFilterToggle = useCallback((tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  }, []);

  const clearFilters = useCallback(() => {
    setSearchQuery('');
    setSelectedTags([]);
  }, []);

  const archivedCount = useMemo(
    () => dossiers.filter((d) => d.isArchived).length,
    [dossiers]
  );

  const filteredDossiers = useMemo(() => {
    let result = [...dossiers];

    // Hide archived dossiers unless showArchived is on
    if (!showArchived) {
      result = result.filter((inv) => !inv.isArchived);
    }

    result = filterDossiers(result, discreet, searchQuery, activeTags);
    result = sortDossiers(result, discreet, sortMode);

    return result;
  }, [dossiers, searchQuery, activeTags, sortMode, showArchived, discreet]);

  // Favourites in their own group, ahead of the others (already sorted first); one group without a title
  // while the list holds only one kind
  const dossierGroups = useMemo(() => {
    const favorites = filteredDossiers.filter((d) => isListedFavorite(d, discreet));
    const others = filteredDossiers.filter((d) => !isListedFavorite(d, discreet));
    if (favorites.length === 0 || others.length === 0) return [{ key: 'all', label: null as string | null, items: filteredDossiers }];
    return [
      { key: 'favorites', label: t('home.groups.favorites') as string | null, items: favorites },
      { key: 'others', label: t('home.groups.others') as string | null, items: others },
    ];
  }, [filteredDossiers, discreet, t]);

  // The three dossiers touched last: not archived, not those hidden in discreet mode
  const recentDossiers = useMemo(
    () => dossiers
      .filter((d) => !d.isArchived && !isRedacted(d, discreet))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 3),
    [dossiers, discreet],
  );

  const targetDossier = dossiers.find(
    (inv) => inv.id === (deleteTarget || renameTarget || tagsTarget)
  );

  const hasActiveFilters = searchQuery.trim() !== '' || activeTags.length > 0;

  return (
    <Layout>
      <WriteLockBanner />
      {/* Header - only shown in list view */}
      {viewMode === 'list' && (
        <header className="h-12 flex items-center px-4 border-b border-border-default bg-bg-primary panel-shadow">
          {/* Left — title */}
          <div className="flex items-center gap-3 shrink-0">
            <h1 className="text-sm font-semibold text-text-primary">{t('home.title')}</h1>
            <button
              onClick={() => {
                setTab('dossiers');
                setViewMode('landing');
              }}
              className="p-1.5 hover:bg-bg-tertiary rounded transition-colors"
              title={t('home.backToHome')}
            >
              <Home size={16} className="text-text-secondary" />
            </button>
          </div>

          {/* Center — new + import, of the tab shown */}
          <div className="flex-1 flex items-center justify-center gap-2">
            {tab === 'datalakes' ? (
              <>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setIsNewDataLakeOpen(true)}
                  data-testid="new-datalake"
                >
                  <Plus size={16} />
                  {t('modals:referentials.newTitle')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={lakeActions.pickArchive}
                  disabled={lakeActions.busy !== null}
                  title={t('modals:referentialArchive.importTitle')}
                  data-testid="referential-import"
                >
                  <Download size={16} />
                  {t('home.import')}
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleOpenCreateModal}
                  data-testid="new-dossier"
                  data-tutorial="new-dossier"
                >
                  <Plus size={16} />
                  {t('home.newDossier')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setIsImportModalOpen(true)}
                  data-testid="import-button"
                >
                  <Download size={16} />
                  {t('home.import')}
                </Button>
              </>
            )}
          </div>

          {/* Right — utilities + plugins + language */}
          <div className="flex items-center gap-1 shrink-0">
            {homePlugins.map((Plugin, i) => (
              <Plugin key={i} context="dossiers" />
            ))}
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleThemeMode}
              title={t(`home.${themeLabelKey}`)}
            >
              <ThemeIcon size={16} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => useTutorialStore.getState().start()}
              title={t('tutorial.start')}
            >
              <GraduationCap size={16} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setIsAboutModalOpen(true)}
              title={t('home.about')}
            >
              <Info size={16} />
            </Button>
            <a
              href="https://doc.zeroneurone.com"
              target="_blank"
              rel="noopener noreferrer"
              className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded transition-colors"
              title={t('home.documentation')}
            >
              <BookOpen size={16} />
            </a>
            <span className="w-px h-4 bg-border-default mx-1.5" aria-hidden="true" />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setIsEncryptionModalOpen(true)}
              title={t(isEncryptionEnabled ? 'modals:encryption.statusActive' : 'modals:encryption.statusInactive')}
              data-testid="encryption-settings-button"
            >
              <Lock size={16} className={isEncryptionEnabled ? 'text-success' : undefined} />
            </Button>
            <StorageMoveButton />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setIsStorageModalOpen(true)}
              title={t('home.storage')}
            >
              <HardDrive size={16} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setIsTagSetModalOpen(true)}
              title={t('home.manageTags')}
            >
              <Tags size={16} />
            </Button>
            <span className="w-px h-4 bg-border-default mx-1.5" aria-hidden="true" />
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleDiscreet}
              title={t('home.discreet.mode')}
              aria-label={t('home.discreet.mode')}
              aria-pressed={discreet}
              className={discreet ? 'bg-bg-tertiary text-text-primary' : undefined}
              data-testid="discreet-mode-toggle"
            >
              {discreet ? <EyeOff size={16} /> : <Eye size={16} />}
            </Button>
            <LanguageSwitcher size="md" />
          </div>
        </header>
      )}

      {/* Content */}
      {isLoading || viewMode === null ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="flex flex-col items-center gap-2">
            <div className="w-5 h-5 border-2 border-accent border-t-transparent rounded-full animate-spin" />
            <span className="text-xs text-text-secondary">{t('home.loading')}</span>
          </div>
        </div>
      ) : viewMode === 'landing' ? (
        <LandingSection
          onNewDossier={handleOpenCreateModal}
          onImport={() => setIsImportModalOpen(true)}
          onReferentials={openDataLakes}
          onAbout={() => setIsAboutModalOpen(true)}
          onStorage={() => setIsStorageModalOpen(true)}
          onEncryption={() => setIsEncryptionModalOpen(true)}
          isEncryptionEnabled={isEncryptionEnabled}
          dossierCount={dossiers.length}
          recentDossiers={recentDossiers}
          onViewDossiers={() => setViewMode('list')}
          onTryExample={handleTryExample}
        />
      ) : (
        <main className="flex-1 overflow-y-auto" data-testid="dossier-list">
          {/* Plugin banners */}
          {bannerPlugins.map((Banner, i) => (
            <Banner key={i} />
          ))}
          <div className="p-6 max-w-[1600px] mx-auto">
          <HomeTabs tab={tab} onChange={setTab} counts={{ dossiers: dossiers.length, datalakes: lakeRows?.length ?? null }} />
          {tab === 'datalakes' ? (
            <DataLakesTab actions={lakeActions} />
          ) : dossiers.length === 0 ? (
            <EmptyState
              icon={FolderOpen}
              title={t('home.noDossiers')}
              description={t('home.createFirst')}
              action={
                <div className="flex flex-col items-center gap-3">
                  <Button
                    variant="primary"
                    onClick={handleOpenCreateModal}
                  >
                    <Plus size={16} />
                    {t('home.newDossier')}
                  </Button>
                  <button
                    onClick={handleTryExample}
                    disabled={creatingExample}
                    className="text-xs text-text-tertiary hover:text-text-secondary disabled:opacity-50"
                  >
                    {creatingExample ? t('home.onboarding.creating') : t('home.onboarding.tryExample')}
                  </button>
                </div>
              }
            />
          ) : (
            <div>
              {/* Search and filter bar */}
              <div className="mb-4 space-y-2">
                <div className="flex gap-2">
                  {/* Search input */}
                  <div className="flex-1 relative">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t('home.searchPlaceholder')}
                      aria-label={t('home.searchPlaceholder')}
                      data-home-search=""
                      className="w-full pl-9 pr-8 py-1.5 text-sm border border-border-default rounded bg-bg-primary text-text-primary placeholder:text-text-tertiary"
                    />
                    {searchQuery && (
                      <button
                        onClick={() => setSearchQuery('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-secondary"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>

                  {/* Tag filter dropdown */}
                  {allTags.length > 0 && (
                    <div className="relative">
                      <button
                        ref={tagFilterButtonRef}
                        onClick={() => setIsTagFilterOpen(!isTagFilterOpen)}
                        className={`flex items-center gap-1.5 px-3 py-1.5 text-sm border rounded transition-colors ${
                          activeTags.length > 0
                            ? 'border-accent bg-accent/10 text-accent'
                            : 'border-border-default bg-bg-primary text-text-secondary hover:bg-bg-secondary'
                        }`}
                      >
                        <Tags size={14} />
                        {activeTags.length > 0 ? (
                          <span>{activeTags.length}</span>
                        ) : (
                          <span>{t('home.filterByTag')}</span>
                        )}
                        <ChevronDown size={14} />
                      </button>

                      <DropdownPortal anchorRef={tagFilterButtonRef} isOpen={isTagFilterOpen} onClose={closeTagFilter} className="w-48 py-1">
                            {allTags.map((tag) => (
                              <button
                                key={tag}
                                onClick={() => handleTagFilterToggle(tag)}
                                className={`w-full px-3 py-1.5 text-left text-sm flex items-center justify-between hover:bg-bg-secondary ${
                                  selectedTags.includes(tag) ? 'text-accent' : 'text-text-primary'
                                }`}
                              >
                                <span>{tag}</span>
                                {selectedTags.includes(tag) && <Check size={14} />}
                              </button>
                            ))}
                      </DropdownPortal>
                    </div>
                  )}

                  {/* Sort dropdown */}
                  <select
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as SortMode)}
                    className="px-3 py-1.5 text-sm border border-border-default rounded bg-bg-primary text-text-secondary"
                  >
                    <option value="updated">{t('home.sortUpdated')}</option>
                    <option value="created">{t('home.sortCreated')}</option>
                    <option value="name">{t('home.sortName')}</option>
                  </select>

                  {/* Grid / list */}
                  <div role="group" aria-label={t('home.viewMode')} className="flex border border-border-default rounded overflow-hidden bg-bg-primary">
                    {([['grid', LayoutGrid, 'home.viewGrid'], ['list', List, 'home.viewList']] as const).map(([id, Icon, key], i) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setHomeView(id)}
                        aria-pressed={homeView === id}
                        aria-label={t(key)}
                        title={t(key)}
                        data-testid={`home-view-${id}`}
                        className={`px-2.5 flex items-center justify-center transition-colors ${i > 0 ? 'border-l border-border-default' : ''} ${
                          homeView === id ? 'bg-bg-tertiary text-text-primary' : 'text-text-secondary hover:bg-bg-secondary'
                        }`}
                      >
                        <Icon size={16} />
                      </button>
                    ))}
                  </div>

                  {/* Archive toggle */}
                  {archivedCount > 0 && (
                    <button
                      onClick={() => setShowArchived(!showArchived)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 text-sm border rounded transition-colors ${
                        showArchived
                          ? 'border-accent bg-accent/10 text-accent'
                          : 'border-border-default bg-bg-primary text-text-secondary hover:bg-bg-secondary'
                      }`}
                    >
                      <Archive size={14} />
                      <span>
                        {showArchived ? t('home.hideArchived') : t('home.showArchived', { count: archivedCount })}
                      </span>
                    </button>
                  )}
                </div>

                {/* Active filters display */}
                {hasActiveFilters && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-text-tertiary">{t('home.activeFilters')}:</span>
                    {searchQuery && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs bg-bg-tertiary text-text-secondary rounded">
                        "{searchQuery}"
                        <button onClick={() => setSearchQuery('')} className="hover:text-text-primary">
                          <X size={12} />
                        </button>
                      </span>
                    )}
                    {activeTags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-xs bg-accent/10 text-accent rounded"
                      >
                        {tag}
                        <button onClick={() => handleTagFilterToggle(tag)} className="hover:text-accent/70">
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                    <button
                      onClick={clearFilters}
                      className="text-xs text-text-tertiary hover:text-text-secondary underline"
                    >
                      {t('home.clearFilters')}
                    </button>
                  </div>
                )}

                {/* Results count */}
                {hasActiveFilters && (
                  <div className="text-xs text-text-tertiary">
                    {t('home.resultsCount', { count: filteredDossiers.length, total: dossiers.length })}
                  </div>
                )}
              </div>

              {/* Dossier grid */}
              {filteredDossiers.length === 0 ? (
                <div className="text-center py-12">
                  <p className="text-sm text-text-secondary">{t('home.noResults')}</p>
                  <button
                    onClick={clearFilters}
                    className="mt-2 text-sm text-accent hover:underline"
                  >
                    {t('home.clearFilters')}
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-4">
                  {dossierGroups.map((group) => (
                    <section key={group.key} aria-label={group.label ?? undefined} data-testid={`dossier-group-${group.key}`}>
                      {group.label && (
                        <h2 className="text-xs font-semibold text-text-secondary mb-2">{group.label}</h2>
                      )}
                      {(() => {
                        const rowProps = (dossier: typeof group.items[number]) => ({
                          dossier,
                          onDelete: openDelete,
                          onRename: setRenameTarget,
                          onToggleFavorite: handleToggleFavorite,
                          onEditTags: setTagsTarget,
                          onToggleArchive: handleToggleArchive,
                          onToggleHidden: handleToggleHidden,
                          inOldStorage: oldStorage.has(dossier.id),
                          onMoveStorage: moveStorage,
                        });
                        return homeView === 'list' ? (
                          <div className="border border-border-default rounded bg-bg-primary" data-testid="dossier-list-rows">
                            {group.items.map((dossier) => <DossierRow key={dossier.id} {...rowProps(dossier)} />)}
                          </div>
                        ) : (
                          <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(260px,1fr))]">
                            {group.items.map((dossier) => <DossierCard key={dossier.id} {...rowProps(dossier)} />)}
                          </div>
                        );
                      })()}
                    </section>
                  ))}
                </div>
              )}
            </div>
          )}
          </div>
        </main>
      )}

      {/* Modals */}
      <CreateDossierModal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onCreate={handleCreate}
        initialName={tutorialActive ? (suggestedTutorialName ?? undefined) : undefined}
      />

      <ConfirmDeleteModal
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={t('modals:confirmDelete.deleteDossier')}
        message={t('modals:confirmDelete.deleteDossierMessage', { name: targetDossier?.name })}
        // A DataLake: what would be lost, and its export first (the only way back)
        detail={deleteMass ? (
          <DeleteExportChoice
            lost={t('modals:confirmDelete.deleteDossierMass', {
              elements: deleteMass.elements.toLocaleString(i18n.language),
              links: deleteMass.links.toLocaleString(i18n.language),
            })}
            value={deleteExport}
            onChange={setDeleteExport}
          />
        ) : undefined}
        secondary={deleteMass && targetDossier ? {
          label: t('modals:confirmDelete.exportFirst'),
          testId: 'confirm-delete-export',
          disabled: !exportReady(deleteExport),
          onClick: async () => {
            try {
              await exportDossierZip(targetDossier, deleteExport.encrypted ? deleteExport.password : undefined);
              toast.success(t('home.card.exportSuccess'));
            } catch (error) {
              console.error('[HomePage] Export before delete:', error);
              toast.error(t('home.card.exportError'));
            }
          },
        } : undefined}
      />

      <RenameModal
        isOpen={!!renameTarget}
        onClose={() => setRenameTarget(null)}
        onRename={handleRename}
        currentName={targetDossier?.name || ''}
        title={t('modals:rename.renameDossier')}
      />

      <DossierTagsModal
        isOpen={!!tagsTarget}
        onClose={() => setTagsTarget(null)}
        dossier={targetDossier || null}
        allTags={allTags}
        onSave={handleSaveTags}
      />

      <ImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
      />

      <TagSetManagerModal
        isOpen={isTagSetModalOpen}
        onClose={() => setIsTagSetModalOpen(false)}
      />

      <AboutModal
        isOpen={isAboutModalOpen}
        onClose={() => setIsAboutModalOpen(false)}
      />

      {/* Dossiers of an installation from before: moved to the new storage only with the user's agreement */}
      <StorageMoveModal />

      {/* Encryption stopped before every dossier was encrypted (storage full) */}
      <EncryptionUnfinishedNotice onOpen={() => setIsEncryptionModalOpen(true)} recheck={isEncryptionModalOpen} />

      <StorageModal
        isOpen={isStorageModalOpen}
        onClose={() => setIsStorageModalOpen(false)}
        onDataChanged={loadDossiers}
      />

      <NewDataLakeModal isOpen={isNewDataLakeOpen} onClose={() => setIsNewDataLakeOpen(false)} actions={lakeActions} />
      <DataLakeActions actions={lakeActions} />

      <EncryptionModal
        isOpen={isEncryptionModalOpen}
        onClose={() => setIsEncryptionModalOpen(false)}
      />

      <LocalStorageDisclaimerModal
        isOpen={isDisclaimerModalOpen}
        onClose={() => setIsDisclaimerModalOpen(false)}
        onAccept={handleDisclaimerAccept}
      />
    </Layout>
  );
}
