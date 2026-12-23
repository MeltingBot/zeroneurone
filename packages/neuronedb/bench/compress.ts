// Banc figé : il ne tourne plus sur le moteur actuel. Écrit pour décider du format 9 (blocs compressés,
// adopté le 2026-11-09, DESIGN décision 18), il relit les blocs au format scellé 2, que le moteur n'écrit
// ni ne lit plus. Ses résultats restent dans bench/results/2026-11-09-compress-*.json (les jeux d'appels
// y portent leurs noms actuels, renommés le 2026-12-14 sans nouvelle mesure).
//
// Banc de mesure : compresser chaque bloc avant de le sceller (piste d'un format 9, non implémentée).
// Le vrai moteur (src/engine.ts, MemoryDir) produit les fichiers ; on relit leur clair (base sans clé :
// blocs `clair ‖ crc`, ouverts par openFile(CHECKSUM)) et on mesure, fichier par fichier :
//   - tailles : clair, chiffré seul (AES-GCM, +28 o par bloc), compressé puis chiffré (par bloc de
//     64 Kio, CompressionStream deflate-raw / deflate / gzip, niveau par défaut ; zlib de Node à part) ;
//   - coût en lecture d'un bloc à froid (hors cache, données en mémoire : pas d'E/S) : déchiffrer seul
//     contre déchiffrer puis décompresser (DecompressionStream) ;
//   - getMany de 2000 documents au hasard : temps réel du moteur (base claire et chiffrée), blocs
//     touchés (relevés dans BlockCache.loadPart), puis rejeu de ces mêmes blocs, paquet par paquet
//     comme loadPart, avec et sans décompression ;
//   - coût en écriture : sceller tous les fichiers d'un segment, avec ou sans compression.
// Optionnel (--chromium) : la même mesure de lecture dans Chromium (Playwright, profil temporaire),
// dans un Worker, sur les blocs touchés par le getMany.
//
// npx tsx bench/compress.ts [--docs 500000] [--calls 500000] [--rounds 3] [--corpora a,b] [--chromium | --browser-only] [--label x]
// (--browser-only : seulement la mesure dans Chromium, sur le premier getMany de chaque corpus ; résultats
// du 2026-11-09 : NODE_OPTIONS=--max-old-space-size=12288, un passage Node puis un passage --browser-only.)
// Écrit bench/results/<date>-compress-node[-label].json (et -chromium si demandé). Rien sur le disque
// hors de ces fichiers de résultats : bases en mémoire, blocs envoyés au navigateur par page.route.

import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { Engine } from '../src/engine';
import { MemoryDir } from '../src/storage/fs';
import { Manifest } from '../src/storage/manifest';
import { BlockCache } from '../src/storage/cache';
import { blockAad, openFile } from '../src/crypto/blocks';
import { aesGcm, CHECKSUM, type BlockCipher } from '../src/crypto/cipher';
import { DEFAULT_EDGE_FIELDS } from '../src/shared';
import { indexFileNames, FILE_ROLES, type SegmentMeta, type SegmentIndexFiles } from '../src/storage/segment';
import { createRng, randInt, type Rng } from '../generator/rng';

const { values } = parseArgs({
  options: {
    docs: { type: 'string', default: '500000' },
    calls: { type: 'string', default: '500000' },
    rounds: { type: 'string', default: '3' },
    corpora: { type: 'string', default: 'anfr-seq,anfr-uuid,appels-aretes,appels-elements' },
    chromium: { type: 'boolean', default: false },
    /** Seulement la mesure dans Chromium : bases construites, blocs du premier getMany relevés, sans les mesures Node. */
    'browser-only': { type: 'boolean', default: false },
    label: { type: 'string', default: '' },
  },
});
if (!/^[a-z0-9-]*$/.test(values.label)) throw new Error(`Libellé invalide : ${values.label}`);
const N_DOCS = Number(values.docs);
const N_CALLS = Number(values.calls);
const ROUNDS = Number(values.rounds);
const GET_MANY = 2000;
const BATCH = 10_000;
const SEED = 'compress-2026-11-09';
const KEY = new Uint8Array(32).map((_, i) => (i * 37 + 11) & 0xff);
const root = resolve(import.meta.dirname, '..');
const date = new Date().toISOString().slice(0, 10);
const suffix = values.label === '' ? '' : `-${values.label}`;
const log = (s: string) => process.stdout.write(s + '\n');
const encoder = new TextEncoder();

type Fmt = 'deflate-raw' | 'deflate' | 'gzip' | 'brotli';
/** brotli : accepté par CompressionStream sous Node 24 (hors norme Compression Streams à ce jour ; disponibilité navigateur notée à part). */
const BROTLI = (() => {
  try {
    new CompressionStream('brotli' as CompressionFormat);
    return true;
  } catch {
    return false;
  }
})();
const FORMATS: Fmt[] = ['deflate-raw', 'deflate', 'gzip', ...(BROTLI ? (['brotli'] as Fmt[]) : [])];
const BLOCK = 64 * 1024;
/** Surcoût AES-GCM par bloc (nonce 12 + étiquette 16) et entrée d'une table des positions (u64). */
const AES_OVERHEAD = 28;
const TABLE_ENTRY = 8;

// ---------- compression par flux (API web) ----------

async function drain(readable: ReadableStream<Uint8Array>, expect?: number): Promise<Uint8Array> {
  const r = readable.getReader();
  if (expect !== undefined) {
    const out = new Uint8Array(expect);
    let at = 0;
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      out.set(value, at);
      at += value.length;
    }
    if (at !== expect) throw new Error(`Décompression : ${at} octets au lieu de ${expect}`);
    return out;
  }
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    parts.push(value);
    n += value.length;
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}

function pipe(s: CompressionStream | DecompressionStream, data: Uint8Array, expect?: number): Promise<Uint8Array> {
  const w = s.writable.getWriter();
  // Pas d'attente de l'écriture avant la lecture (contre-pression) ; les rejets sont repris par drain.
  w.write(data as Uint8Array<ArrayBuffer>).catch(() => {});
  w.close().catch(() => {});
  return drain(s.readable as ReadableStream<Uint8Array>, expect);
}
const compress = (fmt: Fmt, data: Uint8Array) => pipe(new CompressionStream(fmt as CompressionFormat), data);
const decompress = (fmt: Fmt, data: Uint8Array, plainLen: number) => pipe(new DecompressionStream(fmt as CompressionFormat), data, plainLen);

