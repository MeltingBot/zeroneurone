import { useSyncExternalStore } from 'react';
import { storage, type TableName } from '../db/storage';

/**
 * Progress of the running import, for every format: the elements and links
 * written so far, counted by the graph store rather than by each importer. A
 * total is not known for every format, so it is a count, not a percentage.
 * Media files and DataLake documents are reported by the importer itself,
 * with their total.
 */

export interface ImportProgress {
  active: boolean;
  elements: number;
  links: number;
  /** Media files processed so far, out of the total in the archive */
  media: { done: number; total: number } | null;
  /** DataLake documents loaded so far, out of the total in the archive */
  dataLake: { done: number; total: number } | null;
}

const IDLE: ImportProgress = { active: false, elements: 0, links: 0, media: null, dataLake: null };
let snapshot: ImportProgress = IDLE;
let counts: Omit<ImportProgress, 'active'> = { elements: 0, links: 0, media: null, dataLake: null };
let running = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function publish() {
  timer = null;
  snapshot = running > 0 ? { active: true, ...counts } : IDLE;
  listeners.forEach((listener) => listener());
}

// Inserts come in thousands: publish at most every 100 ms
function schedule() {
  if (!timer) timer = setTimeout(publish, 100);
}

// Elements and links only: the progress shows those two counts
const count = (table: TableName, rows: number) => {
  if (table !== 'elements' && table !== 'links') return;
  counts[table] += rows;
  schedule();
};
let stopCounting: (() => void) | null = null;

/** Media files processed by the running import; ignored when none is running. */
export function reportMediaProgress(done: number, total: number): void {
  if (running === 0) return;
  counts.media = { done, total };
  schedule();
}

/** DataLake documents loaded by the running import; ignored when none is running. */
export function reportDataLakeProgress(done: number, total: number): void {
  if (running === 0) return;
  counts.dataLake = { done, total };
  schedule();
}

/** Runs an import while counting what it writes. Nested calls share one count. */
/** Whether an import runs in this tab (another tab asking for the dossier is told so). */
export function importRunning(): boolean {
  return running > 0;
}

export async function withImportProgress<T>(run: () => Promise<T>): Promise<T> {
  if (running++ === 0) {
    counts = { elements: 0, links: 0, media: null, dataLake: null };
    stopCounting = storage().onInsert(count);
    publish();
  }
  try {
    return await run();
  } finally {
    if (--running === 0) {
      stopCounting?.();
      stopCounting = null;
      if (timer) clearTimeout(timer);
      publish();
    }
  }
}

export function useImportProgress(): ImportProgress {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => snapshot,
  );
}
