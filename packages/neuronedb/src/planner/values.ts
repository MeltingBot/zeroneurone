// Valeurs d'une condition de requête prises par une **expression** plutôt qu'un simple chemin : le moteur
// lit et convertit lui-même les valeurs d'un document, sans copie préparée par l'hôte.
//
//   { path, fallback?, pick?, cast? }
//
// - `path` (et `fallback`, chemins de repli) : la valeur au premier chemin qui en a une (ni absente ni nulle).
// - `pick` : parmi les objets à ce chemin (un objet, ou un tableau d'objets), ceux dont le champ `field`
//   vaut `equals` (`fold: 'case'` : sans les majuscules), le premier seulement si `first` ; de chacun, la
//   valeur à `take` (premier chemin de la liste qui en a une) ; `then` : un choix de plus dans cette valeur
//   (`first` s'y applique objet par objet). Un tableau de valeurs donne ses éléments.
// - `cast` : conversions successives de chaque valeur :
//     text     texte (un nombre ou un booléen écrit en texte ; une date, en ISO)
//     number   nombre : un nombre ; une date, en ms ; un texte, son nombre de tête, sinon la date qu'il
//              écrit, en ms
//     instant  date exacte en ms : une date ; un nombre (ms) ; un texte daté selon son fuseau
//     civil    date en ms d'un texte civil : `AAAA-MM-JJ` est minuit local ; une date et heure sans
//              fuseau est locale ; avec un fuseau, l'instant exact
//     day      jour civil local d'une date en ms (nombre de jours depuis 1970)
//   Les conversions locales suivent le fuseau du Worker, celui de la page.
// - Une date peut s'écrire dans un document `{ "$date": "ISO" }` : `text` la rend en ISO, les autres
//   conversions en ms ; sans conversion, son texte ISO.
//
// Ce module est pur ; `extract` est utilisé par les conditions et par les index sur expression.

import { NeuroneDBError } from '../errors';
import { foldText, parsePath, valueAt, type Scalar } from '../indexes/fields';
import type { Doc } from '../engine';

export type Cast = 'text' | 'number' | 'instant' | 'civil' | 'day';

export interface ValuePick {
  field?: string;
  equals?: string;
  fold?: 'case';
  take: string | string[];
  first?: boolean;
  /** Seulement les valeurs vraies (ni vides, ni nulles, ni 0, ni false). */
  truthy?: boolean;
  then?: ValuePick;
}

export interface ValueSpec {
  path: string;
  fallback?: string[];
  pick?: ValuePick;
  cast?: Cast | Cast[];
}

interface CompiledPick {
  field: string[] | null;
  equals: string | null;
  fold: boolean;
  take: string[][];
  first: boolean;
  truthy: boolean;
  then: CompiledPick | null;
}

export interface CompiledValue {
  paths: string[][];
  pick: CompiledPick | null;
  casts: Cast[];
  /** L'expression se réduit à un chemin (aucune conversion ni choix, pas de repli). */
  plain: boolean;
}

const CASTS = new Set<Cast>(['text', 'number', 'instant', 'civil', 'day']);

/** Une date écrite `{ $date: ISO }` dans un document. */
class DateValue {
  constructor(
    readonly ms: number,
    readonly iso: string,
  ) {}
}

type Raw = Scalar | DateValue;

const pathOf = (p: string): string[] => (p === 'id' ? ['id'] : parsePath(p));

function compilePick(p: unknown, depth: number): CompiledPick {
  if (depth > 4) throw new NeuroneDBError('INVALID', 'query : pick, 4 niveaux au plus');
  if (p === null || typeof p !== 'object' || Array.isArray(p)) throw new NeuroneDBError('INVALID', 'query : pick { field?, equals?, take, first?, then? }');
  const o = p as ValuePick;
  for (const k of Object.keys(o)) if (!['field', 'equals', 'fold', 'take', 'first', 'truthy', 'then'].includes(k)) throw new NeuroneDBError('INVALID', `query : pick, champ inconnu ${k}`);
  if ((o.field === undefined) !== (o.equals === undefined)) throw new NeuroneDBError('INVALID', 'query : pick, field et equals ensemble');
  if (o.equals !== undefined && typeof o.equals !== 'string') throw new NeuroneDBError('INVALID', 'query : pick, equals est un texte');
  if (o.fold !== undefined && o.fold !== 'case') throw new NeuroneDBError('INVALID', "query : pick, fold 'case'");
  const takes = Array.isArray(o.take) ? o.take : [o.take];
  if (takes.length === 0 || !takes.every((t) => typeof t === 'string')) throw new NeuroneDBError('INVALID', 'query : pick, take est un chemin ou une liste de chemins');
  return {
    field: o.field === undefined ? null : parsePath(o.field),
    equals: o.equals === undefined ? null : o.fold === 'case' ? o.equals.toLowerCase() : o.equals,
    fold: o.fold === 'case',
    take: takes.map(parsePath),
    first: o.first === true,
    truthy: o.truthy === true,
    then: o.then === undefined ? null : compilePick(o.then, depth + 1),
  };
}

