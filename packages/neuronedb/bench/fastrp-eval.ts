// Évaluation, avant tout code dans le moteur : des plongements structurels (FastRP) retrouvent-ils un
// changement de numéro mieux qu'une mesure directe des correspondants communs (Adamic-Adar) ?
// Sur les appels du jeu simulé (data/<taille>/calls-*.ndjson) : pour S personnes tirées au hasard,
// les appels après une date sont renommés sous un nouveau numéro (« relève » simulée) ; pour chaque
// ancien numéro, on classe tous les numéros par ressemblance et on note le rang du nouveau. Le
// changement injecté par le générateur (ground-truth.json, phoneChange) est classé de même.
// Graphe : contacts non orientés, pondérés par le nombre d'appels ; IMEI et cellules ignorés.
//
// npx tsx bench/fastrp-eval.ts [--size medium] [--pairs 200] [--label x]
// Écrit bench/results/<date>-fastrp-eval-node[-label].json.

import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { size: { type: 'string', default: 'medium' }, pairs: { type: 'string', default: '200' }, label: { type: 'string', default: '' } } });
const root = resolve(import.meta.dirname, '..');
const dataDir = join(root, 'data', values.size);
const manifest = JSON.parse(readFileSync(join(dataDir, 'manifest.json'), 'utf8')) as { files: { calls: string[]; identifiers: string[] } };
const truth = JSON.parse(readFileSync(join(dataDir, 'ground-truth.json'), 'utf8')) as { phoneChange: { oldMsisdn: string; newMsisdn: string; at: number }; services: string[] };
const S = Number(values.pairs);

/** Suite pseudo-aléatoire déterministe (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// ---------- appels ----------
const index = new Map<string, number>();
const names: string[] = [];
const id = (n: string) => {
  let i = index.get(n);
  if (i === undefined) index.set(n, (i = names.push(n) - 1));
  return i;
};
const kinds = new Map<string, string>();
for (const f of manifest.files.identifiers) {
  for await (const line of createInterface({ input: createReadStream(join(dataDir, f)) })) if (line) {
    const r = JSON.parse(line) as { msisdn: string; kind: string };
    kinds.set(r.msisdn, r.kind);
  }
}
const A: number[] = [];
const B: number[] = [];
const T: number[] = [];
for (const f of manifest.files.calls) {
  for await (const line of createInterface({ input: createReadStream(join(dataDir, f)) })) if (line) {
    const c = JSON.parse(line) as { caller: string; callee: string; ts: number };
    A.push(id(c.caller));
    B.push(id(c.callee));
    T.push(c.ts);
  }
}
const calls = A.length;

// ---------- relèves simulées ----------
const rand = rng(20261110);
const callsOf = new Map<number, number[]>();
for (let e = 0; e < calls; e++) for (const v of [A[e]!, B[e]!]) (callsOf.get(v) ?? callsOf.set(v, []).get(v)!).push(e);
const contactsOf = (v: number) => new Set((callsOf.get(v) ?? []).map((e) => (A[e] === v ? B[e]! : A[e]!)));
const candidates = [...callsOf.keys()].filter((v) => kinds.get(names[v]!) === 'person' && contactsOf(v).size >= 10 && names[v] !== truth.phoneChange.oldMsisdn && names[v] !== truth.phoneChange.newMsisdn);
const chosen: { old: number; neu: number; afterShare: number }[] = [];
const taken = new Set<number>();
while (chosen.length < S && taken.size < candidates.length) {
  const v = candidates[Math.floor(rand() * candidates.length)]!;
  if (taken.has(v)) continue;
  taken.add(v);
  const es = callsOf.get(v)!.slice().sort((x, y) => T[x]! - T[y]!);
  // Part des appels après la relève : de 10 à 70 %
  const share = 0.1 + 0.6 * rand();
  const cut = T[es[Math.floor(es.length * (1 - share))]!]!;
  const neu = id(`${names[v]}-nouveau`);
  for (const e of es) {
    if (T[e]! < cut) continue;
    if (A[e] === v) A[e] = neu;
    if (B[e] === v) B[e] = neu;
  }
  chosen.push({ old: v, neu, afterShare: share });
}
const n = names.length;

// ---------- graphe non orienté pondéré (CSR) ----------
const pair = new Map<number, number>();
for (let e = 0; e < calls; e++) {
  const a = A[e]!;
  const b = B[e]!;
  if (a === b) continue;
  const k = a < b ? a * n + b : b * n + a;
  pair.set(k, (pair.get(k) ?? 0) + 1);
}
const deg = new Uint32Array(n);
for (const k of pair.keys()) (deg[Math.floor(k / n)]!++, deg[k % n]!++);
const off = new Uint32Array(n + 1);
for (let v = 0; v < n; v++) off[v + 1] = off[v]! + deg[v]!;
const nbr = new Uint32Array(off[n]!);
const w = new Float32Array(off[n]!);
const fill = off.slice(0, n);
for (const [k, c] of pair) {
  const a = Math.floor(k / n);
  const b = k % n;
  (nbr[fill[a]!] = b), (w[fill[a]!++] = c);
  (nbr[fill[b]!] = a), (w[fill[b]!++] = c);
}
const strength = new Float64Array(n);
for (let v = 0; v < n; v++) for (let j = off[v]!; j < off[v + 1]!; j++) strength[v]! += w[j]!;

// ---------- FastRP ----------
function fastrp(dims: number, weights: number[], beta: number, seed: number): Float32Array {
  const r = rng(seed);
  // Projection très creuse (s = 3) : ±√3 avec une probabilité 1/6 chacun, puis pondérée par degré^beta
  let cur = new Float32Array(n * dims);
  for (let v = 0; v < n; v++) {
    const scale = deg[v]! > 0 ? Math.pow(deg[v]!, beta) : 0;
    for (let d = 0; d < dims; d++) {
      const x = r();
      cur[v * dims + d] = x < 1 / 6 ? Math.sqrt(3) * scale : x < 1 / 3 ? -Math.sqrt(3) * scale : 0;
    }
  }
  const out = new Float32Array(n * dims);
  const normalize = (m: Float32Array) => {
    for (let v = 0; v < n; v++) {
      let s = 0;
      for (let d = 0; d < dims; d++) s += m[v * dims + d]! ** 2;
      if (s > 0) for (let d = 0; d < dims; d++) m[v * dims + d]! /= Math.sqrt(s);
    }
  };
  for (const wk of weights) {
    const next = new Float32Array(n * dims);
    for (let v = 0; v < n; v++) {
      if (strength[v] === 0) continue;
      for (let j = off[v]!; j < off[v + 1]!; j++) {
        const u = nbr[j]!;
        const f = w[j]! / strength[v]!;
        for (let d = 0; d < dims; d++) next[v * dims + d]! += f * cur[u * dims + d]!;
      }
    }
    normalize(next);
    for (let i = 0; i < out.length; i++) out[i]! += wk * next[i]!;
    cur = next;
  }
  normalize(out);
  return out;
}

/** Rang (1 = premier) de `target` parmi tous les numéros sauf `from`, par la note `score`. */
function rankOf(from: number, target: number, score: (v: number) => number): number {
  const s = score(target);
  let rank = 1;
  for (let v = 0; v < n; v++) if (v !== from && v !== target && score(v) > s) rank++;
  return rank;
}

