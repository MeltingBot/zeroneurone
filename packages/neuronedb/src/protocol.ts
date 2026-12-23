// Messages entre le client (thread principal) et le Worker.

import type { Doc, EdgeCursor, EdgeFields, LiveQuery, TimeWindow, WriteOp } from './engine';
import type { Condition } from './indexes/fields';
import type { Rect } from './storage/points';
import type { QueryExpr } from './planner/query';
import type { IndexExpr, IntervalExpr } from './indexes/specs';
import type { ErrorShape } from './errors';

export interface OpenArgs {
  name: string;
  key: Uint8Array | null;
  cacheBytes?: number;
  blockBytes?: number;
  busyTimeoutMs?: number;
  deltaMaxRows?: number;
  deltaMaxBytes?: number;
  bulkChunkDocs?: number;
  bulkWorkers?: number;
  mergeMaxDocs?: number;
  maxSegments?: number;
  compress?: boolean;
  upgrade?: boolean;
  /** Mode partagé : ce Worker est celui du meneur ; `clientId` est celui de son propre onglet. */
  shared?: { clientId: string };
}

export type Request =
  | { op: 'open'; args: OpenArgs }
  | { op: 'copy'; from: string; to: string }
  | { op: 'recover'; from: string; to: string; key: Uint8Array | null; renameLostIds: boolean; progress?: true }
  | { op: 'ensureCollection'; collection: string; edges: EdgeFields | null }
  | { op: 'bulkLoad.begin'; collection: string; edges: EdgeFields | null }
  | { op: 'bulkLoad.add'; loader: number; batch: Doc[]; progress?: true }
  | { op: 'bulkLoad.commit'; loader: number; progress?: true }
  | { op: 'bulkLoad.abort'; loader: number }
  | { op: 'adjacent'; collection: string; ids: string[]; window?: TimeWindow }
  | { op: 'get'; collection: string; id: string }
  | { op: 'getMany'; collection: string; ids: string[] }
  | { op: 'putMany'; collection: string; docs: Doc[] }
  | { op: 'writeMany'; ops: WriteOp[] }
  | { op: 'subscribe'; sub: number; query: LiveQuery }
  | { op: 'unsubscribe'; sub: number }
  | { op: 'deleteMany'; collection: string; ids: string[] }
  | { op: 'flush' }
  | { op: 'compact'; collection: string }
  | { op: 'dropCollection'; collection: string }
  | { op: 'ensureIndex'; collection: string; path: string; fold?: boolean | 'case'; expr?: IndexExpr; progress?: true }
  | { op: 'dropIndex'; collection: string; path: string; kind?: 'field' | 'ngram' | 'words' | 'geo' | 'text' | 'point' | 'vector'; discard?: boolean; expr?: IndexExpr }
  | { op: 'ensureNgramIndex'; collection: string; path: string; fold?: boolean | 'case'; expr?: IndexExpr; progress?: true }
  | { op: 'ensureWordIndex'; collection: string; path: string; expr?: IndexExpr; progress?: true }
  | { op: 'ensureGeoIndex'; collection: string; path: string; expr?: IndexExpr; progress?: true }
  | { op: 'find'; collection: string; where: Record<string, Condition>; limit?: number; after?: string | null }
  | { op: 'findIds'; collection: string; where: Record<string, Condition>; limit?: number; after?: string | null }
  | { op: 'count'; collection: string; where: Record<string, Condition> }
  | { op: 'countBy'; collection: string; path: string; limit?: number; idSet?: string; order?: 'desc' | 'asc'; index?: { fold?: boolean | 'case' } & IndexExpr }
  | { op: 'scan'; collection: string; limit?: number; after?: string | null }
  | { op: 'snapshot.open'; collection: string }
  | { op: 'snapshot.scan'; snapshot: number; limit?: number; after?: string | null }
  | { op: 'snapshot.release'; snapshot: number }
  | { op: 'collections' }
  | { op: 'ensurePointIndex'; collection: string; name: string; x: string; y: string; where?: { path: string; equals: string }; progress?: true }
  | { op: 'ensureIntervalIndex'; collection: string; name: string; start: string; end?: string; expr?: IntervalExpr; progress?: true }
  | { op: 'inBox'; collection: string; name: string; rect: Rect; limit?: number; idSet?: string }
  | { op: 'extent'; collection: string; name: string }
  | { op: 'gridCount'; collection: string; name: string; rect: Rect; cols: number; rows: number; idSet?: string }
  | { op: 'idSet'; ids: string[] }
  | { op: 'idSetOfQuery'; collection: string; expr: QueryExpr }
  | { op: 'dropIdSet'; set: string }
  | { op: 'ensureTextIndex'; collection: string; name: string; paths: string[]; progress?: true }
  | { op: 'similarNodes'; collection: string; id: string; k?: number; window?: TimeWindow }
  | { op: 'ensureVectorIndex'; collection: string; name: string; path: string; dims: number; progress?: true }
  | { op: 'similar'; collection: string; name: string; vector: number[]; k?: number; among?: string[]; where?: QueryExpr }
  | { op: 'search'; collection: string; name: string; text: string; limit?: number; after?: string | null; prefix?: boolean; rank?: boolean }
  | { op: 'inWindow'; collection: string; name: string; window: TimeWindow; limit?: number; after?: string | null }
  | { op: 'path'; collection: string; a: string; b: string; maxDepth?: number; window?: TimeWindow }
  | { op: 'neighbors'; collection: string; id: string; depth?: number; window?: TimeWindow; limit?: number }
  | { op: 'contacts'; collection: string; id: string; window?: TimeWindow; limit?: number }
  | { op: 'entriesOf'; collection: string; requests: { id: string; window?: TimeWindow }[]; direction?: 'out' | 'in' | 'both'; limit?: number }
  | { op: 'query'; collection: string; expr: QueryExpr; limit?: number; after?: string | null; indexOnly?: boolean }
  | { op: 'reach'; collection: string; ids: string[]; depth?: number; window?: TimeWindow }
  | { op: 'edgesAmong'; collection: string; ids: string[]; window?: TimeWindow }
  | { op: 'edgesBetween'; collection: string; a: string; b: string; window?: TimeWindow; limit?: number; after?: EdgeCursor }
  | { op: 'histogram'; collection: string; id: string; window?: TimeWindow; buckets: number; direction?: 'out' | 'in' | 'both' }
  | { op: 'stats' }
  | { op: 'close' };

export type Reply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: ErrorShape };

/** Avancement d'une requête en cours (`progress` : son id), envoyé par le Worker quand elle l'a demandé. */
export type ProgressEvent = { progress: number; step: string; done: number; total: number };

/** Message du Worker sans requête : nouveau résultat (ou erreur) d'un abonnement. */
export type LiveEvent = { live: number; result: unknown } | { live: number; error: ErrorShape };
