import i18next from 'i18next';

/**
 * What the analyst reads for an error of the dossier's storage (NeuroneDB):
 * its code said in their language, with what to do, instead of the engine's
 * technical text. An error without a known code keeps its own message.
 * `NO_BASE`: the dossier has no DataLake base; `NOT_MOVED`: it is in the former storage; `NO_OPFS`: the
 * browser refuses its file storage, no NeuroneDB in this session (ZN's own cases).
 */
const CODES = ['BUSY', 'WRONG_KEY', 'CORRUPT', 'FORMAT', 'CONFLICT', 'CLOSED', 'NO_BASE', 'NOT_MOVED', 'NO_OPFS'] as const;

export function storageErrorText(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  const message = err instanceof Error ? err.message : typeof (err as { message?: unknown } | null)?.message === 'string' ? (err as { message: string }).message : String(err);
  // A copy refused before it started, with its figures: nothing was written
  const room = err as { neededBytes?: unknown; freeBytes?: unknown } | null;
  if (code === 'QUOTA' && typeof room?.neededBytes === 'number' && typeof room.freeBytes === 'number') {
    return i18next.t('common:errors.storageNoRoom', { needed: Math.ceil(room.neededBytes / 2 ** 20), free: Math.floor(room.freeBytes / 2 ** 20) });
  }
  if (code === 'QUOTA') return i18next.t('common:errors.storageFull');
  if (typeof code === 'string' && (CODES as readonly string[]).includes(code)) return i18next.t(`common:errors.storage.${code}`);
  if (code === 'INTERNAL') return i18next.t('common:errors.storage.INTERNAL', { message });
  return message;
}

/** Whether storageErrorText says this error in the analyst's language (a storage code it knows). */
export function isStorageError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'QUOTA' || code === 'INTERNAL' || (typeof code === 'string' && (CODES as readonly string[]).includes(code));
}

/** The error of a DataLake read when the dossier has no base. */
export const NO_BASE = { code: 'NO_BASE' } as const;
