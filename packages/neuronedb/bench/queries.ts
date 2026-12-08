// Requêtes de référence Q1 à Q8 (docs/DESIGN.md §2). Les algorithmes sont communs aux moteurs,
// les paramètres sont tirés avec une graine fixe, et chaque requête vérifie un fait de la vérité de terrain.

import { haversineMeters, MEETING_SPOT, offsetMeters, URBAN_CENTERS, jitter, type LatLon } from '../generator/geo';
import { DAY_MS, HOUR_MS, PERIOD_START } from '../generator/presets';
import { createRng, pick, randInt } from '../generator/rng';
import type { GroundTruth, Meeting } from '../generator/types';
import type { Box, GraphEngine, GraphKernel, PositionRow, QueryEngine, Window } from './engines/types';

export const ALL_TIME: Window = [0, 8.64e15];
/** Au-delà, une requête échoue au lieu d'épuiser la mémoire du Worker. */
export const RESULT_CAP = 1_000_000;
/** Taille de page de Q8 paginé : ce qu'une vue affiche à la fois. */
export const VIEWPORT_LIMIT = 1_000;
/** Vocabulaire des messages de rendez-vous et de logistique, déjà tokenisé. */
export const TERMS = ['rendez', 'retrouve', 'endroit', 'prevu', 'decale', 'colis', 'cartons', 'marchandise', 'camion', 'materiel'];

export class BudgetExceeded extends Error {
  constructor() {
    super('budget de temps dépassé pendant un cas');
  }
}

/** Échéance du cas en cours, vérifiée entre deux paquets du front (même règle pour tous les moteurs). */
let deadline = Infinity;
/** Compteurs du moteur par cas (cache paginé), relevés puis remis à zéro autour de chaque cas. */
let probe: (() => Record<string, number> | null) | null = null;

export class CapExceeded extends Error {
  constructor(size: number) {
    super(`Plus de ${RESULT_CAP} résultats (${size}) : requête interrompue`);
  }
}

export interface Measure {
  query: string;
  label: string;
  runs: number;
  ms: number[];
  p50: number | null;
  p95: number | null;
  max: number | null;
  counts: number[];
  /** Empreinte de chaque résultat, pour comparer les moteurs entre eux. */
  hashes: string[];
  correct: boolean | null;
  notes: string[];
  error?: string;
  /** `noyau` : parcours natif du moteur (GraphKernel) ; absent : algorithme commun. */
  variant?: 'noyau';
  /** Compteurs du moteur pour chaque cas chronométré (moteurs paginés : blocs lus, déchiffrement…). */
  stats?: Record<string, number>[];
}

// ---------- algorithmes partagés ----------

/** Taille des paquets du front : borne la mémoire d'une expansion et permet de s'arrêter tôt. */
export const FRONTIER_BATCH = 2_000;

/** Parcourt les arêtes du front paquet par paquet ; `visit` renvoie true pour arrêter. */
async function expandBatched(e: Pick<GraphEngine, 'expand'>, frontier: string[], w: Window, visit: (a: string, b: string) => boolean): Promise<boolean> {
  for (let i = 0; i < frontier.length; i += FRONTIER_BATCH) {
    if (performance.now() > deadline) throw new BudgetExceeded();
    for (const [a, b] of await e.expand(frontier.slice(i, i + FRONTIER_BATCH), w)) if (visit(a, b)) return true;
  }
  return false;
}

export async function neighborhood(e: Pick<GraphEngine, 'expand'>, start: string, depth: number, w: Window): Promise<Set<string>> {
  const seen = new Set([start]);
  let frontier = [start];
  for (let d = 0; d < depth && frontier.length > 0; d++) {
    const next: string[] = [];
    await expandBatched(e, frontier, w, (_, b) => {
      if (!seen.has(b)) {
        seen.add(b);
        next.push(b);
        if (seen.size > RESULT_CAP) throw new CapExceeded(seen.size);
      }
      return false;
    });
    frontier = next;
  }
  seen.delete(start);
  return seen;
}

export async function commonNeighbors(e: Pick<GraphEngine, 'expand'>, a: string, b: string, w: Window): Promise<string[]> {
  const [na, nb] = [await neighborhood(e, a, 1, w), await neighborhood(e, b, 1, w)];
  return [...na].filter((x) => nb.has(x));
}

