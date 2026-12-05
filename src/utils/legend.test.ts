import { describe, it, expect } from 'vitest';
import type { Element, LegendEntry, Link, TagSet } from '../types';
import { collectLegendCandidates, isLegend, LEGEND_MAX_ENTRIES, mergeLegend, withoutPart } from './legend';
import { buildSVGExport, legendSVGDocument } from '../services/svgExportService';

const el = (color: string, shape = 'circle', over: Record<string, unknown> = {}) =>
  ({ id: Math.random().toString(), position: { x: 0, y: 0 }, label: 'A', visual: { color, shape }, ...over }) as unknown as Element;
const lk = (color: string, style = 'solid') => ({ visual: { color, style } }) as unknown as Link;
const family = (name: string, color: string | null, shape: string | null = null) =>
  ({ name, defaultVisual: { color, shape, icon: null } }) as unknown as TagSet;

describe('isLegend', () => {
  it('accepts combined and single visuals', () => {
    expect(isLegend([
      { target: 'element', color: '#ff0000', shape: 'circle', label: 'Suspect' },
      { target: 'element', color: '#00ff00', label: 'Témoin' },
      { target: 'link', style: 'dashed', label: 'Supposé' },
    ])).toBe(true);
  });

  it('refuses parts that do not fit the target, empty visuals, duplicates and oversize', () => {
    expect(isLegend([{ target: 'node', color: '#000', label: '' }])).toBe(false);
    expect(isLegend([{ target: 'element', shape: 'star', label: '' }])).toBe(false);
    expect(isLegend([{ target: 'element', style: 'dashed', label: '' }])).toBe(false);
    expect(isLegend([{ target: 'link', shape: 'circle', label: '' }])).toBe(false);
    expect(isLegend([{ target: 'link', label: 'nothing' }])).toBe(false);
    expect(isLegend([{ target: 'link', color: '#000', label: 'a' }, { target: 'link', color: '#000', label: 'b' }])).toBe(false);
    expect(isLegend([{ target: 'link', color: '#000', label: 'x'.repeat(81) }])).toBe(false);
    expect(isLegend('legend')).toBe(false);
  });
});

describe('withoutPart', () => {
  it('leaves out a part, never the last one', () => {
    const entry: LegendEntry = { target: 'element', color: '#f00', shape: 'circle', label: 'Suspect' };
    expect(withoutPart(entry, 'shape')).toEqual({ target: 'element', color: '#f00', label: 'Suspect' });
    expect(withoutPart({ target: 'element', color: '#f00', label: '' }, 'color')).toBeNull();
  });
});

describe('collectLegendCandidates', () => {
  it('proposes the combinations in use, leaving out groups, annotations and the solid style', () => {
    const candidates = collectLegendCandidates(
      [el('#f00'), el('#f00'), el('#f00', 'square'), el('#00f', 'circle', { isGroup: true }), el('#ff0', 'circle', { isAnnotation: true })],
      [lk('#333'), lk('#333', 'dashed')],
    );
    expect(candidates).toEqual([
      { target: 'element', color: '#f00', shape: 'circle', count: 2 },
      { target: 'element', color: '#f00', shape: 'square', count: 1 },
      { target: 'link', color: '#333', style: undefined, count: 1 },
      { target: 'link', color: '#333', style: 'dashed', count: 1 },
    ]);
  });

  it('adds a line per tag visual, with only the parts the tag sets, named after it', () => {
    const candidates = collectLegendCandidates(
      [el('#f00', 'circle', { tags: ['suspect'] }), el('#f00', 'square', { tags: ['Suspect'] }), el('#0f0', 'diamond', { tags: ['Lieu'] }), el('#00f', 'circle', { tags: ['Suspect'] })],
      [],
      [family('Suspect', '#F00'), family('Lieu', '#0f0', 'diamond')],
    );
    // Colour alone (the tag sets no shape), on the two red elements
    expect(candidates).toContainEqual({ target: 'element', color: '#f00', shape: undefined, count: 2, tagLabel: 'Suspect' });
    // Combination in use, named after the tag that sets both
    expect(candidates).toContainEqual({ target: 'element', color: '#0f0', shape: 'diamond', count: 1, tagLabel: 'Lieu' });
    // The blue element does not show the tag's colour
    expect(candidates.find((c) => c.color === '#00f')?.tagLabel).toBeUndefined();
  });
});

