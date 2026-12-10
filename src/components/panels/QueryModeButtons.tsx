import { useTranslation } from 'react-i18next';
import { Compass, LayoutList, Type } from 'lucide-react';
import { useQueryStore } from '../../stores/queryStore';

/** The editors of the query panel: visual, text, and (on a DataLake) guided. */
export function QueryModeButtons({ onMass }: { onMass: boolean }) {
  const { t } = useTranslation('panels');
  const editorMode = useQueryStore((s) => s.editorMode);
  const setEditorMode = useQueryStore((s) => s.setEditorMode);
  const button = (mode: 'visual' | 'text' | 'guided', Icon: typeof Type, label: string, testId?: string) => (
    <button
      onClick={() => setEditorMode(mode)}
      className={`flex items-center gap-1 px-2 py-1 text-xs font-medium rounded transition-colors ${
        editorMode === mode ? 'bg-accent/10 text-accent' : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'
      }`}
      data-testid={testId}
    >
      <Icon size={12} />
      {label}
    </button>
  );
  return (
    <>
      {button('visual', LayoutList, t('query.modeVisual'))}
      {button('text', Type, t('query.modeText'))}
      {onMass ? button('guided', Compass, t('query.guided.mode'), 'query-mode-guided') : null}
    </>
  );
}
