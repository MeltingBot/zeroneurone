// Base de référence des tests de format : arêtes et documents, les quatre sortes d'index, plusieurs
// segments, masques (retouches et suppressions vidées) et un journal non vide. Sert à figer une base
// par format (tests/fixtures/format-<n>/, écrites par make-fixture.ts) et à vérifier qu'elle se relit.
// Depuis le format 4 : index sur expression, index par clé et pliage sans les majuscules ; depuis le 5 :
// index de morceaux de mots ; depuis le 6 : index de mots ; depuis le 7 : index géographique ; depuis le 8 : intervalles sur expression (`since`).

import { createRng, randInt } from '../../generator/rng';
import { DEFAULT_EDGE_FIELDS, Engine, type Doc, type EngineOptions } from '../../src/engine';
import type { Dir } from '../../src/storage/fs';
import { FORMAT_VERSION } from '../../src/storage/manifest';

export const FIXTURE_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 53 + 3) & 0xff);
export const FIXTURE_OPTS: EngineOptions = { blockBytes: 1024, deltaMaxRows: 1000, maxSegments: 4 };
const T0 = 1_700_000_000_000;
const DAY = 86_400_000;

export async function buildBase(dir: Dir, key: Uint8Array | null, opts: EngineOptions = {}): Promise<void> {
  const rng = createRng('fixture', 'base');
  const db = await Engine.open(dir, { ...FIXTURE_OPTS, ...opts, key });
  await db.ensureCollection('liens', { edges: DEFAULT_EDGE_FIELDS });
  await db.ensureIndex('liens', 'type');
  await db.ensureIntervalIndex('liens', 'quand', { start: 'at' });
  const edge = (i: number): Doc => ({ id: `e${String(i).padStart(3, '0')}`, from: `n${randInt(rng, 25)}`, to: `n${randInt(rng, 25)}`, ...(i % 9 === 0 ? {} : { at: T0 + 1000 * randInt(rng, 300) }), type: ['appel', 'sms'][randInt(rng, 2)]! });
  const l = await db.bulkLoad('liens', { edges: DEFAULT_EDGE_FIELDS });
  await l.add([...Array.from({ length: 120 }, (_, i) => edge(i)), { id: 'e-1938', from: 'n1', to: 'n2', at: -1_000_000_000_000, type: 'appel' }, { id: 'e-2128', from: 'n2', to: 'n3', at: 5_000_000_000_000, type: 'sms' }]);
  await l.commit();
  await db.putMany('liens', Array.from({ length: 20 }, (_, i) => edge(5 * i)));
  await db.deleteMany('liens', ['e001', 'e002', 'e050']);
  await db.flush();
  await db.ensureCollection('fiches');
  await db.ensureIndex('fiches', 'nom', { fold: true });
  await db.ensurePointIndex('fiches', 'canevas', { x: 'pos.x', y: 'pos.y' });
  await db.ensureIntervalIndex('fiches', 'periode', { start: 'debut', end: 'fin' });
  await db.ensureTextIndex('fiches', 'texte', ['nom', 'notes']);
  // Format 4
  await db.ensureIndex('fiches', 'debut', { fallback: ['fin'], cast: ['instant'] });
  await db.ensureIndex('fiches', 'props', { pick: { fold: 'case', take: 'v' }, keyed: 'k', fold: 'case', cast: ['text'] });
  await db.ensureIndex('fiches', 'props', { pick: { fold: 'case', take: 'v' }, keyed: 'k', cast: ['number'] });
  // Format 5
  await db.ensureNgramIndex('fiches', 'nom', { fold: 'case' });
  // Format 6
  await db.ensureNgramIndex('fiches', 'notes', { fold: true });
  await db.ensureWordIndex('fiches', 'notes');
  // Format 7
  await db.ensureGeoIndex('fiches', 'geo', { fallback: ['zone.centre'] });
  // Format 8
  await db.ensureIntervalIndex('fiches', 'jalons', { start: 'quand', end: 'fin', each: 'jalons', cast: ['instant'] });
  // Format 11
  await db.ensureVectorIndex('fiches', 'sens', { path: 'vec', dims: 8 });
  const fiche = (i: number): Doc => ({
    id: `f${String(i).padStart(3, '0')}`,
    nom: ['Émilie Dupont', 'Zoé Durand', 'Société Marseille', 'Ötzi'][randInt(rng, 4)]!,
    notes: `relevé ${randInt(rng, 20)}, véhicule`,
    pos: { x: randInt(rng, 400) - 200, y: randInt(rng, 400) - 200 },
    ...(i % 7 === 0 ? {} : { debut: T0 + DAY * randInt(rng, 60), fin: T0 + DAY * (60 + randInt(rng, 60)) }),
    tags: ['a', 'b', 'c'].slice(0, 1 + randInt(rng, 3)),
    // Un point, une zone (son centre par le repli) ou une liste de points ; calculés depuis i (la suite
    // aléatoire n'est pas décalée)
    ...(i % 3 === 0
      ? { geo: { lat: 45 + (i % 10) / 100, lng: 4 + (i % 7) / 100 } }
      : i % 3 === 1
        ? { zone: { centre: { lat: 45 + (i % 9) / 100, lng: 4.05 } } }
        : { geo: [{ lat: 0, lng: 179.99 }, { lat: 45.02, lng: 4 + (i % 5) / 100 }] }),
    // Jalons datés en texte, plusieurs par fiche ; calculés depuis i
    jalons: Array.from({ length: i % 3 }, (_, k) => ({ quand: new Date(T0 + DAY * (i + 10 * k)).toISOString(), ...(k === 1 ? { fin: new Date(T0 + DAY * (i + 10 * k + 5)).toISOString() } : {}) })),
    props: [
      { k: ['Ville', 'ville', 'VILLE'][randInt(rng, 3)]!, v: ['Marseille', 'marseille', 'Évry', 'evry'][randInt(rng, 4)]! },
      { k: 'Score', v: [randInt(rng, 20), String(randInt(rng, 20))][randInt(rng, 2)]! },
    ],
    // Un vecteur calculé depuis i (f000 : nul, donc hors de l'index)
    vec: Array.from({ length: 8 }, (_, k) => Math.round(1000 * Math.sin(i * (k + 1))) / 1000),
  });
  await db.putMany('fiches', Array.from({ length: 80 }, (_, i) => fiche(i)));
  await db.flush();
  await db.putMany('fiches', [...Array.from({ length: 10 }, (_, i) => fiche(3 * i)), { id: 'sans-corps-utile', nom: 'X' }]); // dans le journal
  await db.deleteMany('fiches', ['f004']);
  db.close();
}