// ---------- corpus ----------

interface Corpus {
  name: string;
  csvBytes: number;
  lines: number;
  docs: Record<string, unknown>[];
  edges: boolean;
  /** Index déclarés comme l'import en masse de l'hôte (massImport.ts) : points du canevas, texte du libellé. */
  hostIndexes: boolean;
  note: string;
}

const SPACING = 60;
function grid(i: number, cols: number) {
  return { x: (i % cols) * SPACING, y: Math.floor(i / cols) * SPACING };
}
function uuid(rng: Rng): string {
  const h = Array.from({ length: 32 }, () => randInt(rng, 16).toString(16));
  h[12] = '4';
  h[16] = '89ab'[randInt(rng, 4)]!;
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}
function csvOf(cols: readonly string[], rows: readonly Record<string, string>[]): number {
  let n = Buffer.byteLength(cols.join(';') + '\n');
  for (const r of rows) n += Buffer.byteLength(cols.map((c) => r[c]).join(';') + '\n');
  return n;
}

/** Référentiel des sites radio, façon base ANFR : ~8 lignes (opérateur × système) par support. */
function anfr(n: number, ids: 'seq' | 'uuid'): Corpus {
  const rng = createRng(SEED, 'anfr');
  const idRng = createRng(SEED, 'anfr-ids');
  const syl = ['BEAU', 'MONT', 'VAL', 'SAINT', 'ROCHE', 'FONT', 'VILLE', 'NEUF', 'BOIS', 'CHAMP', 'PRE', 'LA', 'MAR', 'BRES', 'COUR', 'TER', 'GAR', 'LUN', 'VER', 'SOL', 'AUB', 'ROUS', 'MOUL', 'CHAT'];
  const communes = Array.from({ length: 30_000 }, (_, i) => {
    const k = 2 + randInt(rng, 3);
    let s = Array.from({ length: k }, () => syl[randInt(rng, syl.length)]!).join('');
    if (randInt(rng, 4) === 0) s = 'SAINT-' + s;
    if (randInt(rng, 6) === 0) s += '-SUR-' + syl[randInt(rng, syl.length)] + 'ONNE';
    return { nom: s, insee: String(1000 + ((i * 3) % 95000)).padStart(5, '0'), lat: 42.5 + 8.5 * rng(), lng: -4.5 + 12.5 * rng() };
  });
  const voies = ['RUE', 'AVENUE', 'CHEMIN', 'ROUTE', 'BOULEVARD', 'IMPASSE', 'LIEU-DIT', 'PLACE', 'ALLEE'];
  const noms = ['DE LA REPUBLIQUE', 'DU GENERAL DE GAULLE', 'DES CHAMPS', 'DU MOULIN', 'DE LA GARE', 'JEAN JAURES', 'VICTOR HUGO', 'DES ECOLES', 'DU STADE', 'DE LA CROIX', 'DU CHATEAU D EAU', 'DES VIGNES', 'PASTEUR', 'DE L EGLISE', 'DU BOIS', 'DES PINS'];
  const complements = ['ZONE INDUSTRIELLE DES GRANDS PRES', 'LIEU DIT LES GRANDS CHAMPS', 'PARCELLE CADASTRALE SECTION', 'TOIT TERRASSE DE L IMMEUBLE', 'RESERVOIR DU SYNDICAT DES EAUX', 'STADE MUNICIPAL', 'CHEMIN RURAL DIT DE LA CROIX', 'ZONE D ACTIVITES DU MOULIN', 'LIEU DIT LE PLATEAU', 'ANCIENNE CARRIERE'];
  const proprietaires = ['TDF', 'TOTEM FRANCE', 'CELLNEX FRANCE', 'ATC FRANCE', 'ORANGE', 'SFR', 'BOUYGUES TELECOM', 'FREE MOBILE', 'ON TOWER FRANCE', 'VALOCIME', 'HIVORY', 'SNCF RESEAU'];
  const natures = ['Pylône autostable', 'Pylône haubané', 'Mât', 'Château d’eau - réservoir', 'Bâtiment', 'Toit terrasse', 'Clocher - église', 'Pylône treillis', 'Silo', 'Tour hertzienne', 'Ouvrage d’art', 'Phare'];
  const operateurs = ['ORANGE', 'SFR', 'BOUYGUES TELECOM', 'FREE MOBILE'];
  const systemes = ['GSM 900', 'GSM 1800', 'UMTS 900', 'UMTS 2100', 'LTE 700', 'LTE 800', 'LTE 1800', 'LTE 2100', 'LTE 2600', '5G NR 700', '5G NR 2100', '5G NR 3500'];
  const cols = ['sup_id', 'sta_nm_anfr', 'adresse', 'commune', 'code_insee', 'operateur', 'systeme', 'latitude', 'longitude', 'nature_support', 'proprietaire', 'hauteur', 'date_service'];
  const rows: Record<string, string>[] = [];
  /** Dates de mise en service et de dernière modification. */
  const day = () => `20${String(5 + randInt(rng, 21)).padStart(2, '0')}-${String(1 + randInt(rng, 12)).padStart(2, '0')}-${String(1 + randInt(rng, 28)).padStart(2, '0')}`;
  let sup = 0;
  while (rows.length < n) {
    const c = communes[randInt(rng, communes.length)]!;
    const comp = complements[randInt(rng, complements.length)]!;
    const site = {
      sup_id: String(100000 + sup * 7 + randInt(rng, 7)),
      adresse: `${1 + randInt(rng, 250)} ${voies[randInt(rng, voies.length)]} ${noms[randInt(rng, noms.length)]} ${comp}${randInt(rng, 2) === 0 ? ` ${String.fromCharCode(65 + randInt(rng, 26))}${String.fromCharCode(65 + randInt(rng, 26))} ${1 + randInt(rng, 400)}` : ''} ${c.insee.slice(0, 2)}${String(randInt(rng, 1000)).padStart(3, '0')} ${c.nom}`,
      commune: c.nom,
      code_insee: c.insee,
      latitude: (c.lat + (rng() - 0.5) * 0.1).toFixed(6),
      longitude: (c.lng + (rng() - 0.5) * 0.1).toFixed(6),
      nature_support: natures[randInt(rng, natures.length)]!,
      proprietaire: proprietaires[randInt(rng, proprietaires.length)]!,
      hauteur: (8 + rng() * 60).toFixed(2),
    };
    const lines = 1 + randInt(rng, 15);
    for (let k = 0; k < lines && rows.length < n; k++) {
      const op = operateurs[randInt(rng, operateurs.length)]!;
      rows.push({
        ...site,
        sta_nm_anfr: `${c.insee.slice(0, 2)}${String(randInt(rng, 1e8)).padStart(8, '0')}`,
        operateur: op,
        systeme: systemes[randInt(rng, systemes.length)]!,
        date_service: `${day()} / ${day()}`,
      });
    }
    sup++;
  }
  const cols2 = Math.ceil(Math.sqrt(n));
  const docs = rows.map((r, i) => ({
    id: ids === 'seq' ? `anfr#${String(i).padStart(7, '0')}` : uuid(idRng),
    label: `${r.sup_id} ${r.commune}`,
    position: grid(i, cols2),
    kind: 'anfr',
    properties: r,
  }));
  return {
    name: `anfr-${ids}`,
    csvBytes: csvOf(cols, rows),
    lines: rows.length,
    docs,
    edges: false,
    hostIndexes: true,
    note: `${n} lignes simulées, ${sup} supports (1 à 15 lignes chacun, mêmes adresse, commune, INSEE, coordonnées), ${cols.length} colonnes texte, longueur calibrée sur l'import réel (235 o par ligne) ; ids ${ids === 'seq' ? 'séquentiels (anfr#0000000, ordre du CSV)' : 'UUID v4 (massImport sans colonne id)'} ; libellé « sup_id commune » ; index de points du canevas et plein texte du libellé, comme massImport.ts`,
  };
}

