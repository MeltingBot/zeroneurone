// WorkerExecutor et auxiliaire d'écriture sans vrai Worker : un faux Worker en processus fait tourner
// BulkHelper (messages clonés, latences), avec pannes injectables. Résultats identiques à l'écriture sur
// place, repli et rejeu, erreurs déterministes sans rejeu, annulation, clés, adresses de répertoires.

import { afterEach, describe, expect, it } from 'vitest';
import { deflatePoolSuspensions, disableDeflatePool, resumeDeflatePool, suspendDeflatePool, compressElsewhere } from '../../src/crypto/deflatePool';
import { KeyRing } from '../../src/crypto/keys';
import { Engine, type Doc } from '../../src/engine';
import { NeuroneDBError } from '../../src/errors';
import { BulkHelper, type HelperReply, type HelperRequest } from '../../src/storage/bulkHelper';
import type { BulkEnv } from '../../src/storage/bulkExecutor';
import { WorkerExecutor, type HelperPort } from '../../src/storage/bulkPool';
import { FileBusyError, MemoryDir, type Dir, type DirPeer } from '../../src/storage/fs';
import { mergePacket, prepareLot, writeLot } from '../../src/storage/bulkJobs';
import { Manifest } from '../../src/storage/manifest';
import { segmentFileNames, type SegmentMeta } from '../../src/storage/segment';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 1) & 0xff);
const PEER: DirPeer = { kind: 'opfs', path: ['neuronedb', 't'] };

interface Behaviour {
  /** Jamais de `ready` (Worker qui ne démarre pas). */
  silent?: boolean;
  /** `onerror` au démarrage. */
  errorOnStart?: boolean;
  /** Le postMessage d'un lot lève DataCloneError. */
  cloneFails?: boolean;
  /** `onerror` à la réception du n-ième lot (1 : le premier), le lot n'est pas écrit. */
  crashOnLot?: number;
  /** Pas d'accusé d'annulation. */
  noAck?: boolean;
  /** Erreur renvoyée à la place de l'écriture de tout lot. */
  failWith?: NeuroneDBError;
  /** Délai avant que l'auxiliaire traite un lot. */
  lotDelayMs?: number;
  /** `onerror` à la réception d'une fusion : les lots sont gardés ('kept') ou ceux du premier paquet reçu sont supprimés d'abord ('lost'). */
  crashOnMerge?: 'kept' | 'lost';
  /** Erreur renvoyée à la place de toute fusion. */
  failMergeWith?: NeuroneDBError;
  /** Le postMessage d'une fusion lève DataCloneError. */
  cloneFailsMerge?: boolean;
  /** Appelé à la réception de chaque fusion, avec son rang (1 : la première). */
  onMerge?: (n: number) => void;
  /** Délai avant que l'auxiliaire traite une fusion. */
  mergeDelayMs?: number;
  /** À la réception d'une fusion, les créations de fichiers du répertoire attendent cette promesse. */
  mergeGate?: Promise<void>;
  /** La fusion réussit, 'built' arrive, puis l'auxiliaire tombe (onerror) après avoir supprimé le premier lot du paquet : le fusionné est complet sur disque. */
  crashAfterBuilt?: boolean;
  /** À la réception d'un lot, un fichier partiel est créé dans le répertoire puis l'auxiliaire tombe ('crash') ou se tait ('hang'). */
  leak?: 'crash' | 'hang';
}

/** Fusions en vol (et leur plus grand nombre), et ordre des travaux reçus par les auxiliaires. */
interface Stats {
  running: number;
  peak: number;
  log: string[];
}

/** Répertoire dont les créations de fichiers attendent une porte, ou échouent à la n-ième. */
class GatedDir extends MemoryDir {
  opened = 0;
  gate: Promise<void> | null = null;
  failAt = 0;
  override async open(name: string, create: boolean): ReturnType<MemoryDir['open']> {
    if (create) {
      this.opened++;
      if (this.failAt > 0 && this.opened === this.failAt) throw new NeuroneDBError('QUOTA', 'plein');
      if (this.gate !== null) await this.gate;
    }
    return super.open(name, create);
  }
}

