import Dexie, { type Table } from 'dexie';
import type { CallRecord, MessageRecord, PositionRecord } from '../../generator/types';
import {
  tokenize,
  type Box,
  type Engine,
  type EngineInfo,
  type Histogram,
  type Kind,
  type PositionRow,
  type RecordOf,
  type Window,
} from './types';

// Référence IndexedDB, utilisée comme ZN utilise Dexie aujourd'hui : index simples et composés,
// index multiEntry de mots pour le texte, aucun index spatial (filtre en JavaScript).

const DB_NAME = 'neuronedb-bench';
const STORES = {
  calls: 'id, ts, [caller+ts], [callee+ts]',
  positions: 'id, ts, [msisdn+ts]',
  messages: 'id, ts, [from+ts], *words',
};
const FRONTIER_CHUNK = 500;

interface MessageRow extends MessageRecord {
  words: string[];
}

class BenchDb extends Dexie {
  calls!: Table<CallRecord, string>;
  positions!: Table<PositionRecord, string>;
  messages!: Table<MessageRow, string>;

  constructor() {
    super(DB_NAME);
    this.version(1).stores(STORES);
  }
}

function toPosition(p: PositionRecord): PositionRow {
  return { id: p.id, msisdn: p.msisdn, ts: p.ts, lat: p.lat, lon: p.lon, source: p.source };
}

function inBox(box: Box): (p: PositionRecord) => boolean {
  return (p) => p.lat >= box.minLat && p.lat <= box.maxLat && p.lon >= box.minLon && p.lon <= box.maxLon;
}

export class DexieEngine implements Engine {
  readonly name = 'dexie' as const;
  readonly kinds = ['calls', 'positions', 'messages'] as const;
  private db: BenchDb | null = null;

  async init(): Promise<void> {}

  async recreate(): Promise<void> {
    await this.close();
    await Dexie.delete(DB_NAME);
    await this.open();
  }

  async open(): Promise<void> {
    if (this.db !== null) return;
    this.db = new BenchDb();
    await this.db.open();
  }

  async close(): Promise<void> {
    this.db?.close();
    this.db = null;
  }

  async insert<K extends Kind>(kind: K, rows: RecordOf<K>[]): Promise<void> {
    const db = this.requireDb();
    if (kind === 'calls') await db.calls.bulkAdd(rows as CallRecord[]);
    else if (kind === 'positions') await db.positions.bulkAdd(rows as PositionRecord[]);
    else await db.messages.bulkAdd((rows as MessageRecord[]).map((m) => ({ ...m, words: tokenize(m.text) })));
  }

  async afterImport(): Promise<void> {}

  async count(kind: Kind): Promise<number> {
    return this.requireDb().table(kind).count();
  }

  async getCall(id: string): Promise<CallRecord | undefined> {
    return this.requireDb().calls.get(id);
  }

  async updateCalls(ids: string[]): Promise<void> {
    const db = this.requireDb();
    await db.transaction('rw', db.calls, async () => {
      const rows = await db.calls.bulkGet(ids);
      await db.calls.bulkPut(rows.filter((r) => r !== undefined).map((r) => ({ ...r, duration: r.duration + 1 })));
    });
  }

  async deleteCalls(ids: string[]): Promise<void> {
    await this.requireDb().calls.bulkDelete(ids);
  }

  async expand(frontier: string[], window: Window): Promise<[string, string][]> {
    const db = this.requireDb();
    const out: [string, string][] = [];
    await db.transaction('r', db.calls, async () => {
      for (let i = 0; i < frontier.length; i += FRONTIER_CHUNK) {
        const chunk = frontier.slice(i, i + FRONTIER_CHUNK);
        const results = await Promise.all(
          chunk.map(async (n) => {
            const [out, inc] = await Promise.all([
              db.calls.where('[caller+ts]').between([n, window[0]], [n, window[1]], true, true).toArray(),
              db.calls.where('[callee+ts]').between([n, window[0]], [n, window[1]], true, true).toArray(),
            ]);
            const neighbors = new Set<string>();
            for (const c of out) neighbors.add(c.callee);
            for (const c of inc) neighbors.add(c.caller);
            return [n, neighbors] as const;
          }),
        );
        for (const [n, neighbors] of results) for (const m of neighbors) out.push([n, m]);
      }
    });
    return out;
  }

  async positionsInBox(box: Box, window: Window | null, limit?: number): Promise<PositionRow[]> {
    const t = this.requireDb().positions;
    const coll = window === null ? t.toCollection() : t.where('ts').between(window[0], window[1], true, true);
    const filtered = coll.filter(inBox(box));
    return (await (limit === undefined ? filtered : filtered.limit(limit)).toArray()).map(toPosition);
  }

  async positionsOf(msisdn: string, window: Window): Promise<PositionRow[]> {
    const rows = await this.requireDb()
      .positions.where('[msisdn+ts]')
      .between([msisdn, window[0]], [msisdn, window[1]], true, true)
      .toArray();
    return rows.map(toPosition);
  }

  async histogram(msisdn: string, periodStart: number): Promise<Histogram> {
    const db = this.requireDb();
    const range = (index: string) =>
      db.calls.where(index).between([msisdn, -Infinity], [msisdn, Infinity], true, true).toArray();
    const [out, inc] = await Promise.all([range('[caller+ts]'), range('[callee+ts]')]);
    const h: Histogram = { byHour: new Array<number>(24).fill(0), byDay: new Array<number>(365).fill(0) };
    for (const c of [...out, ...inc]) {
      h.byHour[Math.floor(c.ts / 3_600_000) % 24]! += 1;
      h.byDay[Math.floor((c.ts - periodStart) / 86_400_000)]! += 1;
    }
    return h;
  }

  async messagesMatching(terms: string[], senders: string[], window: Window): Promise<string[]> {
    const from = new Set(senders);
    return this.requireDb()
      .messages.where('words')
      .anyOf(terms)
      .distinct()
      .filter((m) => from.has(m.from) && m.ts >= window[0] && m.ts <= window[1])
      .primaryKeys();
  }

  info(): EngineInfo {
    return {
      name: 'dexie',
      version: Dexie.semVer,
      notes: {
        stores: STORES,
        spatial: 'aucun index : filtre JavaScript sur la plage de temps, ou parcours complet sans fenêtre',
        text: 'index multiEntry *words (tokenisation identique à FTS5 unicode61)',
        graph: `parcours niveau par niveau : requêtes [caller+ts] et [callee+ts] par nœud, par paquets de ${FRONTIER_CHUNK}`,
      },
    };
  }

  private requireDb(): BenchDb {
    if (this.db === null) throw new Error('Base Dexie non ouverte');
    return this.db;
  }
}
