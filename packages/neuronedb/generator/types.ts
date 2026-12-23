// Format des fichiers produits par le générateur (NDJSON, un enregistrement par ligne).
// Les horodatages sont en millisecondes depuis l'époque Unix, en UTC.

export type SizeName = 'small' | 'medium' | 'large';

export interface IdentifierRecord {
  msisdn: string;
  imei: string | null;
  kind: 'person' | 'service';
}

export interface CellRecord {
  cell: string;
  site: number;
  sector: number;
  lat: number;
  lon: number;
  /** Rayon de couverture approximatif, en mètres. */
  radius: number;
}

/**
 * Relevé d'appel de type opérateur. `cell` et `imei` sont ceux de l'abonné suivi : l'appelant,
 * sauf pour un SMS émis par un numéro de service, où ce sont ceux du destinataire.
 */
export interface CallRecord {
  id: string;
  type: 'voice' | 'sms';
  caller: string;
  callee: string;
  ts: number;
  /** Durée en secondes (0 pour un SMS). */
  duration: number;
  cell: string;
  imei: string | null;
}

/** Point de localisation : historique GPS, EXIF de photo ou bornage de cellule. */
export interface PositionRecord {
  id: string;
  msisdn: string;
  ts: number;
  lat: number;
  lon: number;
  /** Précision en mètres. */
  acc: number;
  source: 'gps_history' | 'exif' | 'cell';
  cell?: string;
}

export interface MessageRecord {
  id: string;
  from: string;
  to: string;
  ts: number;
  app: 'sms' | 'messagerie';
  text: string;
}

export interface Manifest {
  format: 'neuronedb-sim';
  formatVersion: 1;
  size: SizeName;
  seed: string;
  period: { start: number; end: number };
  counts: { identifiers: number; cells: number; calls: number; positions: number; messages: number };
  files: { identifiers: string[]; cells: string[]; calls: string[]; positions: string[]; messages: string[] };
  groundTruth: string;
}

export interface Meeting {
  /** Début de la soirée du jeudi (21 h UTC). */
  date: number;
  organizer: string;
  /** MSISDN des membres présents sur place, au moment de la réunion. */
  attendees: string[];
  /** MSISDN des membres prévenus par le relais mais absents. */
  absent: string[];
}

export interface GroundTruth {
  network: {
    /** MSISDN des 8 membres (le premier en vigueur pour celui qui change de numéro). */
    members: string[];
    relay: string;
    spot: { lat: number; lon: number };
    meetings: Meeting[];
    /** Identifiants des messages échangés dans le réseau. */
    messageIds: string[];
  };
  phoneChange: {
    oldMsisdn: string;
    newMsisdn: string;
    imei: string;
    /** Date du changement : l'ancien numéro n'émet plus rien à partir de là. */
    at: number;
  };
  services: string[];
}