class FakePort implements HelperPort {
  onmessage: ((e: { data: HelperReply }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  terminated = false;
  lots = 0;
  merges = 0;
  private readonly helper: BulkHelper;
  private dead = false;
  private leaked = 0;
  private lastMetas: SegmentMeta[] = [];

  constructor(
    private readonly dir: GatedDir,
    private readonly b: Behaviour,
    private readonly stats: Stats = { running: 0, peak: 0, log: [] },
  ) {
    this.helper = new BulkHelper(
      (reply) => {
        if (reply.t === 'merged' || (reply.t === 'err' && reply.k === 'merge')) stats.running--;
        setTimeout(() => this.emit(reply), 0);
        if (reply.t === 'built' && b.crashAfterBuilt) {
          stats.running--;
          setTimeout(() => {
            this.dead = true; // le 'merged' qui suit est perdu
            void (async () => {
              for (const f of segmentFileNames(this.lastMetas[0]!)) await dir.remove(f).catch(() => {});
              this.onerror?.({ preventDefault() {} });
            })();
          }, 0);
        }
      },
      async () => dir,
    );
    if (b.errorOnStart) setTimeout(() => this.onerror?.({ preventDefault() {} }), 0);
    else if (!b.silent) setTimeout(() => this.emit({ t: 'ready' }), 0);
  }

  private emit(reply: HelperReply): void {
    if (this.terminated || this.dead) return;
    this.onmessage?.({ data: structuredClone(reply) });
  }

  postMessage(msg: HelperRequest): void {
    if (this.terminated) throw new Error('terminé');
    if (msg.t === 'merge') {
      this.merges++;
      this.lastMetas = msg.metas;
      this.stats.log.push('merge');
      this.b.onMerge?.(this.stats.log.filter((x) => x === 'merge').length);
      if (this.b.cloneFailsMerge) throw new DOMException('non clonable', 'DataCloneError');
      this.stats.peak = Math.max(this.stats.peak, ++this.stats.running);
      if (this.b.crashOnMerge !== undefined) {
        const lost = this.b.crashOnMerge === 'lost';
        this.stats.running--;
        this.dead = true;
        void (async () => {
          if (lost) for (const f of segmentFileNames(msg.metas[0]!)) await this.dir.remove(f);
          this.onerror?.({ preventDefault() {} });
        })();
        return;
      }
      if (this.b.failMergeWith !== undefined) {
        const err = this.b.failMergeWith;
        setTimeout(() => this.emit({ t: 'err', seq: msg.seq, k: 'merge', shape: { name: err.name, code: err.code, message: err.message } }), 0);
        this.stats.running--;
        return;
      }
      if (this.b.mergeGate !== undefined) this.dir.gate = this.b.mergeGate;
      if (this.b.mergeDelayMs) {
        const sent = structuredClone(msg);
        setTimeout(() => void this.helper.handle(sent), this.b.mergeDelayMs);
        return;
      }
    }
    if (msg.t === 'lot') {
      this.stats.log.push('lot');
      if (this.b.cloneFails) throw new DOMException('non clonable', 'DataCloneError');
      this.lots++;
      if (this.b.leak !== undefined) {
        const mode = this.b.leak;
        void this.dir.open(`partial-${this.leaked++}`, true).then((f) => {
          f.close();
          if (mode === 'crash') {
            this.dead = true;
            this.onerror?.({ preventDefault() {} });
          }
        });
        return;
      }
      if (this.b.crashOnLot === this.lots) {
        this.dead = true;
        setTimeout(() => this.onerror?.({ preventDefault() {} }), 0);
        return;
      }
      if (this.b.failWith !== undefined) {
        const err = this.b.failWith;
        setTimeout(() => this.emit({ t: 'err', seq: msg.seq, k: 'lot', shape: { name: err.name, code: err.code, message: err.message } }), 0);
        return;
      }
    }
    if (msg.t === 'cancel' && this.b.noAck) return;
    const sent = structuredClone(msg);
    if (this.b.lotDelayMs && msg.t === 'lot') setTimeout(() => void this.helper.handle(sent), this.b.lotDelayMs);
    else void this.helper.handle(sent);
  }

  terminate(): void {
    this.terminated = true;
  }
}

function docs(n: number): Doc[] {
  return Array.from({ length: n }, (_, i) => ({ id: `d${String((i * 7919) % n).padStart(5, '0')}-${i}`, tag: ['a', 'b', 'c'][i % 3]!, n: i, text: `texte ${i}` }));
}

interface Rig {
  dir: GatedDir;
  stats: Stats;
  ports: FakePort[];
  execs: WorkerExecutor[];
  db: Engine;
}

async function open(behaviours: Behaviour[] | Behaviour, workers = 2, key: Uint8Array | null = null, readyMs = 200, cancelAckMs = 200, more: { maxMerges?: number; mergeMaxDocs?: number } = {}): Promise<Rig> {
  const dir = new GatedDir();
  const stats: Stats = { running: 0, peak: 0, log: [] };
  const ports: FakePort[] = [];
  const execs: WorkerExecutor[] = [];
  const spawn = (): HelperPort => {
    const b = Array.isArray(behaviours) ? (behaviours[ports.length] ?? {}) : behaviours;
    const p = new FakePort(dir, b, stats);
    ports.push(p);
    return p;
  };
  const db = await Engine.open(dir, {
    key,
    blockBytes: 256,
    cacheBytes: 1 << 16,
    bulkChunkDocs: 100,
    ...(more.mergeMaxDocs === undefined ? {} : { mergeMaxDocs: more.mergeMaxDocs }),
    bulkExecutor: (env: BulkEnv) => {
      const e = new WorkerExecutor(env, { workers, peer: PEER, spawn, readyMs, cancelAckMs, maxMerges: more.maxMerges });
      execs.push(e);
      return e;
    },
  });
  await db.ensureCollection('c', {});
  await db.ensureIndex('c', 'tag');
  return { dir, stats, ports, execs, db };
}

/** Documents de chaque segment de la collection, dans l'ordre. */
const segmentDocs = (db: Engine): number[] => (db as unknown as { colls: Map<string, { segments: { meta: SegmentMeta }[] }> }).colls.get('c')!.segments.map((x) => x.meta.docs);

/** Fichiers non publiés retenus par le moteur : doit revenir à 0 à la fin d'un chargement ou d'un abandon. */
const unpublished = (db: Engine): number => (db as unknown as { unpublished: Set<string> }).unpublished.size;

async function scanAll(db: Engine): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let after: string | null = null; ; ) {
    const page: { docs: Doc[]; next: string | null } = await db.scan('c', { limit: 700, after });
    out.push(...page.docs);
    if ((after = page.next) === null) return out;
  }
}

async function load(db: Engine, list: Doc[]): Promise<void> {
  const l = await db.bulkLoad('c');
  for (let i = 0; i < list.length; i += 130) await l.add(list.slice(i, i + 130));
  await l.commit();
}

/** Référence : même chargement sur place. */
async function reference(list: Doc[], key: Uint8Array | null, mergeMaxDocs?: number): Promise<{ all: Doc[]; a: number; segments: number[] }> {
  const db = await Engine.open(new MemoryDir(), { key, blockBytes: 256, cacheBytes: 1 << 16, bulkChunkDocs: 100, bulkWorkers: 0, ...(mergeMaxDocs === undefined ? {} : { mergeMaxDocs }) });
  await db.ensureCollection('c', {});
  await db.ensureIndex('c', 'tag');
  await load(db, list);
  return { all: await scanAll(db), a: await db.count('c', { where: { tag: 'a' } }), segments: segmentDocs(db) };
}

async function observed(db: Engine): Promise<{ all: Doc[]; a: number; segments: number[] }> {
  return { all: await scanAll(db), a: await db.count('c', { where: { tag: 'a' } }), segments: segmentDocs(db) };
}

async function clean(dir: MemoryDir, key: Uint8Array | null): Promise<void> {
  const body = (await Manifest.open<{ journal: string | null; collections: Record<string, { segments: SegmentMeta[] }> }>(dir, key))!.body;
  const live = new Set(['manifest-0', 'manifest-1']);
  if (body.journal !== null) live.add(body.journal);
  for (const c of Object.values(body.collections)) for (const s of c.segments) for (const f of segmentFileNames(s)) live.add(f);
  expect(new Set(await dir.list())).toEqual(live);
}

afterEach(() => {
  // Suspensions équilibrées : aucune ne doit rester d'un test à l'autre
  expect(deflatePoolSuspensions()).toBe(0);
});