interface Call {
  id: string;
  type: string;
  caller: string;
  callee: string;
  ts: number;
  duration: number;
  cell: string;
  imei: string | null;
}
function readCalls(n: number): Call[] {
  const text = readFileSync(join(root, 'data', 'medium', 'calls-0000.ndjson'), 'utf8');
  const out: Call[] = [];
  let at = 0;
  while (out.length < n && at < text.length) {
    const end = text.indexOf('\n', at);
    out.push(JSON.parse(text.slice(at, end < 0 ? text.length : end)) as Call);
    at = end < 0 ? text.length : end + 1;
  }
  return out;
}
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const CALL_COLS = ['id', 'type', 'caller', 'callee', 'date', 'duration', 'cell', 'imei'];
const callRow = (c: Call): Record<string, string> => ({ id: c.id, type: c.type, caller: c.caller, callee: c.callee, date: iso(c.ts), duration: String(c.duration), cell: c.cell, imei: c.imei ?? '' });

function appelsAretes(calls: Call[]): Corpus {
  return {
    name: 'appels-aretes',
    csvBytes: csvOf(CALL_COLS, calls.map(callRow)),
    lines: calls.length,
    docs: calls.map((c) => ({ id: c.id, from: c.caller, to: c.callee, at: c.ts, type: c.type, duration: c.duration, cell: c.cell, imei: c.imei })),
    edges: true,
    hostIndexes: false,
    note: `${calls.length} appels de data/medium (générateur du dépôt), collection d'arêtes (from, to, at) comme bench/engines/neuronedb.ts ; corps = type, duration, cell, imei ; CSV équivalent avec la date en texte (AAAA-MM-JJ hh:mm:ss)`,
  };
}

function appelsElements(calls: Call[]): Corpus {
  const idRng = createRng(SEED, 'fad-ids');
  const cols = Math.ceil(Math.sqrt(calls.length));
  return {
    name: 'appels-elements',
    csvBytes: csvOf(CALL_COLS, calls.map(callRow)),
    lines: calls.length,
    docs: calls.map((c, i) => ({ id: uuid(idRng), label: `${c.caller} ${c.callee}`, position: grid(i, cols), kind: 'appel', properties: callRow(c) })),
    edges: false,
    hostIndexes: true,
    note: `${calls.length} appels de data/medium importés comme éléments de l'hôte (massImport.ts : UUID, propriétés texte = colonnes du CSV, libellé « appelant appelé », index de points et plein texte)`,
  };
}

// ---------- base ----------

const COLL = 'c';

async function build(corpus: Corpus, key: Uint8Array | null): Promise<{ dir: MemoryDir; commitMs: number; loadMs: number }> {
  const dir = new MemoryDir();
  const db = await Engine.open(dir, key === null ? {} : { key });
  if (corpus.hostIndexes) {
    await db.ensureCollection(COLL);
    await db.ensurePointIndex(COLL, 'canvas', { x: 'position.x', y: 'position.y' });
    await db.ensureTextIndex(COLL, 'text', ['label']);
  }
  const t0 = performance.now();
  const load = await db.bulkLoad(COLL, corpus.edges ? { edges: DEFAULT_EDGE_FIELDS } : {});
  for (let i = 0; i < corpus.docs.length; i += BATCH) await load.add(corpus.docs.slice(i, i + BATCH) as never);
  const t1 = performance.now();
  await load.commit();
  const commitMs = performance.now() - t1;
  db.close();
  return { dir, commitMs, loadMs: t1 - t0 };
}

type Bucket = 'corps' | 'structure' | 'index';
interface FileInfo {
  name: string;
  bucket: Bucket;
  role: string;
}

async function filesOf(dir: MemoryDir): Promise<{ files: FileInfo[]; blockBytes: number }> {
  const m = await Manifest.open<{ blockBytes: number; collections: Record<string, { segments: SegmentMeta[] }> }>(dir, null);
  if (m === null) throw new Error('Manifeste absent');
  const files: FileInfo[] = [];
  for (const c of Object.values(m.body.collections)) {
    for (const seg of c.segments) {
      for (const role of FILE_ROLES) files.push({ name: seg.files[role], bucket: role === 'bodyBytes' || role === 'bodyOffsets' ? 'corps' : 'structure', role });
      for (const [key, f] of Object.entries(seg.indexes ?? {}) as [string, SegmentIndexFiles][]) {
        const names = indexFileNames(f);
        const roles = 'kind' in f && f.kind === 'point' ? ['pts', 'pos', 'bounds'] : 'kind' in f && f.kind === 'ngram' ? ['grams.bytes', 'grams.offsets', 'grams.fence', 'starts', 'postings'] : ['bytes', 'offsets', 'fence'];
        names.forEach((name, i) => files.push({ name, bucket: 'index', role: `${key}/${roles[i]}` }));
      }
    }
  }
  return { files, blockBytes: m.body.blockBytes };
}

