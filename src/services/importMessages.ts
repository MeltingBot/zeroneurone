/** Import messages (errors and warnings) in the interface language */

import i18next from 'i18next';
import { isStorageError, storageErrorText } from '../utils/storageErrorText';
import frImportData from '../locales/fr/importData.json';

function interpolate(text: string, options?: Record<string, unknown>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    options && name in options ? String(options[name]) : match
  );
}

/**
 * Text of `importData:<key>`. Before i18next is initialised (unit tests,
 * early errors), falls back to the French text of the same key. A key with
 * plural forms (`<key>_one`, `<key>_other`) takes the one of `count`.
 */
export function importMessage(key: string, options?: Record<string, unknown>): string {
  if (i18next.isInitialized && i18next.exists(`importData:${key}`, options ?? {})) {
    return i18next.t(`importData:${key}`, options ?? {}) as string;
  }
  const at = (path: string) => path
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], frImportData);
  const count = options?.count;
  const plural = typeof count === 'number' ? at(`${key}_${count < 2 ? 'one' : 'other'}`) : undefined;
  const french = typeof plural === 'string' ? plural : at(key);
  return typeof french === 'string' ? interpolate(french, options) : key;
}

/** Message of an unexpected error caught during an import */
export function errorText(error: unknown): string {
  // A storage error (NeuroneDB, no OPFS…) said in the analyst's language, with what to do
  if (isStorageError(error)) return storageErrorText(error);
  return error instanceof Error ? error.message : importMessage('common.unknownError');
}
