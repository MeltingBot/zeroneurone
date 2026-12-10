import { useCallback, useState } from 'react';

export type HomeView = 'grid' | 'list';

const KEY = 'zeroneurone:home-view';

function read(): HomeView {
  try {
    return localStorage.getItem(KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

/** How the dossiers of the home page are laid out, grid or list: a preference of this device (localStorage). */
export function useHomeView(): [HomeView, (view: HomeView) => void] {
  const [view, setView] = useState<HomeView>(read);
  const set = useCallback((next: HomeView) => {
    setView(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // Not kept: the choice holds until the page is closed
    }
  }, []);
  return [view, set];
}