describe('WorkerExecutor', () => {
  for (const key of [null, KEY]) {
    it(`écrit les lots dans les auxiliaires, même résultat que sur place (${key === null ? 'clair' : 'chiffré'})`, async () => {
      const list = docs(1000);
      const { dir, ports, execs, db } = await open({ lotDelayMs: 2 }, 2, key);
      await load(db, list);
      expect(ports.length).toBe(2);
      expect(ports.every((p) => p.lots > 0)).toBe(true);
      expect(execs[0]!.helperLots).toBeGreaterThan(5);
      expect(execs[0]!.replayedLots).toBe(0);
      expect(ports.every((p) => p.terminated)).toBe(true); // dispose en fin de chargement
      expect(await observed(db)).toEqual(await reference(list, key));
      await clean(dir, key);
      await db.close();
    });
  }

  it('Worker qui ne démarre pas (onerror) : tout est écrit sur place', async () => {
    const list = docs(600);
    const { dir, ports, execs, db } = await open({ errorOnStart: true });
    await load(db, list);
    expect(ports.every((p) => p.terminated)).toBe(true);
    expect(execs[0]!.helperLots).toBe(0);
    expect(execs[0]!.replayedLots).toBeGreaterThan(0);
    expect(await observed(db)).toEqual(await reference(list, null));
    await clean(dir, null);
    await db.close();
  });

  it('pas de ready dans le délai : repli sur place', async () => {
    const list = docs(400);
    const { dir, execs, ports, db } = await open({ silent: true }, 2, null, 30);
    await load(db, list);
    expect(ports[0]!.terminated).toBe(true);
    expect(execs[0]!.replayedLots).toBeGreaterThan(0);
    expect(await observed(db)).toEqual(await reference(list, null));
    await clean(dir, null);
    await db.close();
  });

  it('lot non clonable (DataCloneError) : rejoué sur place', async () => {
    const list = docs(400);
    const { dir, execs, db } = await open({ cloneFails: true });
    await load(db, list);
    expect(execs[0]!.helperLots).toBe(0);
    expect(execs[0]!.replayedLots).toBeGreaterThan(0);
    expect(await observed(db)).toEqual(await reference(list, null));
    await clean(dir, null);
    await db.close();
  });

  it('panne d un auxiliaire en plein lot : lot repris par l autre, résultat identique', async () => {
    const list = docs(1000);
    const { dir, ports, execs, db } = await open([{ crashOnLot: 1 }, { lotDelayMs: 1 }]);
    await load(db, list);
    expect(ports[0]!.terminated).toBe(true);
    expect(ports[1]!.lots).toBeGreaterThan(0);
    expect(execs[0]!.helperLots).toBeGreaterThan(0);
    expect(await observed(db)).toEqual(await reference(list, null));
    await clean(dir, null);
    await db.close();
  });

  it('panne du seul auxiliaire en plein lot : lots en vol rejoués sur place', async () => {
    const list = docs(1000);
    const { dir, execs, db } = await open({ crashOnLot: 2 }, 1);
    await load(db, list);
    expect(execs[0]!.replayedLots).toBeGreaterThan(0);
    expect(await observed(db)).toEqual(await reference(list, null));
    await clean(dir, null);
    await db.close();
  });

  for (const code of ['QUOTA', 'INVALID', 'CORRUPT'] as const) {
    it(`erreur ${code} d un auxiliaire : remontée sans rejeu, répertoire propre`, async () => {
      const { dir, execs, ports, db } = await open({ failWith: new NeuroneDBError(code, 'refus') });
      const l = await db.bulkLoad('c');
      await l.add(docs(300)).catch(() => {});
      const err = await l.commit().then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toMatchObject({ code });
      expect(execs[0]!.replayedLots).toBe(0);
      expect(ports.length).toBeGreaterThan(0);
      await clean(dir, null);
      await db.close();
    });
  }

  it('erreur INTERNAL d un auxiliaire : lot rejoué sur place', async () => {
    const list = docs(300);
    const { dir, execs, db } = await open({ failWith: new NeuroneDBError('INTERNAL', 'bug') });
    await load(db, list);
    expect(execs[0]!.replayedLots).toBeGreaterThan(0);
    expect(await observed(db)).toEqual(await reference(list, null));
    await clean(dir, null);
    await db.close();
  });

  it('annulation avec accusé : fichiers supprimés, base réutilisable', async () => {
    const { dir, ports, db } = await open({ lotDelayMs: 5 });
    const l = await db.bulkLoad('c');
    await l.add(docs(600));
    await l.abort();
    expect(ports.every((p) => p.terminated)).toBe(true);
    await clean(dir, null);
    await load(db, docs(200));
    expect((await scanAll(db)).length).toBe(200);
    await db.close();
  });

  it('annulation sans accusé : terminate en dernier recours après le délai', async () => {
    const { dir, ports, db } = await open({ noAck: true, lotDelayMs: 5 }, 2, null, 200, 40);
    const l = await db.bulkLoad('c');
    await l.add(docs(600));
    const t0 = Date.now();
    await l.abort();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(ports.every((p) => p.terminated)).toBe(true);
    await clean(dir, null); // les lots finis pendant l'annulation (cancel perdu) sont supprimés par le moteur
    await db.close();
  });

  it('auxiliaire tombé en plein lot avec un fichier partiel : purgé à la fin du chargement, lot rejoué', async () => {
    const list = docs(250);
    const { dir, execs, db } = await open({ leak: 'crash' }, 1);
    await load(db, list);
    expect(execs[0]!.replayedLots).toBeGreaterThan(0);
    expect((await dir.list()).some((n) => n.startsWith('partial-'))).toBe(false);
    expect(await observed(db)).toEqual(await reference(list, null));
    await clean(dir, null);
    await db.close();
  });

  it('annulation sans accusé d un auxiliaire en plein lot : fichiers partiels purgés', async () => {
    const { dir, ports, db } = await open({ leak: 'hang', noAck: true }, 2, null, 200, 40);
    const l = await db.bulkLoad('c');
    await l.add(docs(300));
    await new Promise((r) => setTimeout(r, 20)); // les fichiers partiels existent
    expect((await dir.list()).some((n) => n.startsWith('partial-'))).toBe(true);
    await l.abort();
    expect(ports.every((p) => p.terminated)).toBe(true);
    await clean(dir, null);
    await db.close();
  });

  it('un chargement d un seul lot ne lance qu un auxiliaire', async () => {
    const { ports, db } = await open({}, 4);
    await load(db, docs(10));
    expect(ports.length).toBe(1);
    await db.close();
  });

  it('dispose idempotent, fusion rendue null, pool de compression repris une seule fois', async () => {
    const dir = new GatedDir();
    const env: BulkEnv = { dir, ring: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] };
    suspendDeflatePool(); // suspension d'un tiers : doit survivre
    expect(deflatePoolSuspensions()).toBe(1);
    const ex = new WorkerExecutor(env, { workers: 1, peer: PEER, spawn: () => new FakePort(dir, {}) });
    expect(deflatePoolSuspensions()).toBe(2);
    expect(ex.maxMerges).toBe(0);
    await expect(ex.merge(0, [])).resolves.toBeNull(); // un seul auxiliaire : jamais de fusion
    expect(ex.nullMerges).toBe(1);
    ex.dispose();
    expect(deflatePoolSuspensions()).toBe(1);
    ex.dispose();
    expect(deflatePoolSuspensions()).toBe(1);
    await expect(ex.write(0, ['{"id":"a"}'])).rejects.toMatchObject({ code: 'CLOSED' });
    await expect(ex.merge(0, [])).rejects.toMatchObject({ code: 'CLOSED' });
    resumeDeflatePool(); // celle du tiers
    expect(deflatePoolSuspensions()).toBe(0);
    resumeDeflatePool(); // en trop : sans effet
    expect(deflatePoolSuspensions()).toBe(0);
  });

  it('plus aucun auxiliaire vivant : la suspension est levée sans attendre dispose', async () => {
    const dir = new GatedDir();
    const env: BulkEnv = { dir, ring: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] };
    const ex = new WorkerExecutor(env, { workers: 1, peer: PEER, spawn: () => new FakePort(dir, { errorOnStart: true }) });
    expect(deflatePoolSuspensions()).toBe(1);
    await ex.write(0, ['{"id":"a"}']); // rejoué sur place
    expect(ex.replayedLots).toBe(1);
    expect(deflatePoolSuspensions()).toBe(0);
    ex.dispose();
    expect(deflatePoolSuspensions()).toBe(0);
  });
});

