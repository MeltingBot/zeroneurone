import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '../common/Modal';
import type { BulkEdit } from '../../services/dataLakeEdit';

/**
 * A correction of every element a query found on the DataLake: a property
 * given a value, a property removed, or a tag given; confirmed with their
 * number, their copies in the graph corrected too when ticked; its progress
 * once confirmed.
 */

const INPUT = 'w-full px-2 py-1 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent';

export function DataLakeBulkEditModal({ isOpen, count, copies, progress, onConfirm, onClose }: {
  isOpen: boolean;
  /** Elements found, formatted */
  count: string;
  /** Their copies in the graph (0: no tick) */
  copies: number;
  /** Shown once confirmed, while it runs (null: not started) */
  progress: string | null;
  onConfirm: (op: BulkEdit, copy: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('panels');
  const [kind, setKind] = useState<BulkEdit['kind']>('setProperty');
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [copy, setCopy] = useState(false);
  const running = progress !== null;
  const op: BulkEdit | null =
    kind === 'setTag' ? (value.trim() !== '' ? { kind, tag: value.trim() } : null)
      : key.trim() === '' ? null
        : kind === 'setProperty' ? (value.trim() !== '' ? { kind, key: key.trim(), value } : null)
          : { kind, key: key.trim() };
  return (
    <Modal
      isOpen={isOpen}
      onClose={running ? () => {} : onClose}
      title={t('query.mass.edit')}
      width="sm"
      footer={
        <div className="flex justify-end gap-2">
          <button
            onClick={onClose}
            disabled={running}
            className="px-3 py-1.5 text-sm font-medium rounded border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary disabled:opacity-40"
          >
            {t('imported.emptyCancel')}
          </button>
          <button
            onClick={() => op && onConfirm(op, copies > 0 && copy)}
            disabled={running || op === null}
            className="px-3 py-1.5 text-sm font-medium rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40"
            data-testid="datalake-edit-confirm"
          >
            {t('query.mass.editGo')}
          </button>
        </div>
      }
    >
      <div className="space-y-2 text-sm text-text-primary" data-testid="datalake-edit-modal">
        <p>{t('query.mass.editConfirm', { formatted: count })}</p>
        <select value={kind} onChange={(e) => setKind(e.target.value as BulkEdit['kind'])} disabled={running} className={INPUT} data-testid="datalake-edit-kind">
          <option value="setProperty">{t('query.mass.editSetProperty')}</option>
          <option value="removeProperty">{t('query.mass.editRemoveProperty')}</option>
          <option value="setTag">{t('query.mass.editSetTag')}</option>
        </select>
        {kind !== 'setTag' ? (
          <input className={INPUT} placeholder={t('imported.editKey')} aria-label={t('imported.editKey')} value={key} onChange={(e) => setKey(e.target.value)} disabled={running} data-testid="datalake-edit-key" />
        ) : null}
        {kind !== 'removeProperty' ? (
          <input
            className={INPUT}
            placeholder={kind === 'setTag' ? t('imported.editTag') : t('imported.editValue')}
            aria-label={kind === 'setTag' ? t('imported.editTag') : t('imported.editValue')}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            disabled={running}
            data-testid="datalake-edit-value"
          />
        ) : null}
        {copies > 0 ? (
          <label className="flex items-center gap-1.5 text-text-secondary">
            <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} disabled={running} data-testid="datalake-edit-copy" />
            {t('query.mass.editCopies', { count: copies })}
          </label>
        ) : null}
        {running ? <p className="text-xs text-text-secondary" role="status" aria-live="polite">{progress}</p> : null}
      </div>
    </Modal>
  );
}
