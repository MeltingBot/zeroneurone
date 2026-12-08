// Moteur de banc branché sur l'API publique de NeuroneDB (src/index.ts), première tranche de la P1 :
// les appels sont chargés en masse dans un segment, et l'algorithme commun des bancs passe par
// `adjacent`. Ses empreintes doivent être celles du prototype `segments`.

import type { CallRecord } from '../../generator/types';
import { DEFAULT_EDGE_FIELDS, NeuroneDB, type BulkLoad, type EngineStats } from '../../src/index';
import { type EngineInfo, type GraphEngine, type GraphKernel, type Kind, type RecordOf, type Window } from './types';

const NAME = 'bench';

export interface NeuroneDBBenchOptions {
  key: Uint8Array | null;
  cacheBytes?: number;
  /** Segments ajoutés après l'import : chacun réécrit à l'identique EXTRA_PER_SEGMENT appels réels, puis est vidé. */
  extraSegments?: number;
}

/** Appels réécrits par segment supplémentaire. */
const EXTRA_PER_SEGMENT = 5000;

export class NeuroneDBEngine implements GraphEngine {
  readonly name: 'neuronedb' | 'neuronedb-key';
  readonly kinds = ['calls'] as const;
  readonly verifyWrongKey?: () => Promise<void>;
  /** Noyau : parcours du moteur (path, neighbors) sur ses ids denses, sans repasser par les noms à chaque saut. */
  readonly kernel: GraphKernel = {
    neighborhood: async (s, d, w) => new Set(await this.need().neighbors('calls', s, { depth: d, window: w })),
    commonNeighbors: async (a, b, w) => {
      const [na, nb] = [await this.need().adjacent('calls', [a], { window: w }), await this.need().adjacent('calls', [b], { window: w })];
      const sb = new Set(nb.map(([, v]) => v));
      return na.map(([, v]) => v).filter((v) => sb.has(v));
    },
    shortestPath: (a, b, max, w) => this.need().path('calls', a, b, { maxDepth: max, window: w }),
  };
  private db: NeuroneDB | null = null;
  private loader: BulkLoad | null = null;
  private notes: Record<string, unknown> = {};
  private last: EngineStats | null = null;
  /** Arêtes envoyées au chargement en cours (le segment n'est visible qu'après `commit`). */
  private pending = 0;
  /** Premier appel importé : sert de sonde d'écriture dans le delta. */
  private first: CallRecord | null = null;
  /** Appels gardés pour les segments supplémentaires (un sur 97, au plus ce qu'il faut). */
  private sample: CallRecord[] = [];
  private seen = 0;

  constructor(private readonly opts: NeuroneDBBenchOptions) {
    this.name = opts.key === null ? 'neuronedb' : 'neuronedb-key';
    if (opts.key !== null) this.verifyWrongKey = () => this.checkWrongKey();
  }

  private need(): NeuroneDB {
    if (this.db === null) throw new Error('Base non ouverte');
    return this.db;
  }

  async init(): Promise<void> {}

  private connect(key: Uint8Array | null = this.opts.key): Promise<NeuroneDB> {
    return NeuroneDB.open({ name: NAME, ...(key === null ? {} : { key }), cacheBytes: this.opts.cacheBytes });
  }

  async recreate(): Promise<void> {
    await this.close();
    const root = await navigator.storage.getDirectory();
    const top = await root.getDirectoryHandle('neuronedb', { create: true });
    await top.removeEntry(NAME, { recursive: true }).catch(() => {});
    this.db = await this.connect();
    this.loader = await this.db.bulkLoad('calls', { edges: DEFAULT_EDGE_FIELDS });
    this.pending = 0;
  }

  async open(): Promise<void> {
    const t0 = performance.now();
    this.db = await this.connect();
    this.notes['openMs'] = Math.round(performance.now() - t0);
    this.last = await this.db.stats();
  }

  /** Ferme puis rouvre la base : caches du moteur vides (mesure à froid). */
  async reopen(onStep?: (s: string) => void): Promise<void> {
    onStep?.('fermeture');
    await this.close();
    onStep?.('ouverture');
    this.db = await this.connect();
  }

