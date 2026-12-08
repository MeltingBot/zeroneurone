import sqlite3InitModule, {
  type BindableValue,
  type Database,
  type PreparedStatement,
  type SAHPoolUtil,
  type SqlValue,
  type Sqlite3Static,
} from '@sqlite.org/sqlite-wasm';
import type { CallRecord } from '../../generator/types';
import { csrBytes } from './csr';
import { CsrGraph, csrKernel } from './csrGraph';
import { type Box, type Engine, type EngineInfo, type GraphKernel, type Histogram, type Kind, type PositionRow, type RecordOf, type Window } from './types';

// « SQLite WASM seul » : ce que SQLite offre sans couche NeuroneDB. Index B-tree classiques,
// R*Tree pour les positions, FTS5 en contenu externe pour les messages, réglages par défaut
// (sauf temp_store, voir plus bas).

const DB_NAME = '/bench.sqlite3';

const TABLES = `
CREATE TABLE calls(id TEXT PRIMARY KEY, type TEXT NOT NULL, caller TEXT NOT NULL, callee TEXT NOT NULL,
  ts INTEGER NOT NULL, duration INTEGER NOT NULL, cell TEXT, imei TEXT);
CREATE TABLE positions(id TEXT PRIMARY KEY, msisdn TEXT NOT NULL, ts INTEGER NOT NULL, lat REAL NOT NULL,
  lon REAL NOT NULL, acc INTEGER, source TEXT NOT NULL, cell TEXT);
CREATE TABLE messages(id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, ts INTEGER NOT NULL,
  app TEXT, text TEXT NOT NULL);
`;

/** Index secondaires, R*Tree, FTS5 et déclencheurs qui les tiennent à jour. */
const INDEXES = `
CREATE INDEX calls_caller_ts ON calls(caller, ts);
CREATE INDEX calls_callee_ts ON calls(callee, ts);
CREATE INDEX calls_ts ON calls(ts);

CREATE INDEX positions_msisdn_ts ON positions(msisdn, ts);
CREATE INDEX positions_ts ON positions(ts);
CREATE VIRTUAL TABLE positions_rt USING rtree(rid, minLat, maxLat, minLon, maxLon);
INSERT INTO positions_rt SELECT rowid, lat, lat, lon, lon FROM positions;
CREATE TRIGGER positions_ai AFTER INSERT ON positions BEGIN
  INSERT INTO positions_rt VALUES (new.rowid, new.lat, new.lat, new.lon, new.lon);
END;
CREATE TRIGGER positions_ad AFTER DELETE ON positions BEGIN
  DELETE FROM positions_rt WHERE rid = old.rowid;
END;

CREATE INDEX messages_sender_ts ON messages(sender, ts);
CREATE INDEX messages_ts ON messages(ts);
CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='rowid');
INSERT INTO messages_fts(messages_fts) VALUES ('rebuild');
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;
`;

// Les tables temporaires restent en mémoire : le pool de fichiers de opfs-sahpool est de taille fixe.
const CONNECTION_SETUP = `
PRAGMA temp_store = MEMORY;
CREATE TEMP TABLE IF NOT EXISTS frontier(id TEXT PRIMARY KEY);
CREATE TEMP TABLE IF NOT EXISTS senders(id TEXT PRIMARY KEY);
`;

const INSERT: Record<Kind, string> = {
  calls: 'INSERT INTO calls VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  positions: 'INSERT INTO positions VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  messages: 'INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?)',
};

const POSITION_COLUMNS = 'p.id, p.msisdn, p.ts, p.lat, p.lon, p.source';

function toPosition(r: SqlValue[]): PositionRow {
  return {
    id: r[0] as string,
    msisdn: r[1] as string,
    ts: r[2] as number,
    lat: r[3] as number,
    lon: r[4] as number,
    source: r[5] as PositionRow['source'],
  };
}

/** Taille du cache de pages des variantes réglées, en Kio (le défaut de SQLite est 2 000 Kio). */
export const TUNED_CACHE_KIB = 65_536;

