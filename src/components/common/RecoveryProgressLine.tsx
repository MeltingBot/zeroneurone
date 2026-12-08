import { useTranslation } from 'react-i18next';

/**
 * "Recovering…", then the documents dealt with out of those to read once the engine tells them, and that
 * it may last (minutes on a large DataLake: docs/corrupt-recuperation-v1.md §7.5).
 */
export function RecoveryProgressLine({ progress, testId, small = false }: { progress: { done: number; total: number } | null; testId: string; small?: boolean }) {
  const { t, i18n } = useTranslation('pages');
  const num = (n: number) => n.toLocaleString(i18n.language);
  return (
    <div className={`flex flex-col ${small ? 'items-start text-xs' : 'items-center text-sm'} gap-1 text-text-secondary`} data-testid={testId}>
      <span data-testid={`${testId}-count`}>
        {progress !== null && progress.total > 0 ? t('dossier.recovery.progress', { done: num(progress.done), total: num(progress.total) }) : t('dossier.recovery.running')}
      </span>
      <span className="text-xs">{t('dossier.recovery.long')}</span>
    </div>
  );
}
