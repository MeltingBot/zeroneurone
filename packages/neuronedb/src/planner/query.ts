// Requêtes composées (`query`) : un arbre de conditions sur des champs, sans notion propre à un hôte.
//
//   { and: [ … ] }  { or: [ … ] }  { not: … }
//   { path: 'a.b', op, value?, fold?, flags? }
//
// Le chemin `id` désigne l'id du document : `{ path: 'id', op: 'in', value: [...] }` restreint la requête à
// ces documents (jusqu'à 1 000 000 d'ids ; le planificateur les prend comme candidats).
//
// Une feuille porte sur les valeurs scalaires au chemin (un tableau donne ses éléments) : elle est vraie
// si **une** valeur la satisfait (`neq` : si aucune n'est égale ; une valeur absente n'est égale à rien).
// `fold` : 'case' compare sans les majuscules, 'all' sans les majuscules ni les accents (forme de
// `foldText`, celle des index `fold`) ; sans `fold`, la comparaison est exacte. Opérateurs :
//   eq, neq, in            égalité (même type ; textes repliés selon `fold`)
//   gt, gte, lt, lte       ordre, entre valeurs de même type, nombres ou textes
//   between                `value` [début, fin] de même type : une même valeur v avec début <= v < fin
//   exists                 au moins une valeur non nulle
//   contains, starts, ends texte (repliés selon `fold`)
//   regex                  expression régulière (`flags` i, m, s, u de JavaScript), sur les textes, en temps
//                          linéaire : sans références arrière ni assertions avant/arrière (linearRegex.ts)
//   fuzzy                  texte approché, sans majuscules ni accents : le texte contient la valeur, ou
//                          chaque mot de la valeur est proche d'un mot du texte (même début, ou une faute
//                          pour cinq lettres environ ; un mot de trois lettres ou moins, exact)
//   near                   distance à vol d'oiseau : `value` [lat, lng, km] ; le champ est un point
//                          { lat, lng } ou une liste de points ; vrai si l'un est à au plus km
//
// Ce module est pur : validation et évaluation sur un document. Le choix des index (planificateur) est
// dans le moteur (`Engine.query`).

import type { Doc } from '../engine';
import { NeuroneDBError } from '../errors';
import { foldText, parsePath, valuesAt, type Scalar } from '../indexes/fields';
import { compileValue, extract, pointsOf, present, type CompiledValue, type ValueSpec } from './values';
import { compileLinearRegex, type LinearRegex } from './linearRegex';

export type QueryOp = 'eq' | 'neq' | 'in' | 'gt' | 'gte' | 'lt' | 'lte' | 'between' | 'exists' | 'contains' | 'starts' | 'ends' | 'regex' | 'fuzzy' | 'near';
export type QueryFold = 'case' | 'all';

export interface QueryLeaf extends ValueSpec {
  op: QueryOp;
  value?: Scalar | Scalar[];
  fold?: QueryFold;
  /** Drapeaux de `regex` (ceux de JavaScript : i, m, s, u). */
  flags?: string;
  /**
   * `exists` : 'present' (une valeur ni nulle ni vide), 'truthyList' (de plus, dans une liste, une valeur
   * vraie) ; sans ce champ, une valeur non nulle.
   */
  exists?: 'present' | 'truthyList';
}

export type QueryExpr = { and: QueryExpr[] } | { or: QueryExpr[] } | { not: QueryExpr } | QueryLeaf;

/** Profondeur et nombre de feuilles au plus d'une requête. */
const MAX_DEPTH = 64;
const MAX_NODES = 10_000;
const MAX_IN = 10_000;
/** Ids au plus d'une condition `in` sur l'id. */
export const MAX_ID_IN = 1_000_000;
const OPS = new Set<QueryOp>(['eq', 'neq', 'in', 'gt', 'gte', 'lt', 'lte', 'between', 'exists', 'contains', 'starts', 'ends', 'regex', 'fuzzy', 'near']);

const isScalar = (v: unknown): v is Scalar => v === null || typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

/** Feuille prête à évaluer : chemin découpé, valeurs repliées, expression compilée. */
export interface CompiledLeaf {
  kind: 'leaf';
  leaf: QueryLeaf;
  parts: string[];
  /** Expression de valeur (repli, choix, conversions) ; `plain` : un simple chemin. */
  expr: CompiledValue;
  /** Valeur (ou liste) repliée selon `fold`. */
  value: Scalar | Scalar[] | undefined;
  /** Motif de `regex`, évalué en temps linéaire (linearRegex.ts). */
  re: LinearRegex | null;
  /** Liste de `in` en ensemble (clé : type et valeur) : appartenance en temps constant, même pour 10^6 ids. */
  set: Set<string> | null;
}

/** Clé d'une valeur dans l'ensemble d'un `in` : son type et sa valeur (1 et '1' restent distincts). */
const setKey = (v: Scalar) => (v === null ? 'z' : typeof v === 'boolean' ? (v ? 'bt' : 'bf') : typeof v === 'number' ? `n${v}` : `s${v}`);

