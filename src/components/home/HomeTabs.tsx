import { useTranslation } from 'react-i18next';
import type { HomeTab } from '../../hooks/useHomeTab';

const TABS: HomeTab[] = ['dossiers', 'datalakes'];

/** The tabs of the home list: Dossiers | DataLakes (`tabs`: those shown), each with its count once known. */
export function HomeTabs({ tab, onChange, counts, tabs = TABS }: { tab: HomeTab; onChange: (tab: HomeTab) => void; counts?: Partial<Record<HomeTab, number | null>>; tabs?: readonly HomeTab[] }) {
  const { t } = useTranslation('pages');
  const label = (id: HomeTab) => (id === 'dossiers' ? t('home.tabDossiers') : t('home.tabDataLakes'));
  return (
    <div role="tablist" className="flex items-center gap-1 border-b border-border-default mb-4" data-testid="home-tabs">
      {tabs.map((id) => {
        const active = tab === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            id={`home-tab-${id}`}
            aria-selected={active}
            onClick={() => onChange(id)}
            className={`px-3 py-1.5 text-sm -mb-px border-b-2 transition-colors ${
              active
                ? 'border-accent font-semibold text-text-primary'
                : 'border-transparent text-text-secondary hover:text-text-primary'
            }`}
            data-testid={`home-tab-${id}`}
          >
            {label(id)}
            {typeof counts?.[id] === 'number' && (
              <span className={`ml-1.5 tabular-nums ${active ? 'font-normal text-text-secondary' : 'text-text-tertiary'}`} data-testid={`home-tab-count-${id}`}>{counts[id]}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
