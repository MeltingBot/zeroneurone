// Mode partagé, côté suiveur : le lien d'un onglet suiveur avec le Worker du meneur, par BroadcastChannel.
// Ouverture (hello, défi, preuve, accueil), envoi des requêtes (chiffrées pour une base chiffrée),
// réception des réponses, présence du meneur (ping), et suivi des changements de meneur.

import { NeuroneDBError } from '../errors';
import { FORMAT_VERSION, SHARED_PROTOCOL } from '../shared';
import { channelNames, importSharedKey, randomNonce, Session, TO_LEADER, type AnnounceMsg, type FollowerFrame, type FollowerMsg, type LeaderFrame, type LeaderMsg, type LeaderOpenMsg } from '../sharedWire';

/** Intervalle de renvoi de `hello` tant que le meneur ne répond pas, en ms. */
const HELLO_EVERY_MS = 250;

export interface FollowerHooks {
  /** Message du meneur pour le client RPC (réponse, avancement, abonnement). */
  receive: (m: LeaderMsg) => void;
  /** Le meneur a changé : `sent` sont les requêtes envoyées à l'ancien. */
  leaderChanged: (sent: Set<number>) => void;
  /** Le meneur ne répond plus depuis `timeoutMs` alors que des requêtes attendent. */
  unreachable: () => void;
  /** Requêtes en attente de réponse. */
  pendingCount: () => number;
}

export class FollowerLink {
  private readonly announce: BroadcastChannel;
  private readonly toLeader: BroadcastChannel;
  private readonly inbox: BroadcastChannel;
  /** Clé de la base importée pour HKDF (non extractible), ou null pour une base en clair. */
  private base: CryptoKey | null = null;
  private session: Session | null = null;
  /** Nonce de l'ouverture en cours (dans `hello`), neuf à chaque ouverture. */
  private nonce = randomNonce();
  private leader: string | null = null;
  private connected = false;
  private closed = false;
  /** Requêtes en attente d'accueil. */
  private queue: FollowerMsg[] = [];
  /** Ids des requêtes envoyées au meneur courant. */
  private sent = new Set<number>();
  private hello: ReturnType<typeof setInterval> | null = null;
  private ping: ReturnType<typeof setInterval>;
  private lastHeard = Date.now();
  private waiting: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(
    private readonly name: string,
    private readonly clientId: string,
    private readonly keyed: boolean,
    private readonly timeoutMs: number,
    private readonly hooks: FollowerHooks,
  ) {
    const ch = channelNames(name);
    this.announce = new BroadcastChannel(ch.announce);
    this.toLeader = new BroadcastChannel(ch.toLeader);
    this.inbox = new BroadcastChannel(ch.toClient(clientId));
    this.announce.onmessage = (ev: MessageEvent<AnnounceMsg>) => this.onAnnounce(ev.data);
    this.inbox.onmessage = (ev: MessageEvent) => void this.onInbox(ev.data).catch(() => {});
    this.ping = setInterval(() => this.tick(), Math.max(HELLO_EVERY_MS, Math.min(5000, Math.floor(timeoutMs / 3))));
  }

  /**
   * Première connexion : résolue à l'accueil du meneur. Refus : WRONG_KEY (clé), FORMAT (autre version
   * de NeuroneDB dans un autre onglet) ; sans réponse dans le délai : CLOSED.
   */
  async connect(rawKey: Uint8Array | null): Promise<void> {
    if (rawKey !== null) this.base = await importSharedKey(rawKey);
    const done = new Promise<void>((resolve, reject) => (this.waiting = { resolve, reject }));
    const timer = setTimeout(() => this.fail(new NeuroneDBError('CLOSED', `Base ${this.name} : onglet meneur injoignable`)), this.timeoutMs);
    this.startHello();
    try {
      await done;
    } finally {
      clearTimeout(timer);
    }
  }

  private fail(err: Error): void {
    const w = this.waiting;
    this.waiting = null;
    w?.reject(err);
  }

  /** Nouvelle ouverture : nouveau nonce, plus de session ; `hello` renvoyé jusqu'à la réponse. */
  private startHello(): void {
    this.stopHello();
    this.session = null;
    this.nonce = randomNonce();
    const nonce = this.nonce;
    const send = () => this.toLeader.postMessage({ t: 'hello', c: this.clientId, protocol: SHARED_PROTOCOL, format: FORMAT_VERSION, keyed: this.keyed, nonce });
    send();
    this.hello = setInterval(send, HELLO_EVERY_MS);
  }

  private stopHello(): void {
    if (this.hello !== null) clearInterval(this.hello);
    this.hello = null;
  }

  /** Envoie une requête au meneur, ou la garde jusqu'à son accueil. */
  send(id: number, req: unknown): void {
    if (this.closed) return;
    const m: FollowerMsg = { k: 'req', id, req };
    if (!this.connected) {
      this.queue.push(m);
      return;
    }
    this.sent.add(id);
    this.post(m);
  }

  private post(m: FollowerMsg): void {
    if (this.session === null) this.toLeader.postMessage({ t: 'msg', c: this.clientId, m } satisfies FollowerFrame);
    else void this.session.seal(m, (n, data) => this.toLeader.postMessage({ t: 'msg', c: this.clientId, n, data } satisfies FollowerFrame)).catch(() => {});
  }