export type Compiled = { kind: 'and'; children: Compiled[] } | { kind: 'or'; children: Compiled[] } | { kind: 'not'; child: Compiled } | CompiledLeaf;

export function normalize(v: Scalar, fold: QueryFold | undefined): Scalar {
  if (typeof v !== 'string' || fold === undefined) return v;
  return fold === 'all' ? foldText(v) : v.toLowerCase();
}

/** Valide et prépare une requête ; INVALID si elle est mal formée. */
export function compileQuery(expr: unknown): Compiled {
  let nodes = 0;
  const walk = (e: unknown, depth: number): Compiled => {
    if (++nodes > MAX_NODES) throw new NeuroneDBError('INVALID', `query : ${MAX_NODES} nœuds au plus`);
    if (depth > MAX_DEPTH) throw new NeuroneDBError('INVALID', `query : profondeur ${MAX_DEPTH} au plus`);
    if (e === null || typeof e !== 'object' || Array.isArray(e)) throw new NeuroneDBError('INVALID', 'query : nœud invalide');
    const o = e as Record<string, unknown>;
    const keys = Object.keys(o);
    if ('and' in o || 'or' in o) {
      const k = 'and' in o ? 'and' : 'or';
      if (keys.length !== 1 || !Array.isArray(o[k]) || (o[k] as unknown[]).length === 0) throw new NeuroneDBError('INVALID', `query : { ${k}: [au moins une condition] }`);
      return { kind: k, children: (o[k] as unknown[]).map((c) => walk(c, depth + 1)) };
    }
    if ('not' in o) {
      if (keys.length !== 1) throw new NeuroneDBError('INVALID', 'query : { not: condition }');
      return { kind: 'not', child: walk(o.not, depth + 1) };
    }
    const leaf = o as unknown as QueryLeaf;
    if (!OPS.has(leaf.op)) throw new NeuroneDBError('INVALID', `query : opérateur inconnu ${String(leaf.op)}`);
    const parts = leaf.path === 'id' ? ['id'] : parsePath(leaf.path);
    const maxIn = leaf.path === 'id' ? MAX_ID_IN : MAX_IN;
    if (leaf.fold !== undefined && leaf.fold !== 'case' && leaf.fold !== 'all') throw new NeuroneDBError('INVALID', "query : fold 'case' ou 'all'");
    for (const k of keys) if (!['path', 'op', 'value', 'fold', 'flags', 'fallback', 'pick', 'cast', 'exists'].includes(k)) throw new NeuroneDBError('INVALID', `query : champ inconnu ${k}`);
    const expr = compileValue(leaf);
    if (leaf.exists !== undefined && (leaf.op !== 'exists' || !['present', 'truthyList'].includes(leaf.exists))) throw new NeuroneDBError('INVALID', "query : exists 'present' ou 'truthyList', avec op exists");
    let value: Scalar | Scalar[] | undefined;
    let re: LinearRegex | null = null;
    if (leaf.op === 'near') {
      const v = leaf.value as unknown;
      if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x)) || (v[2] as number) < 0) {
        throw new NeuroneDBError('INVALID', 'query : near attend [lat, lng, km]');
      }
      if (leaf.fold !== undefined) throw new NeuroneDBError('INVALID', 'query : near sans fold');
      value = v as Scalar[];
    } else if (leaf.op === 'between') {
      const v = leaf.value as unknown;
      if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => (typeof x === 'number' && Number.isFinite(x)) || typeof x === 'string') || typeof v[0] !== typeof v[1]) {
        throw new NeuroneDBError('INVALID', 'query : between attend [début, fin] de même type, nombres ou textes');
      }
      value = (v as Scalar[]).map((x) => normalize(x, leaf.fold));
    } else if (leaf.op === 'exists') {
      if (leaf.value !== undefined) throw new NeuroneDBError('INVALID', 'query : exists ne prend pas de valeur');
    } else if (leaf.op === 'in') {
      if (!Array.isArray(leaf.value) || leaf.value.length === 0 || leaf.value.length > maxIn || !leaf.value.every(isScalar)) {
        throw new NeuroneDBError('INVALID', `query : in attend une liste de 1 à ${maxIn} valeurs`);
      }
      value = leaf.value.map((v) => normalize(v, leaf.fold));
    } else {
      if (!isScalar(leaf.value)) throw new NeuroneDBError('INVALID', `query : ${leaf.op} attend une valeur`);
      if (['contains', 'starts', 'ends', 'regex', 'fuzzy'].includes(leaf.op) && typeof leaf.value !== 'string') throw new NeuroneDBError('INVALID', `query : ${leaf.op} attend un texte`);
      if (['gt', 'gte', 'lt', 'lte'].includes(leaf.op) && typeof leaf.value !== 'number' && typeof leaf.value !== 'string') throw new NeuroneDBError('INVALID', `query : ${leaf.op} attend un nombre ou un texte`);
      value = normalize(leaf.value, leaf.op === 'regex' || leaf.op === 'fuzzy' ? undefined : leaf.fold);
      if (leaf.op === 'regex') {
        if (leaf.flags !== undefined && (typeof leaf.flags !== 'string' || !/^[imsu]*$/.test(leaf.flags))) throw new NeuroneDBError('INVALID', 'query : flags parmi i, m, s, u');
        re = compileLinearRegex(leaf.value as string, leaf.flags ?? '');
      }
    }
    if (leaf.op !== 'regex' && leaf.flags !== undefined) throw new NeuroneDBError('INVALID', 'query : flags seulement pour regex');
    const set = leaf.op === 'in' ? new Set((value as Scalar[]).map(setKey)) : null;
    return { kind: 'leaf', leaf, parts, expr, value, re, set };
  };
  return walk(expr, 0);
}