  /** Sonde du banc : la base répond-elle encore ? */
  async probe(): Promise<string> {
    const s = await this.need().stats();
    return `répond, ${this.pending} arêtes envoyées, cache ${s.cacheAllocatedBytes} o`;
  }

  async close(): Promise<void> {
    await this.db?.close();
    this.db = null;
  }

  async insert<K extends Kind>(kind: K, rows: RecordOf<K>[]): Promise<void> {
    if (kind !== 'calls' || this.loader === null) throw new Error(`${this.name} : seuls les appels sont chargés`);
    this.first ??= (rows as CallRecord[])[0] ?? null;
    const want = (this.opts.extraSegments ?? 0) * EXTRA_PER_SEGMENT;
    for (const c of rows as CallRecord[]) if (this.seen++ % 97 === 0 && this.sample.length < want) this.sample.push(c);
    await this.loader.add((rows as CallRecord[]).map((c) => ({ id: c.id, from: c.caller, to: c.callee, at: c.ts })));
    this.pending += rows.length;
  }

  async afterImport(): Promise<void> {
    if (this.loader === null) throw new Error('Aucun chargement en cours');
    const t0 = performance.now();
    this.notes['commit'] = await this.loader.commit();
    this.notes['commitMs'] = Math.round(performance.now() - t0);
    this.loader = null;
    // Sonde du delta : une arête écrite puis supprimée, entre deux numéros réels. Le delta revient vide
    // (les requêtes ne changent pas), mais ses pages ont porté ces numéros : l'inventaire en clair
    // d'OPFS vérifie qu'ils n'y apparaissent pas quand la base est chiffrée.
    if (this.first !== null) {
      const t1 = performance.now();
      await this.need().putMany('calls', [{ id: 'bench-delta-probe', from: this.first.caller, to: this.first.callee, at: this.first.ts }]);
      await this.need().deleteMany('calls', ['bench-delta-probe']);
      this.notes['deltaProbeMs'] = Math.round(performance.now() - t1);
    }
    // Segments supplémentaires : des appels réels réécrits à l'identique (le graphe logique ne change
    // pas, les empreintes restent celles de la référence), chaque lot vidé en un segment.
    const extra = this.opts.extraSegments ?? 0;
    if (extra > 0) {
      const t2 = performance.now();
      for (let s = 0; s < extra; s++) {
        const part = this.sample.slice(s * EXTRA_PER_SEGMENT, (s + 1) * EXTRA_PER_SEGMENT);
        await this.need().putMany('calls', part.map((c) => ({ id: c.id, from: c.caller, to: c.callee, at: c.ts })));
        await this.need().flush();
      }
      this.notes['extraSegments'] = { segments: extra, perSegment: EXTRA_PER_SEGMENT, ms: Math.round(performance.now() - t2) };
      this.sample = [];
    }
    // On rouvre : les requêtes portent sur ce qu'une ouverture réelle charge.
    await this.close();
    await this.open();
  }

  async count(kind: Kind): Promise<number> {
    if (kind !== 'calls') return 0;
    if (this.loader !== null) return this.pending;
    return (await this.need().stats()).collections['calls']?.docs ?? 0;
  }

  expand(frontier: string[], w: Window): Promise<[string, string][]> {
    return this.need().adjacent('calls', frontier, { window: w });
  }

  private async checkWrongKey(): Promise<void> {
    await this.close();
    let refused = false;
    try {
      (await this.connect(Uint8Array.from(this.opts.key!, (b) => b ^ 0xff))).close();
    } catch (err) {
      if ((err as { code?: string }).code !== 'WRONG_KEY') throw err;
      refused = true;
    }
    if (!refused) throw new Error('Mauvaise clé acceptée par NeuroneDB');
    await this.open();
  }

  info(): EngineInfo {
    return {
      name: this.name,
      version: '0.0.0-p1-tranche1',
      notes: {
        model: `NeuroneDB (src/), segment d'arêtes, ${this.opts.key === null ? 'en clair' : 'AES-256-GCM'}, cache borné dans une arène fixe`,
        encrypted: this.opts.key !== null,
        stats: this.last,
        ...this.notes,
      },
    };
  }
}