function blocksOf(plain: Uint8Array, size = BLOCK): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < plain.length; at += size) out.push(plain.subarray(at, Math.min(plain.length, at + size)));
  if (out.length === 0) out.push(plain.subarray(0, 0));
  return out;
}

// ---------- statistiques ----------

function summary(xs: number[]): { n: number; meanUs: number; medianUs: number; p95Us: number } {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
  const r = (x: number) => Math.round(x * 1000 * 10) / 10;
  return { n: s.length, meanUs: r(s.reduce((a, b) => a + b, 0) / Math.max(1, s.length)), medianUs: r(q(0.5)), p95Us: r(q(0.95)) };
}
const mb = (b: number) => Math.round((b / 1e6) * 100) / 100;
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

// ---------- mesures sur un corpus ----------

interface Touched {
  /** Paquets de loadPart, dans l'ordre : (fichier, bloc). */
  parts: { name: string; block: number }[][];
}

/** Relève les paquets de blocs lus par le cache pendant `fn` (enveloppe BlockCache.loadPart, sans toucher src/). */
async function recordLoads<T>(fn: () => Promise<T>): Promise<{ value: T; touched: Touched }> {
  const proto = BlockCache.prototype as unknown as { loadPart: (part: { src: { aadId: string }; block: number }[]) => Promise<void> };
  const original = proto.loadPart;
  const touched: Touched = { parts: [] };
  proto.loadPart = function (part) {
    touched.parts.push(part.map((m) => ({ name: m.src.aadId, block: m.block })));
    return original.call(this, part as never);
  };
  try {
    return { value: await fn(), touched };
  } finally {
    proto.loadPart = original;
  }
}

async function getManyRounds(dir: MemoryDir, key: Uint8Array | null, ids: string[], record: boolean, rounds_ = ROUNDS) {
  const rng = createRng(SEED, 'getMany');
  const rounds: { coldMs: number; warmMs: number; blocksRead: number; hits: number; decryptMs: number; touched?: Touched }[] = [];
  for (let r = 0; r < rounds_; r++) {
    const want = Array.from({ length: GET_MANY }, () => ids[randInt(rng, ids.length)]!);
    const db = await Engine.open(dir, key === null ? {} : { key });
    const cache = (db as unknown as { cache: BlockCache }).cache;
    cache.takeStats();
    const t0 = performance.now();
    const { value: got, touched } = await recordLoads(() => db.getMany(COLL, want));
    const coldMs = performance.now() - t0;
    const st = cache.takeStats();
    if (got.some((d) => d === null)) throw new Error('getMany : document absent');
    const t1 = performance.now();
    await db.getMany(COLL, want);
    const warmMs = performance.now() - t1;
    db.close();
    rounds.push({ coldMs: round(coldMs), warmMs: round(warmMs), blocksRead: st.blocksRead, hits: st.hits, decryptMs: round(st.decryptMs), ...(record ? { touched } : {}) });
  }
  return rounds;
}

interface Prepared {
  name: string;
  bucket: Bucket;
  plain: Uint8Array;
  z: Uint8Array;
  br: Uint8Array | null;
  sealedPlain: Uint8Array;
  sealedZ: Uint8Array;
  crcPlain: Uint8Array;
  crcZ: Uint8Array;
  aad: Uint8Array;
}

async function prepare(blocks: { name: string; bucket: Bucket; plain: Uint8Array; index: number; count: number }[], aes: BlockCipher): Promise<Prepared[]> {
  const out: Prepared[] = [];
  for (const b of blocks) {
    const z = await compress('deflate-raw', b.plain);
    const aad = blockAad(b.name, b.index, b.count);
    const br = BROTLI ? await compress('brotli', b.plain) : null;
    out.push({ name: b.name, bucket: b.bucket, plain: b.plain, z, br, aad, sealedPlain: await aes.seal(b.plain, aad), sealedZ: await aes.seal(z, aad), crcPlain: await CHECKSUM.seal(b.plain, aad), crcZ: await CHECKSUM.seal(z, aad) });
  }
  return out;
}

type Op = 'aes' | 'aes+inflate' | 'inflate' | 'crc' | 'crc+inflate' | 'zlibInflateSync' | 'brotliDecompress';
const OPS: Op[] = ['aes', 'aes+inflate', 'inflate', 'crc', 'crc+inflate', 'zlibInflateSync', ...(BROTLI ? (['brotliDecompress'] as Op[]) : [])];

async function readOne(op: Op, p: Prepared, aes: BlockCipher): Promise<void> {
  const out = new Uint8Array(p.plain.length);
  switch (op) {
    case 'aes':
      return aes.open(p.sealedPlain, p.aad, out);
    case 'crc':
      return CHECKSUM.open(p.crcPlain, p.aad, out);
    case 'inflate':
      await decompress('deflate-raw', p.z, p.plain.length);
      return;
    case 'brotliDecompress':
      await decompress('brotli', p.br!, p.plain.length);
      return;
    case 'zlibInflateSync':
      inflateRawSync(p.z);
      return;
    case 'aes+inflate': {
      const z = new Uint8Array(p.z.length);
      await aes.open(p.sealedZ, p.aad, z);
      out.set(await decompress('deflate-raw', z, p.plain.length));
      return;
    }
    case 'crc+inflate': {
      const z = new Uint8Array(p.z.length);
      await CHECKSUM.open(p.crcZ, p.aad, z);
      out.set(await decompress('deflate-raw', z, p.plain.length));
      return;
    }
  }
}

