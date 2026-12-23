import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from './Modal';
import { Button } from './Button';
import { useDossierStore } from '../../stores/dossierStore';
import { useSyncStore } from '../../stores/syncStore';
import { useLakeCorrupt } from '../../hooks/useLakeCorrupt';

/**
 * "Try to recover the DataLake", next to a read of the open dossier's DataLake refused as damaged
 * (CORRUPT; useLakeCorrupt): the dossier closed, its recovery started (leaveForRecovery). In a shared
 * session, asked first as "Back" asks: the session is left. Nothing when the DataLake was not refused.
 * `lake`: the key of the DataLake read; a referential's (shared) gives nothing.
 */
export function LakeRecoverLink({ lake, shared = false }: { lake: string; shared?: boolean }) {
  const { t } = useTranslation('pages');
  const corrupt = useLakeCorrupt(shared ? undefined : lake);
  const inSession = useSyncStore((s) => s.mode === 'shared');
  const [asking, setAsking] = useState(false);
  if (!corrupt) return null;
  const leave = () => {
    setAsking(false);
    useDossierStore.getState().leaveForRecovery();
  };
  return (
    <>
      <button onClick={() => (inSession ? setAsking(true) : leave())} className="text-sm text-accent hover:underline" data-testid="lake-recover">
        {t('dossier.recovery.start')}
      </button>
      <Modal
        isOpen={asking}
        onClose={() => setAsking(false)}
        title={t('dossier.collab.leaveTitle')}
        width="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAsking(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="primary" onClick={leave}>
              {t('dossier.collab.leave')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-text-secondary">{t('dossier.collab.leaveMessage')}</p>
        <p className="text-sm text-text-secondary mt-2">{t('dossier.collab.rejoinMessage')}</p>
      </Modal>
    </>
  );
}
