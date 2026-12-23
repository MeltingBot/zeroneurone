/// <reference lib="webworker" />
// Point d'entrée du Worker : une base par Worker, sur OPFS (`neuronedb/<nom>/`). Toute erreur est
// renvoyée au client sous forme typée ; aucune promesse n'est laissée sans gestionnaire.
//
// Mode partagé (`open({ shared: true })`) : ce Worker est celui de l'onglet meneur. Il sert aussi les
// onglets suiveurs, qui lui parlent par BroadcastChannel (`sharedWire.ts`). Ce qui est propre à un
// client (abonnements, chargements, images figées, ensembles d'ids) est rangé par client et libéré à
// son départ. La file reste unique et séquentielle : les écritures de plusieurs onglets passent l'une
// après l'autre.

import { BulkLoader, Engine, type ProgressFn } from '../engine';
import { NeuroneDBError, toShape } from '../errors';
import type { LiveEvent, ProgressEvent, Reply, Request } from '../protocol';
import { copyBase } from '../storage/copy';
import { OpfsDir } from '../storage/fs';
import { FORMAT_VERSION, ID_SET_PER_CLIENT, ID_SET_SHARED_MAX, isBaseName, READ_OPS, SHARED_PROTOCOL } from '../shared';
import { channelNames, importSharedKey, lockNames, Session, TO_FOLLOWER, type FollowerFrame, type FollowerMsg, type HelloMsg, type LeaderFrame, type LeaderMsg, type LeaderOpenMsg, type ProofMsg, randomNonce } from '../sharedWire';

const scope = self as unknown as DedicatedWorkerGlobalScope;

/** Ce qui est propre à un client : son onglet (le meneur lui-même, ou un suiveur). */
interface Client {
  id: string;
  /** Abonnements : id choisi par le client → id du moteur. */
  subs: Map<number, number>;
  loaders: Set<number>;
  snapshots: Set<number>;
  idSets: Set<string>;
  /** Envoie un message à ce client. */
  send: (m: LeaderMsg) => void;
  /** Suiveur : son canal de réponses ; null pour l'onglet du meneur. */
  channel: BroadcastChannel | null;
  session: Session | null;
}

let engine: Engine | null = null;
const loaders = new Map<number, BulkLoader>();
let nextLoader = 1;
/** Client de l'onglet qui a créé ce Worker. */
const self_: Client = {
  id: '',
  subs: new Map(),
  loaders: new Set(),
  snapshots: new Set(),
  idSets: new Set(),
  channel: null,
  session: null,
  send: (m) => {
    if (m.k === 'reply') scope.postMessage(m.reply as Reply);
    else if (m.k === 'progress') scope.postMessage(m.ev as ProgressEvent);
    else if (m.k === 'live') scope.postMessage(m.ev as LiveEvent);
  },
};

/** Mode partagé : état du meneur. */
let shared: {
  name: string;
  leader: string;
  key: CryptoKey | null;
  toLeader: BroadcastChannel;
  announce: BroadcastChannel;
  followers: Map<string, Client>;
  /** Défis en cours, par client : nonce du suiveur (de son `hello`), le nôtre, la session qui en dérive. */
  challenges: Map<string, { follower: string; nonce: Uint8Array; session: Promise<Session> }>;
  closing: boolean;
} | null = null;

function need(): Engine {
  if (engine === null) throw new NeuroneDBError('CLOSED', 'Base non ouverte');
  return engine;
}

function loader(client: Client, id: number): BulkLoader {
  const l = client.loaders.has(id) ? loaders.get(id) : undefined;
  if (l === undefined) throw new NeuroneDBError('CLOSED', 'Chargement inconnu ou terminé');
  return l;
}

function checkName(name: unknown): asserts name is string {
  if (!isBaseName(name)) throw new NeuroneDBError('INVALID', `Nom de base invalide : ${String(name)}`);
}

/** Ensemble d'ids cité par une requête : il doit appartenir au client (sinon, inconnu pour lui). */
function checkIdSet(client: Client, set: unknown, op: string): void {
  if (set !== undefined && !client.idSets.has(set as string)) throw new NeuroneDBError('INVALID', `${op} : ensemble d'ids inconnu (idSet)`);
}

