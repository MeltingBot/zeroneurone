// Copie brute d'une base (`NeuroneDB.copy`) : ses fichiers, octet pour octet, quel que soit leur
// format. Aucune donnée associée ne lie le nom de la base (les blocs le sont à leur nom de fichier, le
// manifeste à son en-tête) : la copie s'ouvre sous un autre nom, avec la même clé. Sert à garder une
// base avant de la migrer ; elle prend autant de place que la base (vérifiée avant de commencer).
// Le manifeste est copié en dernier : une copie interrompue n'en a pas, et n'est pas une base. Une copie
// qui échoue efface ce qu'elle a écrit ; une cible sans manifeste (copie coupée sans avoir pu nettoyer,
// onglet fermé) est vidée par la tentative suivante.

import { NeuroneDBError, quotaError } from '../errors';
import { FileBusyError, type Dir } from './fs';

/** Espace libre annoncé par le navigateur, en octets (null : inconnu). */
export type FreeBytes = () => Promise<number | null>;

const SLOTS = new Set(['manifest-0', 'manifest-1']);
/** Octets copiés par lecture : la mémoire de la copie reste bornée, quelle que soit la taille des fichiers. */
const CHUNK = 4 * 2 ** 20;

export async function copyBase(src: Dir, dst: Dir, free: FreeBytes = async () => null): Promise<{ files: number; bytes: number }> {
  const names = await src.list();
  if (!names.some((n) => SLOTS.has(n))) throw new NeuroneDBError('INVALID', 'Copie : base source absente (aucun manifeste)');
  const left = await dst.list();
  if (left.some((n) => SLOTS.has(n))) throw new NeuroneDBError('INVALID', 'Copie : la base cible existe déjà');
  for (const n of left) await dst.remove(n); // restes d'une copie interrompue : ce n'est pas une base
  const ordered = [...names.filter((n) => !SLOTS.has(n)), ...names.filter((n) => SLOTS.has(n))];
  let need = 0;
  for (const name of ordered) {
    const f = await src.open(name, false).catch((err: unknown) => {
      throw err instanceof FileBusyError ? new NeuroneDBError('BUSY', `Copie : fichier ${err.message} encore pris`) : err;
    });
    need += f.size();
    f.close();
  }
  const avail = await free();
  if (avail !== null && avail < need) throw quotaError(`copie, ${need} octets nécessaires, ${avail} disponibles`);
  const buf = new Uint8Array(CHUNK);
  const written: string[] = [];
  let bytes = 0;
  try {
    for (const name of ordered) {
      const from = await src.open(name, false);
      try {
        written.push(name);
        const to = await dst.open(name, true);
        try {
          to.truncate(0);
          const size = from.size();
          for (let at = 0; at < size; ) {
            const part = buf.subarray(0, Math.min(CHUNK, size - at));
            if (from.read(part, at) !== part.length) throw new NeuroneDBError('CORRUPT', `Copie : lecture courte de ${name}`);
            let w = 0;
            while (w < part.length) w += to.write(part.subarray(w), at + w);
            at += part.length;
          }
          to.flush();
          bytes += size;
        } finally {
          to.close();
        }
      } finally {
        from.close();
      }
    }
  } catch (err) {
    for (const n of written) await dst.remove(n).catch(() => {}); // rien d'une copie à moitié faite ne reste
    if (err instanceof FileBusyError) throw new NeuroneDBError('BUSY', `Copie : fichier ${err.message} encore pris`);
    throw err;
  } finally {
    buf.fill(0);
  }
  return { files: ordered.length, bytes };
}
