import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { unfinishedEncryption } from '../../db/storageSelect';
import { useEncryptionStore } from '../../stores/encryptionStore';

/**
 * On the home page: encryption was turned on but stopped before every
 * dossier was copied under the key (storage full), so some of them are still
 * in plaintext on the disk. Said until it is finished, from the encryption
 * settings (`onOpen`). Checked again whenever `recheck` changes.
 */
export function EncryptionUnfinishedNotice({ onOpen, recheck }: { onOpen: () => void; recheck: unknown }) {
  const { t } = useTranslation('modals');
  const isEnabled = useEncryptionStore((s) => s.isEnabled);
  const isReady = useEncryptionStore((s) => s.isReady);
  const [left, setLeft] = useState<{ dossiers: number; referentials: number } | null>(null);

  useEffect(() => {
    if (!isReady || !isEnabled) return;
    let cancelled = false;
    void unfinishedEncryption()
      .then((u) => {
        if (!cancelled) setLeft(u ? { dossiers: u.dossiers, referentials: u.referentials } : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isReady, isEnabled, recheck]);

  if (!isEnabled || left === null) return null;
  return (
    <div
      data-testid="encryption-unfinished-notice"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-3 py-2 bg-bg-primary border border-warning/40 rounded text-xs text-warning"
    >
      <AlertTriangle size={13} className="shrink-0" />
      <span>
        {t('encryption.unfinishedShort', { count: left.dossiers })}
        {left.referentials > 0 && ` ${t('encryption.unfinishedReferentials', { count: left.referentials })}`}
      </span>
      <button
        onClick={onOpen}
        className="border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary px-2 py-1 text-xs font-medium rounded"
      >
        {t('encryption.finishButton')}
      </button>
    </div>
  );
}
