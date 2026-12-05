import type { SearchDocument, SearchResult } from '../types';
import { searchDocumentsRegex } from './regexSearch';

/** Beyond this, a regex search is stopped: the expression is taken as too slow */
export const REGEX_TIMEOUT_MS = 2000;

export type RegexWorkerRequest =
  | { type: 'docs'; docs: SearchDocument[] }
  | { type: 'search'; id: number; source: string; flags: string; limit: number };

export interface RegexWorkerResponse {
  id: number;
  results: SearchResult[];
}

export type RegexSearchOutcome =
  | { status: 'done'; results: SearchResult[] }
  /** Stopped after REGEX_TIMEOUT_MS */
  | { status: 'timeout' }
  /** Replaced by a newer search before it ended */
  | { status: 'cancelled' };

interface Pending {
  id: number;
  resolve: (outcome: RegexSearchOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Runs regex searches in a worker, one at a time: a new search replaces the
 * one still running, and a search past the delay is stopped with its worker
 * (the next one starts a fresh worker). Without workers (tests), it runs inline.
 */
export class RegexSearchRunner {
  private worker: Worker | null = null;
  /** Version of the documents the worker holds, -1 for none */
  private sentVersion = -1;
  private pending: Pending | null = null;
  private nextId = 1;

  private readonly timeoutMs: number;

  constructor(timeoutMs = REGEX_TIMEOUT_MS) {
    this.timeoutMs = timeoutMs;
  }

  /**
   * `docs` is read only when the worker does not hold `version` yet: the
   * documents cross to the worker once per change of the index.
   */
  run(docs: () => SearchDocument[], version: number, re: RegExp, limit: number): Promise<RegexSearchOutcome> {
    if (typeof Worker === 'undefined') {
      return Promise.resolve({ status: 'done', results: searchDocumentsRegex(docs(), re, limit) });
    }
    // The worker is still busy with the previous search: stop it
    if (this.pending) {
      this.settle({ status: 'cancelled' });
      this.stopWorker();
    }
    const worker = this.getWorker();
    if (this.sentVersion !== version) {
      worker.postMessage({ type: 'docs', docs: docs() } satisfies RegexWorkerRequest);
      this.sentVersion = version;
    }
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.settle({ status: 'timeout' });
        this.stopWorker();
      }, this.timeoutMs);
      this.pending = { id, resolve, timer };
      worker.postMessage({ type: 'search', id, source: re.source, flags: re.flags, limit } satisfies RegexWorkerRequest);
    });
  }

  /** Stop the worker and forget it, e.g. when the dossier closes */
  dispose(): void {
    if (this.pending) this.settle({ status: 'cancelled' });
    this.stopWorker();
  }

  private getWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('../workers/regexSearchWorker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (event: MessageEvent<RegexWorkerResponse>) => {
        if (this.pending?.id === event.data.id) this.settle({ status: 'done', results: event.data.results });
      };
      this.worker.onerror = (error) => {
        console.warn('Regex search worker failed', error);
        this.settle({ status: 'done', results: [] });
        this.stopWorker();
      };
    }
    return this.worker;
  }

  private settle(outcome: RegexSearchOutcome): void {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.pending.resolve(outcome);
    this.pending = null;
  }

  private stopWorker(): void {
    this.worker?.terminate();
    this.worker = null;
    this.sentVersion = -1;
  }
}