export interface SqliteOptions {
  /** Taille du cache de pages ; null garde le réglage par défaut de SQLite. */
  cacheKiB: number | null;
  /** Import en masse : index, R*Tree et FTS5 construits en une passe après le chargement. */
  bulk: boolean;
  /**
   * Variante A′ de BIGDATA.md §8 : SQLite reste le stockage, et le graphe des appels est reconstruit
   * en mémoire (même CSR et mêmes parcours que le moteur segments) à chaque ouverture.
   */
  csr?: boolean;
}

export class SqliteEngine implements Engine {
  readonly name: 'sqlite' | 'sqlite-cache' | 'sqlite-bulk' | 'sqlite-csr';
  readonly kernel?: GraphKernel;
  private graph: CsrGraph | null = null;
  private csrLoadMs: number[] = [];
  readonly kinds = ['calls', 'positions', 'messages'] as const;
  private sqlite3: Sqlite3Static | null = null;
  private pool: SAHPoolUtil | null = null;
  private db: Database | null = null;
  private readonly statements = new Map<string, PreparedStatement>();

  private readonly cacheKiB: number | null;
  private readonly bulk: boolean;
  private readonly csr: boolean;

  constructor(opts: SqliteOptions = { cacheKiB: null, bulk: false }) {
    this.cacheKiB = opts.cacheKiB;
    this.bulk = opts.bulk;
    this.csr = opts.csr ?? false;
    this.name = this.csr ? 'sqlite-csr' : opts.bulk ? 'sqlite-bulk' : opts.cacheKiB === null ? 'sqlite' : 'sqlite-cache';
    if (this.csr) {
      this.kernel = csrKernel(() => {
        if (this.graph === null) throw new Error('Graphe en mémoire non chargé');
        return this.graph;
      });
    }
  }

  async init(): Promise<void> {
    this.sqlite3 = await sqlite3InitModule();
    this.pool = await this.sqlite3.installOpfsSAHPoolVfs({ initialCapacity: 8 });
  }

  /** Ouvre la base par le pool officiel (opfs-sahpool). */
  private connect(): Database {
    return new (this.requirePool().OpfsSAHPoolDb)(DB_NAME);
  }

  async recreate(): Promise<void> {
    await this.close();
    this.requirePool().unlink(DB_NAME);
    this.db = this.connect();
    this.setupConnection();
    this.db.exec(TABLES);
    if (!this.bulk) this.db.exec(INDEXES);
  }

  async open(): Promise<void> {
    if (this.db !== null) return;
    this.db = this.connect();
    this.setupConnection();
    if (this.csr) this.loadGraph();
  }

  /** Relit tous les appels (appelant, appelé, horodatage) et reconstruit le CSR en mémoire. */
  private loadGraph(): void {
    const t0 = performance.now();
    const st = this.requireDb().prepare('SELECT caller, callee, ts FROM calls');
    try {
      this.graph = CsrGraph.build((add) => {
        // get() rend un nombre exact pour un horodatage en ms (bien en deçà de 2^53).
        while (st.step()) add(st.get(0) as string, st.get(1) as string, st.get(2) as number);
      });
    } finally {
      st.finalize();
    }
    this.csrLoadMs.push(Math.round(performance.now() - t0));
  }

  private setupConnection(): void {
    const db = this.requireDb();
    if (this.cacheKiB !== null) db.exec(`PRAGMA cache_size = -${this.cacheKiB}`);
    db.exec(CONNECTION_SETUP);
  }

  async close(): Promise<void> {
    for (const st of this.statements.values()) st.finalize();
    this.statements.clear();
    this.db?.close();
    this.db = null;
    this.graph = null;
  }

  async insert<K extends Kind>(kind: K, rows: RecordOf<K>[]): Promise<void> {
    const st = this.prepare(INSERT[kind]);
    this.transaction(() => {
      for (const row of rows) {
        st.bind(this.values(kind, row));
        st.step();
        st.reset();
      }
    });
  }

  /** Construit les index en mode masse, puis calcule les statistiques du planificateur. */
  async afterImport(): Promise<void> {
    const db = this.requireDb();
    if (this.bulk) this.transaction(() => db.exec(INDEXES));
    db.exec('ANALYZE');
    if (this.csr) this.loadGraph();
  }

