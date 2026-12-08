// Migrations du format (DESIGN, décision 14). Une base d'un format plus ancien ne s'ouvre qu'avec
// l'accord de l'hôte (`open({ upgrade: true })`) : sans lui, FORMAT avec `{ found, current, upgradable }`.
//
// Chaque étape passe la base de `from` à `from + 1` : elle lit l'ancien corps du manifeste, écrit les
// fichiers nouveaux dont elle a besoin (noms opaques neufs), et rend le nouveau corps ; le moteur le
// publie aussitôt à la version `from + 1`. La publication du manifeste est atomique (deux
// emplacements) : un crash avant elle laisse la base à l'ancienne version, encore migrable, et les
// fichiers écrits deviennent des orphelins supprimés à l'ouverture suivante ; un crash entre deux
// étapes laisse une base à une version intermédiaire, d'où la migration reprend.
//
// Le journal a sa propre version : une étape qui ne change pas son format le garde tel quel ; une étape
// qui le change le convertit (relecture, puis nouveau journal désigné par le nouveau corps).

import type { KeyRing } from '../crypto/keys';
import type { Dir } from './fs';

export interface MigrationContext {
  dir: Dir;
  ring: KeyRing | null;
}

export interface Migration {
  /** Version de départ ; l'étape mène à `from + 1`. */
  from: number;
  /** Ce que fait l'étape, en une phrase. */
  describe: string;
  run(body: unknown, ctx: MigrationContext): Promise<unknown>;
}

/**
 * Format le plus ancien qu'une migration sait encore lire. Le format 9 (blocs compressés, format scellé 3)
 * est le premier gardé : NeuroneDB n'était pas diffusé avant lui, aucune base des formats 3 à 8 n'est à
 * préserver (décision de l'utilisateur, 2026-11-09) ; elles sont refusées (FORMAT, sans migration).
 */
export const OLDEST_MIGRATABLE = 9;

/** Étapes du format, dans l'ordre. */
export const MIGRATIONS: readonly Migration[] = [
  {
    // Les index de points peuvent porter un filtre (`where`) : un moteur du format 9 l'ignorerait et
    // écrirait des index faux. Rien à réécrire : le numéro seul le tient à l'écart.
    from: 9,
    describe: 'index de points filtrés (where) : numéro de format seul',
    run: async (body) => body,
  },
  {
    // Index de vecteurs (`ensureVectorIndex`) : un moteur du format 10 ne les connaît pas. Rien à réécrire.
    from: 10,
    describe: 'index de vecteurs : numéro de format seul',
    run: async (body) => body,
  },
  {
    // Vecteurs retirés des corps (`stripped`, décision 29) : un moteur du format 11 lirait des corps sans
    // leur vecteur et, à la fusion, écrirait des colonnes vides. Rien à réécrire : les segments du format
    // 11 gardent leurs corps complets, nettoyés à leur prochaine fusion.
    from: 11,
    describe: 'vecteurs gardés par leur seule colonne : numéro de format seul',
    run: async (body) => body,
  },
  {
    // Index inverse des arêtes (`origins`, décision 34) : un moteur du format 12 ne le connaît pas, et
    // une fusion qu'il ferait l'oublierait. Rien à réécrire ici : le moteur écrit l'index de chaque segment
    // d'arêtes qui ne l'a pas à l'ouverture (Engine.backfillOrigins), donc aussi pour une base passée au
    // format 13 avant qu'il le fasse.
    from: 12,
    describe: 'index inverse des arêtes : numéro de format seul (index écrit à l’ouverture)',
    run: async (body) => body,
  },
];

/** Étapes de `found` à `current`, ou null s'il en manque une. */
export function migrationPath(found: number, current: number, list: readonly Migration[], oldest = OLDEST_MIGRATABLE): Migration[] | null {
  if (found < oldest) return null;
  const path: Migration[] = [];
  for (let v = found; v < current; v++) {
    const step = list.find((m) => m.from === v);
    if (step === undefined) return null;
    path.push(step);
  }
  return path;
}
