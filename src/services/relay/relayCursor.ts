/**
 * Curseur de reprise par salle : dernier message du journal du relais reçu et
 * appliqué. Renvoyé à la connexion (`since`), il évite de tout retélécharger.
 *
 * Gardé dans localStorage (une clé par salle). Les écritures sont groupées :
 * pendant un rattrapage, des milliers de messages arrivent à la suite.
 */

export interface RelayCursor {
  epoch: string;
  seq: number;
}

interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = 'zeroneurone-relay-cursor:';

function memoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

export class RelayCursorStore {
  private storage: KeyValueStorage;
  private pending = new Map<string, RelayCursor>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  private delayMs: number;

  constructor(storage?: KeyValueStorage, delayMs = 500) {
    this.delayMs = delayMs;
    this.storage = storage
      ?? (typeof localStorage !== 'undefined' ? localStorage : memoryStorage());
  }

  get(roomId: string): RelayCursor | null {
    const pending = this.pending.get(roomId);
    if (pending) return { ...pending };
    try {
      const raw = this.storage.getItem(PREFIX + roomId);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as RelayCursor;
      if (typeof parsed.epoch !== 'string' || !Number.isSafeInteger(parsed.seq) || parsed.seq < 0) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  set(roomId: string, cursor: RelayCursor): void {
    this.pending.set(roomId, { ...cursor });
    if (this.timer === null) this.timer = setTimeout(() => this.flush(), this.delayMs);
  }

  clear(roomId: string): void {
    this.pending.delete(roomId);
    try {
      this.storage.removeItem(PREFIX + roomId);
    } catch {
      // stockage indisponible : le curseur repartira de zéro
    }
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const [roomId, cursor] of this.pending) {
      try {
        this.storage.setItem(PREFIX + roomId, JSON.stringify(cursor));
      } catch {
        // quota ou stockage indisponible : on retéléchargera plus au prochain retour
      }
    }
    this.pending.clear();
  }
}

export const relayCursors = new RelayCursorStore();