/** Par bloc, l'un après l'autre (latence) ; puis paquets de 16 en parallèle (débit, comme loadPart). */
async function perBlock(prep: Prepared[], aes: BlockCipher) {
  const res: Record<string, unknown> = {};
  for (const op of OPS) await Promise.all(prep.slice(0, 32).map((p) => readOne(op, p, aes))); // échauffement
  for (const bucket of ['corps', 'structure', 'index'] as Bucket[]) {
    const sel = prep.filter((p) => p.bucket === bucket);
    if (sel.length === 0) continue;
    const r: Record<string, unknown> = { blocks: sel.length, avgPlainBytes: Math.round(sel.reduce((n, p) => n + p.plain.length, 0) / sel.length), avgCompressedBytes: Math.round(sel.reduce((n, p) => n + p.z.length, 0) / sel.length), ...(BROTLI ? { avgBrotliBytes: Math.round(sel.reduce((n, p) => n + p.br!.length, 0) / sel.length) } : {}) };
    for (const op of OPS) {
      const ts: number[] = [];
      for (const p of sel) {
        const t0 = performance.now();
        await readOne(op, p, aes);
        ts.push(performance.now() - t0);
      }
      const t1 = performance.now();
      for (let i = 0; i < sel.length; i += 16) await Promise.all(sel.slice(i, i + 16).map((p) => readOne(op, p, aes)));
      r[op] = { sequential: summary(ts), batch16PerBlockUs: round(((performance.now() - t1) / sel.length) * 1000, 1) };
    }
    res[bucket] = r;
  }
  return res;
}

/** Rejoue les paquets de loadPart relevés : temps total (ms) par opération. */
async function replay(parts: Prepared[][], aes: BlockCipher) {
  const out: Record<string, number> = {};
  for (const op of ['aes', 'aes+inflate', 'crc', 'crc+inflate'] as Op[]) {
    const reps: number[] = [];
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      for (const part of parts) await Promise.all(part.map((p) => readOne(op, p, aes)));
      reps.push(performance.now() - t0);
    }
    out[op] = round(reps.sort((a, b) => a - b)[1]!);
  }
  return out;
}

type Bundle = { bucket: Bucket; plain: Uint8Array }[][];

