import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as Y from 'yjs';
import { sliceState, sliceSupported } from './sliceState';

const rnd = (n: number) => Math.random().toString(36).slice(2, 2 + n).padEnd(n, 'z');

/** Document façon ZN : trois auteurs, écrasements, suppressions, un fichier joint en blocs. */
function buildDoc(nEl = 3000, assetBlocks = 4): Y.Doc {
  const a = new Y.Doc();
  const b = new Y.Doc();
  const c = new Y.Doc();
  const els = a.getMap('elements');
  a.transact(() => {
    for (let i = 0; i < nEl; i++) {
      const m = new Y.Map();
      els.set('el-' + i, m);
      m.set('label', 'Élément ' + rnd(12));
      m.set('notes', i % 5 ? '' : 'note ' + rnd(200));
      m.set('tags', ['t1', 't' + (i % 30)]);
      m.set('position', { x: i, y: i * 2 });
    }
  });
  const text = a.getText('report');
  text.insert(0, 'Rapport ' + 'x'.repeat(5000));
  text.delete(100, 300);
  const assets = new Y.Array<Uint8Array>();
  a.getMap('assets').set('asset-1', assets);
  for (let i = 0; i < assetBlocks; i++) {
    const u = new Uint8Array(200 * 1024);
    for (let j = 0; j < u.length; j += 97) u[j] = (i + j) & 255;
    assets.push([u]);
  }
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  Y.applyUpdate(c, Y.encodeStateAsUpdate(a));
  const bEls = b.getMap('elements') as Y.Map<Y.Map<unknown>>;
  for (let r = 0; r < 3; r++) {
    b.transact(() => {
      let k = 0;
      for (const [, m] of bEls) {
        if (k++ % 5) continue;
        m.set('notes', 'modifiée ' + r + rnd(40));
        m.set('position', { x: r, y: r });
      }
    });
  }
  c.transact(() => {
    let k = 0;
    for (const key of Array.from(c.getMap('elements').keys())) if (k++ % 20 === 0) c.getMap('elements').delete(key);
  });
  c.getText('report').insert(50, 'insertion au milieu');
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(c));
  return a;
}

const bytesEq = (x: Uint8Array, y: Uint8Array) => x.byteLength === y.byteLength && x.every((v, i) => v === y[i]);
const svEq = (a: Y.Doc, b: Y.Doc) => bytesEq(Y.encodeStateVector(a), Y.encodeStateVector(b));
const dsEq = (a: Y.Doc, b: Y.Doc) =>
  Y.equalDeleteSets(Y.createDeleteSetFromStructStore(a.store), Y.createDeleteSetFromStructStore(b.store));
const sortedJson = (d: Y.Doc) => JSON.stringify([
  ...['elements', 'assets'].map((k) => Object.entries(d.getMap(k).toJSON()).sort(([x], [y]) => (x < y ? -1 : 1))),
  d.getText('report').toString(),
]);
const noPending = (d: Y.Doc) => !d.store.pendingStructs && !d.store.pendingDs;

/**
 * Mêmes octets que l'envoi actuel en un message : Y.js lui-même ne rend pas
 * les octets de la source (les structures supprimées voisines fusionnent
 * selon l'ordre d'application), la référence est donc un document rempli par
 * `encodeStateAsUpdate(src)` appliqué d'un coup.
 */
function oneShot(doc: Y.Doc): Uint8Array {
  const ref = new Y.Doc();
  Y.applyUpdate(ref, Y.encodeStateAsUpdate(doc));
  return Y.encodeStateAsUpdate(ref);
}
function identical(src: Y.Doc, dst: Y.Doc, { liveChanges = false } = {}) {
  expect(noPending(dst)).toBe(true);
  expect(svEq(src, dst)).toBe(true);
  expect(dsEq(src, dst)).toBe(true);
  expect(sortedJson(dst)).toBe(sortedJson(src));
  // Avec des modifications reçues en direct, l'historique d'application
  // diffère : on compare les deux documents passés chacun par un envoi en un message
  if (liveChanges) expect(bytesEq(oneShot(src), oneShot(dst))).toBe(true);
  else expect(bytesEq(oneShot(src), Y.encodeStateAsUpdate(dst))).toBe(true);
}