  async count(kind: Kind): Promise<number> {
    return this.all(`SELECT count(*) FROM ${kind}`)[0]![0] as number;
  }

  async getCall(id: string): Promise<CallRecord | undefined> {
    const r = this.all('SELECT id, type, caller, callee, ts, duration, cell, imei FROM calls WHERE id = ?', [id])[0];
    if (r === undefined) return undefined;
    return {
      id: r[0] as string,
      type: r[1] as CallRecord['type'],
      caller: r[2] as string,
      callee: r[3] as string,
      ts: r[4] as number,
      duration: r[5] as number,
      cell: r[6] as string,
      imei: r[7] as string | null,
    };
  }

  async updateCalls(ids: string[]): Promise<void> {
    this.runMany('UPDATE calls SET duration = duration + 1 WHERE id = ?', ids);
  }

  async deleteCalls(ids: string[]): Promise<void> {
    this.runMany('DELETE FROM calls WHERE id = ?', ids);
  }

  async expand(frontier: string[], window: Window): Promise<[string, string][]> {
    this.fillTemp('frontier', frontier);
    // CROSS JOIN impose de partir du front : sans lui, le planificateur choisit l'index sur ts
    // et parcourt toute la fenêtre (mesuré : toute la table quand la fenêtre couvre la période).
    const rows = this.all(
      `SELECT f.id, c.callee FROM temp.frontier f CROSS JOIN calls c ON c.caller = f.id AND c.ts BETWEEN ?1 AND ?2
       UNION
       SELECT f.id, c.caller FROM temp.frontier f CROSS JOIN calls c ON c.callee = f.id AND c.ts BETWEEN ?1 AND ?2`,
      [window[0], window[1]],
    );
    return rows.map((r) => [r[0] as string, r[1] as string]);
  }

  async positionsInBox(box: Box, window: Window | null, limit?: number): Promise<PositionRow[]> {
    // Le R*Tree stocke des flottants 32 bits arrondis vers l'extérieur : il donne des candidats,
    // et le filtre exact se fait sur les colonnes de la table.
    const time = window === null ? '' : 'AND p.ts BETWEEN ?5 AND ?6';
    const bind: BindableValue[] = [box.minLat, box.maxLat, box.minLon, box.maxLon];
    if (window !== null) bind.push(window[0], window[1]);
    const page = limit === undefined ? '' : `LIMIT ${Math.floor(limit)}`;
    return this.all(
      `SELECT ${POSITION_COLUMNS} FROM positions_rt r JOIN positions p ON p.rowid = r.rid
       WHERE r.maxLat >= ?1 AND r.minLat <= ?2 AND r.maxLon >= ?3 AND r.minLon <= ?4
         AND p.lat BETWEEN ?1 AND ?2 AND p.lon BETWEEN ?3 AND ?4 ${time} ${page}`,
      bind,
    ).map(toPosition);
  }

  async positionsOf(msisdn: string, window: Window): Promise<PositionRow[]> {
    return this.all(`SELECT ${POSITION_COLUMNS} FROM positions p WHERE p.msisdn = ? AND p.ts BETWEEN ? AND ?`, [
      msisdn,
      window[0],
      window[1],
    ]).map(toPosition);
  }

  async histogram(msisdn: string, periodStart: number): Promise<Histogram> {
    const rows = this.all(
      `SELECT (ts / 3600000) % 24, (ts - ?2) / 86400000, count(*) FROM calls WHERE caller = ?1 GROUP BY 1, 2
       UNION ALL
       SELECT (ts / 3600000) % 24, (ts - ?2) / 86400000, count(*) FROM calls WHERE callee = ?1 GROUP BY 1, 2`,
      [msisdn, periodStart],
    );
    const h: Histogram = { byHour: new Array<number>(24).fill(0), byDay: new Array<number>(365).fill(0) };
    for (const r of rows) {
      h.byHour[r[0] as number]! += r[2] as number;
      h.byDay[r[1] as number]! += r[2] as number;
    }
    return h;
  }