describe('BulkHelper', () => {
  it('begin sans répertoire utilisable : chaque lot reçoit l erreur', async () => {
    const out: HelperReply[] = [];
    const h = new BulkHelper(
      (r) => out.push(r),
      async () => {
        throw new NeuroneDBError('INVALID', 'peer');
      },
    );
    await h.handle({ t: 'begin', peer: PEER, key: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] });
    await h.handle({ t: 'lot', seq: 3, texts: ['{"id":"a"}'] });
    expect(out).toMatchObject([{ t: 'err', seq: 3, shape: { code: 'INVALID' } }]);
  });

  it('annulation : lots en attente ignorés, lot en cours supprimé, accusé unique', async () => {
    const dir = new MemoryDir();
    const out: HelperReply[] = [];
    const h = new BulkHelper(
      (r) => out.push(r),
      async () => dir,
    );
    await h.handle({ t: 'begin', peer: PEER, key: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] });
    const a = h.handle({ t: 'lot', seq: 1, texts: ['{"id":"a"}', '{"id":"b"}'] });
    const b = h.handle({ t: 'lot', seq: 2, texts: ['{"id":"c"}'] });
    const c = h.handle({ t: 'cancel' });
    await Promise.all([a, b, c]);
    expect(out).toEqual([{ t: 'cancelled' }]);
    expect(await dir.list()).toEqual([]);
  });
});

describe('BulkHelper en plein lot', () => {
  const begin: HelperRequest = { t: 'begin', peer: PEER, key: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] };
  const lot: HelperRequest = { t: 'lot', seq: 1, texts: Array.from({ length: 50 }, (_, i) => `{"id":"k${i}","tag":"a"}`) };

  it('annulation pendant l écriture d un lot : ses fichiers sont supprimés, aucun done', async () => {
    const dir = new GatedDir();
    let open!: () => void;
    dir.gate = new Promise<void>((r) => (open = r));
    const out: HelperReply[] = [];
    const h = new BulkHelper((r) => out.push(r), async () => dir);
    await h.handle(begin);
    const a = h.handle(lot);
    await new Promise((r) => setTimeout(r, 10));
    expect(dir.opened).toBeGreaterThan(0); // le lot est en cours d'écriture
    const c = h.handle({ t: 'cancel' });
    open();
    await Promise.all([a, c]);
    expect(out).toEqual([{ t: 'cancelled' }]);
    expect(await dir.list()).toEqual([]);
  });

  it('échec au milieu d un lot : fichiers déjà créés supprimés, erreur renvoyée', async () => {
    const dir = new GatedDir();
    dir.failAt = 2;
    const out: HelperReply[] = [];
    const h = new BulkHelper((r) => out.push(r), async () => dir);
    await h.handle(begin);
    await h.handle(lot);
    expect(dir.opened).toBeGreaterThanOrEqual(2);
    expect(out).toMatchObject([{ t: 'err', seq: 1, shape: { code: 'QUOTA' } }]);
    expect(await dir.list()).toEqual([]);
  });
});

describe('clés et adresses', () => {
  it('fromHelper refuse une clé extractible et un autre algorithme', async () => {
    const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    // WebCrypto refuse une clé HKDF extractible : un CryptoKey factice (instanceof vrai) la représente
    const open = Object.create(CryptoKey.prototype, { extractable: { value: true }, algorithm: { value: { name: 'HKDF' } } }) as CryptoKey;
    const closed = await crypto.subtle.importKey('raw', KEY, 'HKDF', false, ['deriveKey']);
    expect(() => KeyRing.fromHelper(aes)).toThrow(/HKDF/);
    expect(() => KeyRing.fromHelper(open)).toThrow(/extractible/);
    expect(() => KeyRing.fromHelper(closed)).not.toThrow();
    expect(() => KeyRing.fromHelper({} as CryptoKey)).toThrow(NeuroneDBError);
  });

  it('un anneau reconstruit lit ce que l original a écrit, et inversement', async () => {
    const { ring } = await KeyRing.create(KEY);
    const copy = KeyRing.fromHelper(structuredClone(ring.forHelper()));
    const data = new TextEncoder().encode('bonjour');
    const aad = new Uint8Array([1, 2]);
    const sealed = await (await ring.cipher('f1')).seal(data, aad);
    const out = new Uint8Array(data.length);
    await (await copy.cipher('f1')).open(sealed, aad, out);
    expect(new TextDecoder().decode(out)).toBe('bonjour');
    const back = await (await copy.cipher('f2')).seal(data, aad);
    await (await ring.cipher('f2')).open(back, aad, out);
    expect(new TextDecoder().decode(out)).toBe('bonjour');
  });

  it('MemoryDir n a pas d adresse : pas d auxiliaire', () => {
    expect((new MemoryDir() as Dir).peer?.()).toBeUndefined();
  });

  it('bulkWorkers invalide : INVALID', async () => {
    for (const bad of [-1, 1.5, Number.NaN]) {
      await expect(Engine.open(new MemoryDir(), { bulkWorkers: bad })).rejects.toMatchObject({ code: 'INVALID' });
    }
    await (await Engine.open(new MemoryDir(), { bulkWorkers: 0 })).close();
  });

  it('disableDeflatePool : sans Worker, sans effet et idempotent', () => {
    disableDeflatePool();
    disableDeflatePool();
    expect(compressElsewhere(new Uint8Array(1))).toBeNull();
  });
});

