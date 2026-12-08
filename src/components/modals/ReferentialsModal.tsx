import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileArchive, FileUp, Merge, Pencil, Trash2, Upload } from 'lucide-react';
import { Modal, Button, IconButton, Input } from '../common';
import { dropReferential, listReferentials, renameReferential, type ReferentialSummary } from '../../db/storageSelect';
import { REFERENTIAL_NAME_MAX } from '../../db/importedData';
import { ReferentialBusyError } from '../../db/neuronedbPool';
import { JsonMappingImportModal } from './JsonMappingImportModal';
import { ConfirmDeleteModal } from './ConfirmDeleteModal';
import { DeleteExportChoice } from '../home/DeleteExportChoice';
import { exportReady, type DeleteExportState } from '../../services/dossierZipExport';
import {
  exportReferentialArchive, importReferentialArchive, readReferentialArchive, referentialUses,
  type ReferentialArchive, type ReferentialUse,
} from '../../services/referentialArchive';
import { DataLakeFormatError, NotReferentialArchiveError } from '../../services/dataLakeArchive';
import { mergeKeyCandidates, mergeReferential, sharedRows, type MergeKey, type SharedRows } from '../../services/referentialMerge';
import { referentialPreview, type ReferentialPreview } from '../../services/referentialPreview';
import { downloadBlob } from '../../utils/download';
import { toast } from '../../stores/toastStore';
import { useEncryptionStore } from '../../stores/encryptionStore';
import { ReferentialRecovery } from './ReferentialRecovery';

/** Same files as the mapping's own file input. */
const ACCEPT = '.json,application/json,.txt,.csv,text/csv,.tsv,.xlsx,.xlsm,.ods,.parquet';
/** A referential's archive, plain or encrypted. */
const ARCHIVE_ACCEPT = '.zip,.znzip,application/zip';

/** The archive's file name: the referential's name, and when. */
function archiveName(name: string, encrypted: boolean): string {
  const now = new Date();
  const timestamp = `${now.toISOString().slice(0, 10)}_${now.toTimeString().slice(0, 8).replace(/:/g, '-')}`;
  return `${name.replace(/[^a-z0-9]/gi, '_')}_referential_${timestamp}.${encrypted ? 'znzip' : 'zip'}`;
}

interface ReferentialsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * The referentials (DataLakes shared by the dossiers, docs/datalake-commun-v1.md): their list, a new one
 * made by an import into it (name, then file), an import again into one of them; each exported as an
 * archive (plain or encrypted), previewed (its first rows, categories, searched fields), merged into another (deleted then if no dossier uses it), or deleted (the
 * dossiers using it named, its export offered first); an archive imported back (§6).
 */
