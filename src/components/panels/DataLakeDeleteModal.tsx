import { useTranslation } from 'react-i18next';
import { Modal } from '../common/Modal';

/**
 * Confirmation of a deletion from the DataLake (irreversible): what goes, then
 * Cancel or the deletion; once confirmed, its progress until it is done.
 */
export function DataLakeDeleteModal({ isOpen, title, message, confirmLabel, progress, onConfirm, onClose }: {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  /** Shown once confirmed, while it runs (null: not started) */
  progress: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('panels');
  const running = progress !== null;
  return (
    <Modal
      isOpen={isOpen}
      onClose={running ? () => {} : onClose}
      title={title}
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
            onClick={onConfirm}
            disabled={running}
            className="px-3 py-1.5 text-sm font-medium rounded bg-error text-white hover:opacity-90 disabled:opacity-40"
            data-testid="datalake-delete-confirm"
          >
            {confirmLabel}
          </button>
        </div>
      }
    >
      <div className="space-y-2 text-sm text-text-primary" data-testid="datalake-delete-modal">
        <p>{message}</p>
        {running ? <p className="text-xs text-text-secondary" role="status" aria-live="polite">{progress}</p> : null}
      </div>
    </Modal>
  );
}
