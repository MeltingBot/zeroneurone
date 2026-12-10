import { useCallback, useSyncExternalStore } from 'react';

const KEY = 'zeroneurone:discreet-mode';
const EVENT = 'zeroneurone:discreet-mode-changed';

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/**
 * The discreet mode of the home page: a preference of this device (localStorage holds a flag, no data), shared by
 * every component that names dossiers. While on, the dossiers marked hidden show as neutral masks.
 */
export function useDiscreetMode(): [boolean, () => void] {
  const discreet = useSyncExternalStore(subscribe, read, () => false);
  const toggle = useCallback(() => {
    try {
      localStorage.setItem(KEY, read() ? '0' : '1');
    } catch {
      return;
    }
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [discreet, toggle];
}