function ownSnapshot(client: Client, snapshot: number): void {
  if (!client.snapshots.has(snapshot)) throw new NeuroneDBError('CLOSED', 'Image figée inconnue ou libérée');
}

/** Rappel d'avancement d'une requête : relayé au client, au plus un message par 100 ms et par étape (la fin d'une étape toujours). */
function progressTo(client: Client, id: number): ProgressFn {
  let last = 0;
  let step = '';
  return (p) => {
    const now = Date.now();
    if (p.step === step && p.done < p.total && now - last < 100) return;
    last = now;
    step = p.step;
    const ev: ProgressEvent = { progress: id, step: p.step, done: p.done, total: p.total };
    client.send({ k: 'progress', ev });
  };
}

/** Option `onProgress` d'une déclaration d'index dont l'hôte demande l'avancement (`progress`). */
function onBuild(req: { progress?: true }, client: Client, id: number): { onProgress?: ProgressFn } {
  return req.progress ? { onProgress: progressTo(client, id) } : {};
}

async function handle(req: Request, id: number, client: Client): Promise<unknown> {
  if (client !== self_ && (req.op === 'open' || req.op === 'copy' || req.op === 'recover' || req.op === 'close')) throw new NeuroneDBError('INVALID', `${req.op} : réservé à l'onglet meneur`);
  switch (req.op) {
    case 'copy': {
      if (engine !== null) throw new NeuroneDBError('INVALID', 'Copie : une base est ouverte dans ce Worker');
      checkName(req.from);
      checkName(req.to);
      if (req.from === req.to) throw new NeuroneDBError('INVALID', 'Copie : même nom de base');
      const free = async () => {
        const e = await navigator.storage.estimate().catch(() => null);
        return e?.quota === undefined || e.usage === undefined ? null : e.quota - e.usage;
      };
      return copyBase(await OpfsDir.at(['neuronedb', req.from]), await OpfsDir.at(['neuronedb', req.to]), free);
    }
    case 'recover': {
      if (engine !== null) throw new NeuroneDBError('INVALID', 'Récupération : une base est ouverte dans ce Worker');
      checkName(req.from);
      checkName(req.to);
      if (req.from === req.to) throw new NeuroneDBError('INVALID', 'Récupération : même nom de base');
      try {
        return await Engine.recover(await OpfsDir.at(['neuronedb', req.from]), await OpfsDir.at(['neuronedb', req.to]), { key: req.key, renameLostIds: req.renameLostIds, ...(req.progress ? { onProgress: progressTo(client, id) } : {}) });
      } finally {
        req.key?.fill(0); // copie reçue du client
      }
    }
    case 'open': {
      if (engine !== null) throw new NeuroneDBError('INVALID', 'Base déjà ouverte dans ce Worker');
      const { name, key, shared: sharedArgs, ...opts } = req.args;
      checkName(name);
      let sharedKey: CryptoKey | null = null;
      try {
        // Mode partagé : clé HKDF non extractible gardée pour les défis, importée avant l'effacement de la copie.
        if (sharedArgs !== undefined && key !== null) sharedKey = await importSharedKey(key);
        engine = await Engine.open(await OpfsDir.at(['neuronedb', name]), { ...opts, key, ...(sharedArgs === undefined ? {} : { idSetMax: ID_SET_SHARED_MAX }) });
      } finally {
        key?.fill(0); // copie reçue du client : elle n'est plus utile une fois les clés importées
      }
      if (sharedArgs !== undefined) startShared(name, sharedArgs.clientId, sharedKey);
      return null;
    }
    case 'bulkLoad.begin': {
      const id = nextLoader++;
      loaders.set(id, await need().bulkLoad(req.collection, { edges: req.edges }));
      client.loaders.add(id);
      return id;
    }
    case 'bulkLoad.add':
      await loader(client, req.loader).add(req.batch, req.progress ? { onProgress: progressTo(client, id) } : {});
      return null;
    case 'bulkLoad.commit': {
      const l = loader(client, req.loader);
      loaders.delete(req.loader);
      client.loaders.delete(req.loader);
      return l.commit(req.progress ? { onProgress: progressTo(client, id) } : {});
    }
    case 'bulkLoad.abort':
      if (client.loaders.has(req.loader)) await loaders.get(req.loader)?.abort();
      if (client.loaders.delete(req.loader)) loaders.delete(req.loader);
      return null;
    case 'adjacent':
      return need().adjacentPacked(req.collection, req.ids, req.window);
    case 'ensureCollection':
      return need().ensureCollection(req.collection, { edges: req.edges });
    case 'get':
      return need().get(req.collection, req.id);
    case 'getMany':
      return need().getMany(req.collection, req.ids);
    case 'subscribe': {
      const e = need();
      if (client.subs.has(req.sub)) throw new NeuroneDBError('INVALID', 'Abonnement déjà ouvert');
      const live = req.sub;
      const { id, result } = await e.subscribe(req.query, (u) => {
        const ev: LiveEvent = 'result' in u ? { live, result: u.result } : { live, error: toShape(u.error) };
        client.send({ k: 'live', ev });
      });
      client.subs.set(live, id);
      return result;
    }
    case 'unsubscribe': {
      const id = client.subs.get(req.sub);
      if (id !== undefined) engine?.unsubscribe(id);
      client.subs.delete(req.sub);
      return null;
    }
    case 'writeMany':
      return need().writeMany(req.ops);
    case 'putMany':
      return need().putMany(req.collection, req.docs);
    case 'deleteMany':
      return need().deleteMany(req.collection, req.ids);
    case 'flush':
      return need().flush();
    case 'compact':
      return need().compact(req.collection);
    case 'dropCollection':
      return need().dropCollection(req.collection);
    case 'ensureIndex':
      return need().ensureIndex(req.collection, req.path, { fold: req.fold, ...req.expr, ...onBuild(req, client, id) });
    case 'ensureGeoIndex':
      return need().ensureGeoIndex(req.collection, req.path, { ...req.expr, ...onBuild(req, client, id) } as never);
    case 'ensureWordIndex':
      return need().ensureWordIndex(req.collection, req.path, { ...req.expr, ...onBuild(req, client, id) });
    case 'ensureNgramIndex':
      return need().ensureNgramIndex(req.collection, req.path, { fold: req.fold, ...req.expr, ...onBuild(req, client, id) });
    case 'dropIndex':
      return need().dropIndex(req.collection, req.path, { ...req.expr, ...(req.kind ? { kind: req.kind } : {}), ...(req.discard ? { discard: true } : {}) });
    case 'find':
      return need().find(req.collection, { where: req.where, limit: req.limit, after: req.after });
    case 'findIds':
      return need().findIds(req.collection, { where: req.where, limit: req.limit, after: req.after });
    case 'count':
      return need().count(req.collection, { where: req.where });
    case 'scan':
      return need().scan(req.collection, { limit: req.limit, after: req.after });
    case 'snapshot.open': {
      const s = need().openSnapshot(req.collection);
      client.snapshots.add(s);
      return s;
    }
    case 'snapshot.scan':
      ownSnapshot(client, req.snapshot);
      return need().scanSnapshot(req.snapshot, { limit: req.limit, after: req.after });
    case 'snapshot.release':
      if (!client.snapshots.delete(req.snapshot)) return null;
      return need().releaseSnapshot(req.snapshot);
    case 'collections':
      return need().collections();
    case 'ensurePointIndex':
      return need().ensurePointIndex(req.collection, req.name, { x: req.x, y: req.y, ...(req.where ? { where: req.where } : {}), ...onBuild(req, client, id) });
    case 'ensureIntervalIndex':
      return need().ensureIntervalIndex(req.collection, req.name, { start: req.start, ...(req.end === undefined ? {} : { end: req.end }), ...req.expr, ...onBuild(req, client, id) });
    case 'inBox':
      if (shared !== null) checkIdSet(client, req.idSet, 'inBox');
      return need().inBox(req.collection, req.name, req.rect, { limit: req.limit, ...(req.idSet === undefined ? {} : { idSet: req.idSet }) });
    case 'idSet': {
      if (shared !== null && client.idSets.size >= ID_SET_PER_CLIENT) throw new NeuroneDBError('INVALID', `idSet : ${ID_SET_PER_CLIENT} ensembles au plus par onglet, libérer avec dropIdSet`);
      const set = need().idSet(req.ids);
      client.idSets.add(set);
      return set;
    }
    case 'idSetOfQuery': {
      if (shared !== null && client.idSets.size >= ID_SET_PER_CLIENT) throw new NeuroneDBError('INVALID', `idSetOfQuery : ${ID_SET_PER_CLIENT} ensembles au plus par onglet, libérer avec dropIdSet`);
      const made = await need().idSetOfQuery(req.collection, req.expr);
      client.idSets.add(made.set);
      return made;
    }
    case 'dropIdSet':
      if (!client.idSets.delete(req.set)) {
        need();
        return false;
      }
      return need().dropIdSet(req.set);
    case 'query':
      return need().query(req.collection, req.expr, { limit: req.limit, after: req.after, indexOnly: req.indexOnly });
    case 'reach':
      return need().reach(req.collection, req.ids, { depth: req.depth, window: req.window });
    case 'edgesAmong':
      return need().edgesAmong(req.collection, req.ids, { window: req.window });
    case 'edgesBetween':
      return need().edgesBetween(req.collection, req.a, req.b, { window: req.window, limit: req.limit, after: req.after });
    case 'histogram':
      return need().histogram(req.collection, req.id, { window: req.window, buckets: req.buckets, direction: req.direction });
    case 'contacts':
      return need().contacts(req.collection, req.id, { window: req.window, limit: req.limit });
    case 'entriesOf':
      return need().entriesOf(req.collection, req.requests, { direction: req.direction, limit: req.limit });
    case 'countBy':
      if (shared !== null) checkIdSet(client, req.idSet, 'countBy');
      return need().countBy(req.collection, req.path, { ...req.index, ...(req.limit === undefined ? {} : { limit: req.limit }), ...(req.idSet === undefined ? {} : { idSet: req.idSet }), ...(req.order === undefined ? {} : { order: req.order }) });
    case 'extent':
      return need().extent(req.collection, req.name);
    case 'gridCount':
      if (shared !== null) checkIdSet(client, req.idSet, 'gridCount');
      return need().gridCount(req.collection, req.name, req.rect, { cols: req.cols, rows: req.rows }, req.idSet === undefined ? {} : { idSet: req.idSet });
    case 'similarNodes':
      return need().similarNodes(req.collection, req.id, { k: req.k, window: req.window });
    case 'ensureVectorIndex':
      return need().ensureVectorIndex(req.collection, req.name, { path: req.path, dims: req.dims, ...onBuild(req, client, id) });
    case 'similar':
      return need().similar(req.collection, req.name, req.vector, { k: req.k, among: req.among, where: req.where });
    case 'ensureTextIndex':
      return need().ensureTextIndex(req.collection, req.name, req.paths, onBuild(req, client, id));
    case 'search':
      return need().search(req.collection, req.name, req.text, { limit: req.limit, after: req.after, prefix: req.prefix, rank: req.rank });
    case 'inWindow':
      return need().inWindow(req.collection, req.name, req.window, { limit: req.limit, after: req.after });
    case 'path':
      return need().path(req.collection, req.a, req.b, { maxDepth: req.maxDepth, window: req.window });
    case 'neighbors':
      return need().neighbors(req.collection, req.id, { depth: req.depth, window: req.window, limit: req.limit });
    case 'stats':
      return need().stats();
    case 'close': {
      const followers = [...(shared?.followers.values() ?? [])];
      stopShared();
      for (const l of loaders.values()) await l.abort();
      loaders.clear();
      engine?.close();
      engine = null;
      for (const c of [self_, ...followers]) {
        c.subs.clear();
        c.loaders.clear();
        c.snapshots.clear();
        c.idSets.clear();
        c.channel?.close();
      }
      shared?.followers.clear();
      return null;
    }
  }
}