async function measure(corpus: Corpus, browserBundles: Map<string, Bundle>) {
  log(`\n== ${corpus.name} : ${corpus.docs.length} documents, CSV ${mb(corpus.csvBytes)} Mo`);
  const jsonBytes = corpus.docs.reduce((n, d) => n + Buffer.byteLength(JSON.stringify(d)), 0);
  const ids = corpus.docs.map((d) => d['id'] as string);
  const aes = await aesGcm(KEY);

  // Base claire : clair des fichiers.
  const clear = await build(corpus, null);
  log(`  base claire : ${mb(clear.dir.usedBytes)} Mo, commit ${Math.round(clear.commitMs)} ms`);
  const { files, blockBytes } = await filesOf(clear.dir);
  if (blockBytes !== BLOCK) throw new Error(`Blocs de ${blockBytes} octets, ${BLOCK} attendus`);
  const plains = new Map<string, Uint8Array>();
  let referenced = 0;
  for (const f of files) {
    const sealed = clear.dir.bytes(f.name);
    referenced += sealed.length;
    plains.set(f.name, await openFile(CHECKSUM, f.name, sealed, blockBytes));
  }

  // Tailles et écriture, fichier par fichier.
  const perFile: Record<string, unknown>[] = [];
  const write = { aesSealMs: 0, csDeflateRawMs: 0, csBrotliMs: 0, zlibDeflateRaw6Ms: 0 };
  let csMatchesZlib = true;
  for (const f of files) {
    const plain = plains.get(f.name)!;
    const blocks = blocksOf(plain);
    const sizes: Record<string, number> = {};
    let rawFallbackBlocks = 0;
    for (const fmt of FORMATS) {
      let n = 0;
      const t0 = performance.now();
      for (const b of blocks) {
        const z = await compress(fmt, b);
        if (fmt === 'deflate-raw' && z.length >= b.length) rawFallbackBlocks++;
        n += Math.min(z.length, b.length);
      }
      if (fmt === 'deflate-raw') write.csDeflateRawMs += performance.now() - t0;
      if (fmt === 'brotli') write.csBrotliMs += performance.now() - t0;
      sizes[fmt] = n;
    }
    let z6 = 0;
    const t1 = performance.now();
    for (const b of blocks) z6 += Math.min(deflateRawSync(b, { level: 6 }).length, b.length);
    write.zlibDeflateRaw6Ms += performance.now() - t1;
    if (z6 !== sizes['deflate-raw']) csMatchesZlib = false;
    const t2 = performance.now();
    for (let i = 0; i < blocks.length; i++) await aes.seal(blocks[i]!, blockAad(f.name, i, blocks.length));
    write.aesSealMs += performance.now() - t2;
    const bs = (size: number) => blocksOf(plain, size).reduce((n, b) => n + Math.min(deflateRawSync(b, { level: 6 }).length, b.length), 0);
    perFile.push({
      bucket: f.bucket,
      role: f.role,
      plainBytes: plain.length,
      blocks: blocks.length,
      rawFallbackBlocks,
      compressed: sizes,
      zlibDeflateRaw6: z6,
      zlibWholeFile6: plain.length === 0 ? 0 : deflateRawSync(plain, { level: 6 }).length,
      zlibBlocks16k: bs(16 * 1024),
      zlibBlocks256k: bs(256 * 1024),
    });
  }

  // Sommes par paquet de fichiers.
  const buckets: Record<string, Record<string, number>> = {};
  for (const b of ['corps', 'structure', 'index', 'total'] as const) {
    const sel = perFile.filter((p) => b === 'total' || p['bucket'] === b) as { plainBytes: number; blocks: number; compressed: Record<Fmt, number>; zlibWholeFile6: number; zlibBlocks16k: number; zlibBlocks256k: number }[];
    if (sel.length === 0) continue;
    const plain = sel.reduce((n, p) => n + p.plainBytes, 0);
    const nb = sel.reduce((n, p) => n + p.blocks, 0);
    const z = (fmt: Fmt) => sel.reduce((n, p) => n + p.compressed[fmt], 0);
    const nb16 = sel.reduce((n, p) => n + Math.max(1, Math.ceil(p.plainBytes / 16384)), 0);
    const nb256 = sel.reduce((n, p) => n + Math.max(1, Math.ceil(p.plainBytes / 262144)), 0);
    buckets[b] = {
      clairMo: mb(plain),
      chiffreMo: mb(plain + nb * AES_OVERHEAD),
      compresseChiffreMo: mb(z('deflate-raw') + nb * (AES_OVERHEAD + TABLE_ENTRY)),
      compresseChiffreDeflateMo: mb(z('deflate') + nb * (AES_OVERHEAD + TABLE_ENTRY)),
      compresseChiffreGzipMo: mb(z('gzip') + nb * (AES_OVERHEAD + TABLE_ENTRY)),
      ...(BROTLI ? { compresseChiffreBrotliMo: mb(z('brotli') + nb * (AES_OVERHEAD + TABLE_ENTRY)) } : {}),
      blocs16kCompresseChiffreMo: mb(sel.reduce((n, p) => n + p.zlibBlocks16k, 0) + nb16 * (AES_OVERHEAD + TABLE_ENTRY)),
      blocs256kCompresseChiffreMo: mb(sel.reduce((n, p) => n + p.zlibBlocks256k, 0) + nb256 * (AES_OVERHEAD + TABLE_ENTRY)),
      fichierEntierCompresseMo: mb(sel.reduce((n, p) => n + p.zlibWholeFile6, 0)),
      ratioClairCsv: round(plain / corpus.csvBytes),
      ratioChiffreCsv: round((plain + nb * AES_OVERHEAD) / corpus.csvBytes),
      ratioCompresseChiffreCsv: round((z('deflate-raw') + nb * (AES_OVERHEAD + TABLE_ENTRY)) / corpus.csvBytes),
      blocs: nb,
    };
  }
  log(`  tailles (Mo) : ${JSON.stringify(buckets)}`);

  // getMany sur la base claire, avec relevé des blocs touchés.
  const gmClear = await getManyRounds(clear.dir, null, ids, true);
  log(`  getMany clair : ${gmClear.map((r) => `${r.coldMs} ms / ${r.blocksRead} blocs`).join(' ; ')}`);
  const touchedPrep: Prepared[][][] = [];
  const nameInfo = new Map(files.map((f) => [f.name, f]));
  for (const r of gmClear) {
    const parts: Prepared[][] = [];
    for (const part of r.touched!.parts) {
      parts.push(
        await prepare(
          part.map((m) => {
            const p = plains.get(m.name);
            const info = nameInfo.get(m.name);
            if (p === undefined || info === undefined) throw new Error(`Fichier inconnu : ${m.name}`);
            const count = Math.max(1, Math.ceil(p.length / BLOCK));
            return { name: m.name, bucket: info.bucket, plain: p.subarray(m.block * BLOCK, Math.min(p.length, (m.block + 1) * BLOCK)), index: m.block, count };
          }),
          aes,
        ),
      );
    }
    touchedPrep.push(parts);
  }
  const byBucket = (parts: Prepared[][]) => {
    const n: Record<string, number> = {};
    for (const p of parts.flat()) n[p.bucket] = (n[p.bucket] ?? 0) + 1;
    return n;
  };
  const replays = [];
  for (const parts of touchedPrep) replays.push({ blocks: parts.flat().length, parts: parts.length, byBucket: byBucket(parts), ...(await replay(parts, aes)) });
  log(`  rejeu : ${JSON.stringify(replays)}`);

  // Coût par bloc, à froid : tous les blocs touchés par le premier tour.
  const perBlockRead = await perBlock(touchedPrep[0]!.flat(), aes);
  browserBundles.set(corpus.name, touchedPrep[0]!.map((part) => part.map((p) => ({ bucket: p.bucket, plain: p.plain.slice() }))));
  const totals = { referencedSealedBytes: referenced, usedBytes: clear.dir.usedBytes, otherBytes: clear.dir.usedBytes - referenced };
  plains.clear();

  // Base chiffrée : taille réelle et getMany.
  const enc = await build(corpus, KEY);
  const gmKey = await getManyRounds(enc.dir, KEY, ids, false);
  log(`  base chiffrée : ${mb(enc.dir.usedBytes)} Mo ; getMany : ${gmKey.map((r) => `${r.coldMs} ms / ${r.blocksRead} blocs`).join(' ; ')}`);
  const encUsed = enc.dir.usedBytes;
  const encCommit = enc.commitMs;

  return {
    note: corpus.note,
    csv: { bytes: corpus.csvBytes, mo: mb(corpus.csvBytes), lines: corpus.lines, bytesPerLine: round(corpus.csvBytes / corpus.lines, 1) },
    jsonDocsMo: mb(jsonBytes),
    base: {
      clairMo: mb(totals.usedBytes),
      chiffreMo: mb(encUsed),
      ratioClairCsv: round(totals.usedBytes / corpus.csvBytes),
      ratioChiffreCsv: round(encUsed / corpus.csvBytes),
      horsSegmentsOctets: totals.otherBytes,
    },
    buckets,
    compressionStreamEqualsZlib6: csMatchesZlib,
    write: {
      bulkLoadAddMsClair: Math.round(clear.loadMs),
      commitMsClair: Math.round(clear.commitMs),
      commitMsChiffre: Math.round(encCommit),
      aesSealAllFilesMs: Math.round(write.aesSealMs),
      compressionStreamDeflateRawAllFilesMs: Math.round(write.csDeflateRawMs),
      zlibDeflateRaw6SyncAllFilesMs: Math.round(write.zlibDeflateRaw6Ms),
      ...(BROTLI ? { compressionStreamBrotliAllFilesMs: Math.round(write.csBrotliMs) } : {}),
      note: 'Fichiers du segment scellés un bloc après l’autre (comme StreamWriter) : AES-GCM seul, ou compression CompressionStream deflate-raw seule (à ajouter au scellement).',
    },
    readPerBlock: perBlockRead,
    getMany: { clair: gmClear.map(({ touched: _t, ...r }) => r), chiffre: gmKey, replay: replays },
    files: perFile,
  };
}