describe('fusions dans les auxiliaires', () => {
  const MERGE_DOCS = 500; // paquets de 5 lots de 100 documents
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const loadAll = async (db: Engine, list: Doc[]): Promise<unknown> => {
    const l = await db.bulkLoad('c');
    let first: unknown = null;
    for (let i = 0; i < list.length; i += 130) await l.add(list.slice(i, i + 130)).catch((e: unknown) => (first ??= e));
    return l.commit().then(
      () => first,
      (e: unknown) => first ?? e,
    );
  };

  for (const key of [null, KEY]) {
    for (const maxMerges of [1, 2]) {
      it(`paquets fusionnés par les auxiliaires, même résultat que sur place (${key === null ? 'clair' : 'chiffré'}, ${maxMerges} fusion(s))`, async () => {
        const list = docs(2200);
        const { dir, stats, execs, db } = await open({ lotDelayMs: 1, mergeDelayMs: 3 }, 4, key, 200, 200, { maxMerges, mergeMaxDocs: MERGE_DOCS });
        expect(await loadAll(db, list)).toBeNull();
        const got = await observed(db);
        const ref = await reference(list, key, MERGE_DOCS);
        expect(got).toEqual(ref);
        expect(got.segments).toEqual([500, 500, 500, 500, 200]);
        expect(execs[0]!.helperMerges).toBe(5); // un par paquet de plusieurs lots, le dernier au commit
        expect(execs[0]!.nullMerges).toBe(0);
        expect(execs[0]!.replayedLots).toBe(0);
        expect(stats.peak).toBeGreaterThanOrEqual(1);
        expect(stats.peak).toBeLessThanOrEqual(maxMerges);
        expect(unpublished(db)).toBe(0);
        await clean(dir, key);
        await db.close();
      });
    }
  }

  it('fusions de front par défaut : 0 avec un auxiliaire, sinon 2, dans la limite d un auxiliaire laissé à l écriture', () => {
    const dir = new MemoryDir();
    const env: BulkEnv = { dir, ring: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] };
    const seen = [1, 2, 3, 4, 5, 8].map((workers) => {
      const ex = new WorkerExecutor(env, { workers, peer: PEER, spawn: () => new FakePort(new GatedDir(), {}) });
      const n = ex.maxMerges;
      ex.dispose();
      return n;
    });
    expect(seen).toEqual([0, 1, 2, 2, 2, 2]);
    const capped = new WorkerExecutor(env, { workers: 2, peer: PEER, maxMerges: 5, spawn: () => new FakePort(new GatedDir(), {}) });
    expect(capped.maxMerges).toBe(1); // un auxiliaire reste à l'écriture
    capped.dispose();
  });

  it('un seul auxiliaire : aucune fusion, résultat correct', async () => {
    const list = docs(1200);
    const { dir, stats, execs, db } = await open({}, 1, null, 200, 200, { mergeMaxDocs: MERGE_DOCS });
    expect(await loadAll(db, list)).toBeNull();
    expect(await observed(db)).toEqual(await reference(list, null, MERGE_DOCS));
    expect(stats.log.includes('merge')).toBe(false);
    expect(execs[0]!.helperMerges).toBe(0);
    await clean(dir, null);
    await db.close();
  });

  it('deux auxiliaires : une seule fusion à la fois, l autre écrit', async () => {
    const list = docs(2200);
    const { dir, stats, execs, db } = await open({ lotDelayMs: 1, mergeDelayMs: 10 }, 2, null, 200, 200, { maxMerges: 2, mergeMaxDocs: MERGE_DOCS });
    expect(await loadAll(db, list)).toBeNull();
    expect(stats.peak).toBe(1);
    expect(execs[0]!.helperMerges).toBeGreaterThan(0);
    expect(await observed(db)).toEqual(await reference(list, null, MERGE_DOCS));
    await clean(dir, null);
    await db.close();
  });

  it('un auxiliaire tombé : le dernier qui écrit n est jamais pris par une fusion', async () => {
    const list = docs(2200);
    // Trois auxiliaires, le premier tombe au premier lot : il en reste deux, dont un seul peut fusionner
    const { dir, stats, execs, db } = await open([{ crashOnLot: 1 }, { lotDelayMs: 1, mergeDelayMs: 15 }, { lotDelayMs: 1, mergeDelayMs: 15 }], 3, null, 200, 200, { maxMerges: 2, mergeMaxDocs: MERGE_DOCS });
    expect(await loadAll(db, list)).toBeNull();
    expect(stats.peak).toBe(1);
    expect(execs[0]!.helperMerges).toBeGreaterThan(0);
    expect(await observed(db)).toEqual(await reference(list, null, MERGE_DOCS));
    await clean(dir, null);
    await db.close();
  });

  it('une fusion en attente passe avant les lots en file', async () => {
    const dir = new GatedDir();
    const stats: Stats = { running: 0, peak: 0, log: [] };
    const env: BulkEnv = { dir, ring: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] };
    const ex = new WorkerExecutor(env, { workers: 2, peer: PEER, spawn: () => new FakePort(dir, { lotDelayMs: 15 }, stats) });
    const text = (i: number) => `{"id":"k${i}","tag":"a"}`;
    const [m0, m1] = await Promise.all([ex.write(0, [text(0), text(1)]), ex.write(1, [text(2), text(3)])]);
    stats.log.length = 0;
    const busy = [ex.write(2, [text(4)]), ex.write(3, [text(5)])]; // occupent les deux auxiliaires
    const merged = ex.merge(4, [m0, m1]);
    const late = ex.write(5, [text(6)]);
    await Promise.all([...busy, merged, late]);
    expect(stats.log).toEqual(['lot', 'lot', 'merge', 'lot']);
    ex.dispose();
  });

  it('QUOTA dans une fusion : lots publiés, aucune autre fusion, résultat correct, dir propre', async () => {
    const list = docs(2200);
    const { dir, stats, execs, db } = await open({ failMergeWith: new NeuroneDBError('QUOTA', 'plein') }, 3, null, 200, 200, { maxMerges: 1, mergeMaxDocs: MERGE_DOCS });
    expect(await loadAll(db, list)).toBeNull();
    expect(stats.log.filter((x) => x === 'merge').length).toBe(1);
    expect(execs[0]!.helperMerges).toBe(0);
    expect(await observed(db)).toEqual(await reference(list, null, MERGE_DOCS));
    await clean(dir, null);
    await db.close();
  });

  it('stockage plein pendant une fusion d un auxiliaire : QUOTA gardé, lots publiés, compaction reprise', async () => {
    const list = docs(1000);
    // Le stockage se remplit au départ de la fusion du second paquet (tous les lots sont écrits) : la place du manifeste existe, celle d'une fusion manque
    const box: { dir?: GatedDir } = {};
    const { dir, stats, execs, db } = await open({ onMerge: (n) => n === 2 && (box.dir!.quotaBytes = box.dir!.usedBytes + 15000) }, 3, null, 200, 200, { maxMerges: 1, mergeMaxDocs: MERGE_DOCS }).then((r) => ((box.dir = r.dir), r));
    const err = await loadAll(db, list);
    expect(err).toMatchObject({ code: 'QUOTA', info: { committed: true } });
    expect(stats.log.filter((x) => x === 'merge').length).toBe(2); // la seconde échoue, aucune autre
    expect(execs[0]!.helperMerges).toBe(1);
    expect(segmentDocs(db)).toEqual([500, 100, 100, 100, 100, 100]);
    expect((await scanAll(db)).length).toBe(1000);
    await clean(dir, null);
    dir.quotaBytes = null;
    await db.compact('c', { maxDocs: db.mergeMax });
    expect(segmentDocs(db)).toEqual([500, 500]);
    await clean(dir, null);
    await db.close();
  });

  it('QUOTA en écriture d un lot : committed false', async () => {
    const { dir, db } = await open({ failWith: new NeuroneDBError('QUOTA', 'plein') }, 3, null, 200, 200, { mergeMaxDocs: MERGE_DOCS });
    const err = await loadAll(db, docs(600));
    expect(err).toMatchObject({ code: 'QUOTA' });
    expect(((err as NeuroneDBError).info as { committed?: boolean } | undefined)?.committed ?? false).toBe(false);
    await clean(dir, null);
    await db.close();
  });

  it('id en double entre deux lots d un paquet : INVALID comme sur place, rien de publié', async () => {
    const list = docs(600);
    list[450] = { ...list[450]!, id: list[3]!.id }; // lots 0 et 4 du même paquet
    const expected = (await loadAll((await open({}, 1)).db, list)) as NeuroneDBError;
    const { dir, db } = await open({}, 3, null, 200, 200, { mergeMaxDocs: MERGE_DOCS });
    const err = (await loadAll(db, list)) as NeuroneDBError;
    expect(err).toMatchObject({ code: 'INVALID', message: `Id en double dans le chargement : ${list[3]!.id}` });
    expect(err.message).toBe(expected.message);
    expect(segmentDocs(db)).toEqual([]);
    await clean(dir, null);
    await db.close();
  });

  for (const [label, behaviour] of [
    ['panne de l auxiliaire (onerror)', { crashOnMerge: 'kept' }],
    ['DataCloneError', { cloneFailsMerge: true }],
    ['erreur non déterministe', { failMergeWith: new NeuroneDBError('INTERNAL', 'bug') }],
  ] as [string, Behaviour][]) {
    it(`panne d infrastructure pendant une fusion (${label}) : lots gardés, aucune autre fusion, même résultat`, async () => {
      const list = docs(2200);
      const { dir, stats, execs, db } = await open(behaviour, 3, null, 200, 200, { maxMerges: 1, mergeMaxDocs: MERGE_DOCS });
      expect(await loadAll(db, list)).toBeNull();
      expect(execs[0]!.nullMerges).toBeGreaterThan(0);
      expect(stats.log.filter((x) => x === 'merge').length).toBe(1);
      expect(await observed(db)).toEqual(await reference(list, null, MERGE_DOCS));
      await clean(dir, null);
      await db.close();
    });
  }

  it('auxiliaire muet pendant une fusion : repli tel quel après l annulation', async () => {
    const { dir, ports, db } = await open({ mergeDelayMs: 600_000, noAck: true }, 3, null, 200, 40, { maxMerges: 1, mergeMaxDocs: MERGE_DOCS });
    const l = await db.bulkLoad('c');
    await l.add(docs(1200));
    await sleep(50);
    await l.abort();
    expect(ports.every((p) => p.terminated)).toBe(true);
    await clean(dir, null);
    await db.close();
  });

  it('auxiliaire mort après avoir supprimé des lots : INTERNAL, rien de publié, dir propre', async () => {
    const list = docs(1200);
    const { dir, db } = await open([{}, { crashOnMerge: 'lost' }, {}], 3, null, 200, 200, { maxMerges: 1, mergeMaxDocs: MERGE_DOCS });
    const err = await loadAll(db, list);
    expect(err).toMatchObject({ code: 'INTERNAL' });
    expect(segmentDocs(db)).toEqual([]);
    await clean(dir, null);
    await db.close();
  });

  it('auxiliaire mort après le fusionné complet, pendant la suppression des lots : fusion retenue, pas d échec', async () => {
    const list = docs(2200);
    const { dir, execs, db } = await open([{}, { crashAfterBuilt: true, mergeDelayMs: 1 }, {}], 3, null, 200, 200, { maxMerges: 1, mergeMaxDocs: MERGE_DOCS });
    expect(await loadAll(db, list)).toBeNull();
    expect(execs[0]!.helperMerges).toBeGreaterThan(0);
    expect(await observed(db)).toEqual(await reference(list, null, MERGE_DOCS));
    expect(unpublished(db)).toBe(0);
    await clean(dir, null); // les lots que l'auxiliaire n'a pas supprimés partent à la purge de fin de chargement
    await db.close();
  });

  it('abort après une fusion réussie : le fusionné est réclamé puis supprimé, rien ne reste non publié', async () => {
    const { dir, execs, db } = await open({ lotDelayMs: 1 }, 3, null, 200, 200, { maxMerges: 1, mergeMaxDocs: MERGE_DOCS });
    const l = await db.bulkLoad('c');
    await l.add(docs(1300));
    for (let i = 0; i < 400 && (execs[0]?.helperMerges ?? 0) === 0; i++) await sleep(5);
    expect(execs[0]!.helperMerges).toBeGreaterThan(0);
    await l.abort();
    expect(unpublished(db)).toBe(0);
    await clean(dir, null);
    await db.close();
  });

  it('abort pendant une fusion : accusé unique, aucun fichier restant, rien d occupé', async () => {
    let release!: () => void;
    const mergeGate = new Promise<void>((r) => (release = r));
    const { dir, ports, execs, db } = await open({ mergeGate }, 3, null, 200, 2000, { maxMerges: 1, mergeMaxDocs: MERGE_DOCS });
    const l = await db.bulkLoad('c');
    await l.add(docs(1200));
    await new Promise<void>((r) => {
      const t = setInterval(() => {
        if (ports.some((p) => p.merges > 0) && dir.opened > 0) {
          clearInterval(t);
          r();
        }
      }, 1);
    });
    const t0 = Date.now();
    const aborting = l.abort();
    await sleep(20);
    release(); // la fusion repart, voit l'annulation ou finit trop tard : ses fichiers disparaissent dans les deux cas
    await aborting;
    expect(Date.now() - t0).toBeLessThan(1500); // accusé, pas de terminate après cancelAckMs
    expect(ports.every((p) => p.terminated)).toBe(true);
    expect(execs[0]!.helperMerges).toBe(0);
    await clean(dir, null);
    expect((db as unknown as { auxBusy: number }).auxBusy).toBe(0);
    expect(unpublished(db)).toBe(0);
    await db.close();
  });

  it('un auxiliaire en démarrage n est pas la réserve d écriture : s il tombe, les lots sont rejoués sur place pendant la fusion', async () => {
    const dir = new GatedDir();
    const env: BulkEnv = { dir, ring: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] };
    const ex = new WorkerExecutor(env, {
      workers: 2,
      peer: PEER,
      readyMs: 40,
      cancelAckMs: 50,
      spawn: (() => {
        const b: Behaviour[] = [{ mergeDelayMs: 600_000 }, { silent: true }]; // le premier fusionne sans fin, le second ne démarre jamais
        let n = 0;
        return () => new FakePort(dir, b[n++] ?? {});
      })(),
    });
    const text = (i: number) => `{"id":"k${i}","tag":"a"}`;
    const metas = [await writeLot(dir, null, 256, prepareLot(null, [], [text(0)])), await writeLot(dir, null, 256, prepareLot(null, [], [text(1)]))];
    const merge = ex.merge(0, metas).catch((e: unknown) => e);
    await sleep(120); // le second auxiliaire a dépassé readyMs
    const lot = await Promise.race([ex.write(1, [text(2)]).then(() => 'écrit'), sleep(1500).then(() => 'bloqué')]);
    expect(lot).toBe('écrit');
    expect(ex.replayedLots).toBe(1);
    ex.dispose();
    expect(await merge).toMatchObject({ code: 'CLOSED' });
  });

  it('cinq auxiliaires : deux fusions de front, jamais plus', async () => {
    const list = docs(3200);
    const { dir, stats, db } = await open({ lotDelayMs: 1, mergeDelayMs: 60 }, 5, null, 200, 200, { mergeMaxDocs: MERGE_DOCS });
    expect(await loadAll(db, list)).toBeNull();
    expect(stats.peak).toBe(2);
    expect(await observed(db)).toEqual(await reference(list, null, MERGE_DOCS));
    expect(unpublished(db)).toBe(0);
    await clean(dir, null);
    await db.close();
  });

  it('fusion finie après l annulation (merged tardif) : les fichiers du fusionné sont supprimés', async () => {
    const dir = new GatedDir();
    const env: BulkEnv = { dir, ring: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] };
    const ports: FakePort[] = [];
    const ex = new WorkerExecutor(env, {
      workers: 2,
      peer: PEER,
      cancelAckMs: 100,
      spawn: () => {
        const p = new FakePort(dir, { mergeDelayMs: 5 });
        ports.push(p);
        return p;
      },
    });
    const text = (i: number) => `{"id":"k${i}","tag":"a"}`;
    const [m0, m1] = await Promise.all([ex.write(0, [text(0), text(1)]), ex.write(1, [text(2), text(3)])]);
    const merge = ex.merge(2, [m0, m1]).catch((e: unknown) => e);
    await sleep(0);
    // Le merged part avant que le cancel arrive : on le fait arriver après l'arrêt du moteur
    const port = ports.find((p) => p.merges > 0)!;
    const held: ((e: { data: HelperReply }) => void)[] = [];
    const deliver = port.onmessage!;
    port.onmessage = (e) => held.push(() => deliver(e));
    await sleep(40); // la fusion a fini, sa réponse est retenue
    const cancelling = ex.cancel();
    port.onmessage = deliver;
    held.forEach((f) => f({ data: { t: 'cancelled' } }));
    await cancelling;
    expect(await merge).toMatchObject({ code: 'CLOSED' });
    expect(await dir.list()).toEqual([]); // ni lots (supprimés par la fusion), ni fusionné
    ex.dispose();
  });

  it('merge avant begin utilisable : erreur de fusion', async () => {
    const out: HelperReply[] = [];
    const h = new BulkHelper(
      (r) => out.push(r),
      async () => {
        throw new NeuroneDBError('INVALID', 'peer');
      },
    );
    await h.handle({ t: 'begin', peer: PEER, key: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] });
    await h.handle({ t: 'merge', seq: 7, metas: [] });
    expect(out).toMatchObject([{ t: 'err', seq: 7, k: 'merge', shape: { code: 'INVALID' } }]);
  });
});