/** Libère l'état d'un suiveur parti (`bye`, ou son verrou de client rendu : onglet fermé ou planté). */
async function release(client: Client): Promise<void> {
  if (shared === null || shared.followers.get(client.id) !== client) return;
  shared.followers.delete(client.id);
  for (const id of client.loaders) {
    await loaders.get(id)?.abort().catch(() => {});
    loaders.delete(id);
  }
  for (const id of client.subs.values()) engine?.unsubscribe(id);
  for (const s of client.snapshots) await engine?.releaseSnapshot(s).catch(() => {});
  for (const s of client.idSets) {
    try {
      engine?.dropIdSet(s);
    } catch {
      // base fermée : rien à libérer
    }
  }
  client.loaders.clear();
  client.subs.clear();
  client.snapshots.clear();
  client.idSets.clear();
  client.channel?.close();
}

// ---------- file des requêtes ----------

// Les requêtes sont traitées une à une, dans l'ordre d'arrivée. Quand il n'en reste plus en attente,
// les abonnements des collections modifiées sont réévalués : une notification par lot d'écritures.
type Item = { id: number; req: Request; client: Client } | { release: Client };
const pending: Item[] = [];
let draining = false;

async function run(item: Item): Promise<void> {
  if ('release' in item) {
    await release(item.release);
    return;
  }
  const { id, req, client } = item;
  let reply: Reply;
  try {
    reply = { id, ok: true, result: await handle(req, id, client) };
  } catch (err) {
    reply = { id, ok: false, error: toShape(err) };
  }
  client.send({ k: 'reply', reply });
}