  async messagesMatching(terms: string[], senders: string[], window: Window): Promise<string[]> {
    this.fillTemp('senders', senders);
    return this.all(
      `SELECT m.id FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
       JOIN temp.senders s ON s.id = m.sender
       WHERE messages_fts MATCH ?1 AND m.ts BETWEEN ?2 AND ?3`,
      [terms.map((t) => `"${t}"`).join(' OR '), window[0], window[1]],
    ).map((r) => r[0] as string);
  }

  info(): EngineInfo {
    const pragma = (name: string) => this.all(`PRAGMA ${name}`)[0]?.[0] ?? null;
    const pageSize = pragma('page_size') as number;
    return {
      name: `sqlite-wasm${this.cacheKiB === null ? '' : ` cache ${this.cacheKiB / 1024} Mo`}${this.bulk ? ' import en masse' : ''}`,
      version: this.sqlite3?.version.libVersion ?? 'inconnue',
      notes: {
        vfs: 'opfs-sahpool',
        encrypted: false,
        page_size: pragma('page_size'),
        journal_mode: pragma('journal_mode'),
        synchronous: pragma('synchronous'),
        cache_size: pragma('cache_size'),
        db_bytes: (pragma('page_count') as number) * pageSize,
        ...(this.csr
          ? {
              csr: 'graphe des appels reconstruit depuis SQLite à chaque ouverture (CSR temporel, mêmes parcours que segments)',
              csrLoadMs: this.csrLoadMs,
              csrBytes: this.graph === null ? null : csrBytes(this.graph.g),
            }
          : {}),
        freelist_bytes: (pragma('freelist_count') as number) * pageSize,
        temp_store: pragma('temp_store'),
        import: this.bulk ? 'tables seules, puis index, R*Tree et FTS5 en une passe' : 'index maintenus ligne par ligne',
        afterImport: this.bulk ? 'construction des index + ANALYZE' : 'ANALYZE',
        graph: 'parcours niveau par niveau : table temporaire du front, CROSS JOIN sur (caller, ts) et (callee, ts)',
        schema: (TABLES + INDEXES).trim(),
      },
    };
  }

  private values<K extends Kind>(kind: K, row: RecordOf<K>): BindableValue[] {
    if (kind === 'calls') {
      const r = row as RecordOf<'calls'>;
      return [r.id, r.type, r.caller, r.callee, r.ts, r.duration, r.cell, r.imei];
    }
    if (kind === 'positions') {
      const r = row as RecordOf<'positions'>;
      return [r.id, r.msisdn, r.ts, r.lat, r.lon, r.acc, r.source, r.cell ?? null];
    }
    const r = row as RecordOf<'messages'>;
    return [r.id, r.from, r.to, r.ts, r.app, r.text];
  }

  private fillTemp(table: 'frontier' | 'senders', ids: string[]): void {
    const db = this.requireDb();
    db.exec(`DELETE FROM temp.${table}`);
    const st = this.prepare(`INSERT OR IGNORE INTO temp.${table} VALUES (?)`);
    this.transaction(() => {
      for (const id of ids) {
        st.bind([id]);
        st.step();
        st.reset();
      }
    });
  }

  private runMany(sql: string, ids: string[]): void {
    const st = this.prepare(sql);
    this.transaction(() => {
      for (const id of ids) {
        st.bind([id]);
        st.step();
        st.reset();
      }
    });
  }

  private transaction(fn: () => void): void {
    const db = this.requireDb();
    db.exec('BEGIN');
    try {
      fn();
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  private all(sql: string, bind: BindableValue[] = []): SqlValue[][] {
    const st = this.prepare(sql);
    const rows: SqlValue[][] = [];
    try {
      if (bind.length > 0) st.bind(bind);
      while (st.step()) rows.push(st.get([]) as SqlValue[]);
    } finally {
      st.reset(true);
    }
    return rows;
  }

  private prepare(sql: string): PreparedStatement {
    let st = this.statements.get(sql);
    if (st === undefined) {
      st = this.requireDb().prepare(sql);
      this.statements.set(sql, st);
    }
    return st;
  }

  private requireDb(): Database {
    if (this.db === null) throw new Error('Base SQLite non ouverte');
    return this.db;
  }

  private requirePool(): SAHPoolUtil {
    if (this.pool === null) throw new Error('VFS opfs-sahpool non installé');
    return this.pool;
  }
}
