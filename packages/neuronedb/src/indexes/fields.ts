// Index de champ (`ensureIndex(collection, path)`) : clés triables de la forme
// `type ‖ valeur encodée ‖ NUL ‖ id`, rangées dans l'ordre des chaînes (unités UTF-16, comme `<`).
//
// Ordre des types : null < booléen < nombre < chaîne. Un nombre est encodé sur 16 chiffres
// hexadécimaux dont l'ordre est celui des flottants 64 bits (bit de signe inversé pour un positif,
// tous les bits pour un négatif ; -0 vaut 0). NaN et ±Infinity ne sont pas indexés. Un tableau est
// indexé élément par élément (éléments scalaires seulement) ; un objet n'est pas indexé.
//
// Index replié (`fold`) : une chaîne est rangée et cherchée sans accents ni majuscules
// (décomposition NFD, diacritiques supprimés, minuscules) ; « Émilie » se range avec « emilie », avant
// « Zoé ». Ce n'est pas un tri linguistique complet (ICU), mais l'ordre attendu d'une liste de noms.
// Pliage `'case'` : sans les majuscules seulement, accents gardés (« Émile » avec « émile », pas avec
// « emile »).
//
// Limite connue : une chaîne qui contient le caractère NUL peut être manquée par une borne stricte
// (`gt`) ; les résultats rendus sont toujours revérifiés sur la valeur réelle du document.

import type { Doc, Json } from '../engine';
import { NeuroneDBError } from '../errors';

export type Scalar = null | boolean | number | string;

/**
 * Condition d'un `find` : égalité avec une valeur, une valeur parmi plusieurs (`{ in: [...] }`), ou
 * intervalle (bornes d'un même type).
 */
export type Condition = Scalar | { in: Scalar[] } | { gt?: Scalar; gte?: Scalar; lt?: Scalar; lte?: Scalar };

/** Valeurs au plus dans une condition `in`. */
export const MAX_IN = 10_000;

const isIn = (c: Condition): c is { in: Scalar[] } => typeof c === 'object' && c !== null && 'in' in c;

const SEP = '\u0000';

/** Chemin pointé (`a.b.c`) découpé ; INVALID s'il est vide ou mal formé. */
export function parsePath(path: string): string[] {
  if (typeof path !== 'string' || path === '' || path === 'id') {
    if (path === 'id') throw new NeuroneDBError('INVALID', "« id » n'a pas besoin d'index : utiliser get ou getMany");
    throw new NeuroneDBError('INVALID', 'Chemin de champ invalide');
  }
  const parts = path.split('.');
  if (parts.some((p) => p === '')) throw new NeuroneDBError('INVALID', `Chemin de champ invalide : ${path}`);
  return parts;
}

/** Forme repliée d'un texte : sans accents ni majuscules. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

/**
 * Pliage d'un index de champ : `true` sans accents ni majuscules, `'case'` sans les majuscules
 * seulement (accents gardés), `false` aucun.
 */
export type Fold = boolean | 'case';

/** Texte replié selon `mode` (sans accents ni majuscules par défaut) ; les autres valeurs telles quelles. */
export const foldScalar = (v: Scalar, mode: Fold = true): Scalar =>
  typeof v !== 'string' || mode === false ? v : mode === 'case' ? v.toLowerCase() : foldText(v);

/** Condition dont les textes sont repliés selon `mode` (index `fold`). */
export function foldCondition(c: Condition, mode: Fold = true): Condition {
  if (c === null || typeof c !== 'object') return foldScalar(c, mode);
  if (isIn(c)) return { in: Array.isArray(c.in) ? c.in.map((v) => (isScalar(v) ? foldScalar(v, mode) : v)) : c.in };
  const out: { gt?: Scalar; gte?: Scalar; lt?: Scalar; lte?: Scalar } = {};
  for (const k of ['gt', 'gte', 'lt', 'lte'] as const) if (c[k] !== undefined) out[k] = foldScalar(c[k]!, mode);
  return out;
}

const isScalar = (v: unknown): v is Scalar => v === null || typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

