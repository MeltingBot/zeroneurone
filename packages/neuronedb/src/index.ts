// API publique de NeuroneDB. Ce module ne fait rien à l'import (`sideEffects: false`) : le Worker et
// le stockage ne sont créés qu'à `NeuroneDB.open()`.

export { NeuroneDB, BulkLoad, type EmbeddingProvider, type OpenOptions } from './client/index';
export { NeuroneDBError, WrongKeyError, type ConflictInfo, type ErrorCode, type FormatInfo } from './errors';
// Le moteur des `regex` de `query`, pour qu'un hôte évalue les mêmes motifs de la même façon hors de la base
export { compileLinearRegex, type LinearRegex } from './planner/linearRegex';
export { DEFAULT_EDGE_FIELDS, DEFAULT_SHARED_TIMEOUT_MS, ENTRIES_LIMIT, ENTRIES_MAX, ENTRIES_REQUESTS_MAX, ID_SET_PER_CLIENT, ID_SET_SHARED_MAX, UNDATED } from './shared';
export type { CollectionInfo, CollectionStats, CommitProgress, RecoveryCollection, RecoveryReport, Contact, ContactSide, Direction, Doc, EdgeCursor, EdgeFields, EdgeInput, EngineStats, Entries, EntriesRequest, Json, LiveQuery, TimeWindow, WriteOp } from './engine';
export type { IndexExpr, IndexSpec, IntervalExpr } from './indexes/specs';
export type { Cast, ValuePick, ValueSpec } from './planner/values';
export type { QueryExpr, QueryLeaf, QueryOp, QueryFold } from './planner/query';
export type { Condition, Scalar } from './indexes/fields';
export type { Rect } from './storage/points';