const ids = (docs: Doc[]) => docs.map((d) => d.id);

const T = (n: number) => T0 + DAY * n;

/**
 * Résultats de toutes les requêtes publiques sur la base de référence (ordres non garantis triés) ;
 * `format` : celui de la base figée lue (les requêtes des formats suivants n'y sont pas).
 */
export async function queryAll(db: Engine, format = FORMAT_VERSION): Promise<Record<string, unknown>> {
  const all = async (e: Parameters<Engine['query']>[1]) => (await db.query('fiches', e, { limit: 10_000 })).ids;
  const since4 =
    format < 4
      ? {}
      : {
          queryExpr: await all({ path: 'debut', fallback: ['fin'], cast: 'instant', op: 'lt', value: T(20) }),
          queryKeyedText: await all({ path: 'props', pick: { field: 'k', equals: 'ville', fold: 'case', take: 'v' }, cast: 'text', op: 'eq', value: 'MARSEILLE', fold: 'case' }),
          queryKeyedNumber: await all({ path: 'props', pick: { field: 'k', equals: 'score', fold: 'case', take: 'v' }, cast: 'number', op: 'gte', value: 15 }),
        };
  const since5 =
    format < 5
      ? {}
      : {
          queryNgramContains: await all({ path: 'nom', op: 'contains', value: 'DUPON', fold: 'case' }),
          queryNgramEnds: await all({ path: 'nom', op: 'ends', value: 'lle' }),
        };
  const since6 =
    format < 6
      ? {}
      : {
          queryFuzzyWords: await all({ path: 'notes', op: 'fuzzy', value: 'releve vehicle' }),
          queryFuzzyShort: await all({ path: 'notes', op: 'fuzzy', value: 'rel 1' }),
        };
  const since7 =
    format < 7
      ? {}
      : {
          queryNear: await all({ path: 'geo', fallback: ['zone.centre'], op: 'near', value: [45.03, 4.03, 3] }),
          queryNearAntimeridian: await all({ path: 'geo', fallback: ['zone.centre'], op: 'near', value: [0, -179.99, 5] }),
        };
  const since8 =
    format < 8
      ? {}
      : {
          inWindowJalons: ids((await db.inWindow('fiches', 'jalons', [T0 + DAY * 20, T0 + DAY * 30], { limit: 1000 })).docs).sort(),
        };
  const since11 =
    format < 11
      ? {}
      : {
          similar: await db.similar('fiches', 'sens', [1, 0.5, 0, -0.5, -1, 0, 0.5, 1], { k: 5 }),
          similarAmong: (await db.similar('fiches', 'sens', [0, 1, 0, 1, 0, 1, 0, 1], { k: 3, among: ['f001', 'f002', 'f003', 'f004', 'f005', 'f006'] })).ids,
        };
  return {
    ...since4,
    ...since5,
    ...since6,
    ...since7,
    ...since8,
    ...since11,
    get: await db.getMany('liens', ['e000', 'e001', 'e005', 'e009', 'e119', 'e-1938', 'e-2128', 'absent']),
    getFiches: await db.getMany('fiches', ['f000', 'f003', 'f004', 'f079', 'sans-corps-utile']),
    find: ids((await db.find('liens', { where: { type: 'sms' } })).docs),
    findFold: ids((await db.find('fiches', { where: { nom: 'emilie dupont' } })).docs),
    inWindow: ids((await db.inWindow('liens', 'quand', [T0 + 50_000, T0 + 150_000])).docs),
    avant1970: (await db.adjacent('liens', ['n1'], [-2e12, 0])).map((p) => p.join('>')).sort(),
    apres2106: ids((await db.inWindow('liens', 'quand', [4e12, 6e12])).docs),
    inWindowFiches: ids((await db.inWindow('fiches', 'periode', [T0 + DAY * 30, T0 + DAY * 40])).docs),
    inBox: ids((await db.inBox('fiches', 'canevas', { minX: -100, minY: -100, maxX: 100, maxY: 100 })).docs).sort(),
    search: ids((await db.search('fiches', 'texte', 'vehicule rel')).docs),
    adjacent: (await db.adjacent('liens', ['n1', 'n2'])).map((p) => p.join('>')).sort(),
    neighbors: (await db.neighbors('liens', 'n3', { depth: 2 })).sort(),
    path: await db.path('liens', 'n4', 'n20'),
  };
}