function metrics(ranks: number[]): Record<string, number> {
  const r = (k: number) => Math.round((1000 * ranks.filter((x) => x <= k).length) / ranks.length) / 1000;
  return { recallAt1: r(1), recallAt10: r(10), recallAt100: r(100), mrr: Math.round((1000 * ranks.reduce((s, x) => s + 1 / x, 0)) / ranks.length) / 1000, medianRank: ranks.slice().sort((a, b) => a - b)[Math.floor(ranks.length / 2)]! };
}

const truthPair = { old: index.get(truth.phoneChange.oldMsisdn)!, neu: index.get(truth.phoneChange.newMsisdn)! };
const results: Record<string, unknown> = {};
const evaluate = (name: string, score: (from: number) => (v: number) => number, ms: number) => {
  const ranks = chosen.map((p) => rankOf(p.old, p.neu, score(p.old)));
  // Selon la part des appels faite avec le nouveau numéro
  const low = chosen.flatMap((p, i) => (p.afterShare < 0.3 ? [ranks[i]!] : []));
  const high = chosen.flatMap((p, i) => (p.afterShare >= 0.3 ? [ranks[i]!] : []));
  const truthRank = truthPair.old !== undefined && truthPair.neu !== undefined ? rankOf(truthPair.old, truthPair.neu, score(truthPair.old)) : null;
  results[name] = { ms: Math.round(ms), all: metrics(ranks), nouveauMoinsDe30pc: metrics(low), nouveau30pcEtPlus: metrics(high), generatorPhoneChangeRank: truthRank };
  process.stdout.write(`${name} : ${JSON.stringify(results[name])}\n`);
};

// Référence directe : Adamic-Adar (correspondants communs, chacun pondéré par 1 / log de son degré)
{
  const t = performance.now();
  const aa = (from: number) => {
    const s = new Float64Array(n);
    for (let j = off[from]!; j < off[from + 1]!; j++) {
      const z = nbr[j]!;
      const wz = 1 / Math.log(Math.max(2, deg[z]!));
      for (let i = off[z]!; i < off[z + 1]!; i++) s[nbr[i]!]! += wz;
    }
    return (v: number) => s[v]!;
  };
  evaluate('Adamic-Adar (correspondants communs)', (from) => aa(from), performance.now() - t);
}
for (const [dims, weights, beta] of [
  [128, [1, 1, 1], -0.5],
  [128, [0, 1, 1], -0.5],
  [256, [1, 1, 1], -0.5],
  [128, [1, 1, 1], 0],
] as [number, number[], number][]) {
  const t = performance.now();
  const E = fastrp(dims, weights, beta, 7);
  const ms = performance.now() - t;
  const cos = (from: number) => (v: number) => {
    let s = 0;
    for (let d = 0; d < dims; d++) s += E[from * dims + d]! * E[v * dims + d]!;
    return s;
  };
  evaluate(`FastRP ${dims} dimensions, poids ${weights.join('/')}, degré^${beta}`, cos, ms);
}

const date = new Date().toISOString().slice(0, 10);
const machine = { cpu: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version };
const label = values.label ? `-${values.label}` : '';
writeFileSync(join(root, 'bench', 'results', `${date}-fastrp-eval-node${label}.json`), JSON.stringify({
  date, machine, params: { size: values.size, numbers: n, calls, pairs: chosen.length, afterShare: '10 à 70 %, au hasard' },
  notes: ['Rang du nouveau numéro parmi tous les numéros, pour chaque ancien (1 : en tête). ms : calcul des plongements (FastRP) ; Adamic-Adar se calcule par numéro de départ, à la demande.', 'generatorPhoneChangeRank : rang du changement de numéro injecté par le générateur.'],
  results,
}, null, 1) + '\n');
