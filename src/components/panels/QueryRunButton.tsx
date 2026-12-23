import { useTranslation } from 'react-i18next';
import { Play } from 'lucide-react';
import { useQueryStore } from '../../stores/queryStore';
import { useMassQuery } from '../../services/massQuery';
import { IconButton } from '../common';

/**
 * Runs the query on the DataLake (`lake`: its key, lakeKey): a query there reads its base, so it runs on demand,
 * not while it is typed. Enabled when the query typed is not the one whose answer is shown (or that one failed).
 */
export function QueryRunButton({ lake }: { lake: string }) {
  const { t } = useTranslation('panels');
  const ready = useQueryStore((s) => s.currentAst !== null && s.parseError === null);
  const key = useQueryStore((s) => `${lake}\n${s.currentText.trim()}`);
  const shown = useMassQuery((s) => s.key === key && s.phase !== 'failed');
  return (
    <IconButton
      size="sm"
      onClick={() => useQueryStore.getState().execute({ run: true })}
      disabled={!ready || shown}
      aria-label={`${t('query.execute')} (Ctrl+Enter)`}
      title={`${t('query.execute')} (Ctrl+Enter)`}
      data-testid="query-run"
    >
      <Play size={14} />
    </IconButton>
  );
}
