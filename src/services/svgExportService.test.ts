import { describe, it, expect } from 'vitest';
import type { Element, Link } from '../types';
import { DEFAULT_LINK_VISUAL } from '../types';
import { annotationLines, buildHeaderSVG, buildSVGExport, computeNodeLayout, firstFileDrawn, fitLabelLines, resolveExportColor } from './svgExportService';

function makeElement(id: string, color: string): Element {
  return {
    id,
    dossierId: 'd1',
    label: 'Cible',
    position: { x: 0, y: 0 },
    tags: [],
    properties: [],
    assetIds: [],
    visual: { color, shape: 'rectangle' },
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as Element;
}

const SETTINGS = { linkAnchorMode: 'auto', linkCurveMode: 'straight' } as const;

describe('svgExportService colour handling', () => {
  it('does not let a colour break out of a fill attribute', () => {
    // resolveColor used to return the value verbatim, and colours reach us from
    // imported archives and collaboration peers. The .svg executes on open.
    const svg = buildSVGExport([makeElement('a', 'red" onload="alert(1)')], [], SETTINGS);
    expect(svg).not.toContain('onload=');
    expect(svg).not.toContain('alert(1)');
  });

  it('strips a closing-tag payload smuggled through a colour', () => {
    const svg = buildSVGExport([makeElement('a', '"/><script>alert(1)</script><rect fill="')], [], SETTINGS);
    expect(svg).not.toContain('<script>');
  });

  it('keeps legitimate colours untouched', () => {
    const svg = buildSVGExport([makeElement('a', '#ff8800')], [], SETTINGS);
    expect(svg).toContain('#ff8800');
  });
});

function makeNode(id: string, x: number): Element {
  return { ...makeElement(id, '#ffffff'), label: id, position: { x, y: 0 } } as Element;
}

function makeLink(id: string, overrides: Partial<Link> = {}): Link {
  return {
    id, dossierId: 'd1', fromId: 'a', toId: 'b', sourceHandle: null, targetHandle: null,
    label: id, notes: '', tags: [], properties: [], directed: true, direction: 'forward',
    confidence: null, source: '', date: null, dateRange: null,
    visual: { ...DEFAULT_LINK_VISUAL, color: '#333333' }, curveOffset: { x: 0, y: 0 },
    createdAt: new Date(), updatedAt: new Date(),
    ...overrides,
  } as Link;
}

describe('svgExportService links', () => {
  const nodes = [makeNode('a', 0), makeNode('b', 400)];
  const parallel = [makeLink('l1'), makeLink('l2'), makeLink('l3')];

  for (const linkCurveMode of ['straight', 'curved', 'orthogonal'] as const) {
    it(`draws parallel links apart, each with its own arrow (${linkCurveMode})`, () => {
      const svg = buildSVGExport(nodes, parallel, { linkAnchorMode: 'auto', linkCurveMode });
      const paths = [...svg.matchAll(/<g id="edge-[^"]+">\s*<path d="([^"]+)"/g)].map(m => m[1]);
      const arrows = [...svg.matchAll(/<polygon points="([^"]+)"/g)].map(m => m[1].split(' ')[0]);
      expect(paths).toHaveLength(3);
      expect(new Set(paths).size).toBe(3);
      expect(new Set(arrows).size).toBe(3);
    });
  }

  it('uses the right-angle offset in orthogonal mode, not the curve offset', () => {
    const settings = { linkAnchorMode: 'auto', linkCurveMode: 'orthogonal' } as const;
    const plain = buildSVGExport(nodes, [makeLink('l1')], settings);
    const curved = buildSVGExport(nodes, [makeLink('l1', { curveOffset: { x: 0, y: 80 } })], settings);
    const moved = buildSVGExport(nodes, [makeLink('l1', { orthogonalOffset: { x: 0, y: -60 } })], settings);
    expect(curved).toBe(plain);
    expect(moved).not.toBe(plain);
  });

  it('starts the links leaving one node side from one point when merged (one line out, then branching)', () => {
    const fan = [makeNode('a', 0), makeNode('b', 400), { ...makeNode('c', 400), position: { x: 400, y: 200 } } as Element];
    const out = [makeLink('ab', { fromId: 'a', toId: 'b', sourceHandle: 'source-right' }), makeLink('ac', { fromId: 'a', toId: 'c', sourceHandle: 'source-right' })];
    const starts = (svg: string) => [...svg.matchAll(/<g id="edge-[^"]+">\s*<path d="M ([-\d.]+) ([-\d.]+)/g)].map((m) => `${m[1]},${m[2]}`);
    const settings = { linkAnchorMode: 'manual', linkCurveMode: 'orthogonal' } as const;
    expect(new Set(starts(buildSVGExport(fan, out, { ...settings, linkMultiplicity: 'single' }))).size).toBe(1);
    expect(new Set(starts(buildSVGExport(fan, out, settings))).size).toBe(2);
  });

  it('draws the links between two elements as one line, its labels listed with their colours, when merged', () => {
    const coloured = parallel.map((l, i) => ({ ...l, visual: { ...l.visual, color: ['#e07a5f', '#4a8c59', '#c9952c'][i] } }));
    const merged = buildSVGExport(nodes, coloured, { linkAnchorMode: 'auto', linkCurveMode: 'straight', linkMultiplicity: 'single' });
    const paths = [...merged.matchAll(/<g id="edge-[^"]+">/g)];
    expect(paths).toHaveLength(1);
    // On paper there is no hover: the line lists its links' labels, each behind its colour
    for (const l of coloured) expect(merged).toContain(`>${l.label}</text>`);
    const swatches = [...merged.matchAll(/<rect [^>]*width="8" height="8"[^>]*fill="([^"]+)"/g)].map((m) => m[1]);
    expect(swatches).toEqual(['#e07a5f', '#4a8c59', '#c9952c']);
    // Separate (default): one line each
    expect([...buildSVGExport(nodes, parallel, { linkAnchorMode: 'auto', linkCurveMode: 'straight' }).matchAll(/<g id="edge-[^"]+">/g)]).toHaveLength(3);
  });

  it('draws a straight link through its bend points, in straight mode only', () => {
    const link = makeLink('l1', { bendPoints: [{ x: 0, y: 150 }] });
    const straight = buildSVGExport(nodes, [link], { linkAnchorMode: 'auto', linkCurveMode: 'straight' });
    const path = straight.match(/<g id="edge-[^"]+">\s*<path d="([^"]+)"/)![1];
    expect(path.split(' L ')).toHaveLength(3);
    const curved = buildSVGExport(nodes, [link], { linkAnchorMode: 'auto', linkCurveMode: 'curved' });
    expect(curved).toBe(buildSVGExport(nodes, [makeLink('l1')], { linkAnchorMode: 'auto', linkCurveMode: 'curved' }));
  });

  it('draws a right-angle route drawn by hand through its segments, in orthogonal mode only', () => {
    // Down at x 250, along y 120, back up at x 350: two corners at y 120
    const bends = { first: 'x' as const, positions: [250, 120, 350] };
    const link = makeLink('l1', { orthogonalRoute: bends });
    const orthogonal = buildSVGExport(nodes, [link], { linkAnchorMode: 'auto', linkCurveMode: 'orthogonal' });
    const path = orthogonal.match(/<g id="edge-[^"]+">\s*<path d="([^"]+)"/)![1];
    const ys = [...path.matchAll(/L (-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[2]));
    expect(ys.filter((y) => y > 100)).toHaveLength(2);
    const curved = buildSVGExport(nodes, [link], { linkAnchorMode: 'auto', linkCurveMode: 'curved' });
    expect(curved).toBe(buildSVGExport(nodes, [makeLink('l1')], { linkAnchorMode: 'auto', linkCurveMode: 'curved' }));
  });
});

describe('resolveExportColor', () => {
  it('turns theme variables into the current palette, state colours included', () => {
    expect(resolveExportColor('var(--color-accent)')).toBe('#e07a5f');
    expect(resolveExportColor('var(--color-success)')).toBe('#4a8c59');
  });

  it('falls back on an unknown variable, a missing or an unsafe colour', () => {
    expect(resolveExportColor('var(--color-unknown)', '#123456')).toBe('#123456');
    expect(resolveExportColor(undefined, '#123456')).toBe('#123456');
    expect(resolveExportColor('red;background:url(x)', '#123456')).toBe('#123456');
  });
});

describe('svgExportService link dates', () => {
  const nodes = [makeNode('a', 0), makeNode('b', 400)];
  const dated = makeLink('l1', { dateRange: { start: new Date(2019, 2, 12), end: null } });
  const settings = { linkAnchorMode: 'auto', linkCurveMode: 'straight' } as const;

  it('writes the dates under the label when the option is on', () => {
    expect(buildSVGExport(nodes, [dated], settings)).not.toContain('12 mars 2019');
    const svg = buildSVGExport(nodes, [dated], { ...settings, linkDatesLanguage: 'fr' });
    expect(svg).toContain('12 mars 2019 → …');
  });

  it('writes nothing for an undated link or a merged line', () => {
    expect(buildSVGExport(nodes, [makeLink('l1')], { ...settings, linkDatesLanguage: 'fr' })).not.toContain('font-size="9"');
    const merged = buildSVGExport(nodes, [dated, makeLink('l2', { dateRange: dated.dateRange })], { ...settings, linkDatesLanguage: 'fr', linkMultiplicity: 'single' });
    expect(merged).not.toContain('12 mars 2019');
  });
});

describe('svgExportService tag icons', () => {
  const square = { ...makeElement('a', '#fde68a'), label: 'Durand', visual: { color: '#fde68a', shape: 'square' } } as unknown as Element;
  const circle = { ...makeElement('b', '#fde68a'), label: 'Martin', visual: { color: '#fde68a', shape: 'circle' } } as unknown as Element;
  const icon = (_el: Element, size: number) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24"><path d="M1 1"/></svg>`;

  it('draws an element as its icon, its name under it, when the option gives one', () => {
    const svg = buildSVGExport([square, circle], [], { ...SETTINGS, iconMarkup: icon });
    expect(svg.match(/<svg x="[\d.]+" y="[\d.]+" width="\d+"/g)).toHaveLength(2);
    // Square: the name in a bar at its foot; circle: under it
    expect(svg).toMatch(/<rect [^>]*fill="#f7f4ef"\/>\s*<line [^>]*\/>\s*<text [^>]*>Durand<\/text>/);
    expect(svg).toMatch(/<text [^>]*stroke="#faf8f5"[^>]*>Martin<\/text>/);
  });

  it('draws the element as usual when there is no icon', () => {
    const svg = buildSVGExport([square], [], { ...SETTINGS, iconMarkup: () => null });
    expect(svg).not.toContain('<svg x=');
    expect(svg).toContain('>Durand</text>');
  });
});

describe('svgExportService element labels', () => {
  const settings = { linkAnchorMode: 'auto', linkCurveMode: 'straight' } as const;
  const node = (label: string, shape: string) => ({ ...makeElement('n', '#ffffff'), label, visual: { color: '#ffffff', shape, size: 'medium' } }) as unknown as Element;

  it('wraps a long name over lines instead of cutting it', () => {
    const svg = buildSVGExport([node('Société civile immobilière des Trois Chênes', 'rectangle')], [], settings);
    const text = [...svg.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)].map((m) => m[1]).join(' ');
    expect(text).toBe('Société civile immobilière des Trois Chênes');
  });

  it('ends with an ellipsis what the body cannot hold', () => {
    const svg = buildSVGExport([node('un deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize '.repeat(3).trim(), 'circle')], [], settings);
    expect(svg).toContain('…');
  });

  it('draws the hexagon outline', () => {
    expect(buildSVGExport([node('Lieu', 'hexagon')], [], settings)).toMatch(/<polygon points="(?:[\d.-]+,[\d.-]+ ){5}[\d.-]+,[\d.-]+"/);
  });
});

describe('fitLabelLines', () => {
  it('cuts a word longer than a line', () => {
    expect(fitLabelLines('Anticonstitutionnellement', 10, 5)).toEqual(['Anticonsti', 'tutionnell', 'ement']);
  });
  it('keeps to the lines the body holds', () => {
    expect(fitLabelLines('aa bb cc dd', 2, 2)).toEqual(['aa', 'b…']);
  });
});

describe('elements drawn as their image', () => {
  const photo = (hideMedia?: boolean) => ({
    ...makeElement('p', '#ffffff'),
    label: 'IMG_0292_avec_un_nom_de_fichier_long.PNG',
    assetIds: ['img1'],
    visual: { color: '#ffffff', shape: 'rectangle', size: 'medium', ...(hideMedia ? { hideMedia: true } : {}) },
  }) as unknown as Element;
  const images = new Map([['img1', 'data:image/png;base64,AAAA']]);

  it('take the square footprint of an image, as on the canvas', () => {
    const { dimensions } = computeNodeLayout([photo()], (el) => firstFileDrawn(el, images));
    expect(dimensions.get('p')).toEqual({ width: 96, height: 96 });
    const svg = buildSVGExport([photo()], [], { ...SETTINGS, assetDataUrls: images });
    expect(svg).toMatch(/<image [^>]*width="96"/);
  });

  it('keep their usual frame, without the image, when the media is hidden', () => {
    expect(firstFileDrawn(photo(true), images)).toBe(false);
    const svg = buildSVGExport([photo(true)], [], { ...SETTINGS, assetDataUrls: images });
    expect(svg).not.toContain('<image ');
  });
});

describe('a note in the export', () => {
  it('wraps each paragraph to its width, as many lines as its height holds, an ellipsis past them', () => {
    const dims = { width: 16 + 6.5 * 20, height: 12 + 16 * 4 };
    const text = 'Les MT20 ne donnent pas d\u2019\u00e9tat de la ligne au moment des appels';
    const lines = annotationLines([text], dims);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((l) => l.length <= 20)).toBe(true);
    expect(lines.join(' ')).toBe(text);
    // A bullet, then more than the note holds: four lines, the last one cut
    const long = annotationLines(['- ' + text, text], dims);
    expect(long).toHaveLength(4);
    expect(long[0]!.startsWith('  \u2022 ')).toBe(true);
    expect(long[3]!.endsWith('\u2026')).toBe(true);
  });
});

describe('svgExportService header', () => {
  it('writes nothing when the header is empty', () => {
    expect(buildHeaderSVG({}, 0, 0, 400)).toBeNull();
    expect(buildHeaderSVG({ title: '  ', note: '\n\n' }, 0, 0, 400)).toBeNull();
  });

  it('wraps the title and the note to the width, escaped', () => {
    const header = buildHeaderSVG({
      title: 'D <t> & co',
      date: '23 décembre 2026',
      note: 'mot '.repeat(60).trim(),
    }, 10, 20, 200)!;
    expect(header.svg).toContain('D &lt;t&gt; &amp; co');
    expect(header.svg).toContain('23 décembre 2026');
    const noteLines = [...header.svg.matchAll(/fill="#3d3833">([^<]*)</g)].map((m) => m[1]!);
    expect(noteLines.length).toBeGreaterThan(1);
    for (const line of noteLines) expect(line.length).toBeLessThanOrEqual(Math.floor(200 / 6.5));
    expect(header.height).toBeGreaterThan(26 + 18 + 16 * noteLines.length - 1);
  });

  it('grows the drawing above the graph', () => {
    const nodes = [makeElement('a', '#ff8800')];
    const plain = buildSVGExport(nodes, [], SETTINGS);
    const headed = buildSVGExport(nodes, [], { ...SETTINGS, header: { title: 'Mon dossier', date: '23/12/2026' } });
    const box = (svg: string) => svg.match(/viewBox="([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/)!.slice(1).map(Number);
    const [, y0, , h0] = box(plain);
    const [, y1, , h1] = box(headed);
    expect(headed).toContain('<g id="header">');
    expect(headed).toContain('Mon dossier');
    expect(y1).toBeLessThan(y0!);
    expect(h1).toBeGreaterThan(h0!);
  });
});
