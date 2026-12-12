import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '../../utils/formatBytes';
import {
  HardDrive,
  Database,
  FolderOpen,
  FileText,
  Link2,
  Image,
  Shield,
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  Check,
  X,
  Download,
  Upload,
  Trash2,
  Eraser,
  Folder,
  Network,
} from 'lucide-react';
import { storedBases, type StoredBase } from '../../db/storageSelect';
import { Modal } from '../common';
import {
  getDetailedStorageInfo,
  requestPersistentStorage,
  purgeAllDossiers,
  purgeYjsHistory,
  type StorageInfo,
} from '../../db/database';
import { backupService } from '../../services/backupService';
import { db as dexieDb } from '../../db/database';
import { appPath } from '../../utils/basePath';
import { emitExport } from '../../plugins/pluginEventBus';
import { dossierIdOfYdocDatabase } from '../../services/yjs/ydocName';
import { downloadBlob } from '../../utils/download';
import { IntegrityCheck } from './IntegrityCheck';

interface StorageModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDataChanged?: () => void;
}

type TabId = 'storage' | 'backup' | 'maintenance';

export function StorageModal({ isOpen, onClose, onDataChanged }: StorageModalProps) {
  const { t, i18n } = useTranslation('modals');
  const [activeTab, setActiveTab] = useState<TabId>('storage');
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  /** The NeuroneDB bases (dossiers and DataLakes), part of what OPFS holds */
  const [bases, setBases] = useState<StoredBase[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isInitialLoad, setIsInitialLoad] = useState(true);
  const [isPersisting, setIsPersisting] = useState(false);
  const [persistResult, setPersistResult] = useState<'success' | 'denied' | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isPurgingAll, setIsPurgingAll] = useState(false);
  const [purgeAllStep, setPurgeAllStep] = useState<'idle' | 'confirm1' | 'confirm2'>('idle');
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [purgeAllMessage, setPurgeAllMessage] = useState<string | null>(null);
  const [compactingDb, setCompactingDb] = useState<string | null>(null);
  const [compactMessage, setCompactMessage] = useState<string | null>(null);
  // Dossiers whose history holds updates that cannot be decrypted
  const [unreadable, setUnreadable] = useState<{ dbName: string; undecryptable: number; total: number }[]>([]);
  const [confirmDropUnreadable, setConfirmDropUnreadable] = useState(false);
  const [dossierNames, setDossierNames] = useState<Record<string, string>>({});
  const [sharedDossierIds, setSharedDossierIds] = useState<Set<string>>(() => new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadStorageInfo = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const [info, listed] = await Promise.all([
        getDetailedStorageInfo(),
        storedBases(),
        silent ? Promise.resolve() : new Promise(r => setTimeout(r, 400)),
      ]);
      setStorageInfo(info);
      setBases(listed);
      setIsInitialLoad(false);
    } catch (error) {
      console.error('Failed to load storage info:', error);
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      loadStorageInfo();
      setPersistResult(null);
      // Load dossier names for Y.js breakdown
      dexieDb.dossiers.toArray().then(dossiers => {
        const names: Record<string, string> = {};
        for (const d of dossiers) names[d.id] = d.name;
        setDossierNames(names);
        setSharedDossierIds(new Set(dossiers.filter(d => d.lastSharedKey).map(d => d.id)));
      }).catch(() => {});
    }
  }, [isOpen, loadStorageInfo]);

  const handleRequestPersistence = async () => {
    setIsPersisting(true);
    setPersistResult(null);
    try {
      const granted = await requestPersistentStorage();
      setPersistResult(granted ? 'success' : 'denied');
      if (granted) {
        await loadStorageInfo();
      }
    } catch (error) {
      console.error('Failed to request persistent storage:', error);
      setPersistResult('denied');
    } finally {
      setIsPersisting(false);
    }
  };

  const handleExportAll = async () => {
    setIsExporting(true);
    setBackupMessage(null);
    try {
      const blob = await backupService.exportAll(setBackupMessage);
      const timestamp = new Date().toISOString().slice(0, 10);
      downloadBlob(blob, `zeroneurone_backup_${timestamp}.zip`);
      // One event per dossier in the backup: each dossier's trace stands on its own
      for (const dossierId of await dexieDb.dossiers.toCollection().primaryKeys()) {
        emitExport('backup', undefined, String(dossierId));
      }
      setBackupMessage(t('storage.backup.exportSuccess'));
    } catch (error) {
      console.error('Export failed:', error);
      setBackupMessage(t('storageMove.backupFailed', { message: error instanceof Error ? error.message : String(error) }));
    } finally {
      setIsExporting(false);
    }
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setIsImporting(true);
    setBackupMessage(null);
    try {
      const result = await backupService.importAll(file, setBackupMessage);
      if (result.success) {
        // Dossiers that could not be restored are listed after the summary
        setBackupMessage(
          [
            t('storage.backup.importSuccess', {
              dossiers: result.dossiers,
              elements: result.elements,
              links: result.links,
            }),
            ...result.errors,
            // A DataLake left out (dossier in the former storage) is said too
            ...result.warnings,
          ].join('\n')
        );
        await loadStorageInfo();
        onDataChanged?.();
      } else {
        setBackupMessage(result.errors.join(', ') || t('storage.backup.error'));
      }
    } catch (error) {
      console.error('Import failed:', error);
      setBackupMessage(t('storage.backup.error'));
    } finally {
      setIsImporting(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  // Sequential: each purge holds a readwrite transaction on its own database,
  // and a summary of all of them reads better than one toast per dossier.
  const handlePurgeHistory = async (dbNames: string[], busyKey: string, dropUndecryptable = false) => {
    setCompactingDb(busyKey);
    setCompactMessage(null);
    setConfirmDropUnreadable(false);
    let freed = 0;
    let skipped = 0;
    let failed = 0;
    let dropped = 0;
    const found: { dbName: string; undecryptable: number; total: number }[] = [];
    try {
      for (const dbName of dbNames) {
        const result = await purgeYjsHistory(dbName, { dropUndecryptable });
        if (result.status === 'done') {
          freed += Math.max(0, result.before - result.after);
          dropped += result.dropped;
        } else if (result.status === 'failed' && result.reason === 'undecryptable') {
          found.push({ dbName, undecryptable: result.undecryptable, total: result.total });
        } else if (result.status === 'failed') failed++;
        else if (result.reason !== 'empty') skipped++;
      }
      setUnreadable((prev) => [...prev.filter((u) => !dbNames.includes(u.dbName)), ...found]);
      const parts = [t('storage.compact.freed', { size: formatBytes(freed, locale) })];
      if (dropped > 0) parts.push(t('storage.compact.dropped', { count: dropped }));
      if (skipped > 0) parts.push(t('storage.compact.skipped', { count: skipped }));
      if (failed > 0) parts.push(t('storage.compact.failed', { count: failed }));
      setCompactMessage(parts.join(' · '));
      await loadStorageInfo(true);
    } catch (error) {
      console.error('History purge failed:', error);
      setCompactMessage(t('storage.compact.error'));
    } finally {
      setCompactingDb(null);
    }
  };

  const handlePurgeAllExecute = async () => {
    setPurgeAllStep('idle');
    setIsPurgingAll(true);
    setPurgeAllMessage(null);
    try {
      await purgeAllDossiers();
      window.location.replace(appPath('/'));
    } catch (error) {
      console.error('Purge all failed:', error);
      setPurgeAllMessage(t('storage.purgeAll.error'));
      setIsPurgingAll(false);
    }
  };

  const locale = i18n.language;

  const tabs: { id: TabId; label: string; icon: typeof HardDrive }[] = [
    { id: 'storage', label: t('storage.tabs.storage'), icon: HardDrive },
    { id: 'backup', label: t('storage.tabs.backup'), icon: Download },
    { id: 'maintenance', label: t('storage.tabs.maintenance'), icon: Database },
  ];

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('storage.title')} width="md">
      {/* Tabs */}
      <div className="flex border-b border-border-default -mx-4 px-4 mb-4">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setActiveTab(id)}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              activeTab === id
                ? 'border-accent text-accent'
                : 'border-transparent text-text-tertiary hover:text-text-secondary'
            }`}
          >
            <Icon size={13} />
            {label}
          </button>
        ))}
      </div>

      <div className="space-y-4">
        {isInitialLoad && !storageInfo ? (
          <div className="flex items-center justify-center py-8">
            <RefreshCw size={20} className="animate-spin text-text-tertiary" />
          </div>
        ) : storageInfo ? (
          <>
            {/* ── Storage tab ── */}
            {activeTab === 'storage' && (
              <>
                {/* Global storage quota */}
                <div className="p-3 bg-bg-secondary rounded border border-border-default">
                  <div className="flex items-center gap-2 mb-2">
                    <HardDrive size={14} className="text-text-secondary" />
                    <span className="text-xs font-medium text-text-primary">
                      {t('storage.spaceUsed')}
                    </span>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-text-secondary">
                        {formatBytes(storageInfo.totalUsage, locale)} / {formatBytes(storageInfo.totalQuota, locale)}
                      </span>
                      <span className="text-text-tertiary tabular-nums">
                        {storageInfo.percentUsed.toFixed(1)}%
                      </span>
                    </div>
                    <div className="h-2 bg-bg-tertiary rounded overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          storageInfo.percentUsed > 90
                            ? 'bg-error'
                            : storageInfo.percentUsed > 70
                            ? 'bg-warning'
                            : 'bg-accent'
                        }`}
                        style={{ width: `${Math.min(storageInfo.percentUsed, 100)}%` }}
                      />
                    </div>

                    {/* Breakdown: OPFS / Y.js / Dexie / Cache */}
                    {(() => {
                      const dexieSize = storageInfo.tableSizes.reduce((sum, t) => sum + t.size, 0);
                      const measured = storageInfo.opfsSize + storageInfo.ydocEstimatedSize + dexieSize + storageInfo.cacheSize;
                      // OPFS holds the NeuroneDB bases and the attached files
                      const basesSize = Math.min(storageInfo.opfsSize, bases.reduce((n, b) => n + b.bytes, 0));
                      const filesSize = storageInfo.opfsSize - basesSize;
                      if (measured === 0) return null;
                      const pct = (v: number) => `${(v / measured) * 100}%`;
                      return (
                        <div className="space-y-1.5 pt-1">
                          <div className="flex items-center justify-between text-[10px] text-text-secondary">
                            <span>{t('storage.breakdown.measured')}</span>
                            <span className="tabular-nums">{formatBytes(measured, locale)}</span>
                          </div>
                          <div className="h-2 bg-bg-tertiary rounded overflow-hidden flex">
                            {basesSize > 0 && <div className="h-full bg-text-secondary" style={{ width: pct(basesSize) }} />}
                            {filesSize > 0 && <div className="h-full bg-accent" style={{ width: pct(filesSize) }} />}
                            {storageInfo.ydocEstimatedSize > 0 && <div className="h-full bg-warning" style={{ width: pct(storageInfo.ydocEstimatedSize) }} />}
                            {dexieSize > 0 && <div className="h-full bg-success/60" style={{ width: pct(dexieSize) }} />}
                            {storageInfo.cacheSize > 0 && <div className="h-full bg-accent/30" style={{ width: pct(storageInfo.cacheSize) }} />}
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-text-tertiary">
                            {basesSize > 0 && (
                              <span className="flex items-center gap-1">
                                <span className="inline-block w-2 h-2 rounded-full bg-text-secondary" />
                                {t('storage.breakdown.neuronedb')} {formatBytes(basesSize, locale)}
                              </span>
                            )}
                            <span className="flex items-center gap-1">
                              <span className="inline-block w-2 h-2 rounded-full bg-accent" />
                              {t('storage.breakdown.opfs')} {formatBytes(filesSize, locale)}
                            </span>
                            <span className="flex items-center gap-1">
                              <span className="inline-block w-2 h-2 rounded-full bg-warning" />
                              {t('storage.breakdown.yjs')} ~{formatBytes(storageInfo.ydocEstimatedSize, locale)}
                            </span>
                            <span className="flex items-center gap-1">
                              <span className="inline-block w-2 h-2 rounded-full bg-success/60" />
                              {t('storage.breakdown.indexedDB')} ~{formatBytes(dexieSize, locale)}
                            </span>
                            {storageInfo.cacheSize > 0 && (
                              <span className="flex items-center gap-1">
                                <span className="inline-block w-2 h-2 rounded-full bg-accent/30" />
                                Cache {formatBytes(storageInfo.cacheSize, locale)}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {/* Persistence status */}
                <div className="p-3 bg-bg-secondary rounded border border-border-default">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      {storageInfo.isPersistent ? (
                        <ShieldCheck size={14} className="text-success" />
                      ) : (
                        <ShieldAlert size={14} className="text-warning" />
                      )}
                      <div>
                        <span className="text-xs font-medium text-text-primary">
                          {t('storage.persistent.title')}
                        </span>
                        <p className="text-[10px] text-text-tertiary">
                          {storageInfo.isPersistent
                            ? t('storage.persistent.protected')
                            : t('storage.persistent.notProtected')}
                        </p>
                      </div>
                    </div>
                    {!storageInfo.isPersistent && (
                      <button
                        onClick={handleRequestPersistence}
                        disabled={isPersisting}
                        className="flex items-center gap-1 px-2 py-1 text-xs bg-accent text-white rounded hover:bg-accent/90 disabled:opacity-50"
                      >
                        {isPersisting ? (
                          <RefreshCw size={12} className="animate-spin" />
                        ) : (
                          <Shield size={12} />
                        )}
                        {t('common:actions.protect')}
                      </button>
                    )}
                  </div>
                  {persistResult && (
                    <div
                      className={`mt-2 flex items-center gap-1 text-[10px] ${
                        persistResult === 'success' ? 'text-success' : 'text-warning'
                      }`}
                    >
                      {persistResult === 'success' ? (
                        <>
                          <Check size={10} />
                          {t('storage.persistent.success')}
                        </>
                      ) : (
                        <>
                          <X size={10} />
                          {t('storage.persistent.denied')}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Content summary */}
                <div className="p-3 bg-bg-secondary rounded border border-border-default">
                  <div className="flex items-center gap-2 mb-3">
                    <FolderOpen size={14} className="text-text-secondary" />
                    <span className="text-xs font-medium text-text-primary">
                      {t('storage.content.title')}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex items-center gap-2 text-xs">
                      <FolderOpen size={12} className="text-text-tertiary" />
                      <span className="text-text-secondary">{t('storage.content.dossiers')}</span>
                      <span className="ml-auto text-text-primary tabular-nums">
                        {storageInfo.dossierCount}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <FileText size={12} className="text-text-tertiary" />
                      <span className="text-text-secondary">{t('storage.content.elements')}</span>
                      <span className="ml-auto text-text-primary tabular-nums">
                        {storageInfo.elementCount.toLocaleString(locale)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <Link2 size={12} className="text-text-tertiary" />
                      <span className="text-text-secondary">{t('storage.content.links')}</span>
                      <span className="ml-auto text-text-primary tabular-nums">
                        {storageInfo.linkCount.toLocaleString(locale)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <Image size={12} className="text-text-tertiary" />
                      <span className="text-text-secondary">{t('storage.content.files')}</span>
                      <span className="ml-auto text-text-primary tabular-nums">
                        {storageInfo.assetCount.toLocaleString(locale)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Refresh button */}
                <div className="flex justify-end">
                  <button
                    onClick={() => loadStorageInfo()}
                    disabled={isLoading}
                    className="flex items-center gap-1 px-2 py-1 text-xs text-text-secondary hover:text-text-primary hover:bg-bg-tertiary rounded disabled:opacity-50"
                  >
                    <RefreshCw size={12} className={isLoading ? 'animate-spin' : ''} />
                    {t('common:actions.refresh')}
                  </button>
                </div>
              </>
            )}

            {/* ── Backup tab ── */}
            {activeTab === 'backup' && (
              <>
                <div className="p-3 bg-bg-secondary rounded border border-border-default">
                  <div className="flex items-center gap-2 mb-3">
                    <Download size={14} className="text-text-secondary" />
                    <span className="text-xs font-medium text-text-primary">
                      {t('storage.backup.title')}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleExportAll}
                      disabled={isExporting || isImporting}
                      className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent/90 disabled:opacity-50"
                    >
                      {isExporting ? (
                        <RefreshCw size={12} className="animate-spin" />
                      ) : (
                        <Upload size={12} />
                      )}
                      {t('storage.backup.exportAll')}
                    </button>
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isExporting || isImporting}
                      className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 text-xs border border-border-default text-text-primary rounded hover:bg-bg-tertiary disabled:opacity-50"
                    >
                      {isImporting ? (
                        <RefreshCw size={12} className="animate-spin" />
                      ) : (
                        <Download size={12} />
                      )}
                      {t('storage.backup.import')}
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".zip"
                      onChange={handleImportFile}
                      className="hidden"
                    />
                  </div>

                  {backupMessage && (
                    <p className="mt-2 text-[10px] text-text-tertiary whitespace-pre-line">{backupMessage}</p>
                  )}

                  <p className="mt-2 text-[10px] text-text-tertiary">
                    {t('storage.backup.description')}
                  </p>
                </div>
              </>
            )}

            {/* ── Maintenance tab ── */}
            {activeTab === 'maintenance' && (
              <>
                <IntegrityCheck />

                {/* Storage details */}
                <div className="p-3 bg-bg-secondary rounded border border-border-default">
                  <div className="flex items-center gap-2 mb-3">
                    <Database size={14} className="text-text-secondary" />
                    <span className="text-xs font-medium text-text-primary">
                      {t('storage.details.title')}
                    </span>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <div
                          className={`w-2 h-2 rounded-full ${
                            storageInfo.indexedDBSupported ? 'bg-success' : 'bg-error'
                          }`}
                        />
                        <span className="text-text-secondary">{t('storage.details.indexedDB')}</span>
                      </div>
                      <span className="text-text-tertiary">
                        {storageInfo.indexedDBSupported ? t('storage.details.supported') : t('storage.details.notSupported')}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <div
                          className={`w-2 h-2 rounded-full ${
                            storageInfo.opfsSupported ? 'bg-success' : 'bg-error'
                          }`}
                        />
                        <span className="text-text-secondary">{t('storage.details.opfs')}</span>
                      </div>
                      <span className="text-text-tertiary">
                        {storageInfo.opfsSupported ? t('storage.details.supported') : t('storage.details.notSupported')}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-xs" data-testid="storage-neuronedb">
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 rounded-full bg-text-secondary" />
                        <span className="text-text-secondary">{t('storage.breakdown.neuronedb')}</span>
                      </div>
                      <span className="text-text-tertiary">
                        {formatBytes(bases.reduce((n, b) => n + b.bytes, 0), locale)} ({t('storage.details.databases', { count: bases.length })})
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 rounded-full bg-warning" />
                        <span className="text-text-secondary">{t('storage.details.yjsHistory')}</span>
                      </div>
                      <span className="text-text-tertiary">
                        ~{formatBytes(storageInfo.ydocEstimatedSize, locale)} ({t('storage.details.databases', { count: storageInfo.ydocDatabases.length })})
                      </span>
                    </div>
                  </div>

                  {/* NeuroneDB bases: each dossier's and each shared DataLake's */}
                  {bases.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-border-default">
                      <span className="text-[10px] font-medium text-text-secondary mb-1.5 block">
                        {t('storage.details.neuronedbBases')}
                      </span>
                      <div className="space-y-1 max-h-40 overflow-y-auto" data-testid="storage-bases">
                        {bases.map((b) => {
                          const name = b.referential?.name ?? (b.dossierId ? dossierNames[b.dossierId] : undefined);
                          const Icon = b.referential ? Network : Folder;
                          return (
                            <div key={b.name} className="flex items-center justify-between gap-2 text-[10px]" data-testid="storage-base">
                              <span className="flex items-center gap-1 min-w-0 text-text-tertiary" title={b.name}>
                                {name !== undefined ? <Icon size={10} className="shrink-0" aria-hidden="true" /> : null}
                                <span className={`truncate ${name === undefined ? 'italic' : ''}`}>{name ?? b.name}</span>
                              </span>
                              <span className="text-text-secondary tabular-nums shrink-0">{formatBytes(b.bytes, locale)}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Table size breakdown */}
                  {storageInfo.tableSizes.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-border-default">
                      <span className="text-[10px] font-medium text-text-secondary mb-1.5 block">
                        {t('storage.details.tableSizes')}
                      </span>
                      <div className="space-y-1">
                        {storageInfo.tableSizes.map(({ name, size, count }) => (
                          <div key={name} className="flex items-center justify-between text-[10px]">
                            <span className="text-text-tertiary">
                              {name} <span className="tabular-nums">({count.toLocaleString(locale)})</span>
                            </span>
                            <span className="text-text-secondary tabular-nums">
                              ~{formatBytes(size, locale)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Y.js per-dossier breakdown with history purge buttons */}
                  {storageInfo.ydocSizes.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-border-default">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[10px] font-medium text-text-secondary">
                          {t('storage.compact.title')}
                        </span>
                        <button
                          onClick={() => handlePurgeHistory(storageInfo.ydocSizes.map(y => y.dbName), '__all__')}
                          disabled={compactingDb !== null}
                          className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] text-accent border border-accent/30 rounded hover:bg-accent/10 disabled:opacity-50"
                        >
                          {compactingDb === '__all__' ? (
                            <RefreshCw size={10} className="animate-spin" />
                          ) : (
                            <Eraser size={10} />
                          )}
                          {t('storage.compact.all')}
                        </button>
                      </div>
                      <p className="mb-1.5 text-[10px] text-text-tertiary">{t('storage.compact.description')}</p>
                      <div className="space-y-1 max-h-40 overflow-y-auto">
                        {storageInfo.ydocSizes.map(({ dbName, dossierId, size }) => {
                          const isShared = sharedDossierIds.has(dossierId);
                          return (
                            <div key={dbName} className="flex items-center justify-between text-[10px] group">
                              <span className="text-text-tertiary truncate flex-1 mr-2" title={dossierId}>
                                {dossierNames[dossierId] || dossierId.slice(0, 8) + '…'}
                              </span>
                              {isShared && (
                                <span className="text-text-tertiary mr-2" title={t('storage.compact.sharedHint')}>
                                  {t('storage.compact.shared')}
                                </span>
                              )}
                              <span className="text-text-secondary tabular-nums mr-2">
                                ~{formatBytes(size, locale)}
                              </span>
                              <button
                                onClick={() => handlePurgeHistory([dbName], dbName)}
                                disabled={compactingDb !== null || isShared}
                                className="opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center gap-0.5 px-1 py-0.5 text-[10px] text-accent hover:bg-accent/10 rounded disabled:opacity-30 transition-opacity"
                                title={isShared ? t('storage.compact.sharedHint') : t('storage.compact.button')}
                                aria-label={t('storage.compact.button')}
                              >
                                {compactingDb === dbName ? (
                                  <RefreshCw size={10} className="animate-spin" />
                                ) : (
                                  <Eraser size={10} />
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                      {compactMessage && (
                        <p className="mt-1 text-[10px] text-text-tertiary" role="status">{compactMessage}</p>
                      )}
                      {unreadable.length > 0 && (() => {
                        // Nothing readable at all points to a wrong key: never offered for deletion
                        const droppable = unreadable.filter((u) => u.undecryptable < u.total);
                        return (
                          <div className="mt-2 p-2 border border-warning/40 rounded bg-warning/10 space-y-1.5">
                            {unreadable.map((u) => {
                              const dossierId = dossierIdOfYdocDatabase(u.dbName);
                              return (
                                <p key={u.dbName} className="text-[10px] text-text-secondary">
                                  {t('storage.compact.unreadable', {
                                    name: dossierNames[dossierId] || dossierId.slice(0, 8) + '…',
                                    count: u.undecryptable,
                                    total: u.total,
                                  })}
                                  {u.undecryptable === u.total && ` — ${t('storage.compact.unreadableAll')}`}
                                </p>
                              );
                            })}
                            {droppable.length > 0 && !confirmDropUnreadable && (
                              <button
                                onClick={() => setConfirmDropUnreadable(true)}
                                disabled={compactingDb !== null}
                                className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] text-error border border-error/30 rounded hover:bg-error/10 disabled:opacity-50"
                              >
                                <Trash2 size={10} />
                                {t('storage.compact.drop')}
                              </button>
                            )}
                            {droppable.length > 0 && confirmDropUnreadable && (
                              <div className="space-y-1.5">
                                <p className="text-[10px] text-error font-medium">
                                  {t('storage.compact.dropConfirm', {
                                    count: droppable.reduce((sum, u) => sum + u.undecryptable, 0),
                                  })}
                                </p>
                                <div className="flex gap-2">
                                  <button
                                    onClick={() => handlePurgeHistory(droppable.map((u) => u.dbName), '__unreadable__', true)}
                                    disabled={compactingDb !== null}
                                    className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] text-white bg-error rounded hover:bg-error/90 disabled:opacity-50"
                                  >
                                    {compactingDb === '__unreadable__' ? (
                                      <RefreshCw size={10} className="animate-spin" />
                                    ) : (
                                      <Trash2 size={10} />
                                    )}
                                    {t('storage.compact.drop')}
                                  </button>
                                  <button
                                    onClick={() => setConfirmDropUnreadable(false)}
                                    className="px-1.5 py-0.5 text-[10px] text-text-secondary border border-border-default rounded hover:bg-bg-tertiary"
                                  >
                                    {t('common:actions.cancel')}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                </div>

                {/* Danger zone: purge all dossiers */}
                <div className="p-3 bg-bg-secondary rounded border border-error/30">
                  <div className="flex items-center gap-2 mb-2">
                    <Trash2 size={14} className="text-error" />
                    <span className="text-xs font-medium text-text-primary">
                      {t('storage.purgeAll.title')}
                    </span>
                  </div>
                  <p className="text-[10px] text-text-tertiary mb-2">
                    {t('storage.purgeAll.description')}
                  </p>

                  {purgeAllStep === 'idle' && (
                    <button
                      onClick={() => setPurgeAllStep('confirm1')}
                      disabled={isPurgingAll}
                      className="flex items-center gap-1 px-2 py-1 text-xs text-error border border-error/30 rounded hover:bg-error/10 disabled:opacity-50"
                    >
                      {isPurgingAll ? (
                        <RefreshCw size={12} className="animate-spin" />
                      ) : (
                        <Trash2 size={12} />
                      )}
                      {t('storage.purgeAll.button')}
                    </button>
                  )}

                  {purgeAllStep === 'confirm1' && (
                    <div className="p-2 border border-error/30 rounded bg-error/5 space-y-2">
                      <p className="text-xs text-error font-medium">{t('storage.purgeAll.confirm')}</p>
                      <div className="flex gap-2">
                        <button
                          onClick={() => setPurgeAllStep('confirm2')}
                          className="px-2 py-1 text-xs text-white bg-error rounded hover:bg-error/90"
                        >
                          {t('common:actions.continue')}
                        </button>
                        <button
                          onClick={() => setPurgeAllStep('idle')}
                          className="px-2 py-1 text-xs text-text-secondary border border-border-default rounded hover:bg-bg-tertiary"
                        >
                          {t('common:actions.cancel')}
                        </button>
                      </div>
                    </div>
                  )}

                  {purgeAllStep === 'confirm2' && (
                    <div className="p-2 border border-error rounded bg-error/10 space-y-2">
                      <p className="text-xs text-error font-bold">{t('storage.purgeAll.confirmAgain')}</p>
                      <div className="flex gap-2">
                        <button
                          onClick={handlePurgeAllExecute}
                          className="flex items-center gap-1 px-2 py-1 text-xs text-white bg-error rounded hover:bg-error/90"
                        >
                          <Trash2 size={12} />
                          {t('storage.purgeAll.button')}
                        </button>
                        <button
                          onClick={() => setPurgeAllStep('idle')}
                          className="px-2 py-1 text-xs text-text-secondary border border-border-default rounded hover:bg-bg-tertiary"
                        >
                          {t('common:actions.cancel')}
                        </button>
                      </div>
                    </div>
                  )}

                  {purgeAllMessage && (
                    <p className="mt-1 text-[10px] text-text-tertiary">{purgeAllMessage}</p>
                  )}
                </div>
              </>
            )}
          </>
        ) : (
          <div className="text-center py-8">
            <p className="text-sm text-text-tertiary">
              {t('common:errors.generic')}
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}