describe('BulkHelper : fusion', () => {
  const begin: HelperRequest = { t: 'begin', peer: PEER, key: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] };
  const texts = (from: number, n: number) => Array.from({ length: n }, (_, i) => `{"id":"k${String(from + i).padStart(6, '0')}","tag":"a"}`);

  async function written(h: BulkHelper, out: HelperReply[], lots: number, n: number): Promise<SegmentMeta[]> {
    for (let i = 0; i < lots; i++) await h.handle({ t: 'lot', seq: i, texts: texts(i * n, n) });
    return out.map((r) => (r as { meta: SegmentMeta }).meta);
  }

  it('fusion nominale : segment fusionné, lots supprimés, removed rendu', async () => {
    const dir = new GatedDir();
    const out: HelperReply[] = [];
    let atBuilt: string[] = [];
    const h = new BulkHelper((r) => {
      out.push(r);
      if (r.t === 'built') void dir.list().then((l) => (atBuilt = l)); // listé avant toute suppression de lot (la suite attend un await)
    }, async () => dir);
    await h.handle(begin);
    const metas = await written(h, out, 3, 40);
    const before = (await dir.list()).length;
    out.length = 0;
    await h.handle({ t: 'merge', seq: 9, metas });
    expect(out).toHaveLength(2);
    const built = out[0] as Extract<HelperReply, { t: 'built' }>;
    expect(built).toMatchObject({ t: 'built', seq: 9 });
    const reply = out[1] as Extract<HelperReply, { t: 'merged' }>;
    expect(built.meta).toEqual(reply.meta);
    // Annoncé avant la suppression des lots : le fusionné et tous les lots existent alors
    expect(new Set(atBuilt)).toEqual(new Set([...metas.flatMap(segmentFileNames), ...segmentFileNames(reply.meta)]));
    expect(reply).toMatchObject({ t: 'merged', seq: 9 });
    expect(reply.meta.docs).toBe(120);
    expect(reply.removed.sort()).toEqual(metas.flatMap(segmentFileNames).sort());
    expect(new Set(await dir.list())).toEqual(new Set(segmentFileNames(reply.meta)));
    expect(before).toBeGreaterThan((await dir.list()).length);
  });

  it('annulation en pleine fusion : signal abattu au point de pause, aucun fichier, accusé unique', async () => {
    const dir = new GatedDir();
    const out: HelperReply[] = [];
    const h = new BulkHelper((r) => out.push(r), async () => dir);
    await h.handle(begin);
    const metas = await written(h, out, 2, 5000); // 10 000 éléments : plusieurs points de pause
    out.length = 0;
    let open!: () => void;
    dir.gate = new Promise<void>((r) => (open = r));
    const opened = dir.opened;
    const merging = h.handle({ t: 'merge', seq: 3, metas });
    while (dir.opened === opened) await sleep(1);
    const cancelled = h.handle({ t: 'cancel' });
    const t0 = Date.now();
    open();
    await Promise.all([merging, cancelled]);
    expect(out).toEqual([{ t: 'cancelled' }]);
    expect(Date.now() - t0).toBeLessThan(5000);
    // Annulation coopérative : la fusion s'est arrêtée avant de finir, les lots sont intacts et rien d'autre ne reste
    // (une fusion menée à terme aurait supprimé les lots puis son propre fichier)
    expect(new Set(await dir.list())).toEqual(new Set(metas.flatMap(segmentFileNames)));
    function sleep(ms: number) {
      return new Promise((r) => setTimeout(r, ms));
    }
  });

  it('encadrement des fusions (compression du Worker) : appelé autour de chaque fusion, réussie ou non, jamais autour d un lot', async () => {
    const dir = new GatedDir();
    const out: HelperReply[] = [];
    const calls: string[] = [];
    const h = new BulkHelper((r) => out.push(r), async () => dir, { start: () => calls.push('start'), end: () => calls.push('end') });
    await h.handle(begin);
    const metas = await written(h, out, 2, 40);
    expect(calls).toEqual([]);
    out.length = 0;
    await h.handle({ t: 'merge', seq: 3, metas });
    expect(out).toMatchObject([{ t: 'built', seq: 3 }, { t: 'merged', seq: 3 }]);
    expect(calls).toEqual(['start', 'end']);
    const again = await written(h, out, 2, 40);
    out.length = 0;
    dir.failAt = dir.opened + 3;
    await h.handle({ t: 'merge', seq: 6, metas: again });
    expect(out).toMatchObject([{ t: 'err', seq: 6, k: 'merge' }]);
    expect(calls).toEqual(['start', 'end', 'start', 'end']);
  });

  it('échec de fusion : err de fusion, fichiers partiels supprimés, lots intacts', async () => {
    const dir = new GatedDir();
    const out: HelperReply[] = [];
    const h = new BulkHelper((r) => out.push(r), async () => dir);
    await h.handle(begin);
    const metas = await written(h, out, 2, 40);
    out.length = 0;
    const lotFiles = new Set(metas.flatMap(segmentFileNames));
    dir.failAt = dir.opened + 3;
    await h.handle({ t: 'merge', seq: 4, metas });
    expect(out).toMatchObject([{ t: 'err', seq: 4, k: 'merge', shape: { code: 'QUOTA' } }]);
    expect(new Set(await dir.list())).toEqual(lotFiles);
  });
});

