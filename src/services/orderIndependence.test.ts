// The suggestions, the merge candidates and the graph analyses take the
// elements and links in the order of their ids: shuffled, the same dossier
// gives exactly the same result (the order the Y.Doc, an import or the
// storage gives them in no longer matters).
import { describe, expect, it } from 'vitest';
import type { Element, Link, Property } from '../types';
import { findMergeCandidates } from './dedup/candidates';
import { analyzeLinkSuggestions } from './linkSuggestions';
import { insightsService } from './insightsService';

/** Small seeded generator (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]!;
  const shuffle = <T>(xs: readonly T[]): T[] => {
    const out = [...xs];
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(i + 1);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };
  return { int, pick, shuffle };
}

const NAMES = ['Jean Dupont', 'Jean Dupond', 'J. Dupont', 'Dupont Jean', 'Marie Curie', 'Marie Curry', 'Zoé Martin', 'Zoe Martin', 'Société Alpha', 'Alpha SA'];
const PHONES = ['06 12 34 56 78', '+33 6 12 34 56 78', '07 98 76 54 32', '0612345678'];
const CITIES = ['Lyon', 'lyon', 'Paris', 'Marseille'];

function dossier(seed: number): { elements: Element[]; links: Link[] } {
  const r = rng(seed);
  const elements: Element[] = Array.from({ length: 30 + r.int(30) }, (_, i) => {
    const properties: Property[] = [];
    if (r.int(2) === 0) properties.push({ key: r.pick(['Téléphone', 'téléphone', 'Tel']), value: r.pick(PHONES), type: 'text' });
    if (r.int(2) === 0) properties.push({ key: 'Ville', value: r.pick(CITIES), type: 'text' });
    const lat = 45.76 + r.int(40) / 10_000;
    const lng = 4.83 + r.int(40) / 10_000;
    return {
      id: `e${String(r.int(1000)).padStart(3, '0')}-${i}`,
      label: r.pick(NAMES),
      notes: '',
      tags: r.int(3) === 0 ? [r.pick(['suspect', 'témoin'])] : [],
      properties,
      source: r.int(4) === 0 ? r.pick(['https://example.org/a', 'https://example.org/a/', 'https://example.org/b']) : '',
      assetIds: [],
      geo: r.int(3) === 0 ? { type: 'point', lat, lng } : null,
      date: r.int(3) === 0 ? new Date(2024, 2, 5, 10 + r.int(3)) : null,
      dateRange: null,
      events: [],
      isGroup: false,
      isAnnotation: false,
      parentGroupId: null,
      childIds: [],
      confidence: null,
    } as unknown as Element;
  });
  const ids = elements.map((e) => e.id);
  const links: Link[] = Array.from({ length: elements.length + r.int(elements.length) }, (_, i) => {
    const fromId = r.pick(ids);
    return { id: `l${String(r.int(1000)).padStart(3, '0')}-${i}`, fromId, toId: r.int(10) === 0 ? fromId : r.pick(ids), directed: r.int(2) === 0, direction: 'none' } as unknown as Link;
  });
  return { elements, links };
}

describe('order of the elements and links given', () => {
  for (let seed = 1; seed <= 25; seed++) {
    it(`dossier ${seed}: merge candidates, link suggestions and graph analyses do not depend on it`, () => {
      const { elements, links } = dossier(seed);
      const r = rng(1000 + seed);
      const shuffledElements = r.shuffle(elements);
      const shuffledLinks = r.shuffle(links);

      expect(findMergeCandidates(shuffledElements, { minRank: 0 })).toEqual(findMergeCandidates(elements, { minRank: 0 }));

      const options = { nearbyRadius: 300, meeting: { radius: 300, window: 3_600_000 } } as never;
      expect(analyzeLinkSuggestions(shuffledElements, shuffledLinks, [], options)).toEqual(analyzeLinkSuggestions(elements, links, [], options));

      // The analyses, without the time they were computed at
      const analyses = () => {
        const { computedAt: _at, ...insights } = insightsService.computeInsights() as unknown as Record<string, unknown>;
        void _at;
        return { insights, cycles: insightsService.findCycles(6, 100) };
      };
      insightsService.buildGraph(elements, links);
      const reference = analyses();
      insightsService.buildGraph(shuffledElements, shuffledLinks);
      expect(analyses()).toEqual(reference);
    });
  }
});