/** Valeur brute du document au chemin donné (undefined si absente). */
export function valueAt(doc: Doc, parts: readonly string[]): Json | undefined {
  let v: Json | undefined = doc as unknown as Json;
  for (const p of parts) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
    v = (v as Record<string, Json>)[p];
  }
  return v;
}

/** Nombre fini au chemin donné, sinon undefined (positions et intervalles). */
export function numberAt(doc: Doc, parts: readonly string[]): number | undefined {
  const v = valueAt(doc, parts);
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** Valeurs scalaires indexables du document au chemin donné (un tableau donne ses éléments). */
export function valuesAt(doc: Doc, parts: readonly string[]): Scalar[] {
  let v: Json | undefined = doc as unknown as Json;
  for (const p of parts) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return [];
    v = (v as Record<string, Json>)[p];
  }
  if (v === undefined) return [];
  if (Array.isArray(v)) return v.filter(isScalar);
  return isScalar(v) ? [v] : [];
}

function typeTag(v: Scalar): string {
  if (v === null) return '0';
  if (typeof v === 'boolean') return '1';
  if (typeof v === 'number') return '2';
  return '3';
}

const view = new DataView(new ArrayBuffer(8));
const hex8 = (n: number) => (n >>> 0).toString(16).padStart(8, '0');

/** Valeur encodée, préfixée de son type ; l'ordre des chaînes encodées est celui des valeurs. */
export function encodeValue(v: Scalar): string {
  if (v === null) return '0';
  if (typeof v === 'boolean') return v ? '11' : '10';
  if (typeof v === 'number') {
    view.setFloat64(0, v === 0 ? 0 : v);
    let hi = view.getUint32(0);
    let lo = view.getUint32(4);
    if (hi & 0x80000000) {
      hi = ~hi;
      lo = ~lo;
    } else hi ^= 0x80000000;
    return '2' + hex8(hi) + hex8(lo);
  }
  return '3' + v;
}

/** Clés d'index d'un document pour ce chemin (sans doublon) ; `fold` : textes repliés. */
export function keysOf(doc: Doc, parts: readonly string[], fold: Fold = false): string[] {
  return [...new Set(valuesAt(doc, parts).map((v) => encodeValue(foldScalar(v, fold)) + SEP + doc.id))];
}

/** Valeur encodée d'une clé d'index (tout ce qui précède l'id). */
export function encodedOfKey(key: string): string {
  return key.slice(0, key.lastIndexOf(SEP));
}

/** Valeur d'une valeur encodée par encodeValue. */
export function decodeValue(e: string): Scalar {
  switch (e[0]) {
    case '0': return null;
    case '1': return e === '11';
    case '2': {
      let hi = parseInt(e.slice(1, 9), 16);
      let lo = parseInt(e.slice(9, 17), 16);
      if (hi & 0x80000000) hi ^= 0x80000000;
      else {
        hi = ~hi;
        lo = ~lo;
      }
      view.setUint32(0, hi >>> 0);
      view.setUint32(4, lo >>> 0);
      return view.getFloat64(0);
    }
    default: return e.slice(1);
  }
}

/** Id d'une clé d'index (les ids ne contiennent pas de NUL). */
export function idOfKey(key: string): string {
  return key.slice(key.lastIndexOf(SEP) + 1);
}

/**
 * Plages [lo, hi) de clés d'une condition, dans l'ordre des clés ; `exact` : valeur encodée qu'une clé
 * doit porter exactement (égalité et `in` ; null pour un intervalle).
 */
export function rangesOf(cond: Condition): { lo: string; hi: string; exact: string | null }[] {
  if (isIn(cond)) {
    if (!Array.isArray(cond.in) || Object.keys(cond).length !== 1) throw new NeuroneDBError('INVALID', 'Condition invalide : { in: [valeurs] }');
    if (cond.in.length > MAX_IN) throw new NeuroneDBError('INVALID', `Condition in : ${MAX_IN} valeurs au plus`);
    if (!cond.in.every(isScalar)) throw new NeuroneDBError('INVALID', 'Condition in : valeurs scalaires attendues (null, booléen, nombre fini, chaîne)');
    return [...new Set(cond.in.map(encodeValue))].sort().map((e) => ({ lo: e + SEP, hi: e + '\u0001', exact: e }));
  }
  if (isScalar(cond)) {
    const e = encodeValue(cond);
    return [{ lo: e + SEP, hi: e + '\u0001', exact: e }];
  }
  return [{ ...rangeOf(cond), exact: null }];
}