/** Valide et prépare une expression de valeur ; INVALID si elle est mal formée. */
export function compileValue(spec: ValueSpec): CompiledValue {
  const or = spec.fallback ?? [];
  if (!Array.isArray(or) || !or.every((p) => typeof p === 'string')) throw new NeuroneDBError('INVALID', 'query : fallback est une liste de chemins');
  const casts = spec.cast === undefined ? [] : Array.isArray(spec.cast) ? spec.cast : [spec.cast];
  if (!casts.every((c) => CASTS.has(c))) throw new NeuroneDBError('INVALID', 'query : cast parmi text, number, instant, civil, day');
  return {
    paths: [spec.path, ...or].map(pathOf),
    pick: spec.pick === undefined ? null : compilePick(spec.pick, 0),
    casts,
    plain: or.length === 0 && spec.pick === undefined && casts.length === 0,
  };
}

/** Valeur brute à un chemin (les objets et tableaux compris), undefined si absente. */
function rawAt(v: unknown, parts: readonly string[]): unknown {
  for (const p of parts) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
    v = (v as Record<string, unknown>)[p];
  }
  return v;
}

const isScalar = (v: unknown): v is Scalar => v === null || typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

function asRaw(v: unknown): Raw | undefined {
  if (isScalar(v)) return v;
  if (v !== null && typeof v === 'object' && !Array.isArray(v) && typeof (v as { $date?: unknown }).$date === 'string') {
    const iso = (v as { $date: string }).$date;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? new DateValue(ms, iso) : undefined;
  }
  return undefined;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) && !('$date' in (v as object));

/** Valeurs choisies dans une valeur brute (objet ou tableau d'objets), et si elles forment une liste. */
function pickFrom(raw: unknown, p: CompiledPick): { values: unknown[]; list: boolean } {
  let objects = (Array.isArray(raw) ? raw : [raw]).filter(isObject);
  if (p.field !== null) {
    objects = objects.filter((o) => {
      const f = rawAt(o, p.field!);
      return typeof f === 'string' && (p.fold ? f.toLowerCase() : f) === p.equals;
    });
  }
  if (p.first) objects = objects.slice(0, 1);
  const values: unknown[] = [];
  let list = objects.length > 1;
  for (const o of objects) {
    let taken: unknown;
    for (const t of p.take) {
      taken = rawAt(o, t);
      if (taken !== undefined && taken !== null) break;
    }
    if (p.truthy && !taken) continue;
    if (p.then !== null) {
      const inner = pickFrom(taken, p.then);
      values.push(...inner.values);
      if (inner.list) list = true;
    } else if (Array.isArray(taken)) {
      values.push(...taken);
      list = true;
    } else values.push(taken);
  }
  return { values, list };
}

// ---------- conversions ----------

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/;
const ZONE_SUFFIX = /(?:Z|[+-]\d{2}:?\d{2})$/i;

const ms = (d: Date) => (Number.isNaN(d.getTime()) ? null : d.getTime());

/** Date d'un texte quelconque : `AAAA-MM-JJ` à minuit local, le reste selon `Date`. */
function textDate(s: string): number | null {
  const str = s.trim();
  if (str === '') return null;
  const m = DATE_ONLY.exec(str);
  return ms(m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(str));
}

function civil(s: string): number | null {
  const str = s.trim();
  const m = WALL_CLOCK.exec(str);
  if (!m) return textDate(str);
  if (ZONE_SUFFIX.test(str)) return ms(new Date(str));
  return ms(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)));
}

function cast(v: Raw, c: Cast): Raw | undefined {
  if (v === null) return undefined;
  switch (c) {
    case 'text':
      return v instanceof DateValue ? v.iso : String(v);
    case 'number':
      if (v instanceof DateValue) return v.ms;
      if (typeof v === 'number') return v;
      if (typeof v === 'string') {
        const n = parseFloat(v);
        if (!Number.isNaN(n)) return n;
        const d = new Date(v).getTime();
        return Number.isNaN(d) ? undefined : d;
      }
      return undefined;
    case 'instant':
      if (v instanceof DateValue) return v.ms;
      if (typeof v === 'number') return ms(new Date(v)) ?? undefined;
      if (typeof v === 'string') return textDate(v) ?? undefined;
      return undefined;
    case 'civil':
      if (v instanceof DateValue) return v.ms;
      if (typeof v === 'number') return ms(new Date(v)) ?? undefined;
      if (typeof v === 'string') return civil(v) ?? undefined;
      return undefined;
    case 'day': {
      if (typeof v !== 'number') return undefined;
      const d = new Date(v);
      return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
    }
  }
}

