import Dexie, { type Table } from 'dexie';
import type { DossierId } from '../types';

/** A referential as recorded (table `referentials`). */
export interface ReferentialRow {
  id: string;
  name: string;
  /** Its NeuroneDB base: `znref-<id>`, or `znref-<id>-b` after a re-encryption. */
  base: string;
  encrypted?: boolean;
  /** The base it replaces (a re-encryption, a replacement), until that one is deleted. */
  stale?: string;
  elements?: number;
  links?: number;
  createdAt: number;
  /** When its rows last changed by an import, merge, reimport or archive (not set on an older record). */
  updatedAt?: number;
  /** Local display preference: masked on the home page while the discreet mode is on. Never exported. */
  hiddenInDiscreet?: boolean;
}

/**
 * Where the new storage keeps its own records, in a database of its own: the
 * main database (`zeroneurone`, Dexie) keeps its schema version, so that an
 * earlier version of ZeroNeurone still opens it, and the dossiers not moved
 * yet with it. Holds dossier ids, base names, counts, row ids, and the names
 * of the referentials: nothing of the dossiers' content.
 */
class StorageDatabase extends Dexie {
  /**
   * Which NeuroneDB base holds a dossier, and its counts when the base last closed (home page): `elements`,
   * `links`, `lake` cleared once it opens again; `last` kept, for a base another tab holds.
   */
  storageBases!: Table<{ dossierId: DossierId; base: string; encrypted?: boolean; elements?: number; links?: number; lake?: number; last?: { elements: number; links: number; lake?: number }; stale?: string }, DossierId>;
  /** Rows a plugin wrote to a closed dossier's copy, carried into its Y.Doc at its next opening. */
  pendingRows!: Table<{ dossierId: DossierId; table: 'elements' | 'links'; id: string; fields: string[] | null }, [string, string, string]>;
  /**
   * Referentials: DataLakes shared by several dossiers, each in its own NeuroneDB base (`znref-<id>`),
   * with whether it is encrypted and its counts when it last closed (docs/datalake-commun-v1.md §3.2).
   */
  referentials!: Table<ReferentialRow, string>;
  /** Which dossiers use which referential (made at a dossier's first copy of one of its rows). */
  dossierReferentials!: Table<{ dossierId: DossierId; referentialId: string; attachedAt: number }, [string, string]>;
  /**
   * Which write of its row each copy of a referential row in a dossier's graph is aligned on (the row's
   * `rev` as read; 0: to be checked once, docs/datalake-commun-v1.md §7). A cache: the graph says which
   * copies exist (its `DataLake` and `DataLakeRef` properties).
   */
  referentialCopies!: Table<{ dossierId: DossierId; referentialId: string; rowId: string; alignedAt: number }, [string, string, string]>;

  constructor() {
    super('zeroneurone-storage');
    this.version(1).stores({
      storageBases: 'dossierId',
      pendingRows: '[dossierId+table+id], dossierId',
    });
    this.version(2).stores({
      referentials: 'id',
      dossierReferentials: '[dossierId+referentialId], dossierId, referentialId',
      referentialCopies: '[dossierId+referentialId+rowId], [dossierId+referentialId], dossierId, referentialId',
    });
  }
}

export const storageDb = new StorageDatabase();