/** Vrai si la clé porte exactement la valeur encodée `exact` (une chaîne peut contenir NUL). */
export function keyHasValue(key: string, exact: string): boolean {
  return key.length === exact.length + 1 + idOfKey(key).length && key.startsWith(exact);
}

/** Plage [lo, hi) de clés d'un intervalle ou d'une égalité. */
export function rangeOf(cond: Condition): { lo: string; hi: string } {
  if (isIn(cond)) throw new NeuroneDBError('INVALID', 'Condition in : plusieurs plages');
  if (isScalar(cond)) {
    const e = encodeValue(cond);
    return { lo: e + SEP, hi: e + '\u0001' };
  }
  if (typeof cond !== 'object' || cond === null || Array.isArray(cond)) throw new NeuroneDBError('INVALID', 'Condition invalide : valeur, ou { gt, gte, lt, lte }');
  const bounds = (['gt', 'gte', 'lt', 'lte'] as const).filter((k) => cond[k] !== undefined);
  if (bounds.length === 0 || Object.keys(cond).some((k) => !['gt', 'gte', 'lt', 'lte'].includes(k))) throw new NeuroneDBError('INVALID', 'Condition invalide : bornes gt, gte, lt, lte attendues');
  if ((cond.gt !== undefined && cond.gte !== undefined) || (cond.lt !== undefined && cond.lte !== undefined)) throw new NeuroneDBError('INVALID', 'Condition invalide : une seule borne inférieure et une seule supérieure');
  for (const k of bounds) if (!isScalar(cond[k])) throw new NeuroneDBError('INVALID', `Borne ${k} invalide`);
  const tags = new Set(bounds.map((k) => typeTag(cond[k]!)));
  if (tags.size !== 1) throw new NeuroneDBError('INVALID', "Bornes de types différents dans un même intervalle");
  const tag = [...tags][0]!;
  const lo = cond.gte !== undefined ? encodeValue(cond.gte) : cond.gt !== undefined ? encodeValue(cond.gt) + '\u0001' : tag;
  const hi = cond.lte !== undefined ? encodeValue(cond.lte) + '\u0001' : cond.lt !== undefined ? encodeValue(cond.lt) : String.fromCharCode(tag.charCodeAt(0) + 1);
  return { lo, hi };
}

/**
 * Vrai si une valeur du document au chemin satisfait la condition (revérification des résultats) ;
 * `fold` : valeurs du document et condition repliées.
 */
export function matches(doc: Doc, parts: readonly string[], cond: Condition, fold: Fold = false): boolean {
  return matchValues(valuesAt(doc, parts), cond, fold);
}

/** Vrai si une de ces valeurs satisfait la condition ; `fold` : valeurs et condition repliées. */
export function matchValues(raw: Scalar[], cond: Condition, fold: Fold = false): boolean {
  if (fold !== false) cond = foldCondition(cond, fold);
  const values = fold !== false ? raw.map((v) => foldScalar(v, fold)) : raw;
  if (isScalar(cond)) return values.some((v) => v === cond || (typeof v === 'number' && typeof cond === 'number' && v === cond));
  if (isIn(cond)) {
    const wanted = new Set(cond.in.map(encodeValue));
    return values.some((v) => wanted.has(encodeValue(v)));
  }
  const tag = typeTag((cond.gt ?? cond.gte ?? cond.lt ?? cond.lte)!);
  return values.some((v) => {
    if (typeTag(v) !== tag) return false;
    const x = v as number | string | boolean;
    if (cond.gt !== undefined && !(x > (cond.gt as typeof x))) return false;
    if (cond.gte !== undefined && !(x >= (cond.gte as typeof x))) return false;
    if (cond.lt !== undefined && !(x < (cond.lt as typeof x))) return false;
    if (cond.lte !== undefined && !(x <= (cond.lte as typeof x))) return false;
    return true;
  });
}
