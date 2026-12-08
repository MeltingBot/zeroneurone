// Contrat commun aux moteurs comparés en P0. Les algorithmes de requête (bench/queries.ts)
// sont partagés : chaque moteur ne fournit que des accès élémentaires, réalisés avec ses propres index.

import type { CallRecord, MessageRecord, PositionRecord } from '../../generator/types';

export type Kind = 'calls' | 'positions' | 'messages';
export type Window = readonly [number, number];

export interface Box {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface PositionRow {
  id: string;
  msisdn: string;
  ts: number;
  lat: number;
  lon: number;
  source: PositionRecord['source'];
}

export interface Histogram {
  byHour: number[];
  byDay: number[];
}

export interface EngineInfo {
  name: string;
  version: string;
  /** Schéma, index et réglages utilisés, recopiés dans le fichier de résultats. */
  notes: Record<string, unknown>;
}

export type RecordOf<K extends Kind> = K extends 'calls'
  ? CallRecord
  : K extends 'positions'
    ? PositionRecord
    : MessageRecord;

export const ENGINE_NAMES = [
  'sqlite',
  'sqlite-cache',
  'sqlite-bulk',
  'sqlite-csr',
  'dexie',
  'segments',
  'segments-aes',
  'segments-xchacha',
  // Mode paginé : cache borné de blocs en clair (budget par --cache, BIGDATA.md §9.5).
  'segments-paged',
  'segments-aes-paged',
  'segments-xchacha-paged',
  // API publique de NeuroneDB (src/), P1.
  'neuronedb',
  'neuronedb-key',
] as const;
export type EngineName = (typeof ENGINE_NAMES)[number];

/** Clé de 32 octets refusée par le moteur : levée à l'ouverture, avant toute lecture de données. */
export class WrongKeyError extends Error {
  override readonly name = 'WrongKeyError';
}

/** Ce qu'un moteur doit offrir pour les requêtes de graphe Q1 à Q3 (suite « graph »). */
export interface GraphEngine {
  readonly name: EngineName;
  /** Collections importées par ce moteur. */
  readonly kinds: readonly Kind[];
  /** Charge le moteur (module WASM, VFS…) sans ouvrir de base. */
  init(): Promise<void>;
  /** Supprime la base si elle existe, puis la crée avec son schéma et ses index. */
  recreate(): Promise<void>;
  open(): Promise<void>;
  close(): Promise<void>;
  /** Écrit un lot dans une seule transaction. */
  insert<K extends Kind>(kind: K, rows: RecordOf<K>[]): Promise<void>;
  /** Appelé une fois après l'import (statistiques du planificateur, construction des index…). */
  afterImport(): Promise<void>;
  count(kind: Kind): Promise<number>;
  /** Arêtes (nœud du front, voisin) des appels dans la fenêtre, dans les deux sens. */
  expand(frontier: string[], window: Window): Promise<[string, string][]>;
  /** Parcours natifs du moteur, mesurés en plus de l'algorithme commun (BIGDATA.md §9). */
  readonly kernel?: GraphKernel;
  /**
   * Moteur chiffré : rouvre la base avec une autre clé, vérifie qu'elle est refusée par une
   * WrongKeyError avant toute lecture de données, puis la rouvre avec la bonne clé.
   */
  verifyWrongKey?(): Promise<void>;
  info(): EngineInfo;
}

/**
 * Parcours exécutés entièrement par le moteur, sur ses propres structures. Même sémantique que les
 * algorithmes communs de bench/queries.ts : mêmes résultats attendus, vérifiés par empreinte.
 */
export interface GraphKernel {
  neighborhood(start: string, depth: number, window: Window): Set<string> | Promise<Set<string>>;
  commonNeighbors(a: string, b: string, window: Window): string[] | Promise<string[]>;
  shortestPath(a: string, b: string, maxDepth: number, window: Window): string[] | null | Promise<string[] | null>;
}

/** Moteur qui répond à toutes les requêtes Q1 à Q8 (suite « read »), sans forcément accepter d'écriture après l'import. */
export interface QueryEngine extends GraphEngine {
  getCall(id: string): Promise<CallRecord | undefined>;
  /** Positions dont les coordonnées tombent dans la boîte, filtre exact compris ; `limit` borne le résultat (ordre libre). */
  positionsInBox(box: Box, window: Window | null, limit?: number): Promise<PositionRow[]>;
  positionsOf(msisdn: string, window: Window): Promise<PositionRow[]>;
  histogram(msisdn: string, periodStart: number): Promise<Histogram>;
  /** Messages contenant au moins un des termes, émis par un des expéditeurs, dans la fenêtre. */
  messagesMatching(terms: string[], senders: string[], window: Window): Promise<string[]>;
}

/** Moteur complet des bancs P0 : requêtes Q1 à Q8 et opérations courantes (suite « all »). */
export interface Engine extends QueryEngine {
  /** Incrémente la durée des appels donnés, dans une seule transaction. */
  updateCalls(ids: string[]): Promise<void>;
  deleteCalls(ids: string[]): Promise<void>;
}

/** Vrai si le moteur importe les trois collections et répond à Q1 à Q8. */
export function isQueryEngine(e: GraphEngine): e is QueryEngine {
  return (['calls', 'positions', 'messages'] as const).every((k) => e.kinds.includes(k));
}

/** Vrai si le moteur accepte aussi les écritures après l'import (opérations courantes). */
export function isMutableEngine(e: GraphEngine): e is Engine {
  return isQueryEngine(e) && 'updateCalls' in e && 'deleteCalls' in e;
}

/** Découpe un texte comme le tokeniseur unicode61 de FTS5 : celui du moteur (src/indexes/fulltext). */
export { tokenize } from '../../src/indexes/fulltext/tokenize';
