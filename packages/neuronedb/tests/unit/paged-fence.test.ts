// Repères paginés (PagedFence) : un repère sur FENCE_TOP reste en mémoire, les autres se relisent dans
// le fichier trié. Assez de chaînes pour plusieurs blocs de repères (FENCE × FENCE_TOP chaînes chacun),
// avec et sans clé, cache plus petit que le fichier.

import { describe, expect, it } from 'vitest';
import { createRng, randInt } from '../../generator/rng';
import { BlockCache } from '../../src/storage/cache';
import { MemoryDir } from '../../src/storage/fs';
import { FENCE, FENCE_KEPT, FENCE_TOP, SortedIndex, writeSortedIndex } from '../../src/storage/segment';
import { KeyRing } from '../../src/crypto/keys';

const B = 4096;

function reference(sorted: readonly string[], key: string): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]! < key) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

describe('repères paginés', () => {
  for (const keyed of [false, true]) {
    it(`${keyed ? 'avec' : 'sans'} clé : lowerBound identique à une recherche directe, sur 10,5 blocs de repères (plus que FENCE_KEPT)`, async () => {
      const rng = createRng('fence', String(keyed));
      const n = Math.floor(10.5 * FENCE * FENCE_TOP);
      // Chaînes distinctes (comme les clés du moteur : valeur ‖ id), de longueurs variées, non-ASCII compris
      const words = Array.from({ length: n }, (_, i) => `${String.fromCharCode(97 + randInt(rng, 26))}${i % 7 === 0 ? 'é' : ''}${randInt(rng, 1000)}\u0001${i}`);
      words.push('', 'zzzz');
      const sorted = words.sort();
      const dir = new MemoryDir();
      const ring = keyed ? (await KeyRing.create(new Uint8Array(32).fill(3))).ring : null;
      const files = await writeSortedIndex(dir, ring, B, sorted);
      const cache = new BlockCache(16 * B, B);
      const idx = await SortedIndex.open(dir, ring, cache, files);
      expect(idx.count).toBe(sorted.length);
      // Bornes : avant tout, chaque repère et ses voisins, après tout, et des clés au hasard
      const probes = ['', '\u0000', 'a', 'zzzz', 'zzzzz', '￿'];
      for (let g = 0; g * FENCE < sorted.length; g += 23) {
        const s = sorted[g * FENCE]!;
        probes.push(s, s + '\u0000', s.slice(0, -1));
      }
      for (let i = 0; i < 300; i++) probes.push(sorted[randInt(rng, sorted.length)]! + (i % 2 === 0 ? '' : '0'));
      for (const p of probes) expect(await idx.lowerBound(p), p).toBe(reference(sorted, p));
      // Mémoire : un repère sur FENCE × FENCE_TOP chaînes
      expect(idx.residentBytes).toBeLessThan((Math.ceil(sorted.length / (FENCE * FENCE_TOP)) + FENCE_KEPT * FENCE_TOP) * 64 + 16 * (FENCE_KEPT + 1));
    });
  }
});
