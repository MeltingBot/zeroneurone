import { create } from 'zustand';
import { storageMoveState } from '../db/storageSelect';
import type { DossierId } from '../types';

/** What is asked: every dossier of the former storage, or one (from its card, or from inside it: reopened after). */
type MoveRequest = { dossierId: null } | { dossierId: DossierId; reopen?: boolean };

interface StorageMoveStore {
  /** Where the user stands (storageMoveState), null until known */
  state: 'agreed' | 'later' | 'ask' | null;
  /** Changes at each move: the home page reads again which dossiers are in the former storage */
  version: number;
  request: MoveRequest | null;
  ask: (request: MoveRequest) => void;
}

/** Shared by the home page (button, cards) and a dossier asking for its own move before the home page opens. */
export const useStorageMove = create<StorageMoveStore>((set) => ({
  state: null,
  version: 0,
  request: null,
  ask: (request) => set({ request }),
}));

/** Where the user stands, read again after a move or an answer. */
export async function refreshStorageMoveState(): Promise<void> {
  const state = await storageMoveState();
  useStorageMove.setState((s) => ({ state, version: s.version + 1 }));
}