/** Base claire et blocs touchés par le premier getMany (mêmes ids que le premier tour de `measure`), pour Chromium. */
async function bundleOnly(corpus: Corpus, browserBundles: Map<string, Bundle>) {
  log(`\n== ${corpus.name} (blocs pour Chromium)`);
  const clear = await build(corpus, null);
  const { files, blockBytes } = await filesOf(clear.dir);
  const info = new Map(files.map((f) => [f.name, f]));
  const plains = new Map<string, Uint8Array>();
  const plainOf = async (name: string) => {
    let p = plains.get(name);
    if (p === undefined) plains.set(name, (p = await openFile(CHECKSUM, name, clear.dir.bytes(name), blockBytes)));
    return p;
  };
  const [first] = await getManyRounds(clear.dir, null, corpus.docs.map((d) => d['id'] as string), true, 1);
  const parts: Bundle = [];
  for (const part of first!.touched!.parts) {
    const ps: Bundle[number] = [];
    for (const m of part) {
      const p = await plainOf(m.name);
      ps.push({ bucket: info.get(m.name)!.bucket, plain: p.slice(m.block * BLOCK, Math.min(p.length, (m.block + 1) * BLOCK)) });
    }
    parts.push(ps);
  }
  browserBundles.set(corpus.name, parts);
}

// ---------- Chromium ----------

/** Code du Worker de mesure dans le navigateur : reçoit les blocs clairs du rejeu, les compresse, les scelle, mesure. */
function browserWorker() {
  const S = self as unknown as { onmessage: (e: MessageEvent) => void; postMessage: (x: unknown) => void };
  async function drainB(readable: ReadableStream<Uint8Array>, expect?: number): Promise<Uint8Array> {
    const r = readable.getReader();
    const parts: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      parts.push(value);
      n += value.length;
    }
    const out = new Uint8Array(expect ?? n);
    let at = 0;
    for (const p of parts) (out.set(p, at), (at += p.length));
    return out;
  }
  function pipeB(s: CompressionStream | DecompressionStream, data: Uint8Array, expect?: number) {
    const w = s.writable.getWriter();
    w.write(data as Uint8Array<ArrayBuffer>).catch(() => {});
    w.close().catch(() => {});
    return drainB(s.readable as ReadableStream<Uint8Array>, expect);
  }
  const summ = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
    const r = (x: number) => Math.round(x * 10000) / 10;
    return { n: s.length, meanUs: r(s.reduce((a, b) => a + b, 0) / s.length), medianUs: r(q(0.5)), p95Us: r(q(0.95)) };
  };
  S.onmessage = async (e: MessageEvent) => {
    try {
      const { key, buf, meta } = e.data as { key: Uint8Array; buf: ArrayBuffer; meta: { sample: { bucket: string; len: number }[]; parts: number[][] } };
      const k = await crypto.subtle.importKey('raw', key as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['encrypt', 'decrypt']);
      const iv = new Uint8Array(12);
      type P = { bucket: string; plain: Uint8Array; z: Uint8Array; sp: ArrayBuffer; sz: ArrayBuffer };
      // Échantillon de blocs distincts : compressés et scellés une fois (coût d'écriture mesuré ici).
      const sample: P[] = [];
      let at = 0;
      let compressMs = 0;
      let sealMs = 0;
      let zBytes = 0;
      let pBytes = 0;
      for (const m of meta.sample) {
        const plain = new Uint8Array(buf, at, m.len);
        at += m.len;
        let t0 = performance.now();
        const z = await pipeB(new CompressionStream('deflate-raw'), plain);
        compressMs += performance.now() - t0;
        t0 = performance.now();
        const sp = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, plain);
        sealMs += performance.now() - t0;
        const sz = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, z as Uint8Array<ArrayBuffer>);
        zBytes += z.length;
        pBytes += plain.length;
        sample.push({ bucket: m.bucket, plain, z, sp, sz });
      }
      // Paquets du getMany : chaque bloc touché pris dans l'échantillon de son paquet de fichiers.
      const parts: P[][] = meta.parts.map((part) => part.map((i) => sample[i]!));
      const ops: Record<string, (p: P) => Promise<unknown>> = {
        aes: (p) => crypto.subtle.decrypt({ name: 'AES-GCM', iv }, k, p.sp),
        inflate: (p) => pipeB(new DecompressionStream('deflate-raw'), p.z, p.plain.length),
        'aes+inflate': async (p) => pipeB(new DecompressionStream('deflate-raw'), new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, k, p.sz)), p.plain.length),
      };
      const all = sample;
      for (const f of Object.values(ops)) await Promise.all(all.slice(0, 32).map(f));
      const perBlock: Record<string, Record<string, unknown>> = {};
      for (const bucket of ['corps', 'structure', 'index']) {
        const sel = all.filter((p) => p.bucket === bucket);
        if (sel.length === 0) continue;
        const r: Record<string, unknown> = { blocks: sel.length };
        for (const [name, f] of Object.entries(ops)) {
          const ts: number[] = [];
          for (const p of sel) {
            const t0 = performance.now();
            await f(p);
            ts.push(performance.now() - t0);
          }
          const t1 = performance.now();
          for (let i = 0; i < sel.length; i += 16) await Promise.all(sel.slice(i, i + 16).map(f));
          r[name] = { sequential: summ(ts), batch16PerBlockUs: Math.round(((performance.now() - t1) / sel.length) * 10000) / 10 };
        }
        perBlock[bucket] = r;
      }
      const replay: Record<string, number> = {};
      for (const name of ['aes', 'inflate', 'aes+inflate']) {
        const reps: number[] = [];
        for (let k2 = 0; k2 < 3; k2++) {
          const t0 = performance.now();
          for (const part of parts) await Promise.all(part.map(ops[name]!));
          reps.push(performance.now() - t0);
        }
        replay[name] = Math.round(reps.sort((a, b) => a - b)[1]! * 100) / 100;
      }
      let brotli = false;
      try {
        new DecompressionStream('brotli' as CompressionFormat);
        brotli = true;
      } catch {
        brotli = false;
      }
      S.postMessage({ ok: true, brotliSupported: brotli, sampleBlocks: sample.length, touchedBlocks: parts.flat().length, parts: parts.length, plainBytes: pBytes, compressedBytes: zBytes, compressMs: Math.round(compressMs), sealMs: Math.round(sealMs), perBlock, replay });
    } catch (err) {
      S.postMessage({ ok: false, error: String(err) });
    }
  };
}

/** Blocs distincts envoyés au navigateur, au plus, par paquet de fichiers (corps, structure, index). */
const BROWSER_SAMPLE = 200;

