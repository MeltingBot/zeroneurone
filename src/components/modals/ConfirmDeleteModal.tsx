import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import { Modal, Button, DropdownMenu, DropdownItem } from '../common';
import { ExportPasswordFields } from '../home/DeleteExportChoice';
import { exportReady, type DeleteExportState } from '../../services/dossierZipExport';

interface ConfirmDeleteModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  title: string;
  message: string;
  confirmLabel?: string;
  /** Shown under the message (what would be lost) */
  detail?: ReactNode;
  /**
   * An export offered before deleting: a menu next to Cancel (plain ZIP or encrypted), the password asked in a
   * window of its own; this one stays open. `onExport` gets the password of an encrypted export. `encryptedFirst`:
   * the encrypted one on top (ZN's own storage encrypted).
   */
  exportFirst?: { onExport: (password?: string) => Promise<void>; encryptedFirst?: boolean };
  /** A plain button next to Cancel (e.g. an export of what is deleted); this window stays open */
  secondaryAction?: { label: string; title?: string; onClick: () => void | Promise<void>; testId?: string };
}

const NO_SECRET: DeleteExportState = { encrypted: true, password: '', confirm: '' };

export function ConfirmDeleteModal({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel,
  detail,
  exportFirst,
  secondaryAction,
}: ConfirmDeleteModalProps) {
  const { t } = useTranslation(['modals', 'common']);
  const [isLoading, setIsLoading] = useState(false);
  const [isSecondary, setIsSecondary] = useState(false);
  // The password of an encrypted export, being typed (null: not asked)
  const [secret, setSecret] = useState<DeleteExportState | null>(null);
  const label = confirmLabel || t('modals:confirmDelete.confirm');
  const close = () => {
    setSecret(null);
    onClose();
  };
  const runExport = async (password?: string) => {
    if (!exportFirst) return;
    setIsSecondary(true);
    try {
      await exportFirst.onExport(password);
      setSecret(null);
    } finally {
      setIsSecondary(false);
    }
  };

  const runSecondary = async () => {
    if (!secondaryAction) return;
    setIsSecondary(true);
    try {
      await secondaryAction.onClick();
    } finally {
      setIsSecondary(false);
    }
  };

  const handleConfirm = async () => {
    setIsLoading(true);
    try {
      await onConfirm();
      close();
    } catch (err) {
      // Not deleted: the window stays open (the caller has said why)
      console.warn('[ZN] Deletion failed', err);
    } finally {
      setIsLoading(false);
    }
  };

  const plain = (
    <DropdownItem key="plain" onClick={() => void runExport()} data-testid="confirm-delete-export-plain">
      <span className="flex items-center justify-between gap-4">
        {t('modals:export.zip.standard')}
        <span className="text-xs font-mono text-text-tertiary">.zip</span>
      </span>
    </DropdownItem>
  );
  const encrypted = (
    <DropdownItem key="encrypted" onClick={() => setSecret(NO_SECRET)} data-testid="confirm-delete-export-encrypted">
      <span className="flex items-center justify-between gap-4">
        {t('modals:export.zip.encrypted')}
        <span className="text-xs font-mono text-text-tertiary">.znzip</span>
      </span>
    </DropdownItem>
  );

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={close}
        title={title}
        width="sm"
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              {t('common:actions.cancel')}
            </Button>
            {exportFirst ? (
              <DropdownMenu
                direction="up"
                trigger={
                  <Button variant="secondary" disabled={isSecondary || isLoading} data-testid="confirm-delete-export">
                    {t('common:actions.export')}
                    <ChevronDown size={14} />
                  </Button>
                }
              >
                {exportFirst.encryptedFirst ? [encrypted, plain] : [plain, encrypted]}
            </DropdownMenu>
            ) : null}
            {secondaryAction ? (
              <Button
                variant="secondary"
                onClick={() => void runSecondary()}
                disabled={isSecondary || isLoading}
                title={secondaryAction.title}
                className="whitespace-nowrap"
                data-testid={secondaryAction.testId}
              >
                {secondaryAction.label}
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
      <Modal
        isOpen={secret !== null}
        onClose={() => setSecret(null)}
        title={t('modals:export.zip.encrypted')}
        width="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setSecret(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={isSecondary || !secret || !exportReady(secret)}
              onClick={() => void runExport(secret?.password)}
              data-testid="confirm-delete-password-go"
            >
              {t('common:actions.export')}
            </Button>
          </>
        }
      >
        {secret ? <ExportPasswordFields value={secret} onChange={setSecret} /> : null}
      </Modal>
    </>
  );
}
