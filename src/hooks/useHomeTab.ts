import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

export type HomeTab = 'dossiers' | 'datalakes';

/** The tab named by the `tab` parameter of the URL (dossiers when absent or unknown). */
export function parseHomeTab(value: string | null): HomeTab {
  return value === 'datalakes' ? 'datalakes' : 'dossiers';
}

/** The tab of the home page, kept in the URL (`/?tab=datalakes`) so that a reload or a link returns to it. */
export function useHomeTab(): [HomeTab, (tab: HomeTab) => void] {
  const [params, setParams] = useSearchParams();
  const tab = parseHomeTab(params.get('tab'));
  const setTab = useCallback(
    (next: HomeTab) => {
      setParams(
        (cur) => {
          const out = new URLSearchParams(cur);
          if (next === 'dossiers') out.delete('tab');
          else out.set('tab', next);
          return out;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return [tab, setTab];
}
