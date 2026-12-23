// Index déclarés sur une collection (DESIGN §7, État de la P1) : une seule liste typée.
// - champ : clés triées (valeur, id), pour find ;
// - intervalle : clés triées (début, id) et, par segment, la plus grande durée, pour inWindow ;
// - points : index de Hilbert par segment (x, y), pour inBox ;
// - texte : clés triées (mot, id) des mots des champs texte, pour search.
// Clé interne d'un index : `field:<chemin>`, `interval:<nom>`, `point:<nom>`.

import type { Doc } from '../engine';
import { NeuroneDBError } from '../errors';
import { encodeValue, foldScalar, foldText, keysOf, numberAt, parsePath, valueAt, valuesAt, type Fold, type Scalar } from './fields';
import { compileValue, extract, extractKeyed, pointsOf, type Cast, type CompiledValue, type ValuePick } from '../planner/values';
import { tokenize } from './fulltext/tokenize';
import { gramsOf } from './ngrams';

/**
 * Expression d'un index de champ (planner/values.ts) : repli, choix, conversions ; `keyed` : index par
 * clé, chaque valeur choisie rangée sous la valeur du champ `keyed` de son objet (`clé ‖ valeur`).
 */
export interface IndexExpr {
  fallback?: string[];
  pick?: ValuePick;
  cast?: Cast[];
  keyed?: string;
}

/** Expression d'un index d'intervalles (format 8). */
export interface IntervalExpr {
  fallback?: string[];
  cast?: Cast[];
  each?: string;
}

export type IndexSpec =
  | { kind: 'field'; path: string; fold: Fold; expr?: IndexExpr }
  /**
   * Intervalles de temps : début et fin facultative ; `expr` : début pris à défaut aux chemins de repli,
   * valeurs converties (`cast`, par exemple des dates en texte), et `each` : un intervalle par objet de
   * la liste à ce chemin (début et fin lus dans chaque objet).
   */
  | { kind: 'interval'; name: string; start: string; end?: string; expr?: IntervalExpr }
  /** Points (x, y) ; `where` : seulement les documents dont ce champ vaut ce texte (format 10). */
  | { kind: 'point'; name: string; x: string; y: string; where?: PointWhere }
  | { kind: 'text'; name: string; paths: string[] }
  /** Morceaux de mots (trigrammes) des valeurs texte d'un chemin ou d'une expression (sans `keyed`). */
  | { kind: 'ngram'; path: string; fold: Fold; expr?: IndexExpr }
  /** Mots (sans accents ni majuscules, découpés comme le texte approché) des valeurs texte d'un chemin ou d'une expression. */
  | { kind: 'words'; path: string; expr?: IndexExpr }
  /** Points { lat, lng } d'un chemin ou d'une expression (repli, choix), tous : ceux que lit `near`. */
  | { kind: 'geo'; path: string; expr?: IndexExpr }
  /** Vecteurs de `dims` nombres au chemin `path` (format 11) : servent `similar`. */
  | { kind: 'vector'; name: string; path: string; dims: number };

