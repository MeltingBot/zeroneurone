// Erreurs publiques : typées par un code stable, pour que l'hôte les reconnaisse aussi après le
// passage entre le Worker et le thread principal (le nom et le code voyagent, pas la classe).

export type ErrorCode =
  /** La clé fournie ne déchiffre pas la base, ou une base chiffrée est ouverte sans clé. */
  | 'WRONG_KEY'
  /** Les fichiers de la base sont encore pris (autre onglet, ou Worker terminé pas encore libéré). */
  | 'BUSY'
  /**
   * Données illisibles sur le disque : bloc refusé, manifeste invalide, valeur lue incohérente. Rendu
   * seulement quand une donnée lue a été vérifiée et refusée ; une erreur du moteur est INTERNAL.
   */
  | 'CORRUPT'
  /** Format plus récent (ou antérieur, sans migration) que cette version de NeuroneDB : ouverture refusée. */
  | 'FORMAT'
  /** Base fermée, ou opération appelée hors de son ordre. */
  | 'CLOSED'
  /** Argument invalide, ou limite du format dépassée. */
  | 'INVALID'
  /**
   * Stockage du navigateur plein (quota). `info.committed` : l'opération demandée a-t-elle quand même
   * été gardée (vrai, par exemple, quand l'écriture est validée mais que le vidage qui la suit échoue) ?
   * Rien d'autre n'est écrit ; la base reste cohérente, et réessayer après avoir libéré de la place suffit.
   */
  | 'QUOTA'
  /**
   * Écriture conditionnelle refusée (`writeMany`, `expect`) : un document attendu n'est plus tel quel.
   * Rien n'est écrit ; `info.ids` : ceux qui ont changé. À relire, puis à réécrire.
   */
  | 'CONFLICT'
  /**
   * Mode partagé (`open({ shared: true })`) : l'onglet meneur a changé pendant une écriture, dont le sort
   * est inconnu. L'écriture est atomique (tout ou rien) : relire, ou la rejouer (`putMany` par id peut
   * l'être sans risque).
   */
  | 'UNKNOWN_OUTCOME'
  /** Erreur du moteur lui-même (bug) : les données ne sont pas en cause. Le message garde le détail. */
  | 'INTERNAL';

/** Détail d'une erreur FORMAT : format trouvé, format de cette version, migration possible ou non. */
export interface FormatInfo {
  found: number;
  current: number;
  /** Vrai : `open({ upgrade: true })` migre la base (irréversible ; `NeuroneDB.copy` d'abord pour la garder). */
  upgradable: boolean;
}

/** Détail d'une erreur QUOTA. */
export interface QuotaInfo {
  /** Vrai : l'opération demandée est gardée (durable) malgré l'erreur ; faux : elle n'a pas eu lieu. */
  committed: boolean;
}

/** Détail d'une erreur CONFLICT. */
export interface ConflictInfo {
  /** Documents attendus qui ne sont plus tels quels. */
  ids: string[];
}

export type ErrorInfo = FormatInfo | QuotaInfo | ConflictInfo;

/** Erreur QUOTA d'une écriture refusée par le stockage du navigateur (opération non gardée). */
export function quotaError(what: string): NeuroneDBError {
  return new NeuroneDBError('QUOTA', `Stockage du navigateur plein : ${what}`, { committed: false });
}

/** Erreur QUOTA d'une opération gardée malgré tout (l'étape qui a échoué venait après sa validation). */
export function quotaAfterCommit(err: NeuroneDBError): NeuroneDBError {
  if ((err.info as QuotaInfo | undefined)?.committed === true) return err;
  return new NeuroneDBError('QUOTA', `${err.message} (opération validée ; vidage ou compaction à refaire)`, { committed: true });
}

export function isQuota(err: unknown): err is NeuroneDBError {
  return err instanceof NeuroneDBError && err.code === 'QUOTA';
}

export class NeuroneDBError extends Error {
  override readonly name: string = 'NeuroneDBError';
  constructor(
    readonly code: ErrorCode,
    message: string,
    /** Détail structuré (FORMAT : `FormatInfo` ; QUOTA : `QuotaInfo`). */
    readonly info?: ErrorInfo,
  ) {
    super(message);
  }
}

export class WrongKeyError extends NeuroneDBError {
  override readonly name = 'WrongKeyError';
  constructor(message = 'Clé refusée') {
    super('WRONG_KEY', message);
  }
}

/** Forme sérialisable d'une erreur, pour la traversée Worker → client. */
export interface ErrorShape {
  name: string;
  code: ErrorCode;
  message: string;
  info?: ErrorInfo;
}

export function toShape(err: unknown): ErrorShape {
  if (err instanceof NeuroneDBError) return { name: err.name, code: err.code, message: err.message, ...(err.info === undefined ? {} : { info: err.info }) };
  const e = err instanceof Error ? err : new Error(String(err));
  return { name: 'NeuroneDBError', code: 'INTERNAL', message: `${e.name}: ${e.message}` };
}

export function fromShape(s: ErrorShape): NeuroneDBError {
  if (s.code === 'WRONG_KEY') return new WrongKeyError(s.message);
  return new NeuroneDBError(s.code, s.message, s.info);
}
