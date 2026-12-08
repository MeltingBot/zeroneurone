import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Button } from '../common';
import { backupService } from '../../services/backupService';
import { downloadBlob } from '../../utils/download';
import { dossiersToMove, moveAlreadyAgreed, moveDossiers } from '../../db/storageSelect';
import { storageErrorText } from '../../utils/storageErrorText';

/**
 * Set in this tab when a move failed: the move agreed is not resumed on its
 * own again before the next opening of ZN, so a dossier that cannot move does
 * not show its failure at each return to the home page.
 */
const MOVE_FAILED = 'zn:storage:moveFailed';

function sessionFlag(write?: true): boolean {
  try {
    if (write) sessionStorage.setItem(MOVE_FAILED, new Date().toISOString());
    return sessionStorage.getItem(MOVE_FAILED) !== null;
  } catch {
    return false;
  }
}

type Step =
  | { kind: 'hidden' }
  | { kind: 'ask'; count: number; note: string | null }
  | { kind: 'saving'; count: number }
  | { kind: 'moving'; done: number; total: number }
  | { kind: 'done' }
  | { kind: 'failed'; message: string };

/**
 * The dossiers of an installation from before (in the Dexie tables) move to
 * the new storage, one NeuroneDB base each, only with the user's agreement,
 * after offering a full backup: the move is one way, and an earlier version of
 * ZN cannot open the moved dossiers. Asked on the home page while some are
 * left; a move once agreed and interrupted resumes without asking again, and
 * one that failed is tried again at the next opening of ZN.
 */
export function StorageMoveModal() {
  const { t } = useTranslation(['modals', 'common']);
  const [step, setStep] = useState<Step>({ kind: 'hidden' });

  const move = async () => {
    setStep({ kind: 'moving', done: 0, total: 0 });
    try {
      await moveDossiers((done, total) => setStep({ kind: 'moving', done, total }));
      setStep({ kind: 'done' });
    } catch (err) {
      sessionFlag(true);
      setStep({ kind: 'failed', message: storageErrorText(err) });
    }
  };

  useEffect(() => {
    let cancelled = false;
    void dossiersToMove()
      .then((list) => {
        if (cancelled || list.length === 0) return;
        if (moveAlreadyAgreed()) {
          if (!sessionFlag()) void move();
        } else setStep({ kind: 'ask', count: list.length, note: null });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // Checked once, at the home page's first display
  }, []);

  const backup = async (count: number) => {
    setStep({ kind: 'saving', count });
    try {
      const blob = await backupService.exportAll();
      downloadBlob(blob, `zeroneurone_backup_${new Date().toISOString().slice(0, 10)}.zip`);
      setStep({ kind: 'ask', count, note: t('modals:storageMove.backupDone') });
    } catch (err) {
      setStep({ kind: 'ask', count, note: t('modals:storageMove.backupFailed', { message: err instanceof Error ? err.message : String(err) }) });
    }
  };

  if (step.kind === 'hidden') return null;
  const busy = step.kind === 'saving' || step.kind === 'moving';
  const close = () => {
    if (!busy) setStep({ kind: 'hidden' });
  };

  return (
    <Modal
      isOpen
      onClose={close}
      title={t('modals:storageMove.title')}
      width="md"
      footer={
        step.kind === 'ask' || step.kind === 'saving' ? (
          <>
            <Button variant="secondary" onClick={() => backup(step.count)} disabled={busy} data-testid="storage-move-backup">
              {step.kind === 'saving' ? t('modals:storageMove.saving') : t('modals:storageMove.backup')}
            </Button>
            <Button variant="secondary" onClick={close} disabled={busy} data-testid="storage-move-later">
              {t('modals:storageMove.later')}
            </Button>
            <Button variant="primary" onClick={move} disabled={busy} data-testid="storage-move-confirm">
              {t('modals:storageMove.move')}
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={close} disabled={busy} data-testid="storage-move-close">
            {t('common:actions.close')}
          </Button>
        )
      }
    >
      <div className="space-y-2 text-sm text-text-secondary" data-testid="storage-move">
        {(step.kind === 'ask' || step.kind === 'saving') && (
          <>
            <p>{t('modals:storageMove.intro', { count: step.count })}</p>
            <p className="text-text-primary">{t('modals:storageMove.oneWay')}</p>
            <p>{t('modals:storageMove.backupHint')}</p>
            {step.kind === 'ask' && step.note !== null ? <p className="text-xs text-text-tertiary">{step.note}</p> : null}
          </>
        )}
        {step.kind === 'moving' ? <p>{t('modals:storageMove.moving', { done: step.done, total: step.total })}</p> : null}
        {step.kind === 'done' ? <p data-testid="storage-move-done">{t('modals:storageMove.done')}</p> : null}
        {step.kind === 'failed' ? <p className="text-error">{t('modals:storageMove.failed', { message: step.message })}</p> : null}
      </div>
    </Modal>
  );
}
