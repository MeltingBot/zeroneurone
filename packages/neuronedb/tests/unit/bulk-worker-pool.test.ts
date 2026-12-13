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
import { MemoryDir, type Dir, type DirPeer } from '../../src/storage/fs';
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
  /** À la réception d'un lot, un fichier partiel est créé dans le répertoire puis l'auxiliaire tombe ('crash') ou se tait ('hang'). */
  leak?: 'crash' | 'hang';
}

class FakePort implements HelperPort {
  onmessage: ((e: { data: HelperReply }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  terminated = false;
  lots = 0;
  private readonly helper: BulkHelper;
  private dead = false;
  private leaked = 0;

  constructor(
    private readonly dir: MemoryDir,
    private readonly b: Behaviour,
  ) {
    this.helper = new BulkHelper(
      (reply) => setTimeout(() => this.emit(reply), 0),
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
    if (msg.t === 'lot') {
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
        setTimeout(() => this.emit({ t: 'err', seq: msg.seq, shape: { name: err.name, code: err.code, message: err.message } }), 0);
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
  dir: MemoryDir;
  ports: FakePort[];
  execs: WorkerExecutor[];
  db: Engine;
}

async function open(behaviours: Behaviour[] | Behaviour, workers = 2, key: Uint8Array | null = null, readyMs = 200, cancelAckMs = 200): Promise<Rig> {
  const dir = new MemoryDir();
  const ports: FakePort[] = [];
  const execs: WorkerExecutor[] = [];
  const spawn = (): HelperPort => {
    const b = Array.isArray(behaviours) ? (behaviours[ports.length] ?? {}) : behaviours;
    const p = new FakePort(dir, b);
    ports.push(p);
    return p;
  };
  const db = await Engine.open(dir, {
    key,
    blockBytes: 256,
    cacheBytes: 1 << 16,
    bulkChunkDocs: 100,
    bulkExecutor: (env: BulkEnv) => {
      const e = new WorkerExecutor(env, { workers, peer: PEER, spawn, readyMs, cancelAckMs });
      execs.push(e);
      return e;
    },
  });
  await db.ensureCollection('c', {});
  await db.ensureIndex('c', 'tag');
  return { dir, ports, execs, db };
}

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
async function reference(list: Doc[], key: Uint8Array | null): Promise<unknown> {
  const db = await Engine.open(new MemoryDir(), { key, blockBytes: 256, cacheBytes: 1 << 16, bulkChunkDocs: 100, bulkWorkers: 0 });
  await db.ensureCollection('c', {});
  await db.ensureIndex('c', 'tag');
  await load(db, list);
  return { all: await scanAll(db), a: await db.count('c', { where: { tag: 'a' } }) };
}

async function observed(db: Engine): Promise<unknown> {
  return { all: await scanAll(db), a: await db.count('c', { where: { tag: 'a' } }) };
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

  it('dispose idempotent, merge refusé, pool de compression repris une seule fois', async () => {
    const dir = new MemoryDir();
    const env: BulkEnv = { dir, ring: null, blockBytes: 256, cacheBytes: 1 << 16, nameCap: 100, fields: null, indexes: [] };
    suspendDeflatePool(); // suspension d'un tiers : doit survivre
    expect(deflatePoolSuspensions()).toBe(1);
    const ex = new WorkerExecutor(env, { workers: 1, peer: PEER, spawn: () => new FakePort(dir, {}) });
    expect(deflatePoolSuspensions()).toBe(2);
    expect(ex.maxMerges).toBe(0);
    await expect(ex.merge()).rejects.toMatchObject({ code: 'INTERNAL' });
    ex.dispose();
    expect(deflatePoolSuspensions()).toBe(1);
    ex.dispose();
    expect(deflatePoolSuspensions()).toBe(1);
    await expect(ex.write(0, ['{"id":"a"}'])).rejects.toMatchObject({ code: 'CLOSED' });
    resumeDeflatePool(); // celle du tiers
    expect(deflatePoolSuspensions()).toBe(0);
    resumeDeflatePool(); // en trop : sans effet
    expect(deflatePoolSuspensions()).toBe(0);
  });

  it('plus aucun auxiliaire vivant : la suspension est levée sans attendre dispose', async () => {
    const dir = new MemoryDir();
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
    await h.handle({ t: 'begin', peer: PEER, key: null, blockBytes: 256, fields: null, indexes: [] });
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
    await h.handle({ t: 'begin', peer: PEER, key: null, blockBytes: 256, fields: null, indexes: [] });
    const a = h.handle({ t: 'lot', seq: 1, texts: ['{"id":"a"}', '{"id":"b"}'] });
    const b = h.handle({ t: 'lot', seq: 2, texts: ['{"id":"c"}'] });
    const c = h.handle({ t: 'cancel' });
    await Promise.all([a, b, c]);
    expect(out).toEqual([{ t: 'cancelled' }]);
    expect(await dir.list()).toEqual([]);
  });
});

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

describe('BulkHelper en plein lot', () => {
  const begin: HelperRequest = { t: 'begin', peer: PEER, key: null, blockBytes: 256, fields: null, indexes: [] };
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