describe('mergeLegend', () => {
  it('keeps the current meaning of a visual and adds the others', () => {
    const current: LegendEntry[] = [{ target: 'element', color: '#f00', label: 'Mine' }];
    const merged = mergeLegend(current, [
      { target: 'element', color: '#f00', label: 'Theirs' },
      { target: 'element', color: '#f00', shape: 'circle', label: 'Combined' },
      { target: 'link', style: 'dotted', label: 'Rumour' },
    ]);
    expect(merged.map((e) => e.label)).toEqual(['Mine', 'Combined', 'Rumour']);
  });

  it('stays within the limit', () => {
    const many = Array.from({ length: LEGEND_MAX_ENTRIES + 5 }, (_, i) => ({ target: 'link' as const, color: `#${i}`, label: '' }));
    expect(mergeLegend([], many)).toHaveLength(LEGEND_MAX_ENTRIES);
  });
});

describe('legend in the SVG export', () => {
  const nodes = [el('#ff8800')];
  const settings = { linkAnchorMode: 'auto', linkCurveMode: 'straight' } as const;

  it('draws the labelled entries under the graph, escaped, a shape filled with its colour', () => {
    const svg = buildSVGExport(nodes, [], {
      ...settings,
      legend: { title: 'Légende', entries: [
        { target: 'element', color: '#123456', shape: 'circle', label: '<b>Cible</b>' },
        { target: 'link', style: 'dashed', label: '' },
      ] },
    });
    expect(svg).toContain('<g id="legend">');
    expect(svg).toMatch(/<circle [^>]*fill="#123456"/);
    expect(svg).toContain('&lt;b&gt;Cible&lt;/b&gt;');
    expect(svg).not.toContain('<b>');
    expect(svg.match(/<line /g)).toBeNull();
    const height = (s: string) => Number(s.match(/height="([\d.]+)">/)?.[1]);
    expect(height(svg)).toBeGreaterThan(height(buildSVGExport(nodes, [], settings)));
  });

  it('draws nothing when no entry has a label', () => {
    const svg = buildSVGExport(nodes, [], { ...settings, legend: { title: 'Légende', entries: [{ target: 'link', color: '#000', label: '' }] } });
    expect(svg).not.toContain('id="legend"');
  });
});

describe('legendSVGDocument', () => {
  it('is a standalone SVG of the labelled entries, null without any', () => {
    const svg = legendSVGDocument('Légende', [{ target: 'element', color: '#123456', label: 'Témoin' }]);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 [\d.]+ [\d.]+"/);
    expect(svg).toContain('Témoin');
    expect(legendSVGDocument('Légende', [{ target: 'element', color: '#123456', label: '' }])).toBeNull();
  });
});

describe('zone entries', () => {
  const zoneGeo = { type: 'polygon', coordinates: [[0, 0], [1, 0], [1, 1]], center: { lat: 0.5, lng: 0.5 } };

  it('accept a colour alone', () => {
    expect(isLegend([{ target: 'zone', color: '#0f0', label: 'Secteur' }])).toBe(true);
    expect(isLegend([{ target: 'zone', label: 'Secteur' }])).toBe(false);
    expect(isLegend([{ target: 'zone', color: '#0f0', shape: 'circle', label: '' }])).toBe(false);
  });

  it('are proposed from the zones in use, after elements, named after a tag of that colour', () => {
    const candidates = collectLegendCandidates(
      [el('#0f0', 'square', { geo: zoneGeo, tags: ['Secteur'] }), el('#0f0', 'circle', { geo: zoneGeo }), el('#f00')],
      [lk('#333', 'dashed')],
      [family('Secteur', '#0F0')],
    );
    expect(candidates.map((c) => c.target)).toEqual(['element', 'element', 'element', 'element', 'zone', 'link']);
    expect(candidates).toContainEqual({ target: 'zone', color: '#0f0', count: 2, tagLabel: 'Secteur' });
  });

  it('are drawn as a translucent outline in the SVG legend', () => {
    const svg = legendSVGDocument('Légende', [{ target: 'zone', color: '#00ff00', label: 'Secteur' }]);
    expect(svg).toMatch(/<polygon points="[^"]+" fill="#00ff00" fill-opacity="0.3" stroke="#00ff00"/);
  });
});