export function ReferentialsModal({ isOpen, onClose }: ReferentialsModalProps) {
  const { t, i18n } = useTranslation('modals');
  const [rows, setRows] = useState<ReferentialSummary[] | null>(null);
  const [name, setName] = useState('');
  const [mapping, setMapping] = useState<{ referential: { id?: string; name: string }; file: File } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /** What the file chosen goes into: a new referential (its name) or one of the list. */
  const into = useRef<{ id?: string; name: string } | null>(null);
  const archiveRef = useRef<HTMLInputElement>(null);
  const encryptedStorage = useEncryptionStore((s) => s.isEnabled);
  // Exported: how; deleted: who uses it, and its export offered first
  const [exporting, setExporting] = useState<ReferentialSummary | null>(null);
  const [deleting, setDeleting] = useState<{ ref: ReferentialSummary; uses: ReferentialUse[] } | null>(null);
  const [exportChoice, setExportChoice] = useState<DeleteExportState>({ encrypted: false, password: '', confirm: '' });
  // An archive read back: its password asked (encrypted), then its replacement confirmed (its id here)
  const [locked, setLocked] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState<ReferentialArchive | null>(null);
  // Merged into another: the one it goes into, and whether it is deleted after (only when no dossier uses it)
  const [merging, setMerging] = useState<{ ref: ReferentialSummary; uses: ReferentialUse[]; into: string; drop: boolean; key: MergeKey; keys: string[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // A name edited in place; the ref holds it too, so that the blur which follows Enter or Escape does nothing
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const renamingRef = useRef<{ id: string; value: string } | null>(null);

  const load = useCallback(() => {
    listReferentials()
      .then(setRows)
      .catch((err) => {
        console.warn('[ZN] Referentials not listed', err);
        setRows([]);
      });
  }, []);

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen, load]);

  const editName = (next: { id: string; value: string } | null) => {
    renamingRef.current = next;
    setRenaming(next);
  };

  const commitRename = async () => {
    const target = renamingRef.current;
    editName(null);
    if (target === null) return;
    const value = target.value.trim();
    if (value === '' || value === rows?.find((r) => r.id === target.id)?.name) return;
    try {
      await renameReferential(target.id, value);
    } catch (err) {
      failed(err);
    }
    load();
  };

  const pick = (target: { id?: string; name: string }) => {
    into.current = target;
    fileRef.current?.click();
  };

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !into.current) return;
    setMapping({ referential: into.current, file });
  };

  const num = (n: number | undefined) => (n === undefined ? '' : n.toLocaleString(i18n.language));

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

  const exportOne = async (ref: ReferentialSummary, choice: DeleteExportState) => {
    const blob = await exportReferentialArchive(ref.id, choice.encrypted ? choice.password : undefined);
    if (!blob) throw new Error(t('referentialArchive.empty'));
    downloadBlob(blob, archiveName(ref.name, choice.encrypted));
  };

  const openExport = (ref: ReferentialSummary) => {
    setExportChoice({ encrypted: encryptedStorage, password: '', confirm: '' });
    setExporting(ref);
  };

  const openDelete = (ref: ReferentialSummary) => {
    setExportChoice({ encrypted: encryptedStorage, password: '', confirm: '' });
    referentialUses(ref.id)
      .then((uses) => setDeleting({ ref, uses }))
      .catch(failed);
  };

  // The referential previewed under its row, and what it holds (null: still read; 'failed': not read)
  const [previewId, setPreviewId] = useState<string | null>(null);
  // 'corrupt': its base refused as damaged, its recovery offered in place of the preview
  const [preview, setPreview] = useState<{ id: string; data: ReferentialPreview | 'failed' | 'corrupt' } | null>(null);
  const previewed = rows?.find((r) => r.id === previewId);
  // Read again when its rows change (a re-import, a merge into it)
  const previewKey = previewed ? `${previewed.id}:${previewed.elements ?? ''}:${previewed.links ?? ''}` : null;
  useEffect(() => {
    if (previewKey === null) return;
    const id = previewKey.slice(0, previewKey.indexOf(':'));
    let alive = true;
    referentialPreview(id).then(
      (data) => { if (alive) setPreview({ id, data }); },
      (err: unknown) => {
        console.warn('[ZN] Referential not previewed', err);
        if (alive) setPreview({ id, data: (err as { code?: unknown } | null)?.code === 'CORRUPT' ? 'corrupt' : 'failed' });
      },
    );
    return () => { alive = false; };
  }, [previewKey]);

  const togglePreview = (id: string) => {
    setPreview(null);
    setPreviewId((cur) => (cur === id ? null : id));
  };

  // Rows of the merged one whose id the target holds (null: still counted)
  const [shared, setShared] = useState<SharedRows | null>(null);
  const mergeFrom = merging?.ref.id;
  const mergeInto = merging?.into;
  const mergeKey = merging ? keyValue(merging.key) : null;
  useEffect(() => {
    if (!mergeFrom || !mergeInto || mergeKey === null) return;
    const stop = new AbortController();
    sharedRows(mergeFrom, mergeInto, keyOfValue(mergeKey), stop.signal).then(
      (n) => { if (!stop.signal.aborted) setShared(n); },
      (err: unknown) => { if (!stop.signal.aborted) console.warn('[ZN] Shared rows not counted', err); },
    );
    return () => stop.abort();
  }, [mergeFrom, mergeInto, mergeKey]);

  const openMerge = (ref: ReferentialSummary) => {
    const into = rows?.find((r) => r.id !== ref.id)?.id;
    if (!into) return;
    Promise.all([referentialUses(ref.id), mergeKeyCandidates(ref.id)])
      .then(([uses, keys]) => {
        setShared(null);
        setMerging({ ref, uses, into, drop: false, key: { by: 'id' }, keys });
      })
      .catch(failed);
  };

  const runMerge = async (m: NonNullable<typeof merging>) => {
    setBusy(t('referentialMerge.merging', { done: num(0), total: num((m.ref.elements ?? 0) + (m.ref.links ?? 0)) }));
    try {
      await mergeReferential(m.ref.id, m.into, (done, total) => setBusy(t('referentialMerge.merging', { done: num(done), total: num(total) })), undefined, m.key);
      if (m.drop) {
        await dropReferential(m.ref.id).catch((err: unknown) => {
          console.warn('[ZN] Referential merged, not deleted', err);
          toast.error(t('referentialMerge.notDeleted', { name: m.ref.name, message: err instanceof ReferentialBusyError ? t('referentialArchive.busy') : err instanceof Error ? err.message : String(err) }), 8000);
        });
      }
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
      load();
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

  const runImport = async (archive: ReferentialArchive, replace: boolean) => {
    setBusy(t('referentialArchive.importing'));
    try {
      await importReferentialArchive(archive, replace);
      load();
    } finally {
      setBusy(null);
    }
  };

  const onArchive = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const { isEncryptedZipFile } = await import('../../services/importService');
    if (file.name.endsWith('.znzip') || (await isEncryptedZipFile(file))) {
      setPassword('');
      setPasswordError(null);
      setLocked(file);
      return;
    }
    await readArchive(file);
  };

  const unlock = async () => {
    if (!locked) return;
    const [{ decryptZipFile }, { WrongZipPasswordError, InvalidEncryptedZipError }] = await Promise.all([
      import('../../services/importService'),
      import('../../services/encryption/zipEncryption'),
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

  const aside = mapping !== null || exporting !== null || deleting !== null || locked !== null || replacing !== null || merging !== null;

  return (
    <>
      <Modal isOpen={isOpen && !aside} onClose={onClose} title={t('referentials.title')} width="lg">
        <div className="space-y-3" data-testid="referentials-modal">
          {rows !== null && rows.length === 0 ? (
            <p className="text-xs text-text-secondary">{t('referentials.empty')}</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-text-secondary border-b border-border-default">
                  <th className="text-left font-medium py-1">{t('referentials.name')}</th>
                  <th className="text-right font-medium py-1">{t('referentials.elements')}</th>
                  <th className="text-right font-medium py-1">{t('referentials.links')}</th>
                  <th className="text-right font-medium py-1">{t('referentials.dossiers')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(rows ?? []).map((r) => (
                  <Fragment key={r.id}>
                  <tr className="border-b border-border-default" data-testid="referential-row">
                    <td className="py-1 text-text-primary">
                      {renaming?.id === r.id ? (
                        <input
                          autoFocus
                          value={renaming.value}
                          maxLength={REFERENTIAL_NAME_MAX}
                          aria-label={t('referentials.name')}
                          onChange={(e) => editName({ id: r.id, value: e.target.value })}
                          onBlur={() => void commitRename()}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commitRename();
                            } else if (e.key === 'Escape') {
                              e.stopPropagation(); // the name only, not the dialog
                              editName(null);
                            }
                          }}
                          className="w-full px-0.5 text-sm bg-transparent border-b border-accent outline-none text-text-primary"
                          data-testid="referential-rename-input"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => togglePreview(r.id)}
                          aria-expanded={previewId === r.id}
                          className={`text-left hover:underline ${previewId === r.id ? 'font-medium' : ''}`}
                          title={t('referentialPreview.show')}
                          data-testid="referential-preview-toggle"
                        >
                          {r.name}
                        </button>
                      )}
                    </td>
                    <td className="py-1 text-right tabular-nums">{num(r.elements)}</td>
                    <td className="py-1 text-right tabular-nums">{num(r.links)}</td>
                    <td className="py-1 text-right tabular-nums">{num(r.dossiers)}</td>
                    <td className="py-1 text-right whitespace-nowrap">
                      <IconButton size="sm" onClick={() => editName({ id: r.id, value: r.name })} disabled={busy !== null} title={t('rename.rename')} data-testid="referential-rename">
                        <Pencil size={14} />
                      </IconButton>
                      <IconButton size="sm" onClick={() => pick({ id: r.id, name: r.name })} title={t('referentials.reimport')} data-testid="referential-reimport">
                        <Download size={14} />
                      </IconButton>
                      <IconButton size="sm" onClick={() => openExport(r)} disabled={busy !== null} title={t('referentialArchive.export')} data-testid="referential-export">
                        <Upload size={14} />
                      </IconButton>
                      <IconButton size="sm" onClick={() => openMerge(r)} disabled={busy !== null || (rows?.length ?? 0) < 2} title={t('referentialMerge.merge')} data-testid="referential-merge">
                        <Merge size={14} />
                      </IconButton>
                      <IconButton size="sm" onClick={() => openDelete(r)} disabled={busy !== null} title={t('referentialArchive.delete')} data-testid="referential-delete">
                        <Trash2 size={14} />
                      </IconButton>
                    </td>
                  </tr>
                  {previewId === r.id ? (
                    <tr className="border-b border-border-default bg-bg-secondary">
                      <td colSpan={5} className="py-2 px-2">
                        {preview?.id === r.id && preview.data === 'corrupt' ? (
                          <ReferentialRecovery id={r.id} onKept={() => { setPreview(null); setPreviewId(null); load(); }} />
                        ) : (
                          <PreviewBody data={preview?.id === r.id && preview.data !== 'corrupt' ? preview.data : null} num={num} />
                        )}
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) pick({ name: name.trim() });
            }}
          >
            <div className="flex-1">
              <Input label={t('referentials.newName')} value={name} onChange={(e) => setName(e.target.value)} data-testid="referential-name" />
            </div>
            <IconButton type="submit" disabled={!name.trim()} title={t('referentials.chooseFileTitle')} data-testid="referential-file">
              <FileUp size={16} />
            </IconButton>
          </form>
          <input ref={fileRef} type="file" accept={ACCEPT} className="hidden" onChange={onFile} />
          <div className="flex items-center gap-2">
            <IconButton onClick={() => archiveRef.current?.click()} disabled={busy !== null} title={t('referentialArchive.importTitle')} data-testid="referential-import">
              <FileArchive size={16} />
            </IconButton>
            {busy ? <span className="text-xs text-text-secondary" role="status" aria-live="polite">{busy}</span> : null}
          </div>
          <input ref={archiveRef} type="file" accept={ARCHIVE_ACCEPT} className="hidden" onChange={onArchive} data-testid="referential-import-file" />
        </div>
      </Modal>

      <Modal
        isOpen={exporting !== null}
        onClose={() => {
          setExporting(null);
          setExportChoice((c) => ({ ...c, password: '', confirm: '' }));
        }}
        title={t('referentialArchive.exportTitle')}
        width="sm"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setExporting(null)}>{t('referentialArchive.cancel')}</Button>
            <Button
              variant="primary"
              disabled={busy !== null || !exportReady(exportChoice)}
              data-testid="referential-export-go"
              onClick={async () => {
                if (!exporting) return;
                setBusy(t('referentialArchive.exporting'));
                try {
                  await exportOne(exporting, exportChoice);
                  setExporting(null);
                  setExportChoice((c) => ({ ...c, password: '', confirm: '' }));
                } catch (err) {
                  failed(err);
                } finally {
                  setBusy(null);
                }
              }}
            >
              {t('referentialArchive.export')}
            </Button>
          </div>
        }
      >
        <div className="text-sm" data-testid="referential-export-modal">
          <DeleteExportChoice
            lost={t('referentialArchive.exportOf', { name: exporting?.name ?? '' })}
            value={exportChoice}
            onChange={setExportChoice}
            testPrefix="referential-export"
          />
        </div>
      </Modal>

      <Modal
        isOpen={merging !== null}
        onClose={() => setMerging(null)}
        title={t('referentialMerge.title', { name: merging?.ref.name ?? '' })}
        width="sm"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setMerging(null)}>{t('referentialArchive.cancel')}</Button>
            <Button
              variant="primary"
              disabled={busy !== null}
              data-testid="referential-merge-go"
              onClick={() => {
                if (!merging) return;
                // Closed first: the merge shows its progress in the list's window
                const m = merging;
                setMerging(null);
                void runMerge(m);
              }}
            >
              {t('referentialMerge.go')}
            </Button>
          </div>
        }
      >
        {merging ? (
          <div className="space-y-3 text-sm" data-testid="referential-merge-modal">
            <label className="block">
              <span className="text-sm font-medium text-text-primary">{t('referentialMerge.into')}</span>
              <select
                value={merging.into}
                onChange={(e) => {
                  setShared(null);
                  setMerging({ ...merging, into: e.target.value });
                }}
                className="mt-1 w-full px-2 py-1 text-sm bg-bg-primary border border-border-default rounded text-text-primary"
                data-testid="referential-merge-into"
              >
                {(rows ?? []).filter((r) => r.id !== merging.ref.id).map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-sm font-medium text-text-primary">{t('referentialMerge.key')}</span>
              <select
                value={keyValue(merging.key)}
                onChange={(e) => {
                  setShared(null);
                  setMerging({ ...merging, key: keyOfValue(e.target.value) });
                }}
                className="mt-1 w-full px-2 py-1 text-sm bg-bg-primary border border-border-default rounded text-text-primary"
                data-testid="referential-merge-key"
              >
                <option value="id">{t('referentialMerge.keyId')}</option>
                <option value="label">{t('referentialMerge.keyLabel')}</option>
                {merging.keys.map((k) => (
                  <option key={k} value={`p:${k}`}>{k}</option>
                ))}
              </select>
            </label>
            <p data-testid="referential-merge-shared">{t('referentialMerge.shared', { n: shared === null ? '…' : num(shared.matched) })}</p>
            <p data-testid="referential-merge-links">{t('referentialMerge.sharedLinks', { n: shared === null ? '…' : num(shared.links) })}</p>
            {shared !== null && shared.ambiguous > 0 ? (
              <p data-testid="referential-merge-ambiguous">{t('referentialMerge.ambiguous', { n: num(shared.ambiguous) })}</p>
            ) : null}
            {merging.uses.length === 0 ? (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={merging.drop}
                  onChange={(e) => setMerging({ ...merging, drop: e.target.checked })}
                  data-testid="referential-merge-drop"
                />
                <span>{t('referentialMerge.deleteAfter', { name: merging.ref.name })}</span>
              </label>
            ) : (
              <div>
                <p>{t('referentialMerge.kept', { count: merging.uses.length, name: merging.ref.name })}</p>
                <ul className="mt-1 text-xs text-text-secondary" data-testid="referential-merge-uses">
                  {merging.uses.map((u) => (
                    <li key={u.dossierId}>{t('referentialArchive.deleteUse', { name: u.name, count: u.copies })}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <ConfirmDeleteModal
        isOpen={deleting !== null}
        onClose={() => {
          setDeleting(null);
          setExportChoice((c) => ({ ...c, password: '', confirm: '' }));
        }}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await dropReferential(deleting.ref.id);
            load();
          } catch (err) {
            failed(err);
          }
        }}
        title={t('referentialArchive.deleteTitle')}
        message={t('referentialArchive.deleteMessage', { name: deleting?.ref.name ?? '' })}
        detail={deleting ? (
          <div className="space-y-2">
            {deleting.uses.length > 0 ? (
              <div>
                <p>{t('referentialArchive.deleteUses', { count: deleting.uses.length })}</p>
                <ul className="mt-1 text-xs text-text-secondary" data-testid="referential-delete-uses">
                  {deleting.uses.map((u) => (
                    <li key={u.dossierId}>{t('referentialArchive.deleteUse', { name: u.name, count: u.copies })}</li>
                  ))}
                </ul>
                <p className="mt-1 text-xs text-text-secondary">{t('referentialArchive.deleteCopiesStay')}</p>
              </div>
            ) : null}
            <DeleteExportChoice
              lost={t('referentialArchive.deleteLost', { elements: num(deleting.ref.elements ?? 0), links: num(deleting.ref.links ?? 0) })}
              value={exportChoice}
              onChange={setExportChoice}
            />
          </div>
        ) : undefined}
        secondary={deleting ? {
          label: t('modals:confirmDelete.exportFirst'),
          testId: 'confirm-delete-export',
          disabled: !exportReady(exportChoice),
          onClick: async () => {
            try {
              await exportOne(deleting.ref, exportChoice);
            } catch (err) {
              failed(err);
            }
          },
        } : undefined}
      />

      <Modal
        isOpen={locked !== null}
        onClose={() => {
          setLocked(null);
          setPassword('');
        }}
        title={t('referentialArchive.passwordTitle')}
        width="sm"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setLocked(null)}>{t('referentialArchive.cancel')}</Button>
            <Button variant="primary" disabled={password === ''} onClick={unlock} data-testid="referential-import-unlock">
              {t('referentialArchive.unlock')}
            </Button>
          </div>
        }
      >
        <form
          className="space-y-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void unlock();
          }}
        >
          <Input
            type="password"
            label={t('export.zip.password')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="off"
            data-testid="referential-import-password"
          />
          {passwordError ? <p className="text-xs text-error">{passwordError}</p> : null}
        </form>
      </Modal>

      <ConfirmDeleteModal
        isOpen={replacing !== null}
        onClose={() => setReplacing(null)}
        onConfirm={async () => {
          if (!replacing) return;
          // Closed first: the import shows its progress in the list's window
          const archive = replacing;
          setReplacing(null);
          void runImport(archive, true).catch(failed);
        }}
        title={t('referentialArchive.replaceTitle')}
        message={t('referentialArchive.replaceMessage', { name: replacing?.present ?? '', archive: replacing?.name ?? '' })}
        confirmLabel={t('referentialArchive.replace')}
      />
      {mapping && (
        <JsonMappingImportModal
          isOpen
          initialFile={mapping.file}
          referential={mapping.referential}
          onImported={() => {
            if (!mapping.referential.id) setName('');
          }}
          onClose={() => {
            setMapping(null);
            load();
          }}
        />
      )}
    </>
  );
}

/** A merge key as the value of its option, and back. */
function keyValue(key: MergeKey): string {
  return key.by === 'property' ? `p:${key.name}` : key.by;
}
function keyOfValue(value: string): MergeKey {
  return value.startsWith('p:') ? { by: 'property', name: value.slice(2) } : value === 'label' ? { by: 'label' } : { by: 'id' };
}

/** What a referential holds: its categories with their counts, the fields its search reads, its first rows. */
function PreviewBody({ data, num }: { data: ReferentialPreview | 'failed' | null; num: (n: number | undefined) => string }) {
  const { t } = useTranslation('modals');
  if (data === null) return <p className="text-xs text-text-secondary" data-testid="referential-preview">{t('referentialPreview.reading')}</p>;
  if (data === 'failed') return <p className="text-xs text-text-secondary" data-testid="referential-preview">{t('referentialPreview.failed')}</p>;
  const field = (f: string) => (f === 'label' ? t('referentialPreview.label') : f);
  return (
    <div className="space-y-2 text-xs" data-testid="referential-preview">
      <p data-testid="referential-preview-kinds">
        <span className="font-medium text-text-primary">{t('referentialPreview.kinds')}</span>{' '}
        <span className="text-text-secondary">
          {data.kinds.length === 0 ? '—' : data.kinds.map((k) => `${k.kind} (${num(k.count)})`).join(', ')}
          {data.moreKinds > 0 ? ` ${t('referentialPreview.moreKinds', { count: data.moreKinds })}` : ''}
        </span>
      </p>
      <p data-testid="referential-preview-searched">
        <span className="font-medium text-text-primary">{t('referentialPreview.searched')}</span>{' '}
        <span className="text-text-secondary">{data.searched.length === 0 ? '—' : data.searched.map(field).join(', ')}</span>
      </p>
      {data.rows.length > 0 ? (
        <table className="w-full" data-testid="referential-preview-rows">
          <thead>
            <tr className="text-text-secondary border-b border-border-default">
              <th className="text-left font-medium py-0.5 pr-2">{t('referentialPreview.label')}</th>
              <th className="text-left font-medium py-0.5 pr-2">{t('referentialPreview.kind')}</th>
              {data.columns.map((c) => <th key={c} className="text-left font-medium py-0.5 pr-2">{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row.id} className="text-text-primary">
                <td className="py-0.5 pr-2 max-w-48 truncate" title={row.label}>{row.label}</td>
                <td className="py-0.5 pr-2 text-text-secondary">{row.kind ?? ''}</td>
                {data.columns.map((c) => (
                  <td key={c} className="py-0.5 pr-2 max-w-40 truncate" title={row.properties[c]}>{row.properties[c]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