const isRead = (item: Item) => 'req' in item && READ_OPS.has(item.req.op);

/**
 * Point de pause d'une opération longue (compaction, validation d'un chargement, construction d'un
 * index) : les lectures en tête de la file, arrivées avant toute écriture en attente, sont servies une
 * à une ; une lecture arrivée après une écriture attend celle-ci (elle doit la voir).
 */
async function serveReads(): Promise<void> {
  while (pending.length > 0 && isRead(pending[0]!)) await run(pending.shift()!);
}

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    while (pending.length > 0) {
      const next = pending.shift()!;
      await run(next);
      if ('req' in next && next.req.op === 'open') engine?.setPause(serveReads);
      if (pending.length === 0 && engine?.stale) await engine.refresh().catch(() => {}); // erreurs : envoyées à chaque abonné
    }
  } finally {
    draining = false;
  }
}

function enqueue(item: Item): void {
  pending.push(item);
  void drain();
}

scope.onmessage = (ev: MessageEvent<{ id: number; req: Request }>) => {
  enqueue({ id: ev.data.id, req: ev.data.req, client: self_ });
};

// ---------- mode partagé ----------

const isClientId = (c: unknown): c is string => typeof c === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(c);

function startShared(name: string, leader: string, key: CryptoKey | null): void {
  const ch = channelNames(name);
  self_.id = leader;
  shared = { name, leader, key, toLeader: new BroadcastChannel(ch.toLeader), announce: new BroadcastChannel(ch.announce), followers: new Map(), challenges: new Map(), closing: false };
  shared.toLeader.onmessage = (ev: MessageEvent) => void onFollowerMessage(ev.data).catch(() => {});
  shared.announce.postMessage({ t: 'leader', leader });
}