async function runChromium(bundles: Map<string, Bundle>) {
  const { chromium } = await import('playwright');
  let version = '';
  const out: Record<string, unknown> = {};
  for (const [name, parts] of bundles) {
    // Échantillon : les BROWSER_SAMPLE premiers blocs touchés de chaque paquet ; les suivants réutilisent
    // l'échantillon à tour de rôle (même paquet). La structure des paquets du getMany est gardée telle quelle.
    const sample: { bucket: Bucket; plain: Uint8Array }[] = [];
    const per = new Map<Bucket, number[]>();
    const seen = new Map<Bucket, number>();
    const idx = parts.map((part) =>
      part.map((p) => {
        const list = per.get(p.bucket) ?? (per.set(p.bucket, []), per.get(p.bucket)!);
        const n = seen.get(p.bucket) ?? 0;
        seen.set(p.bucket, n + 1);
        if (list.length < BROWSER_SAMPLE) {
          list.push(sample.length);
          sample.push(p);
          return sample.length - 1;
        }
        return list[n % BROWSER_SAMPLE]!;
      }),
    );
    const body = Buffer.concat(sample.map((p) => p.plain));
    const meta = { sample: sample.map((p) => ({ bucket: p.bucket, len: p.plain.length })), parts: idx };
    log(`  chromium ${name} : ${parts.flat().length} blocs touchés, ${sample.length} distincts envoyés (${mb(body.length)} Mo)`);
    // Un navigateur par corpus, profil temporaire de Playwright (supprimé à la fermeture).
    const browser = await chromium.launch();
    version = browser.version();
    try {
      const page = await browser.newPage();
      page.on('pageerror', (err) => log(`  erreur de page : ${err.message}`));
      page.on('crash', () => log('  page plantée'));
      await page.route('http://localhost:5199/**', (route) => {
        if (route.request().url().endsWith('/bundle.bin')) return route.fulfill({ body, contentType: 'application/octet-stream' });
        // Isolation d'origine : horloge plus fine (performance.now à 5 µs au lieu de 100 µs).
        return route.fulfill({ body: '<!doctype html><meta charset="utf-8"><title>compress</title>', contentType: 'text/html', headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } });
      });
      await page.goto('http://localhost:5199/');
      const isolated = await page.evaluate(() => crossOriginIsolated);
      out[name] = await page.evaluate(
        async ({ key, meta, code }) => {
          const buf = await (await fetch('/bundle.bin')).arrayBuffer();
          const w = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
          const r = await new Promise((res) => {
            w.onmessage = (e) => res(e.data);
            w.onerror = (e) => res({ ok: false, error: `Worker : ${e.message}` });
            w.postMessage({ key: new Uint8Array(key), buf, meta }, [buf]);
          });
          w.terminate();
          return r;
        },
        { key: [...KEY], meta, code: `var __name = (f) => f;\n(${browserWorker.toString()})();` },
      );
      (out[name] as Record<string, unknown>)['crossOriginIsolated'] = isolated;
      log(`    isolé : ${isolated} ; ${JSON.stringify((out[name] as { replay?: unknown }).replay)}`);
    } finally {
      await browser.close();
    }
  }
  return { version, results: out };
}

// ---------- programme ----------

const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
const wanted = values.corpora.split(',');
const results: Record<string, unknown> = {};
const bundles = new Map<string, Bundle>();
let calls: Call[] | null = null;
for (const name of wanted) {
  let corpus: Corpus;
  if (name === 'anfr-seq') corpus = anfr(N_DOCS, 'seq');
  else if (name === 'anfr-uuid') corpus = anfr(N_DOCS, 'uuid');
  else {
    calls ??= readCalls(N_CALLS);
    if (name === 'appels-aretes') corpus = appelsAretes(calls);
    else if (name === 'appels-elements') corpus = appelsElements(calls);
    else throw new Error(`Corpus inconnu : ${name}`);
  }
  if (values['browser-only']) await bundleOnly(corpus, bundles);
  else results[name] = await measure(corpus, bundles);
}
calls = null;

const common = {
  date,
  machine,
  seed: SEED,
  params: { docs: N_DOCS, calls: N_CALLS, getMany: GET_MANY, rounds: ROUNDS, blockBytes: BLOCK, aesOverheadPerBlock: AES_OVERHEAD, positionTableEntryBytes: TABLE_ENTRY },
  notes: [
    'Mo = 10^6 octets. Tailles calculées sur le clair réel des fichiers référencés par le manifeste ; « chiffré » = clair + 28 o par bloc (identique à la base chiffrée réelle, base.chiffreMo, hors manifeste et journal).',
    '« compressé puis chiffré » = somme par bloc de min(compressé, clair) (bloc gardé tel quel s’il ne gagne rien) + 28 o (AES-GCM) + 8 o (entrée d’une table des positions) par bloc.',
    'CompressionStream : niveau non réglable (zlib par défaut, 6 sous Node) ; zlib synchrone de Node donné pour comparaison seulement.',
    'Lecture « à froid » : bloc hors du cache du moteur, mais données en mémoire (MemoryDir) : aucune E/S. Le temps de lecture OPFS n’est pas mesuré ici.',
    'Rejeu : les paquets de BlockCache.loadPart relevés pendant le getMany réel, rejoués dans le même ordre (Promise.all par paquet), avec le clair des mêmes blocs, scellé et éventuellement compressé ici.',
    `Chromium : le premier getMany de chaque corpus (mêmes ids que sous Node) ; ${200} blocs distincts au plus par paquet de fichiers sont envoyés, les autres blocs touchés les réutilisent à tour de rôle (envoyer ~120 Mo d'un coup faisait tomber la page). Mesure dans un Worker dédié.`,
    `CompressionStream('brotli') sous Node : ${BROTLI ? 'accepté (niveau par défaut de Node, non réglable ici)' : 'refusé'}.`,
  ],
};
const outDir = join(root, 'bench', 'results');
if (!values['browser-only']) {
  writeFileSync(join(outDir, `${date}-compress-node${suffix}.json`), JSON.stringify({ ...common, corpora: results }, null, 1) + '\n');
  log(`\nÉcrit : bench/results/${date}-compress-node${suffix}.json`);
}
if (values.chromium || values['browser-only']) {
  const ch = await runChromium(bundles);
  writeFileSync(join(outDir, `${date}-compress-chromium${suffix}.json`), JSON.stringify({ ...common, browser: { name: 'chromium', version: ch.version }, corpora: ch.results }, null, 1) + '\n');
  log(`Écrit : bench/results/${date}-compress-chromium${suffix}.json`);
}