describe('sliceState', () => {
  const MAX = 64 * 1024;

  it('rebuilds an identical document (state vector, delete set, JSON, bytes)', () => {
    const src = buildDoc();
    const chunks = Array.from(sliceState(src, new Map(), MAX));
    expect(chunks.length).toBeGreaterThan(10);
    const dst = new Y.Doc();
    for (const c of chunks) Y.applyUpdate(dst, c);
    identical(src, dst);
  });

  it('never exceeds the bound, except a single structure bigger than it, sent alone', () => {
    const src = buildDoc();
    const chunks = Array.from(sliceState(src, new Map(), MAX));
    const over = chunks.filter((c) => c.byteLength > MAX);
    // Les 4 blocs de 200 Kio du fichier joint : un seul bloc par morceau
    expect(over.length).toBe(4);
    for (const c of over) {
      const probe = new Y.Doc();
      Y.applyUpdate(probe, c);
      // Une seule structure : le morceau ne dépasse le bloc que de son en-tête
      expect(c.byteLength).toBeLessThan(200 * 1024 + 200);
    }
    for (const c of chunks.filter((x) => x.byteLength <= MAX)) expect(c.byteLength).toBeLessThanOrEqual(MAX);
  });

  it('a structure bigger than the bound alone: still identical', () => {
    const src = new Y.Doc();
    src.getMap('assets').set('big', new Uint8Array(300 * 1024));
    src.getMap('elements').set('a', 1);
    const chunks = Array.from(sliceState(src, new Map(), 1024));
    const dst = new Y.Doc();
    for (const c of chunks) Y.applyUpdate(dst, c);
    expect(bytesEq(Y.encodeStateAsUpdate(src), Y.encodeStateAsUpdate(dst))).toBe(true);
    expect(chunks.filter((c) => c.byteLength > 1024).length).toBe(1);
  });

  it('sends only the difference to a peer that already has part of it', () => {
    const src = buildDoc();
    const chunks = Array.from(sliceState(src, new Map(), MAX));
    const dst = new Y.Doc();
    const k = Math.floor(chunks.length * 0.6);
    for (let i = 0; i < k; i++) Y.applyUpdate(dst, chunks[i]);
    const rest = Array.from(sliceState(src, Y.decodeStateVector(Y.encodeStateVector(dst)), MAX));
    const sum = (list: Uint8Array[]) => list.reduce((s, c) => s + c.byteLength, 0);
    const restBytes = sum(rest);
    const allBytes = sum(chunks);
    const appliedBytes = sum(chunks.slice(0, k));
    // Seul le delete set est renvoyé en entier (comme Y.js), le reste est la différence
    const dsBytes = sum(Array.from(sliceState(src, Y.decodeStateVector(Y.encodeStateVector(src)), MAX)));
    expect(restBytes).toBeLessThanOrEqual(allBytes - appliedBytes + dsBytes + 1024);
    expect(restBytes).toBeLessThan(allBytes);
    for (const c of rest) Y.applyUpdate(dst, c);
    identical(src, dst);
  });

  it('slices a large delete set too', () => {
    const src = new Y.Doc();
    const arr = src.getArray<number>('a');
    for (let i = 0; i < 20000; i++) arr.push([i]);
    // Une suppression sur deux : autant d'intervalles dans le delete set
    src.transact(() => { for (let i = arr.length - 1; i >= 0; i -= 2) arr.delete(i, 1); });
    const chunks = Array.from(sliceState(src, Y.decodeStateVector(Y.encodeStateVector(src)), 4096));
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.byteLength).toBeLessThanOrEqual(4096);
    const dst = new Y.Doc();
    for (const c of Array.from(sliceState(src, new Map(), 4096))) Y.applyUpdate(dst, c);
    identical(src, dst);
  });

  it('tolerates changes to the document between two chunks', () => {
    const src = buildDoc(2000, 0);
    const gen = sliceState(src, new Map(), 16 * 1024);
    const dst = new Y.Doc();
    const report = src.getText('report');
    const els = src.getMap('elements') as Y.Map<Y.Map<unknown>>;
    let n = 0;
    for (const c of gen) {
      Y.applyUpdate(dst, c);
      // Entre deux morceaux : insertions au milieu (scission d'items), suppressions, nouvelles clés
      if (n % 3 === 0) report.insert(5 + (n % 40), 'ins' + n);
      if (n % 4 === 0) report.delete(200 + n, 3);
      if (n % 5 === 0) els.get('el-' + n)?.set('label', 'changé ' + n);
      if (n % 7 === 0) els.delete('el-' + (n + 1));
      n++;
    }
    // Ce qui a changé pendant l'envoi part en direct (ici : la différence)
    Y.applyUpdate(dst, Y.encodeStateAsUpdate(src, Y.encodeStateVector(dst)));
    identical(src, dst, { liveChanges: true });
  });

  it('chunks applied out of order still converge', () => {
    const src = buildDoc(1500, 1);
    const chunks = Array.from(sliceState(src, new Map(), 16 * 1024));
    for (let i = 0; i + 1 < chunks.length; i += 2) [chunks[i], chunks[i + 1]] = [chunks[i + 1], chunks[i]];
    const dst = new Y.Doc();
    for (const c of chunks) Y.applyUpdate(dst, c);
    expect(noPending(dst)).toBe(true);
    expect(svEq(src, dst)).toBe(true);
    expect(sortedJson(dst)).toBe(sortedJson(src));
  });

  it('nothing to send to an up-to-date peer but the delete set', () => {
    const src = buildDoc(200, 0);
    const chunks = Array.from(sliceState(src, Y.decodeStateVector(Y.encodeStateVector(src)), MAX));
    const dst = new Y.Doc();
    Y.applyUpdate(dst, Y.encodeStateAsUpdate(src));
    for (const c of chunks) {
      const probe = new Y.Doc();
      Y.applyUpdate(probe, c);
      expect(probe.store.clients.size).toBe(0);
    }
  });
});

describe('sliceState and the Yjs version', () => {
  it('the self-check passes with the installed Yjs', () => {
    expect(sliceSupported()).toBe(true);
  });

  it('Yjs is still 13.6.x (the slicer reads its internals: re-check before upgrading)', () => {
    // Resolved by Node: Yjs may be hoisted to a workspace root, outside this package's node_modules
    const pkg = JSON.parse(readFileSync(createRequire(import.meta.url).resolve('yjs/package.json'), 'utf8')) as { version: string };
    expect(pkg.version).toMatch(/^13\.6\./);
  });
});
