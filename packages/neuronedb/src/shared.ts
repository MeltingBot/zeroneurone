// Ce que le client du thread principal partage avec le moteur, sans charger le moteur : constantes
// publiques et décodage de la forme compacte d'`adjacent`.

import type { EdgeFields } from './engine';

export const DEFAULT_EDGE_FIELDS: EdgeFields = { from: 'from', to: 'to', at: 'at' };

/** Nom de base valide : 1 à 128 caractères parmi [A-Za-z0-9._-], ni « . » ni « .. » (un répertoire OPFS). */
export function isBaseName(name: unknown): name is string {
  return typeof name === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(name) && name !== '.' && name !== '..';
}

/** Plus grand écart à 1970 d'une date de JavaScript, en ms (± 100 000 000 jours). */
export const MAX_DATE = 8.64e15;

/**
 * Horodatage d'une arête sans date : au-delà de toute date de JavaScript (`MAX_DATE`). Une telle arête
 * n'apparaît que dans une fenêtre illimitée : elle est ignorée des requêtes temporelles.
 */
export const UNDATED = Number.MAX_SAFE_INTEGER;

export interface PackedAdjacent {
  counts: Uint32Array;
  neighbors: string[];
}

/** Paires (nœud demandé, voisin) à partir de la forme compacte. */
export function unpackAdjacent(ids: readonly string[], p: PackedAdjacent): [string, string][] {
  const out: [string, string][] = new Array(p.neighbors.length);
  let at = 0;
  for (let k = 0; k < ids.length; k++) for (let j = 0; j < p.counts[k]!; j++) out[at] = [ids[k]!, p.neighbors[at++]!];
  return out;
}

/** entriesOf : entrées par requête par défaut. */
export const ENTRIES_LIMIT = 10_000;
/** entriesOf : entrées rendues au plus par appel, toutes requêtes confondues ; au-delà, l'appel est refusé. */
export const ENTRIES_MAX = 1_000_000;
/** entriesOf : requêtes au plus par appel. */
export const ENTRIES_REQUESTS_MAX = 100_000;

/** Version du format de stockage (historique des versions : `storage/manifest.ts`). */
export const FORMAT_VERSION = 13;

// ---------- mode partagé (`open({ shared: true })`) ----------

/** Version du protocole entre onglets : un onglet d'une autre version est refusé (`denied: 'version'`). */
export const SHARED_PROTOCOL = 1;
/** Silence du meneur au-delà duquel un suiveur le tient pour injoignable, en ms (DESIGN, décision 36). */
export const DEFAULT_SHARED_TIMEOUT_MS = 30_000;
/** Ensembles d'ids (`idSet`) au plus par client en mode partagé, et au total pour la base. */
export const ID_SET_PER_CLIENT = 16;
export const ID_SET_SHARED_MAX = 64;

/**
 * Requêtes en lecture seule. Le Worker les sert aux points de pause d'une opération longue ; en mode
 * partagé, un suiveur les renvoie au nouveau meneur après une relève.
 */
export const READ_OPS: ReadonlySet<string> = new Set(['get', 'getMany', 'adjacent', 'find', 'findIds', 'count', 'countBy', 'scan', 'collections', 'inBox', 'query', 'reach', 'edgesAmong', 'edgesBetween', 'histogram', 'contacts', 'entriesOf', 'gridCount', 'extent', 'idSet', 'idSetOfQuery', 'dropIdSet', 'search', 'inWindow', 'path', 'neighbors', 'stats', 'similar', 'similarNodes']);

/** Écritures : après une relève, leur sort est inconnu (UNKNOWN_OUTCOME). */
export const WRITE_OPS: ReadonlySet<string> = new Set(['writeMany', 'putMany', 'deleteMany', 'flush', 'compact', 'dropCollection', 'ensureCollection', 'ensureIndex', 'ensureNgramIndex', 'ensureGeoIndex', 'ensureWordIndex', 'ensurePointIndex', 'ensureIntervalIndex', 'ensureTextIndex', 'ensureVectorIndex', 'dropIndex']);