/** JSON aux clés triées : la même expression écrite autrement garde la même forme. */
export function canonical(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

export function specKey(s: IndexSpec): string {
  if (s.kind === 'ngram' || s.kind === 'words' || s.kind === 'geo') return s.expr === undefined ? `${s.kind}:${s.path}` : `${s.kind}:${s.path}#${canonical(s.expr)}`;
  if (s.kind !== 'field') return `${s.kind}:${s.name}`;
  return s.expr === undefined ? `field:${s.path}` : `field:${s.path}#${canonical(s.expr)}`;
}

/** Séparateur de la clé et de la valeur d'une entrée d'index par clé. */
export const KEYED_SEP = '\u0001';

/** Entrée `clé ‖ valeur encodée` d'un index par clé (la valeur repliée si l'index l'est). */
export function keyedValue(key: string, v: Scalar, fold: Fold): string {
  return key + KEYED_SEP + encodeValue(foldScalar(v, fold));
}

const compiledExprs = new WeakMap<object, CompiledValue>();

function compiledOf(spec: Extract<IndexSpec, { kind: 'field' | 'ngram' | 'words' | 'geo' }>): CompiledValue {
  let c = compiledExprs.get(spec);
  if (c === undefined) {
    const e = spec.expr ?? {};
    compiledExprs.set(spec, (c = compileValue({ path: spec.path, ...(e.fallback ? { fallback: e.fallback } : {}), ...(e.pick ? { pick: e.pick } : {}), ...(e.cast ? { cast: e.cast } : {}) })));
  }
  return c;
}

/**
 * Valeurs d'un document pour un index de champ, telles que l'index les range et les compare : le
 * chemin, l'expression, ou les entrées `clé ‖ valeur` d'un index par clé (déjà repliées).
 */
export function fieldValues(doc: Doc, spec: Extract<IndexSpec, { kind: 'field' }>): Scalar[] {
  if (spec.expr === undefined) return valuesAt(doc, parsePath(spec.path));
  if (spec.expr.keyed !== undefined) return extractKeyed(doc, compiledOf(spec), spec.expr.keyed).map(([k, v]) => keyedValue(k, v, spec.fold));
  return extract(doc, compiledOf(spec)).values;
}

/** Trigrammes (sans doublon) des valeurs texte d'un document pour un index de morceaux de mots, repliées comme lui. */
export function ngramsOf(doc: Doc, spec: Extract<IndexSpec, { kind: 'ngram' }>): Set<string> {
  return gramsOfTexts(ngramTexts(doc, spec), spec);
}

/** Valeurs texte d'un document pour un index de morceaux de mots, non repliées (sa colonne des valeurs). */
export function ngramTexts(doc: Doc, spec: Extract<IndexSpec, { kind: 'ngram' }>): string[] {
  const values = spec.expr === undefined ? valuesAt(doc, parsePath(spec.path)) : extract(doc, compiledOf(spec)).values;
  return values.filter((v): v is string => typeof v === 'string');
}

function gramsOfTexts(texts: readonly string[], spec: Extract<IndexSpec, { kind: 'ngram' }>): Set<string> {
  const out = new Set<string>();
  for (const v of texts) gramsOf(foldScalar(v, spec.fold) as string, out);
  return out;
}

/** Mots (sans doublon) des valeurs texte d'un document pour un index de mots : sans accents ni majuscules, découpés comme le texte approché. */
export function wordsOfDoc(doc: Doc, spec: Extract<IndexSpec, { kind: 'words' }>): Set<string> {
  const values = spec.expr === undefined ? valuesAt(doc, parsePath(spec.path)) : extract(doc, compiledOf(spec)).values;
  const out = new Set<string>();
  for (const v of values) if (typeof v === 'string') for (const w of foldText(v).split(/[^\p{L}\p{N}]+/u)) if (w !== '') out.add(w);
  return out;
}

/** Points d'un document pour un index géographique : ceux que lit `near` sur la même expression. */
export function geoPointsOf(doc: Doc, spec: Extract<IndexSpec, { kind: 'geo' }>): { lat: number; lng: number }[] {
  return pointsOf(doc, compiledOf(spec));
}

/** Clés d'un document dans un index de champ (sans doublon). */
export function fieldKeys(doc: Doc, spec: Extract<IndexSpec, { kind: 'field' }>): string[] {
  if (spec.expr === undefined) return keysOf(doc, parsePath(spec.path), spec.fold);
  const fold = foldsAtCompare(spec);
  return [...new Set(fieldValues(doc, spec).map((v) => encodeValue(foldScalar(v, fold)) + '\u0000' + doc.id))];
}

/** Pliage appliqué au moment de la comparaison (aucun pour un index par clé : ses entrées sont déjà repliées). */
export const foldsAtCompare = (spec: Extract<IndexSpec, { kind: 'field' }>): Fold => (spec.expr?.keyed === undefined ? spec.fold : false);

export function sameSpec(a: IndexSpec, b: IndexSpec): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function checkName(name: string): void {
  if (typeof name !== 'string' || name === '' || name.length > 128) throw new NeuroneDBError('INVALID', "Nom d'index invalide");
}

/**
 * Intervalles longs gardés à part, au plus, par segment et par index d'intervalles : la remontée dans le
 * temps d'`inWindow` ne se règle que sur la durée des autres (un intervalle de 30 ans ne fait pas relire
 * tout l'historique). Rangés dans le manifeste (chiffré).
 */
export const LONG_INTERVALS = 256;

/** Intervalle long : id, début, fin. */
export type LongInterval = [string, number, number];

/** Les `LONG_INTERVALS` plus longs d'une suite d'intervalles, et la plus grande durée des autres. */
export class LongIntervals {
  private long: { id: string; start: number; end: number }[] = [];
  /** Durées au plus égales sont rangées avec les autres. */
  private threshold = 0;
  /** Plus grande durée parmi les autres. */
  restMax = 0;

  add(id: string, start: number, end: number): void {
    const span = end - start;
    if (span <= this.threshold) {
      if (span > this.restMax) this.restMax = span;
      return;
    }
    this.long.push({ id, start, end });
    if (this.long.length >= 2 * LONG_INTERVALS) this.prune();
  }

  private prune(): void {
    this.long.sort((a, b) => b.end - b.start - (a.end - a.start));
    const dropped = this.long.splice(LONG_INTERVALS);
    for (const d of dropped) if (d.end - d.start > this.restMax) this.restMax = d.end - d.start;
    if (dropped.length > 0) this.threshold = Math.max(this.threshold, dropped[0]!.end - dropped[0]!.start);
  }

  /** Liste finale (seulement les durées supérieures à celles des autres). */
  finish(): LongInterval[] {
    this.prune();
    return this.long.filter((e) => e.end - e.start > this.restMax).map((e) => [e.id, e.start, e.end]);
  }
}

/** Accumule les entrées d'un index pour un segment : chaque document avec sa ligne (rang d'ajout ou position). */
export class IndexBuilder {
  /** Champ, intervalle : clés (non triées). */
  readonly keys: string[] = [];
  /** Intervalle : intervalles longs gardés à part, et plus grande durée des autres. */
  readonly spans = new LongIntervals();
  /** Morceaux de mots : pour chaque trigramme, les lignes des documents qui le contiennent. */
  readonly grams = new Map<string, number[]>();
  /** Points : coordonnées et ligne de chaque point. */
  readonly xs: number[] = [];
  readonly ys: number[] = [];
  readonly rows: number[] = [];
  /** Vecteurs : la valeur au chemin, par document (dans l'ordre de `rows`). */
  readonly vectors: unknown[] = [];
  /** Morceaux de mots : les lignes des documents qui ont des valeurs texte, et ces valeurs en JSON (colonne des valeurs). */
  readonly valueRows: number[] = [];
  readonly valueTexts: string[] = [];
  private readonly a: string[];
  private readonly b: string[] | null;
  private readonly texts: string[][] = [];

  constructor(readonly spec: IndexSpec) {
    if (spec.kind === 'field' || spec.kind === 'ngram' || spec.kind === 'words' || spec.kind === 'geo') (this.a = parsePath(spec.path)), (this.b = null);
    else if (spec.kind === 'interval') (this.a = parsePath(spec.start)), (this.b = spec.end === undefined ? null : parsePath(spec.end));
    else if (spec.kind === 'point') (this.a = parsePath(spec.x)), (this.b = parsePath(spec.y));
    else if (spec.kind === 'vector') (this.a = parsePath(spec.path)), (this.b = null);
    else {
      this.a = [];
      this.b = null;
      this.texts = spec.paths.map(parsePath);
    }
  }

  add(doc: Doc, row: number): void {
    const s = this.spec;
    if (s.kind === 'field') {
      for (const k of fieldKeys(doc, s)) this.keys.push(k);
    } else if (s.kind === 'ngram' || s.kind === 'words') {
      let grams: Set<string>;
      if (s.kind === 'ngram') {
        const texts = ngramTexts(doc, s);
        if (texts.length > 0) {
          this.valueRows.push(row);
          this.valueTexts.push(JSON.stringify(texts));
        }
        grams = gramsOfTexts(texts, s);
      } else grams = wordsOfDoc(doc, s);
      for (const g of grams) {
        const rows = this.grams.get(g);
        if (rows === undefined) this.grams.set(g, [row]);
        else rows.push(row);
      }
    } else if (s.kind === 'geo') {
      // Tous les points du document : x la longitude, y la latitude
      for (const p of geoPointsOf(doc, s)) {
        this.xs.push(p.lng);
        this.ys.push(p.lat);
        this.rows.push(row);
      }
    } else if (s.kind === 'interval') {
      // Sans début : hors de la chronologie ; plusieurs intervalles (each) : une clé par début distinct
      const starts = new Set<number>();
      for (const iv of intervalsOf(doc, s)) {
        this.spans.add(doc.id, iv.start, iv.end);
        starts.add(iv.start);
      }
      for (const start of starts) this.keys.push(encodeValue(start) + '\u0000' + doc.id);
    } else if (s.kind === 'text') {
      for (const w of wordsOf(doc, this.texts)) this.keys.push(w + '\u0000' + doc.id);
    } else if (s.kind === 'vector') {
      // La valeur telle quelle (un tableau de nombres), quantifiée à l'écriture du segment
      this.vectors.push(valueAt(doc, this.a));
      this.rows.push(row);
    } else {
      // Points : la même lecture que les requêtes (pointOf, filtre compris)
      const p = pointOf(doc, s);
      if (p === null) return;
      this.xs.push(p.x);
      this.ys.push(p.y);
      this.rows.push(row);
    }
  }
}

/** Mots (sans doublon) des valeurs texte d'un document aux chemins donnés (tableaux de textes compris). */
export function wordsOf(doc: Doc, paths: readonly (readonly string[])[]): string[] {
  const out = new Set<string>();
  for (const p of paths) for (const v of valuesAt(doc, p)) if (typeof v === 'string') for (const w of tokenize(v)) out.add(w);
  return [...out];
}

/** Début et fin effective d'un document pour un index d'intervalles (fin absente ou antérieure : un instant). */
export function intervalOf(doc: Doc, spec: Extract<IndexSpec, { kind: 'interval' }>): { start: number; end: number } | null {
  return intervalsOf(doc, spec)[0] ?? null;
}

const compiledIntervals = new WeakMap<object, { start: CompiledValue; end: CompiledValue | null }>();

/** Premier nombre fini d'une expression sur un objet (une date convertie, par exemple). */
function firstNumber(target: Doc, e: CompiledValue): number | undefined {
  for (const v of extract(target, e).values) if (typeof v === 'number' && Number.isFinite(v)) return v;
  return undefined;
}

/**
 * Intervalles d'un document pour un index d'intervalles (fin absente ou antérieure : un instant ; sans
 * début : aucun) : un seul sur le document, ou un par objet de la liste `each`.
 */
export function intervalsOf(doc: Doc, spec: Extract<IndexSpec, { kind: 'interval' }>): { start: number; end: number }[] {
  const e = spec.expr;
  if (e === undefined) {
    const start = numberAt(doc, parsePath(spec.start));
    if (start === undefined) return [];
    const end = spec.end === undefined ? undefined : numberAt(doc, parsePath(spec.end));
    return [{ start, end: end !== undefined && end >= start ? end : start }];
  }
  let c = compiledIntervals.get(spec);
  if (c === undefined) {
    const cast = e.cast ? { cast: e.cast } : {};
    c = {
      start: compileValue({ path: spec.start, ...(e.fallback ? { fallback: e.fallback } : {}), ...cast }),
      end: spec.end === undefined ? null : compileValue({ path: spec.end, ...cast }),
    };
    compiledIntervals.set(spec, c);
  }
  const targets: Doc[] = e.each === undefined ? [doc] : listAt(doc, e.each);
  const out: { start: number; end: number }[] = [];
  for (const t of targets) {
    const start = firstNumber(t, c.start);
    if (start === undefined) continue;
    const end = c.end === null ? undefined : firstNumber(t, c.end);
    out.push({ start, end: end !== undefined && end >= start ? end : start });
  }
  return out;
}

/** Objets de la liste à ce chemin (un objet seul compte comme une liste d'un). */
function listAt(doc: Doc, path: string): Doc[] {
  let v: unknown = doc;
  for (const p of parsePath(path)) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return [];
    v = (v as Record<string, unknown>)[p];
  }
  const items = Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
  return items.filter((x): x is Doc => x !== null && typeof x === 'object' && !Array.isArray(x)) as Doc[];
}

/** Coordonnées d'un document pour un index de points (null si l'une manque ou n'est pas un nombre fini). */
/** Filtre d'un index de points : le champ `path` d'un document vaut exactement le texte `equals`. */
export interface PointWhere {
  path: string;
  equals: string;
}

/** Position d'un document dans un index de points ; null sans coordonnées, ou s'il ne passe pas le filtre. */
export function pointOf(doc: Doc, spec: Extract<IndexSpec, { kind: 'point' }>): { x: number; y: number } | null {
  if (spec.where !== undefined && valueAt(doc, parsePath(spec.where.path)) !== spec.where.equals) return null;
  const x = numberAt(doc, parsePath(spec.x));
  const y = numberAt(doc, parsePath(spec.y));
  return x === undefined || y === undefined ? null : { x, y };
}