/** Parcours en largeur depuis `a` ; renvoie le chemin de `a` à `b`, ou null au-delà de `maxDepth` sauts. */
export async function shortestPath(e: Pick<GraphEngine, 'expand'>, a: string, b: string, maxDepth: number, w: Window): Promise<string[] | null> {
  const parent = new Map<string, string>([[a, a]]);
  let frontier = [a];
  for (let d = 0; d < maxDepth && frontier.length > 0; d++) {
    const next: string[] = [];
    const found = await expandBatched(e, frontier, w, (x, y) => {
      if (parent.has(y)) return false;
      parent.set(y, x);
      if (parent.size > RESULT_CAP) throw new CapExceeded(parent.size);
      next.push(y);
      return y === b;
    });
    if (found) {
      const path = [b];
      while (path[0] !== a) path.unshift(parent.get(path[0]!)!);
      return path;
    }
    frontier = next;
  }
  return null;
}

function boxAround(p: LatLon, meters: number): Box {
  const sw = offsetMeters(p, -meters, -meters);
  const ne = offsetMeters(p, meters, meters);
  return { minLat: sw.lat, maxLat: ne.lat, minLon: sw.lon, maxLon: ne.lon };
}

/** Q4 : qui était à moins de `radius` m de A pendant `w`, et a été en contact avec B pendant `contactWindow` ? */
export async function coPresence(
  e: QueryEngine,
  a: string,
  w: Window,
  radius: number,
  b: string,
  contactWindow: Window,
): Promise<string[]> {
  const near = new Set<string>();
  const precise = (p: PositionRow) => p.source !== 'cell';
  for (const pa of (await e.positionsOf(a, w)).filter(precise)) {
    for (const p of await e.positionsInBox(boxAround(pa, radius), w)) {
      if (p.msisdn !== a && precise(p) && haversineMeters(p, pa) <= radius) near.add(p.msisdn);
    }
  }
  const contacts = await neighborhood(e, b, 1, contactWindow);
  return [...near].filter((x) => contacts.has(x));
}

function pointInPolygon(p: LatLon, poly: LatLon[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.lat > p.lat !== b.lat > p.lat && p.lon < ((b.lon - a.lon) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lon) {
      inside = !inside;
    }
  }
  return inside;
}

export async function inArea(e: QueryEngine, poly: LatLon[], w: Window): Promise<PositionRow[]> {
  const box: Box = {
    minLat: Math.min(...poly.map((p) => p.lat)),
    maxLat: Math.max(...poly.map((p) => p.lat)),
    minLon: Math.min(...poly.map((p) => p.lon)),
    maxLon: Math.max(...poly.map((p) => p.lon)),
  };
  return (await e.positionsInBox(box, w)).filter((p) => pointInPolygon(p, poly));
}

function hexagon(center: LatLon, radius: number): LatLon[] {
  return Array.from({ length: 6 }, (_, i) => {
    const angle = (Math.PI / 3) * i;
    return offsetMeters(center, Math.cos(angle) * radius, Math.sin(angle) * radius);
  });
}

// ---------- paramètres ----------

export interface Params {
  gt: GroundTruth;
  persons: string[];
  member0: string;
  member1: string;
  relay: string;
  /** Rendez-vous de référence : le premier où le membre 0 est présent avec au moins 4 autres. */
  meeting: Meeting;
}

export function buildParams(gt: GroundTruth, identifiers: { msisdn: string; kind: string }[]): Params {
  const excluded = new Set([...gt.network.members, gt.network.relay, gt.phoneChange.newMsisdn]);
  const persons = identifiers.filter((r) => r.kind === 'person' && !excluded.has(r.msisdn)).map((r) => r.msisdn);
  const [member0, member1] = gt.network.members as [string, string];
  const meeting = gt.network.meetings.find((m) => m.attendees.includes(member0) && m.attendees.length >= 5);
  if (meeting === undefined) throw new Error('Aucun rendez-vous de référence dans la vérité de terrain');
  return { gt, persons, member0, member1, relay: gt.network.relay, meeting };
}

// ---------- mesure ----------

