import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Button } from '../common';

interface ConfirmDeleteModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  title: string;
  message: string;
  confirmLabel?: string;
  /** Shown under the message (what would be lost) */
  detail?: ReactNode;
  /** A secondary action next to Cancel (export first): the window stays open */
  secondary?: { label: string; onClick: () => Promise<void>; testId?: string; disabled?: boolean };
}

export function ConfirmDeleteModal({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel,
  detail,
  secondary,
}: ConfirmDeleteModalProps) {
  const { t } = useTranslation(['modals', 'common']);
  const [isLoading, setIsLoading] = useState(false);
  const [isSecondary, setIsSecondary] = useState(false);
  const label = confirmLabel || t('modals:confirmDelete.confirm');

  const handleConfirm = async () => {
    setIsLoading(true);
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      // Not deleted: the window stays open (the caller has said why)
      console.warn('[ZN] Deletion failed', err);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      width="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          {secondary ? (
            <Button
              variant="secondary"
              disabled={isSecondary || isLoading || secondary.disabled}
              data-testid={secondary.testId}
              onClick={async () => {
                setIsSecondary(true);
                try {
                  await secondary.onClick();
                } finally {
                  setIsSecondary(false);
                }
              }}
            >
              {secondary.label}
            </Button>
          ) : null}
          <Button
            variant="primary"
            onClick={handleConfirm}
            disabled={isLoading || isSecondary}
            className="bg-error hover:bg-error/90"
            data-testid="confirm-delete"
          >
            {isLoading ? t('modals:confirmDelete.deleting') : label}
          </Button>
        </>
      }
    >
      <p className="text-sm text-text-secondary">{message}</p>
      {detail ? <div className="mt-2 text-sm text-text-primary" data-testid="confirm-delete-detail">{detail}</div> : null}
    </Modal>
  );
}