describe('mergePacket : fichiers pris', () => {
  class BusyDir extends MemoryDir {
    busy = 0;
    override async open(name: string, create: boolean): ReturnType<MemoryDir['open']> {
      if (!create && this.busy > 0) {
        this.busy--;
        throw new FileBusyError(name);
      }
      return super.open(name, create);
    }
  }
  const lots = async (dir: Dir) => {
    const out: SegmentMeta[] = [];
    for (let k = 0; k < 2; k++) out.push(await writeLot(dir, null, 256, prepareLot(null, [], Array.from({ length: 30 }, (_, i) => `{"id":"k${k}-${i}"}`))));
    return out;
  };

  it('FileBusyError deux fois puis succès : fusion faite', async () => {
    const dir = new BusyDir();
    const metas = await lots(dir);
    dir.busy = 2;
    const res = await mergePacket(dir, null, 256, metas, { edges: false, indexes: [], cacheBytes: 1 << 16 });
    expect(res.meta.docs).toBe(60);
    expect(new Set(await dir.list())).toEqual(new Set(segmentFileNames(res.meta)));
  });

  it('fichier pris pour de bon : erreur, lots intacts, rien d autre', async () => {
    const dir = new BusyDir();
    const metas = await lots(dir);
    const before = new Set(await dir.list());
    dir.busy = Infinity;
    await expect(mergePacket(dir, null, 256, metas, { edges: false, indexes: [], cacheBytes: 1 << 16 })).rejects.toBeInstanceOf(FileBusyError);
    expect(new Set(await dir.list())).toEqual(before);
  });
});
