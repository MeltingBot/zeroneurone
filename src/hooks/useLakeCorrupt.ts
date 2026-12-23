import { useSyncExternalStore } from 'react';
import { onDossierCorrupt } from '../db/storageSelect';

/** Dossiers whose DataLake refused a read as damaged (CORRUPT) once their base was open, this session. */
const corrupt = new Set<string>();
const subscribers = new Set<() => void>();

const tell = () => {
  for (const fn of subscribers) fn();
};

onDossierCorrupt((id) => {
  if (corrupt.has(id)) return;
  corrupt.add(id);
  tell();
});

/** Forgets that the dossier's DataLake was refused (recovered, or the recovery given up: read again). */
export function forgetLakeCorrupt(dossierId: string): void {
  if (corrupt.delete(dossierId)) tell();
}

const subscribe = (fn: () => void) => {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
};

/** Whether the dossier's DataLake refused a read as damaged since its base opened (docs/corrupt-recuperation-v1.md §7). */
export function useLakeCorrupt(dossierId: string | undefined): boolean {
  return useSyncExternalStore(subscribe, () => dossierId !== undefined && corrupt.has(dossierId));
}