/** Valeurs brutes (objets compris) d'un document pour une expression, sans conversion : les points de `near`. */
export function rawItems(doc: Doc, e: CompiledValue): unknown[] {
  let raw: unknown;
  for (const parts of e.paths) {
    raw = parts.length === 1 && parts[0] === 'id' ? doc.id : rawAt(doc, parts);
    if (raw !== undefined && raw !== null) break;
  }
  if (e.pick !== null) return pickFrom(raw, e.pick).values;
  return Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
}

/**
 * Valeurs d'un document pour une expression, converties ; `list` : elles viennent d'une liste (un
 * tableau, ou plusieurs objets choisis), pour la présence au sens « au moins une valeur vraie ».
 */
export function extract(doc: Doc, e: CompiledValue): { values: Scalar[]; list: boolean } {
  let raw: unknown;
  for (const parts of e.paths) {
    raw = parts.length === 1 && parts[0] === 'id' ? doc.id : rawAt(doc, parts);
    if (raw !== undefined && raw !== null) break;
  }
  let items: unknown[];
  let list: boolean;
  if (e.pick !== null) ({ values: items, list } = pickFrom(raw, e.pick));
  else if (Array.isArray(raw)) [items, list] = [raw, true];
  else [items, list] = [raw === undefined ? [] : [raw], false];
  const out: Scalar[] = [];
  for (const item of items) {
    let v: Raw | undefined = asRaw(item);
    for (const c of e.casts) {
      if (v === undefined) break;
      v = cast(v, c);
    }
    if (v === undefined) continue;
    out.push(v instanceof DateValue ? v.iso : v);
  }
  return { values: out, list };
}

/**
 * Paires (clé, valeur) d'un document pour un index par clé : de chaque objet choisi (`pick` sans
 * `field`), la valeur de son champ `keyField` (sans les majuscules si le choix est `fold: 'case'`) et
 * chacune de ses valeurs converties.
 */
export function extractKeyed(doc: Doc, e: CompiledValue, keyField: string): [string, Scalar][] {
  let raw: unknown;
  for (const parts of e.paths) {
    raw = rawAt(doc, parts);
    if (raw !== undefined && raw !== null) break;
  }
  if (e.pick === null) return [];
  const out: [string, Scalar][] = [];
  const keyParts = parsePath(keyField);
  for (const o of (Array.isArray(raw) ? raw : [raw]).filter(isObject)) {
    const k = rawAt(o, keyParts);
    if (typeof k !== 'string') continue;
    const key = e.pick.fold ? k.toLowerCase() : k;
    const one: CompiledValue = { paths: [[]], pick: { ...e.pick, field: null, equals: null, first: false }, casts: e.casts, plain: false };
    for (const v of extract(o as Doc, one).values) out.push([key, v]);
  }
  return out;
}

/** Présence : au moins une valeur ni nulle ni vide ; dans une liste (`truthyList`), au moins une valeur vraie. */
export function present(values: Scalar[], list: boolean, mode: 'present' | 'truthyList'): boolean {
  if (mode === 'truthyList' && list) return values.some((v) => !!v);
  return values.some((v) => v !== null && v !== '');
}

/** Forme repliée pour la comparaison (`fold` d'une condition). */
export function folded(v: Scalar, fold: 'case' | 'all' | undefined): Scalar {
  if (typeof v !== 'string' || fold === undefined) return v;
  return fold === 'all' ? foldText(v) : v.toLowerCase();
}

/**
 * Points { lat, lng } d'une expression : au premier chemin qui en a (`fallback`), un point ou une liste
 * de points ; avec un choix (`pick`), les objets choisis. Lue par `near` et par l'index géographique (les
 * mêmes points, aux mêmes doubles).
 */
export function pointsOf(doc: Doc, e: CompiledValue): { lat: number; lng: number }[] {
  const sources: unknown[][] = e.pick !== null ? [rawItems(doc, e)] : e.paths.map((parts) => {
    const raw = valueAt(doc, parts) as unknown;
    return Array.isArray(raw) ? raw : [raw];
  });
  for (const items of sources) {
    const out: { lat: number; lng: number }[] = [];
    for (const p of items) {
      if (p === null || typeof p !== 'object') continue;
      const { lat, lng } = p as { lat?: unknown; lng?: unknown };
      if (typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)) out.push({ lat, lng });
    }
    if (out.length > 0) return out;
  }
  return [];
}