function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function fingerprint(ids: Iterable<string>): string {
  return fnv1a([...ids].sort().join('\n'));
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

export interface Case<T> {
  run: () => Promise<T>;
  /** Contrôle de justesse, quand la vérité de terrain permet d'en faire un pour ce cas. */
  check?: (result: T) => boolean;
}

export async function measure<T>(
  query: string,
  label: string,
  cases: Case<T>[],
  summarize: (result: T) => { count: number; hash: string },
  budgetMs: number,
): Promise<Measure> {
  const m: Measure = { query, label, runs: 0, ms: [], p50: null, p95: null, max: null, counts: [], hashes: [], correct: null, notes: [] };
  const started = performance.now();
  deadline = started + budgetMs;
  try {
    await cases[0]!.run(); // chauffe, non chronométrée
    probe?.();
    for (const c of cases) {
      const t0 = performance.now();
      const result = await c.run();
      m.ms.push(performance.now() - t0);
      const st = probe?.() ?? null;
      if (st !== null) (m.stats ??= []).push(st);
      const s = summarize(result);
      m.counts.push(s.count);
      m.hashes.push(s.hash);
      if (c.check !== undefined) m.correct = (m.correct ?? true) && c.check(result);
      if (performance.now() - started > budgetMs && m.ms.length < cases.length) {
        m.notes.push(`budget de ${budgetMs / 1000} s dépassé : ${m.ms.length} cas sur ${cases.length}`);
        break;
      }
    }
  } catch (err) {
    if (err instanceof BudgetExceeded) m.notes.push(`budget de ${budgetMs / 1000} s dépassé pendant un cas : ${m.ms.length} cas sur ${cases.length}`);
    else m.error = err instanceof Error ? err.message : String(err);
  } finally {
    deadline = Infinity;
  }
  const sorted = [...m.ms].sort((a, b) => a - b);
  m.runs = sorted.length;
  m.p50 = percentile(sorted, 0.5);
  m.p95 = percentile(sorted, 0.95);
  m.max = sorted.at(-1) ?? null;
  return m;
}

// ---------- définition des cas Q1 à Q8 ----------

/** Les trois parcours de Q1 à Q3, exécutés soit par l'algorithme commun, soit par le noyau d'un moteur. */
interface GraphAlgorithms {
  neighborhood(start: string, depth: number, w: Window): Promise<Set<string>>;
  commonNeighbors(a: string, b: string, w: Window): Promise<string[]>;
  shortestPath(a: string, b: string, maxDepth: number, w: Window): Promise<string[] | null>;
}

function sharedAlgorithms(e: Pick<GraphEngine, 'expand'>): GraphAlgorithms {
  return {
    neighborhood: (s, d, w) => neighborhood(e, s, d, w),
    commonNeighbors: (a, b, w) => commonNeighbors(e, a, b, w),
    shortestPath: (a, b, m, w) => shortestPath(e, a, b, m, w),
  };
}

function kernelAlgorithms(k: GraphKernel): GraphAlgorithms {
  return {
    neighborhood: async (s, d, w) => k.neighborhood(s, d, w),
    commonNeighbors: async (a, b, w) => k.commonNeighbors(a, b, w),
    shortestPath: async (a, b, m, w) => k.shortestPath(a, b, m, w),
  };
}

/** Paramètres de Q1 à Q3, tirés dans cet ordre : la suite des tirages est celle des bancs P0. */
interface GraphCases {
  pairs: [string, string][];
  starts: string[];
  q3Pairs: [string, string][];
}

function drawGraphCases(p: Params, n: number, rng: () => number): GraphCases {
  const randomPersons = (k: number) => Array.from({ length: k }, () => pick(rng, p.persons));
  const pairs: [string, string][] = [[p.member0, p.member1], ...randomPersons(n - 1).map((a) => [a, pick(rng, p.persons)] as [string, string])];
  const starts = [p.member0, ...randomPersons(n - 1)];
  const q3Pairs: [string, string][] = [[p.member0, p.member1], ...randomPersons(Math.min(n, 5) - 1).map((a) => [a, pick(rng, p.persons)] as [string, string])];
  return { pairs, starts, q3Pairs };
}

const ids = (r: Iterable<string>) => {
  const arr = [...r];
  return { count: arr.length, hash: fingerprint(arr) };
};

type Add = (m: Promise<Measure>) => Promise<void>;

function adder(out: Measure[], log: (s: string) => void, variant?: 'noyau'): Add {
  return async (pending) => {
    const r = await pending;
    if (variant !== undefined) r.variant = variant;
    const tag = variant === undefined ? '' : ` [${variant}]`;
    log(`${r.query} ${r.label}${tag} : p50 ${r.p50?.toFixed(1)} ms, p95 ${r.p95?.toFixed(1)} ms, juste : ${r.correct}${r.error ? `, erreur : ${r.error}` : ''}`);
    out.push(r);
  };
}

async function graphQueries(algo: GraphAlgorithms, p: Params, c: GraphCases, budgetMs: number, add: Add): Promise<void> {
  const { gt, meeting } = p;
  const around = (m: Meeting, days: number): Window => [m.date - days * DAY_MS, m.date + days * DAY_MS];
  const invitedAround = (w: Window) =>
    new Set(gt.network.meetings.filter((m) => m.date >= w[0] && m.date <= w[1]).flatMap((m) => [...m.attendees, ...m.absent]));

  // Q1 : voisins communs.
  await add(
    measure(
      'Q1',
      'voisins communs (toute la période)',
      c.pairs.map(([a, b], i) => ({
        run: () => algo.commonNeighbors(a, b, ALL_TIME),
        check: i === 0 ? (r: string[]) => r.includes(p.relay) : undefined,
      })),
      ids,
      budgetMs,
    ),
  );

  // Q2 : voisins à 2 et 3 sauts dans une fenêtre de 30 jours.
  const q2Window = around(meeting, 15);
  for (const depth of [2, 3]) {
    const expected = [...invitedAround(q2Window)].filter((x) => x !== p.member0);
    await add(
      measure(
        'Q2',
        `${depth} sauts, fenêtre de 30 jours`,
        c.starts.map((s, i) => ({
          run: () => algo.neighborhood(s, depth, q2Window),
          check: i === 0 ? (r: Set<string>) => expected.every((x) => r.has(x)) : undefined,
        })),
        ids,
        budgetMs,
      ),
    );
  }

  // Q2, cas du seuil de référence : 2 sauts sur toute la période (5 M d'événements), mêmes départs.
  {
    const everInvited = new Set(gt.network.meetings.flatMap((m) => [...m.attendees, ...m.absent]));
    everInvited.delete(p.member0);
    await add(
      measure(
        'Q2',
        '2 sauts, toute la période',
        c.starts.map((s, i) => ({
          run: () => algo.neighborhood(s, 2, ALL_TIME),
          check: i === 0 ? (r: Set<string>) => [...everInvited].every((x) => r.has(x)) : undefined,
        })),
        ids,
        budgetMs,
      ),
    );
  }

  // Q3 : plus court chemin (4 sauts au plus). Les membres ne s'appellent jamais directement : 2 sauts attendus.
  await add(
    measure(
      'Q3',
      'plus court chemin, 4 sauts au plus',
      c.q3Pairs.map(([a, b], i) => ({
        run: () => algo.shortestPath(a, b, 4, ALL_TIME),
        check: i === 0 ? (r: string[] | null) => r !== null && r.length === 3 : undefined,
      })),
      (r) => ({ count: r === null ? -1 : r.length - 1, hash: r === null ? 'aucun' : String(r.length - 1) }),
      budgetMs,
    ),
  );

  // Q2, pire cas : départ d'un numéro de service (nœud très connecté), 2 sauts sur toute la période.
  // Aucun fait de la vérité de terrain ne s'y rapporte : la justesse se vérifie par empreinte entre moteurs.
  await add(
    measure(
      'Q2',
      '2 sauts depuis un numéro de service, toute la période',
      gt.services.slice(0, Math.min(c.starts.length, gt.services.length)).map((s) => ({ run: () => algo.neighborhood(s, 2, ALL_TIME) })),
      ids,
      budgetMs,
    ),
  );
}

/** Suite « graph » : Q1 à Q3 par l'algorithme commun, puis par le noyau du moteur s'il en a un. */
export async function runGraphQueries(e: GraphEngine, p: Params, n: number, budgetMs: number, log: (s: string) => void): Promise<Measure[]> {
  const rng = createRng(p.gt.network.relay, 'bench-params');
  const cases = drawGraphCases(p, n, rng);
  const out: Measure[] = [];
  await graphQueries(sharedAlgorithms(e), p, cases, budgetMs, adder(out, log));
  if (e.kernel !== undefined) await graphQueries(kernelAlgorithms(e.kernel), p, cases, budgetMs, adder(out, log, 'noyau'));
  await coldShortestPath(e, cases, budgetMs, adder(out, log), log);
  return out;
}

/**
 * Q3 à froid : la base est fermée puis rouverte avant chaque cas (caches du moteur vides), sans chauffe.
 * Seulement pour les moteurs qui savent se rouvrir ; le cache de pages du système reste chaud.
 */
async function coldShortestPath(e: GraphEngine, c: GraphCases, budgetMs: number, add: (m: Promise<Measure>) => Promise<void>, log: (t: string) => void = () => {}): Promise<void> {
  const reopen = (e as { reopen?: (onStep?: (s: string) => void) => Promise<void> }).reopen;
  if (reopen === undefined) return;
  const algo = sharedAlgorithms(e);
  const m: Measure = { query: 'Q3', label: 'plus court chemin, 4 sauts au plus, à froid (base rouverte avant chaque cas)', runs: 0, ms: [], p50: null, p95: null, max: null, counts: [], hashes: [], correct: null, notes: [] };
  const started = performance.now();
  // Chien de garde : une étape de plus de 60 s est signalée, avec l'état du moteur (blocage de Firefox
  // observé ici, cause à établir).
  let step = '';
  let since = performance.now();
  const probe = (e as { probe?: () => Promise<string> }).probe;
  const dog = setInterval(() => {
    const idle = (performance.now() - since) / 1000;
    if (idle < 60) return;
    log(`  SONDE Q3 à froid : « ${step} » sans réponse depuis ${idle.toFixed(0)} s`);
    if (probe !== undefined) void Promise.race([probe.call(e), new Promise<string>((r) => setTimeout(() => r('sans réponse en 10 s'), 10_000))]).then((t) => log(`  SONDE moteur : ${t}`), (err) => log(`  SONDE moteur : ${String(err)}`));
  }, 30_000);
  const at = (what: string) => {
    step = what;
    since = performance.now();
  };
  let k = 0;
  try {
  for (const [a, b] of c.q3Pairs) {
    const r0 = performance.now();
    await reopen.call(e, (s) => at(`${s} ${k}`));
    log(`  Q3 à froid, cas ${k} : base rouverte en ${(performance.now() - r0).toFixed(0)} ms`);
    at(`chemin ${k}`);
    k++;
    const t0 = performance.now();
    const r = await algo.shortestPath(a, b, 4, ALL_TIME);
    m.ms.push(performance.now() - t0);
    m.counts.push(r === null ? -1 : r.length - 1);
    m.hashes.push(r === null ? 'aucun' : String(r.length - 1));
    if (performance.now() - started > budgetMs) {
      m.notes.push(`budget de ${budgetMs / 1000} s dépassé : ${m.ms.length} cas sur ${c.q3Pairs.length}`);
      break;
    }
  }
  } finally {
    clearInterval(dog);
  }
  const sorted = [...m.ms].sort((x, y) => x - y);
  m.runs = sorted.length;
  m.p50 = percentile(sorted, 0.5);
  m.p95 = percentile(sorted, 0.95);
  m.max = sorted.at(-1) ?? null;
  await add(Promise.resolve(m));
}

export async function runQueries(e: QueryEngine, p: Params, n: number, budgetMs: number, log: (s: string) => void): Promise<Measure[]> {
  const take = (e as { takeStats?: () => Record<string, number> | null }).takeStats;
  probe = take === undefined ? null : () => take.call(e);
  try {
    return await runQueries_(e, p, n, budgetMs, log);
  } finally {
    probe = null;
  }
}

async function runQueries_(e: QueryEngine, p: Params, n: number, budgetMs: number, log: (s: string) => void): Promise<Measure[]> {
  const rng = createRng(p.gt.network.relay, 'bench-params');
  const cases = drawGraphCases(p, n, rng);
  const randomPersons = (k: number) => Array.from({ length: k }, () => pick(rng, p.persons));
  const { gt } = p;
  const at = (m: Meeting, h0: number, h1: number): Window => [m.date + (h0 - 21) * HOUR_MS, m.date + (h1 - 21) * HOUR_MS];
  const meetings = gt.network.meetings.slice(0, Math.min(n, gt.network.meetings.length));
  const positionIds = (r: PositionRow[]) => ids(r.map((x) => x.id));
  const out: Measure[] = [];
  const add = adder(out, log);

  await graphQueries(sharedAlgorithms(e), p, cases, budgetMs, add);

  // Q4 : co-présence à 500 m entre 22 h et 23 h, et contact avec le relais dans la semaine.
  await add(
    measure(
      'Q4',
      'co-présence 500 m, 22 h-23 h, contact avec B sur 7 jours',
      meetings.map((m) => {
        const a = m.attendees[0]!;
        const expected = m.attendees.filter((x) => x !== a);
        return {
          run: () => coPresence(e, a, at(m, 22, 23), 500, p.relay, [m.date - 7 * DAY_MS, m.date + DAY_MS]),
          check: (r: string[]) => r.length === expected.length && expected.every((x) => r.includes(x)),
        };
      }),
      ids,
      budgetMs,
    ),
  );

  // Q5 : tout ce qui s'est passé dans un hexagone de 1 km autour du lieu, de 21 h à 23 h 30.
  await add(
    measure(
      'Q5',
      'hexagone de 1 km, créneau de 2 h 30',
      meetings.map((m) => ({
        run: () => inArea(e, hexagon(MEETING_SPOT, 1000), at(m, 21, 23.5)),
        check: (r: PositionRow[]) => m.attendees.every((x) => r.some((pos) => pos.msisdn === x)),
      })),
      positionIds,
      budgetMs,
    ),
  );

  // Q6 : histogramme d'activité par heure et par jour.
  await add(
    measure(
      'Q6',
      'histogramme par heure et par jour',
      [p.member0, ...randomPersons(n - 1)].map((s) => ({
        run: () => e.histogram(s, PERIOD_START),
        check: (h: { byHour: number[]; byDay: number[] }) =>
          h.byHour.reduce((x, y) => x + y, 0) === h.byDay.reduce((x, y) => x + y, 0),
      })),
      (h) => ({ count: h.byHour.reduce((x, y) => x + y, 0), hash: fnv1a(h.byHour.join(',') + '|' + h.byDay.join(',')) }),
      budgetMs,
    ),
  );

  // Q7 (P0, plein texte seulement) : messages du vocabulaire rendez-vous/logistique, émis par les voisins
  // à 2 sauts du membre 0 dans les 30 jours précédant un rendez-vous.
  const networkMessages = new Set(gt.network.messageIds);
  await add(
    measure(
      'Q7',
      'plein texte, voisins à 2 sauts, 30 jours (sans vecteurs)',
      meetings.map((m) => {
        const w: Window = [m.date - 30 * DAY_MS, m.date];
        return {
          run: async () => {
            const senders = await neighborhood(e, p.member0, 2, w);
            senders.add(p.member0);
            return e.messagesMatching(TERMS, [...senders], w);
          },
          check: (r: string[]) => r.some((id) => networkMessages.has(id)),
        };
      }),
      ids,
      budgetMs,
    ),
  );

  // Q8 : fenêtre d'affichage 2D (2 km × 2 km), sans contrainte de temps.
  const attendeesEver = new Set(gt.network.meetings.flatMap((m) => m.attendees));
  const views = [MEETING_SPOT, ...Array.from({ length: n - 1 }, () => jitter(rng, URBAN_CENTERS[randInt(rng, URBAN_CENTERS.length)]!.center, 3000))];
  await add(
    measure(
      'Q8',
      'rectangle de 2 km × 2 km, toute la période',
      views.map((v, i) => ({
        run: () => e.positionsInBox(boxAround(v, 1000), null),
        check: i === 0 ? (r: PositionRow[]) => [...attendeesEver].every((x) => r.some((pos) => pos.msisdn === x)) : undefined,
      })),
      positionIds,
      budgetMs,
    ),
  );

  // Q8 paginé : la même fenêtre, limitée à ce qu'une vue affiche. L'ordre est libre, donc seule la taille
  // du résultat est comparée entre moteurs.
  await add(
    measure(
      'Q8',
      `rectangle de 2 km × 2 km, ${VIEWPORT_LIMIT} premiers résultats`,
      views.map((v) => ({
        run: () => e.positionsInBox(boxAround(v, 1000), null, VIEWPORT_LIMIT),
        check: (r: PositionRow[]) => r.length <= VIEWPORT_LIMIT,
      })),
      (r) => ({ count: r.length, hash: String(r.length) }),
      budgetMs,
    ),
  );

  if (e.kernel !== undefined) await graphQueries(kernelAlgorithms(e.kernel), p, cases, budgetMs, adder(out, log, 'noyau'));
  await coldShortestPath(e, cases, budgetMs, adder(out, log), log);
  return out;
}
