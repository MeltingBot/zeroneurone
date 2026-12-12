import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dropReferential, listReferentials, renameReferential, type ReferentialSummary } from '../db/storageSelect';
import { ReferentialBusyError } from '../db/neuronedbPool';
import { exportReady, type DeleteExportState } from '../services/dossierZipExport';
import {
  exportReferentialArchive, importReferentialArchive, readReferentialArchive, referentialUses,
  type ReferentialArchive, type ReferentialUse,
} from '../services/referentialArchive';
import { DataLakeFormatError, NotReferentialArchiveError } from '../services/dataLakeArchive';
import { mergeKeyCandidates, mergeReferential, type MergeKey } from '../services/referentialMerge';
import { downloadBlob } from '../utils/download';
import { toast } from '../stores/toastStore';
import { useEncryptionStore } from '../stores/encryptionStore';
import { emitReferentialsChanged } from './useReferentials';

/** The archive's file name: the referential's name, and when. */
function archiveName(name: string, encrypted: boolean): string {
  const now = new Date();
  const timestamp = `${now.toISOString().slice(0, 10)}_${now.toTimeString().slice(0, 8).replace(/:/g, '-')}`;
  return `${name.replace(/[^a-z0-9]/gi, '_')}_referential_${timestamp}.${encrypted ? 'znzip' : 'zip'}`;
}

export interface ImportTarget { id?: string; name: string }
export interface MergingState {
  ref: ReferentialSummary;
  uses: ReferentialUse[];
  /** The other referentials: where it can go. */
  options: ReferentialSummary[];
  into: string;
  drop: boolean;
  key: MergeKey;
  keys: string[];
}

/**
 * Every flow on the referentials (DataLakes shared by the dossiers): create or re-import through the mapping,
 * rename, export, archive import (password, replacement), merge, delete. One instance serves any number of
 * referentials: each action takes its target. Every change emits `referentialsChanged`; the flows are shown
 * by `<DataLakeActions>`.
 */