  private onAnnounce(msg: AnnounceMsg): void {
    if (this.closed || msg?.t !== 'leader' || typeof msg.leader !== 'string' || msg.leader === this.leader || msg.leader === this.clientId) return;
    if (this.leader === null && !this.connected) {
      // Pas encore accueilli : on reprend `hello` aussitôt pour ce meneur.
      this.startHello();
      return;
    }
    this.changeLeader();
  }

  /** Nouveau meneur : nouvelle session ; les requêtes envoyées à l'ancien sont réglées par l'hôte. */
  private changeLeader(): void {
    const sent = this.sent;
    this.sent = new Set();
    this.connected = false;
    this.leader = null;
    // Ce qui attendait l'accueil part au nouveau meneur avec le reste.
    this.queue = [];
    this.lastHeard = Date.now();
    this.hooks.leaderChanged(sent);
    this.startHello();
  }

  private async onInbox(data: unknown): Promise<void> {
    if (this.closed || data === null || typeof data !== 'object') return;
    const msg = data as LeaderOpenMsg | LeaderFrame;
    switch (msg.t) {
      case 'challenge': {
        // Un seul défi par ouverture : un second (rejoué, ou répété) ne remplace pas la session.
        if (this.connected || this.base === null || this.session !== null || !(msg.nonce instanceof Uint8Array) || msg.nonce.length !== 32) return;
        const nonce = this.nonce;
        const session = await Session.derive(this.base, { follower: nonce, leader: msg.nonce }, this.clientId, TO_LEADER);
        if (this.nonce !== nonce || this.session !== null || this.connected) return; // ouverture recommencée entre-temps
        this.stopHello();
        this.session = session;
        this.leader = msg.leader;
        this.toLeader.postMessage({ t: 'proof', c: this.clientId, mac: await session.proof('hello') });
        return;
      }
      case 'welcome': {
        if (this.connected) return;
        if (this.base !== null) {
          // Base chiffrée : l'accueil doit prouver la session de cette ouverture.
          const session = this.session;
          if (session === null || this.leader !== msg.leader || !(await session.verify('welcome', msg.mac))) return;
          if (this.session !== session || this.connected) return;
        }
        this.stopHello();
        this.leader = msg.leader;
        this.connected = true;
        this.lastHeard = Date.now();
        const queued = this.queue;
        this.queue = [];
        for (const m of queued) {
          if (m.k === 'req') this.sent.add(m.id);
          this.post(m);
        }
        const w = this.waiting;
        this.waiting = null;
        w?.resolve();
        return;
      }
      case 'denied': {
        if (this.connected) return;
        if (this.waiting === null) {
          // Déjà ouvert : réouverture après un changement de meneur (vrai ou annoncé à tort). Un refus ne
          // la laisse pas bloquée : on recommence dans une seconde.
          this.stopHello();
          setTimeout(() => {
            if (!this.closed && !this.connected) this.startHello();
          }, 1000);
          return;
        }
        if (msg.reason === 'key') {
          this.stopHello();
          this.fail(new NeuroneDBError('WRONG_KEY', `Base ${this.name} : clé refusée par l'onglet meneur`));
        } else if (msg.reason === 'version') {
          this.stopHello();
          this.fail(new NeuroneDBError('FORMAT', `Base ${this.name} ouverte par une autre version de NeuroneDB dans un autre onglet : recharger les autres onglets`));
        }
        // 'closing' : le meneur ferme ; `hello` continue, le suivant répondra.
        return;
      }
      case 'msg': {
        if (!this.connected) return;
        const m = (this.session === null ? msg.m : await this.session.open(msg.n, msg.data)) as LeaderMsg | null | undefined;
        if (m === null || m === undefined || typeof m !== 'object') return;
        this.lastHeard = Date.now();
        if (m.k !== 'pong') this.hooks.receive(m);
        return;
      }
    }
  }

  /** Présence : un ping par intervalle ; meneur silencieux au-delà du délai avec des requêtes en attente : injoignable. */
  private tick(): void {
    if (this.closed) return;
    if (this.connected) this.post({ k: 'ping' });
    if (Date.now() - this.lastHeard > this.timeoutMs && this.hooks.pendingCount() > 0) {
      this.lastHeard = Date.now();
      this.hooks.unreachable();
    }
  }

  /** Requêtes envoyées au meneur courant (pour une relève par cet onglet). */
  takeSent(): Set<number> {
    const s = this.sent;
    this.sent = new Set();
    return s;
  }

  /** Ferme le lien ; `bye` libère tout de suite l'état de ce client chez le meneur. */
  close(bye: boolean): void {
    if (this.closed) return;
    if (bye && this.connected) this.post({ k: 'bye' });
    this.closed = true;
    this.stopHello();
    clearInterval(this.ping);
    this.fail(new NeuroneDBError('CLOSED', 'Base fermée'));
    // Laisse partir le `bye` (chiffrement asynchrone) avant de fermer les canaux.
    setTimeout(() => {
      this.announce.close();
      this.toLeader.close();
      this.inbox.close();
    }, 50);
  }
}