/** Fermeture du meneur : plus aucune requête de suiveur n'est reçue ; celles déjà en file sont servies. */
function stopShared(): void {
  if (shared === null || shared.closing) return;
  shared.closing = true;
  shared.toLeader.close();
  shared.announce.close();
}

function replyOpen(clientId: string, msg: LeaderOpenMsg): void {
  if (shared === null) return;
  const c = new BroadcastChannel(channelNames(shared.name).toClient(clientId));
  c.postMessage(msg);
  c.close();
}

/** Accueil d'un client : prouvé par la session (base chiffrée), pour qu'il ne puisse pas être imité. */
function welcome(client: Client): void {
  const s = shared!;
  const post = (mac?: Uint8Array) => {
    try {
      client.channel?.postMessage({ t: 'welcome', leader: s.leader, ...(mac ? { mac } : {}) } satisfies LeaderOpenMsg);
    } catch {
      // suiveur parti
    }
  };
  if (client.session === null) post();
  else void client.session.proof('welcome').then(post, () => {});
}

function admit(clientId: string, session: Session | null): void {
  const s = shared!;
  const channel = new BroadcastChannel(channelNames(s.name).toClient(clientId));
  const client: Client = {
    id: clientId,
    subs: new Map(),
    loaders: new Set(),
    snapshots: new Set(),
    idSets: new Set(),
    channel,
    session,
    send: (m) => {
      // Canal fermé (suiveur parti, ou meneur en fermeture) : le message est perdu, le suiveur le traitera à la relève.
      try {
        const sess = client.session;
        if (sess === null) channel.postMessage({ t: 'msg', m } satisfies LeaderFrame);
        else void sess.seal(m, (n, data) => channel.postMessage({ t: 'msg', n, data } satisfies LeaderFrame)).catch(() => {});
      } catch {
        // rien à faire
      }
    },
  };
  s.followers.set(clientId, client);
  welcome(client);
  // Départ du suiveur : son verrou de client, pris avant `hello`, nous est accordé quand il le rend.
  void navigator.locks
    .request(lockNames(s.name).client(clientId), () => {
      enqueue({ release: client });
    })
    .catch(() => {});
}

