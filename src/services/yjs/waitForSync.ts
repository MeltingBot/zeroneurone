/**
 * Attente de la synchronisation initiale d'un pair qui ouvre un dossier
 * partagé. Tant que des données arrivent (morceaux d'un gros dossier,
 * messages gardés par le relais), on attend, même au-delà du délai : sinon
 * l'arrivant ouvrirait un dossier vide ou incomplet.
 */

export interface SyncWaitSource {
  /** y-websocket a reçu un SyncStep2 */
  readonly synced: boolean;
  /** Dernière arrivée de données de synchronisation (ms), 0 si aucune */
  readonly lastDataAt: number;
  /** Nombre de pairs présents */
  readonly peerCount: number;
  /** La connexion a changé ou le dossier se ferme : on arrête d'attendre */
  readonly gone: boolean;
}

export type SyncWaitResult = 'synced' | 'timeout' | 'blocked' | 'gone';

export interface SyncWaitOptions {
  timeoutMs: number;
  /** Sans donnée depuis ce délai, l'arrivée est finie (4 s) */
  quietMs?: number;
  /** Attente maximale, même si des données arrivent encore (10 min) */
  maxMs?: number;
  pollMs?: number;
}

/**
 * 'blocked' : des pairs sont là mais rien n'est arrivé. Un pair d'une version
 * ancienne ne peut pas envoyer un dossier trop gros pour un message : le
 * relais le ferme à chaque essai.
 */
export function waitForInitialSync(source: SyncWaitSource, options: SyncWaitOptions): Promise<SyncWaitResult> {
  const quietMs = options.quietMs ?? 4000;
  const maxMs = options.maxMs ?? 10 * 60_000;
  const pollMs = options.pollMs ?? 200;
  const t0 = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (source.gone) return resolve('gone');
      const now = Date.now();
      const flowing = source.lastDataAt > 0 && now - source.lastDataAt < quietMs;
      if (source.synced && !flowing) return resolve('synced');
      if (now - t0 >= maxMs) return resolve('timeout');
      if (now - t0 >= options.timeoutMs && !flowing) {
        return resolve(!source.synced && source.lastDataAt === 0 && source.peerCount > 0 ? 'blocked' : 'timeout');
      }
      setTimeout(tick, pollMs);
    };
    tick();
  });
}
