import type { Page } from '@playwright/test';

/**
 * Rows of a store of the app. A dossier's own tables come from the app itself,
 * which keeps them in NeuroneDB (one base per dossier, open in the page):
 * elements and links read through the repositories, dates rehydrated as Dexie
 * gave them. The other tables are read from the app's IndexedDB.
 */
export async function readStore<T>(page: Page, store: string): Promise<T[]> {
  return page.evaluate((name) => {
    const fromApp = (window as unknown as { __znGraphRows?: (table: string) => Promise<unknown[]> }).__znGraphRows;
    const dossierTables = ['elements', 'links', 'views', 'reports', 'canvasTabs', 'savedQueries', 'comments'];
    if (fromApp && dossierTables.includes(name)) return fromApp(name) as Promise<T[]>;
    return new Promise<T[]>((resolve, reject) => {
      const req = indexedDB.open('zeroneurone');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const all = req.result.transaction(name, 'readonly').objectStore(name).getAll();
        all.onsuccess = () => resolve(all.result as T[]);
        all.onerror = () => reject(all.error);
      };
    });
  }, store);
}
