import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useDossierStore, useSyncStore, useUIStore } from '../stores';
import { useStorageMove } from '../stores/storageMoveStore';

/**
 * The open dossier, still in the former storage, moved to the new one: it is
 * left for the home page, which moves it there (closed: its last writes done)
 * and offers to reopen it. Not from a shared session: leaving one has its own
 * warning (DossierPage), so `available` is false there, nor without NeuroneDB.
 */
export function useMoveOpenDossier(): { available: boolean; move: (beforeLeave?: () => void) => void } {
  const id = useDossierStore((s) => s.currentDossier?.id);
  const shared = useSyncStore((s) => s.mode === 'shared');
  // No NeuroneDB in this page (private browsing): nothing can move
  const unavailable = useStorageMove((s) => s.state === 'unavailable');
  const navigate = useNavigate();
  const move = useCallback((beforeLeave?: () => void) => {
    if (!id || shared) return;
    // Kept even when empty: a dossier made for an import is deleted when the import is given up
    useUIStore.getState().setProvisionalDossierId(null);
    useStorageMove.getState().ask({ dossierId: id, reopen: true });
    beforeLeave?.();
    navigate('/');
  }, [id, shared, navigate]);
  return { available: id !== undefined && !shared && !unavailable, move };
}
