import { useTranslation } from 'react-i18next';
import { useImportProgress } from '../../services/importProgress';

/** Media, elements, links and DataLake documents written by the running import; nothing when idle. */
export function ImportProgressLine({ className = 'text-xs text-text-secondary' }: { className?: string }) {
  const { t, i18n } = useTranslation('modals');
  const progress = useImportProgress();
  if (!progress.active) return null;
  const { media, dataLake } = progress;
  const format = (n: number) => n.toLocaleString(i18n.language);
  const parts = [
    media !== null && media.total > 0 && t('import.progressMedia', { done: format(media.done), total: format(media.total) }),
    progress.elements + progress.links > 0 && t('import.progress', { elements: format(progress.elements), links: format(progress.links) }),
    dataLake !== null && dataLake.total > 0 && t('import.progressDataLake', { done: format(dataLake.done), total: format(dataLake.total) }),
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <p className={className} aria-live="polite" data-testid="import-progress">
      {parts.join(' · ')}
    </p>
  );
}
