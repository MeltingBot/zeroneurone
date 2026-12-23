import { describe, expect, it } from 'vitest';
import type { Element, Link } from '../../types';
import { linksInView, shownElements, tabGhostIds } from './canvasMembership';

/** Small deterministic generator (the same draws at each run). */
function rng(seed: number) {
  let s = seed >>> 0;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % n;
  };
}

function dossier(seed: number) {
  const r = rng(seed);
  const n = 40 + r(40);
  const elements = Array.from({ length: n }, (_, i) => ({ id: `e${i}`, position: { x: r(1000), y: r(1000) } }) as unknown as Element);
  const links = Array.from({ length: n * 2 }, (_, i) => ({ id: `l${i}`, fromId: `e${r(n)}`, toId: `e${r(n)}` }) as unknown as Link);
  const pick = (k: number) => new Set(Array.from({ length: k }, () => `e${r(n)}`));
  return {
    r,
    elements,
    links,
    members: pick(r(12)),
    excluded: pick(r(4)),
    viewHidden: pick(r(5)),
    temporalHidden: pick(r(5)),
    temporalHiddenLinks: new Set(Array.from({ length: r(6) }, () => `l${r(n * 2)}`)),
  };
}

describe('canvas membership', () => {
  it('ghosts, elements and links in view follow their definitions on random dossiers', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const d = dossier(seed);
      const tab = d.r(3) === 0 ? null : 't';
      const ghosts = tabGhostIds(d.links, tab, d.members, d.excluded);
      // Ghosts: linked to a member, not a member, not excluded
      const wantGhosts = new Set<string>();
      if (tab !== null && d.members.size > 0) {
        for (const l of d.links) {
          for (const [a, b] of [[l.fromId, l.toId], [l.toId, l.fromId]]) {
            if (d.members.has(a) && !d.members.has(b) && !d.excluded.has(b)) wantGhosts.add(b);
          }
        }
      }
      expect(ghosts).toEqual(wantGhosts);

      const shown = shownElements(d.elements, { viewHiddenIds: d.viewHidden, temporalHiddenElementIds: d.temporalHidden, activeTabId: tab, tabMemberSet: d.members, ghostIds: ghosts });
      const inTab = (id: string) => tab === null || d.members.has(id) || ghosts.has(id);
      expect(shown.map((e) => e.id)).toEqual(d.elements.filter((e) => !d.viewHidden.has(e.id) && !d.temporalHidden.has(e.id) && inTab(e.id)).map((e) => e.id));

      const positions = new Map(shown.map((e) => [e.id, e.position]));
      const rect = { left: d.r(500), top: d.r(500), right: 500 + d.r(500), bottom: 500 + d.r(500) };
      const got = linksInView(d.links, positions, { temporalHiddenLinkIds: d.temporalHiddenLinks, viewHiddenIds: d.viewHidden }, rect);
      const inRect = (id: string) => {
        const p = positions.get(id)!;
        return p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom;
      };
      const want = d.links.filter((l) => !d.temporalHiddenLinks.has(l.id) && positions.has(l.fromId) && positions.has(l.toId) && (inRect(l.fromId) || inRect(l.toId)));
      expect(got.map((l) => l.id)).toEqual(want.map((l) => l.id));
    }
  });
});
