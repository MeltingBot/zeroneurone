// Documents vérifiés dans l'onglet, avant tout envoi au Worker (ou au meneur en mode partagé) : une valeur
// qui n'est pas du JSON échouerait autrement au clonage (DataCloneError brute pour une fonction,
// débordement de pile pour une profondeur de milliers de niveaux), ou serait perdue en silence
// (`NaN` et `Infinity` relus `null`, fonction retirée par le transport JSON du mode partagé).
//
// Admis : null, booléen, texte, nombre fini, tableau, objet simple (prototype Object ou null), sur
// MAX_DOC_DEPTH niveaux au plus ; un objet qui a une méthode `toJSON` (une Date) l'est si ce qu'elle rend
// l'est : rangé en JSON, il devient cette valeur (une Date : son texte ISO), comme avant. Une propriété
// `undefined` vaut une propriété absente (JSON.stringify l'omet) ; `undefined` dans un tableau est refusé
// (JSON l'écrirait null).

import type { Doc, WriteOp } from '../engine';
import { NeuroneDBError } from '../errors';

/** Profondeur maximale d'un document (le document lui-même : niveau 1). */
export const MAX_DOC_DEPTH = 256;

const describe = (v: unknown): string => {
  if (typeof v === 'number') return String(v);
  if (typeof v === 'object' && v !== null) return v.constructor?.name ?? 'objet';
  return typeof v;
};

/** Le chemin d'une valeur pour le message d'erreur (a.b[2].c). */
const pathOf = (parts: readonly (string | number)[]) => parts.map((p, i) => (typeof p === 'number' ? `[${p}]` : i === 0 ? p : `.${p}`)).join('') || '(racine)';

function checkValue(v: unknown, depth: number, parts: (string | number)[], id: string): void {
  const fail = (why: string): never => {
    throw new NeuroneDBError('INVALID', `Document invalide (id ${id}) : ${why} à ${pathOf(parts)}`);
  };
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) fail(`nombre non fini (${describe(v)})`);
    return;
  }
  if (typeof v !== 'object') fail(`valeur non JSON (${describe(v)})`);
  if (depth >= MAX_DOC_DEPTH) fail(`plus de ${MAX_DOC_DEPTH} niveaux`);
  if (typeof (v as { toJSON?: unknown }).toJSON === 'function') {
    checkValue((v as { toJSON(): unknown }).toJSON(), depth + 1, parts, id);
    return;
  }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      parts.push(i);
      if (v[i] === undefined) fail('undefined dans une liste');
      checkValue(v[i], depth + 1, parts, id);
      parts.pop();
    }
    return;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) fail(`objet non simple (${describe(v)})`);
  for (const k of Object.keys(v as object)) {
    const x = (v as Record<string, unknown>)[k];
    if (x === undefined) continue;
    parts.push(k);
    checkValue(x, depth + 1, parts, id);
    parts.pop();
  }
}

/** Chemin rapide : la valeur est-elle admise ? Rien n'est construit ; le détail est cherché ensuite. */
function isJson(v: unknown, depth: number): boolean {
  if (v === null) return true;
  switch (typeof v) {
    case 'string':
    case 'boolean':
      return true;
    case 'number':
      return Number.isFinite(v);
    case 'object': {
      if (depth >= MAX_DOC_DEPTH) return false;
      if (typeof (v as { toJSON?: unknown }).toJSON === 'function') return isJson((v as { toJSON(): unknown }).toJSON(), depth + 1);
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) if (v[i] === undefined || !isJson(v[i], depth + 1)) return false;
        return true;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return false;
      for (const k in v) {
        const x = (v as Record<string, unknown>)[k];
        if (x !== undefined && !isJson(x, depth + 1)) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

/** Vérifie des documents à écrire ; INVALID à la première valeur refusée, avec l'id et le chemin. */
export function checkDocs(docs: readonly unknown[]): void {
  if (!Array.isArray(docs)) throw new NeuroneDBError('INVALID', 'Tableau de documents attendu');
  for (const d of docs) {
    if (typeof d !== 'object' || d === null || Array.isArray(d)) throw new NeuroneDBError('INVALID', 'Document invalide : objet JSON attendu');
    if (isJson(d, 0)) continue;
    const id = typeof (d as Doc).id === 'string' ? (d as Doc).id : '?';
    checkValue(d, 0, [], id);
    throw new NeuroneDBError('INVALID', `Document invalide (id ${id}) : valeur non JSON`);
  }
}

/** Vérifie les documents d'un lot d'écritures : ceux à écrire et ceux attendus (`expect`). */
export function checkWriteOps(ops: readonly WriteOp[]): void {
  if (!Array.isArray(ops)) return; // le Worker répond INVALID
  for (const op of ops) {
    if (typeof op !== 'object' || op === null) continue;
    if (op.put !== undefined) checkDocs(op.put);
    if (Array.isArray(op.expect)) checkDocs(op.expect.flatMap((e: { doc: Doc | null } | null) => (typeof e === 'object' && e !== null && e.doc ? [e.doc] : [])));
  }
}