export function useDataLakeActions(options: { onGone?: (id: string, into?: string) => void } = {}) {
  const { onGone } = options;
  const { t, i18n } = useTranslation('modals');
  const num = (n: number | undefined) => (n === undefined ? '' : n.toLocaleString(i18n.language));
  const encryptedStorage = useEncryptionStore((s) => s.isEnabled);
  const [busy, setBusy] = useState<string | null>(null);

  // Import through the mapping: what the file chosen goes into (a new referential by its name, or an existing one)
  const [mapping, setMapping] = useState<{ referential: ImportTarget; file: File } | null>(null);
  const [fileEl, setFileEl] = useState<HTMLInputElement | null>(null);
  const [picked, setPicked] = useState<{ target: ImportTarget; onImported: (() => void) | null; onChosen: (() => void) | null } | null>(null);
  // Archive import
  const [archiveEl, setArchiveEl] = useState<HTMLInputElement | null>(null);
  const [locked, setLocked] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState<ReferentialArchive | null>(null);
  // Exported: how; deleted: who uses it, and its export offered first
  const [exporting, setExporting] = useState<ReferentialSummary | null>(null);
  const [deleting, setDeleting] = useState<{ ref: ReferentialSummary; uses: ReferentialUse[] } | null>(null);
  const [exportChoice, setExportChoice] = useState<DeleteExportState>({ encrypted: false, password: '', confirm: '' });
  const [merging, setMerging] = useState<MergingState | null>(null);

  const failed = (err: unknown) => {
    console.warn('[ZN] Referential archive', err);
    toast.error(
      err instanceof ReferentialBusyError ? t('referentialArchive.busy')
        : err instanceof NotReferentialArchiveError ? t('referentialArchive.notReferential')
          : err instanceof DataLakeFormatError ? t('referentialArchive.invalid')
            : t('referentialArchive.failed', { message: err instanceof Error ? err.message : String(err) }),
      8000,
    );
  };

  const clearSecrets = () => setExportChoice((c) => ({ ...c, password: '', confirm: '' }));

  // --- create / re-import (name or existing one, then the file, then the mapping)
  /** `onChosen`: the file is picked (the window that asked for it can give way to the mapping). */
  const pickFile = (target: ImportTarget, onImported?: () => void, onChosen?: () => void) => {
    setPicked({ target, onImported: onImported ?? null, onChosen: onChosen ?? null });
    fileEl?.click();
  };
  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !picked) return;
    setMapping({ referential: picked.target, file });
    picked.onChosen?.();
  };
  const closeMapping = () => {
    setMapping(null);
    emitReferentialsChanged();
  };

  // --- rename
  const rename = async (ref: { id: string; name: string }, value: string): Promise<boolean> => {
    const next = value.trim();
    if (next === '' || next === ref.name) return false;
    let done = true;
    try {
      await renameReferential(ref.id, next);
    } catch (err) {
      done = false;
      failed(err);
    }
    emitReferentialsChanged();
    return done;
  };

  // --- export
  const exportOne = async (ref: ReferentialSummary, choice: DeleteExportState) => {
    const blob = await exportReferentialArchive(ref.id, choice.encrypted ? choice.password : undefined);
    if (!blob) throw new Error(t('referentialArchive.empty'));
    downloadBlob(blob, archiveName(ref.name, choice.encrypted));
  };
  const openExport = (ref: ReferentialSummary) => {
    setExportChoice({ encrypted: encryptedStorage, password: '', confirm: '' });
    setExporting(ref);
  };
  const closeExport = () => {
    setExporting(null);
    clearSecrets();
  };
  const runExport = async () => {
    if (!exporting) return;
    setBusy(t('referentialArchive.exporting'));
    try {
      await exportOne(exporting, exportChoice);
      closeExport();
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  };

  // --- delete
  const openDelete = (ref: ReferentialSummary) => {
    setExportChoice({ encrypted: encryptedStorage, password: '', confirm: '' });
    referentialUses(ref.id)
      .then((uses) => setDeleting({ ref, uses }))
      .catch(failed);
  };
  const closeDelete = () => {
    setDeleting(null);
    clearSecrets();
  };
  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await dropReferential(deleting.ref.id);
      emitReferentialsChanged();
      onGone?.(deleting.ref.id);
    } catch (err) {
      failed(err);
      // The window stays open: the deletion did not happen
      throw err;
    }
  };
  const exportBeforeDelete = async (password?: string) => {
    if (!deleting) return;
    try {
      await exportOne(deleting.ref, { encrypted: password !== undefined, password: password ?? '', confirm: password ?? '' });
    } catch (err) {
      failed(err);
    }
  };

  // --- merge
  const openMerge = (ref: ReferentialSummary) => {
    listReferentials()
      .then((all) => {
        const options = all.filter((r) => r.id !== ref.id);
        if (options.length === 0) return;
        return Promise.all([referentialUses(ref.id), mergeKeyCandidates(ref.id)]).then(([uses, keys]) => {
          setMerging({ ref, uses, options, into: options[0].id, drop: false, key: { by: 'id' }, keys });
        });
      })
      .catch(failed);
  };
  const runMerge = async (m: MergingState) => {
    setBusy(t('referentialMerge.merging', { done: num(0), total: num((m.ref.elements ?? 0) + (m.ref.links ?? 0)) }));
    try {
      await mergeReferential(m.ref.id, m.into, (done, total) => setBusy(t('referentialMerge.merging', { done: num(done), total: num(total) })), undefined, m.key);
      if (m.drop) {
        const dropped = await dropReferential(m.ref.id).then(() => true, (err: unknown) => {
          console.warn('[ZN] Referential merged, not deleted', err);
          toast.error(t('referentialMerge.notDeleted', { name: m.ref.name, message: err instanceof ReferentialBusyError ? t('referentialArchive.busy') : err instanceof Error ? err.message : String(err) }), 8000);
          return false;
        });
        if (dropped) onGone?.(m.ref.id, m.into);
      }
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
      emitReferentialsChanged();
    }
  };
  const confirmMerge = () => {
    if (!merging) return;
    // Closed first: the merge shows its progress where the actions are
    const m = merging;
    setMerging(null);
    void runMerge(m);
  };

  // --- archive import
  const runImport = async (archive: ReferentialArchive, replace: boolean) => {
    setBusy(t('referentialArchive.importing'));
    try {
      await importReferentialArchive(archive, replace);
      emitReferentialsChanged();
    } finally {
      setBusy(null);
    }
  };
  /** An archive read: imported at once when its referential is not here, else its replacement asked. */
  const readArchive = async (file: File) => {
    setBusy(t('referentialArchive.reading'));
    try {
      const archive = await readReferentialArchive(file);
      if (archive.present !== null) setReplacing(archive);
      else await runImport(archive, false);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  };
  const pickArchive = () => archiveEl?.click();
  const onArchive = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const { isEncryptedZipFile } = await import('../services/importService');
    if (file.name.endsWith('.znzip') || (await isEncryptedZipFile(file))) {
      setPassword('');
      setPasswordError(null);
      setLocked(file);
      return;
    }
    await readArchive(file);
  };
  const closeLocked = () => {
    setLocked(null);
    setPassword('');
  };
  const unlock = async () => {
    if (!locked) return;
    const [{ decryptZipFile }, { WrongZipPasswordError, InvalidEncryptedZipError }] = await Promise.all([
      import('../services/importService'),
      import('../services/encryption/zipEncryption'),
    ]);
    try {
      const plain = await decryptZipFile(locked, password);
      setLocked(null);
      setPassword('');
      await readArchive(plain);
    } catch (err) {
      setPasswordError(
        err instanceof WrongZipPasswordError ? t('import.wrongPassword')
          : err instanceof InvalidEncryptedZipError ? t('import.invalidEncryptedFile')
            : err instanceof Error ? err.message : String(err),
      );
    }
  };
  const confirmReplace = async () => {
    if (!replacing) return;
    // Closed first: the import shows its progress where the actions are
    const archive = replacing;
    setReplacing(null);
    void runImport(archive, true).catch(failed);
  };

  /** A flow is open: the window of the list gives way to it. */
  const aside = mapping !== null || exporting !== null || deleting !== null || locked !== null || replacing !== null || merging !== null;

  return {
    busy, aside, num, failed,
    // callback refs of the hidden file inputs, and their handlers
    fileInput: setFileEl,
    archiveInput: setArchiveEl,
    onFile, onArchive,
    // flows
    pickFile, pickArchive, rename, openExport, openDelete, openMerge,
    // state and handlers shown by <DataLakeActions>
    mapping, closeMapping, onImported: () => picked?.onImported?.(),
    exporting, exportChoice, setExportChoice, closeExport, runExport, exportReady: exportReady(exportChoice),
    deleting, closeDelete, confirmDelete, exportBeforeDelete, encryptedStorage,
    merging, setMerging, confirmMerge,
    locked, password, setPassword, passwordError, closeLocked, unlock,
    replacing, setReplacing, confirmReplace,
  };
}

export type DataLakeActionsApi = ReturnType<typeof useDataLakeActions>;