// ---------- texte approché (fuzzy) ----------

export const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Fautes admises pour un mot de cette longueur. */
export const allowedTypos = (n: number) => (n <= 3 ? 0 : Math.max(1, Math.floor(n / 5)));

/** Distance de Levenshtein, abandonnée au-delà de `max`. */
export function boundedDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
      if (curr[j]! < rowMin) rowMin = curr[j]!;
    }
    if (rowMin > max) return max + 1;
    prev = curr;
  }
  return prev[b.length]!;
}

/** Le texte correspond-il approximativement à la requête (opérateur fuzzy) ? */
export function fuzzyText(text: string, query: string): boolean {
  const v = foldText(text);
  const q = foldText(query).trim();
  if (!q) return false;
  if (v.includes(q)) return true;
  const vw = words(v);
  const qw = words(q);
  if (qw.length === 0 || vw.length === 0) return false;
  return qw.every((w) => {
    const max = allowedTypos(w.length);
    return vw.some((x) => x.startsWith(w) || boundedDistance(x, w, max) <= max);
  });
}

// ---------- distance (near) ----------

const EARTH_RADIUS_KM = 6371;

/** Distance à vol d'oiseau en km (haversine). */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function sameType(a: Scalar, b: Scalar): boolean {
  return (a === null) === (b === null) && typeof a === typeof b;
}

function matchLeaf(doc: Doc, c: CompiledLeaf): boolean {
  if (c.leaf.op === 'near') {
    const [lat, lng, km] = c.value as number[];
    return pointsOf(doc, c.expr).some((p) => haversineKm(lat!, lng!, p.lat, p.lng) <= km!);
  }
  if (c.leaf.op === 'exists' && c.leaf.exists !== undefined) {
    const { values, list } = extract(doc, c.expr);
    return present(values, list, c.leaf.exists);
  }
  return matchValues(c, c.expr.plain ? valuesAt(doc, c.parts) : extract(doc, c.expr).values);
}

/**
 * La condition (hors `near` et `exists` sur une liste) est-elle vraie pour ces valeurs, celles que la
 * condition lit d'un document ? Sert aussi à vérifier un candidat sur les valeurs gardées par un index.
 */
export function matchValues(c: CompiledLeaf, values: readonly Scalar[]): boolean {
  const fold = c.leaf.fold;
  const v = c.value;
  switch (c.leaf.op) {
    case 'exists':
      return values.some((x) => x !== null);
    case 'eq':
      return values.some((x) => sameType(x, v as Scalar) && normalize(x, fold) === v);
    case 'neq':
      return !values.some((x) => sameType(x, v as Scalar) && normalize(x, fold) === v);
    case 'in':
      return values.some((x) => c.set!.has(setKey(normalize(x, fold))));
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      return values.some((x) => {
        if (!sameType(x, v as Scalar) || (typeof x !== 'number' && typeof x !== 'string')) return false;
        const a = normalize(x, fold) as number | string;
        const b = v as number | string;
        return c.leaf.op === 'gt' ? a > b : c.leaf.op === 'gte' ? a >= b : c.leaf.op === 'lt' ? a < b : a <= b;
      });
    case 'between': {
      const [lo, hi] = v as (number | string)[];
      return values.some((x) => {
        if (!sameType(x, lo!) || (typeof x !== 'number' && typeof x !== 'string')) return false;
        const a = normalize(x, fold) as number | string;
        return a >= lo! && a < hi!;
      });
    }
    case 'contains':
    case 'starts':
    case 'ends':
      return values.some((x) => {
        if (typeof x !== 'string') return false;
        const a = normalize(x, fold) as string;
        const b = v as string;
        return c.leaf.op === 'contains' ? a.includes(b) : c.leaf.op === 'starts' ? a.startsWith(b) : a.endsWith(b);
      });
    case 'regex':
      return values.some((x) => typeof x === 'string' && c.re!.test(x));
    case 'fuzzy':
      return values.some((x) => typeof x === 'string' && fuzzyText(x, v as string));
    default:
      return false;
  }
}

/** La requête est-elle vraie pour ce document ? */
export function matches(doc: Doc, c: Compiled): boolean {
  switch (c.kind) {
    case 'and':
      return c.children.every((x) => matches(doc, x));
    case 'or':
      return c.children.some((x) => matches(doc, x));
    case 'not':
      return !matches(doc, c.child);
    default:
      return matchLeaf(doc, c);
  }
}
