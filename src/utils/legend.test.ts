import { describe, it, expect } from 'vitest';
import type { Element, LegendEntry, Link, TagSet } from '../types';
import { collectLegendCandidates, isLegend, LEGEND_MAX_ENTRIES, mergeLegend } from './legend';
import { buildSVGExport } from '../services/svgExportService';

const el = (color: string, shape = 'circle', over: Record<string, unknown> = {}) =>
  ({ id: Math.random().toString(), position: { x: 0, y: 0 }, label: 'A', visual: { color, shape }, ...over }) as unknown as Element;
const lk = (color: string, style = 'solid') => ({ visual: { color, style } }) as unknown as Link;

describe('isLegend', () => {
  it('accepts a well-formed legend', () => {
    expect(isLegend([{ kind: 'elementColor', value: '#ff0000', label: 'Suspect' }, { kind: 'linkStyle', value: 'dashed', label: 'Supposé' }])).toBe(true);
  });

  it('refuses unknown kinds, shapes and styles, duplicates and oversize', () => {
    expect(isLegend([{ kind: 'nodeIcon', value: 'x', label: '' }])).toBe(false);
    expect(isLegend([{ kind: 'elementShape', value: 'star', label: '' }])).toBe(false);
    expect(isLegend([{ kind: 'linkStyle', value: 'wavy', label: '' }])).toBe(false);
    expect(isLegend([{ kind: 'linkColor', value: '#000', label: 'a' }, { kind: 'linkColor', value: '#000', label: 'b' }])).toBe(false);
    expect(isLegend([{ kind: 'linkColor', value: '#000', label: 'x'.repeat(81) }])).toBe(false);
    expect(isLegend('legend')).toBe(false);
  });
});

describe('collectLegendCandidates', () => {
  it('counts the visuals in use, leaving out groups, annotations and solid links', () => {
    const candidates = collectLegendCandidates(
      [el('#f00'), el('#f00', 'square'), el('#0f0'), el('#00f', 'circle', { isGroup: true }), el('#ff0', 'circle', { isAnnotation: true })],
      [lk('#333'), lk('#333', 'dashed')],
    );
    expect(candidates).toEqual([
      { kind: 'elementColor', value: '#f00', count: 2 },
      { kind: 'elementColor', value: '#0f0', count: 1 },
      { kind: 'elementShape', value: 'circle', count: 2 },
      { kind: 'elementShape', value: 'square', count: 1 },
      { kind: 'linkColor', value: '#333', count: 2 },
      { kind: 'linkStyle', value: 'dashed', count: 1 },
    ]);
  });
});

describe('collectLegendCandidates with tags', () => {
  const family = (name: string, color: string | null, shape: string | null = null) =>
    ({ name, defaultVisual: { color, shape, icon: null } }) as unknown as TagSet;

  it('names a visual after the tag whose default visual it is', () => {
    const candidates = collectLegendCandidates(
      [el('#F00', 'circle', { tags: ['suspect'] }), el('#f00', 'circle', { tags: ['Suspect', 'témoin'] }), el('#0f0', 'diamond', { tags: ['Lieu'] }), el('#00f', 'circle', { tags: ['Suspect'] })],
      [],
      [family('Suspect', '#f00'), family('Témoin', '#f00'), family('Lieu', '#ff0', 'diamond')],
    );
    const label = (kind: string, value: string) => candidates.find((c) => c.kind === kind && c.value === value)?.tagLabel;
    expect(label('elementColor', '#F00')).toBe('Suspect');
    expect(label('elementColor', '#0f0')).toBeUndefined();
    expect(label('elementColor', '#00f')).toBeUndefined();
    expect(label('elementShape', 'diamond')).toBe('Lieu');
  });
});

describe('mergeLegend', () => {
  it('keeps the current meaning of a visual and adds the others', () => {
    const current: LegendEntry[] = [{ kind: 'elementColor', value: '#f00', label: 'Mine' }];
    const merged = mergeLegend(current, [
      { kind: 'elementColor', value: '#f00', label: 'Theirs' },
      { kind: 'linkStyle', value: 'dotted', label: 'Rumour' },
    ]);
    expect(merged.map((e) => e.label)).toEqual(['Mine', 'Rumour']);
  });

  it('stays within the limit', () => {
    const many = Array.from({ length: LEGEND_MAX_ENTRIES + 5 }, (_, i) => ({ kind: 'linkColor' as const, value: `#${i}`, label: '' }));
    expect(mergeLegend([], many)).toHaveLength(LEGEND_MAX_ENTRIES);
  });
});

describe('legend in the SVG export', () => {
  const nodes = [el('#ff8800')];
  const settings = { linkAnchorMode: 'auto', linkCurveMode: 'straight' } as const;

  it('draws the labelled entries under the graph, escaped', () => {
    const svg = buildSVGExport(nodes, [], {
      ...settings,
      legend: { title: 'Légende', entries: [
        { kind: 'elementColor', value: '#ff8800', label: '<b>Cible</b>' },
        { kind: 'linkStyle', value: 'dashed', label: '' },
      ] },
    });
    expect(svg).toContain('<g id="legend">');
    expect(svg).toContain('&lt;b&gt;Cible&lt;/b&gt;');
    expect(svg).not.toContain('<b>');
    expect(svg.match(/<line /g)).toBeNull();
    const height = (s: string) => Number(s.match(/height="([\d.]+)">/)?.[1]);
    expect(height(svg)).toBeGreaterThan(height(buildSVGExport(nodes, [], settings)));
  });

  it('draws nothing when no entry has a label', () => {
    const svg = buildSVGExport(nodes, [], { ...settings, legend: { title: 'Légende', entries: [{ kind: 'linkColor', value: '#000', label: '' }] } });
    expect(svg).not.toContain('id="legend"');
  });
});