async function onFollowerMessage(data: unknown): Promise<void> {
  const s = shared;
  if (s === null || s.closing || data === null || typeof data !== 'object') return;
  const msg = data as { t?: unknown; c?: unknown };
  if (!isClientId(msg.c) || msg.c === s.leader) return;
  const clientId = msg.c;
  switch (msg.t) {
    case 'hello': {
      const h = data as HelloMsg;
      if (h.protocol !== SHARED_PROTOCOL || h.format !== FORMAT_VERSION) return replyOpen(clientId, { t: 'denied', reason: 'version', leader: s.leader });
      if (h.keyed !== (s.key !== null)) return replyOpen(clientId, { t: 'denied', reason: 'key', leader: s.leader });
      const admitted = s.followers.get(clientId);
      if (s.key === null) {
        // Base en clair : un client déjà admis (après une fausse annonce, par exemple) est accueilli de nouveau.
        if (admitted !== undefined) return welcome(admitted);
        return admit(clientId, null);
      }
      if (!(h.nonce instanceof Uint8Array) || h.nonce.length !== 32) return;
      // Nouveau défi pour chaque nonce de suiveur ; le même `hello` répété reçoit le même défi. Un client
      // déjà admis garde sa session (et son état) tant qu'il n'a pas prouvé de nouveau qu'il a la clé.
      const follower = Array.from(h.nonce).join(',');
      let ch = s.challenges.get(clientId);
      if (ch === undefined || ch.follower !== follower) {
        const nonce = randomNonce();
        ch = { follower, nonce, session: Session.derive(s.key, { follower: h.nonce, leader: nonce }, clientId, TO_FOLLOWER) };
        s.challenges.set(clientId, ch);
      }
      return replyOpen(clientId, { t: 'challenge', nonce: ch.nonce, leader: s.leader });
    }
    case 'proof': {
      const ch = s.challenges.get(clientId);
      if (ch === undefined) return;
      s.challenges.delete(clientId);
      const session = await ch.session;
      if (!(await session.verify('hello', (data as ProofMsg).mac))) return replyOpen(clientId, { t: 'denied', reason: 'key', leader: s.leader });
      const admitted = s.followers.get(clientId);
      if (admitted === undefined) return admit(clientId, session);
      // Client déjà admis qui a rouvert sa session : il garde son état.
      admitted.session = session;
      return welcome(admitted);
    }
    case 'msg': {
      const client = s.followers.get(clientId);
      if (client === undefined) return;
      const f = data as FollowerFrame;
      const m = (client.session === null ? f.m : await client.session.open(f.n, f.data)) as FollowerMsg | null | undefined;
      if (m === null || m === undefined || typeof m !== 'object') return;
      if (m.k === 'ping') client.send({ k: 'pong' });
      else if (m.k === 'bye') enqueue({ release: client });
      else if (m.k === 'req' && typeof m.id === 'number' && m.req !== null && typeof m.req === 'object') enqueue({ id: m.id, req: m.req as Request, client });
      return;
    }
  }
}
