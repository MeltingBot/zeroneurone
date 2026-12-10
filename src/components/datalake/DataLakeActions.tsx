import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDiscreetMode } from '../../hooks/useDiscreetMode';
import { Modal, Button, Input } from '../common';
import { JsonMappingImportModal } from '../modals/JsonMappingImportModal';
import { ConfirmDeleteModal } from '../modals/ConfirmDeleteModal';
import { DeleteExportChoice } from '../home/DeleteExportChoice';
import { sharedRows, type MergeKey, type SharedRows } from '../../services/referentialMerge';
import type { DataLakeActionsApi } from '../../hooks/useDataLakeActions';

/** Same files as the mapping's own file input. */
const ACCEPT = '.json,application/json,.txt,.csv,text/csv,.tsv,.xlsx,.xlsm,.ods,.parquet';
/** A referential's archive, plain or encrypted. */
const ARCHIVE_ACCEPT = '.zip,.znzip,application/zip';

/** A merge key as the value of its option, and back. */
function keyValue(key: MergeKey): string {
  return key.by === 'property' ? `p:${key.name}` : key.by;
}
function keyOfValue(value: string): MergeKey {
  return value.startsWith('p:') ? { by: 'property', name: value.slice(2) } : value === 'label' ? { by: 'label' } : { by: 'id' };
}

/** The windows and file inputs of the flows of `useDataLakeActions` (create, export, merge, delete, archive import). */
export function DataLakeActions({ actions: a }: { actions: DataLakeActionsApi }) {
  const { t } = useTranslation('modals');
  const { t: tp } = useTranslation('pages');
  const [discreet] = useDiscreetMode();
  // A dossier hidden in discreet mode is named by a neutral label
  const dossierLabel = (u: { name: string; hidden: boolean }) => (discreet && u.hidden ? tp('home.discreet.hiddenDossier') : u.name);
  const { num, busy, merging, setMerging, fileInput, archiveInput } = a;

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

  const { exporting, deleting, locked, replacing, mapping, exportChoice, setExportChoice } = a;

  return (
    <>
      <input ref={fileInput} type="file" accept={ACCEPT} className="hidden" onChange={a.onFile} />
      <input ref={archiveInput} type="file" accept={ARCHIVE_ACCEPT} className="hidden" onChange={a.onArchive} data-testid="referential-import-file" />

      <Modal
        isOpen={exporting !== null}
        onClose={a.closeExport}
        title={t('referentialArchive.exportTitle')}
        width="sm"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={a.closeExport}>{t('referentialArchive.cancel')}</Button>
            <Button
              variant="primary"
              disabled={busy !== null || !a.exportReady}
              data-testid="referential-export-go"
              onClick={() => void a.runExport()}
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
            <Button variant="primary" disabled={busy !== null} data-testid="referential-merge-go" onClick={a.confirmMerge}>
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
                {merging.options.map((r) => (
                  <option key={r.id} value={r.id}>{discreet && r.hiddenInDiscreet ? tp('home.discreet.hiddenDataLake') : r.name}</option>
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
                    <li key={u.dossierId}>{t('referentialArchive.deleteUse', { name: dossierLabel(u), count: u.copies })}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <ConfirmDeleteModal
        isOpen={deleting !== null}
        onClose={a.closeDelete}
        onConfirm={a.confirmDelete}
        title={t('referentialArchive.deleteTitle')}
        message={t('referentialArchive.deleteMessage', { name: deleting?.ref.name ?? '' })}
        detail={deleting ? (
          <div className="space-y-2">
            {deleting.uses.length > 0 ? (
              <div>
                <p>{t('referentialArchive.deleteUses', { count: deleting.uses.length })}</p>
                <ul className="mt-1 text-xs text-text-secondary" data-testid="referential-delete-uses">
                  {deleting.uses.map((u) => (
                    <li key={u.dossierId}>{t('referentialArchive.deleteUse', { name: dossierLabel(u), count: u.copies })}</li>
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
          disabled: !a.exportReady,
          onClick: a.exportBeforeDelete,
        } : undefined}
      />

      <Modal
        isOpen={locked !== null}
        onClose={a.closeLocked}
        title={t('referentialArchive.passwordTitle')}
        width="sm"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => a.closeLocked()}>{t('referentialArchive.cancel')}</Button>
            <Button variant="primary" disabled={a.password === ''} onClick={a.unlock} data-testid="referential-import-unlock">
              {t('referentialArchive.unlock')}
            </Button>
          </div>
        }
      >
        <form
          className="space-y-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void a.unlock();
          }}
        >
          <Input
            type="password"
            label={t('export.zip.password')}
            value={a.password}
            onChange={(e) => a.setPassword(e.target.value)}
            autoComplete="off"
            data-testid="referential-import-password"
          />
          {a.passwordError ? <p className="text-xs text-error">{a.passwordError}</p> : null}
        </form>
      </Modal>

      <ConfirmDeleteModal
        isOpen={replacing !== null}
        onClose={() => a.setReplacing(null)}
        onConfirm={a.confirmReplace}
        title={t('referentialArchive.replaceTitle')}
        message={t('referentialArchive.replaceMessage', { name: replacing?.present ?? '', archive: replacing?.name ?? '' })}
        confirmLabel={t('referentialArchive.replace')}
      />
      {mapping && (
        <JsonMappingImportModal
          isOpen
          initialFile={mapping.file}
          referential={mapping.referential}
          onImported={a.onImported}
          onClose={a.closeMapping}
        />
      )}
    </>
  );
}
