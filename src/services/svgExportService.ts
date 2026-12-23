import type { Element, Link, Position, LegendEntry } from '../types';
import { FONT_SIZE_PX, GROUP_TINT } from '../types';
import { computeElementDimensions } from '../utils/elementDimensions';
import { bundleLine, bundleLinks, type LinkBundle, type LinkMultiplicity } from '../utils/linkBundles';
import { safeColor, escapeXml } from '../utils/escapeHtml';
import { arrowPolygon, computeEdgeRoute, computeHandleSlots, withLineJumps, type EdgeRoute, type HandleSlots } from '../utils/edgeRouting';
import { svgLabelTspans, wrapLabelLines } from '../utils/wrapLabel';
import { isLightColor } from '../utils/themeColors';
import { linkDatesLabel } from '../utils/linkDates';
import { linkDirectionOf, resolveAbsolutePosition } from '../utils/graphFormat';

// ============================================================================
// TYPES
// ============================================================================

interface SVGExportSettings {
  linkAnchorMode: 'auto' | 'manual';
  linkCurveMode: 'straight' | 'curved' | 'orthogonal';
  /** Dossier setting: right-angle links jump over the ones they cross */
  linkJumps?: boolean;
  /** Map of assetId → base64 data URL for embedding media in SVG nodes */
  assetDataUrls?: Map<string, string>;
  /** Dossier option: link labels wrap past this many characters. */
  linkLabelWrap?: number;
  /** Fill behind the graph; null leaves it out (print on white paper). Default: canvas colour. */
  background?: string | null;
  /** Dossier option: several links between two elements drawn as one line */
  linkMultiplicity?: LinkMultiplicity;
  /** Dossier setting "link dates": language the dates are written in; absent = no dates */
  linkDatesLanguage?: string;
  /** Dossier legend drawn under the graph; entries without a label are left out */
  legend?: { title: string; entries: LegendEntry[] };
  /** Drawn above the graph, each part when given: a title, a date, a note (its paragraphs wrapped to the drawing's width) */
  header?: ExportHeader;
  /**
   * Display option "tag icons": the SVG of an element's icon, `size` px square,
   * or null when it is drawn as usual. The element is then drawn as its icon,
   * in place of its label or media, its name under it.
   */
  iconMarkup?: (element: Element, size: number) => string | null;
  /**
   * Whether an element is drawn as its media or icon: then it takes the
   * square footprint of an image, as on the canvas. Default: its first file
   * has an image in `assetDataUrls` and its media is not hidden.
   */
  drawnAsImage?: (element: Element) => boolean;
}

interface NodeDimensions {
  width: number;
  height: number;
}

// ============================================================================
// CSS VARIABLE RESOLUTION
// ============================================================================

/** Theme colours as literal values, for files that leave the app (SVG, HTML) */
const CSS_VAR_MAP: Record<string, string> = {
  '--color-bg-canvas': '#faf8f5',
  '--color-bg-primary': '#fffdf9',
  '--color-bg-secondary': '#f7f4ef',
  '--color-bg-tertiary': '#f0ece4',
  '--color-text-primary': '#3d3833',
  '--color-text-secondary': '#6b6560',
  '--color-text-tertiary': '#9a948d',
  '--color-border-default': '#e8e3db',
  '--color-border-strong': '#d4cec4',
  '--color-border-sketchy': '#b8b0a4',
  '--color-accent': '#e07a5f',
  '--color-accent-hover': '#c96a52',
  '--color-accent-light': '#fdf0ed',
  '--color-success': '#4a8c59',
  '--color-warning': '#c9952c',
  '--color-error': '#c75d5d',
  '--color-highlight': '#fef3c7',
  '--color-node-yellow': '#fcd34d',
  '--color-node-pink': '#f9a8d4',
  '--color-node-blue': '#93c5fd',
  '--color-node-green': '#86efac',
  '--color-node-orange': '#fdba74',
  '--color-node-purple': '#c4b5fd',
  '--color-node-red': '#fca5a5',
  '--color-node-cyan': '#67e8f9',
  '--color-node-lime': '#bef264',
};

/**
 * A colour as a literal value for an exported file: theme variables resolved,
 * anything else checked. Colours reach us from imported archives and
 * collaboration peers, so they cannot go straight into fill=/stroke= or style.
 */
export function resolveExportColor(color: string | undefined, fallback = '#9a948d'): string {
  if (!color) return fallback;
  if (color.startsWith('var(')) {
    const varName = color.match(/var\((--[^)]+)\)/)?.[1];
    return (varName && CSS_VAR_MAP[varName]) || fallback;
  }
  return safeColor(color, fallback);
}

const resolveColor = (color: string) => resolveExportColor(color);

// ============================================================================
// NODE DIMENSIONS (shared with the canvas)
// ============================================================================

/** Same footprint as the canvas draws (elementDimensions.ts), media aside */
function computeNodeDimensions(element: Element, hasImage: boolean): NodeDimensions {
  // A size missing or unknown (older or hand-made archives) is the medium one, as before
  const { size } = element.visual;
  const known = typeof size === 'number' || size === 'small' || size === 'medium' || size === 'large';
  return computeElementDimensions({ ...element.visual, size: known ? size : 'medium' }, element.label || 'Sans nom', hasImage);
}

/** An element drawn as the image of its first file, as on the canvas: one is there and the media is shown */
export function firstFileDrawn(element: Element, images: { has(assetId: string): boolean }): boolean {
  const first = element.assetIds?.[0];
  return !!first && images.has(first) && element.visual.hideMedia !== true;
}

/**
 * A label in lines as the canvas lays it out: words wrapped to the width, a
 * word longer than a line cut, and an ellipsis when it runs past `maxLines`.
 */
export function fitLabelLines(label: string, maxChars: number, maxLines: number): string[] {
  const width = Math.max(1, maxChars);
  const words = label.split(/\s+/).filter(Boolean)
    .flatMap((w) => (w.length <= width ? [w] : w.match(new RegExp(`.{1,${width}}`, 'gu')) ?? [w]));
  const lines = wrapLabelLines(words.join(' '), width);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, Math.max(1, maxLines || 1));
  const last = kept[kept.length - 1];
  kept[kept.length - 1] = (last.length >= width ? last.slice(0, width - 1) : last) + '\u2026';
  return kept;
}

// ============================================================================
// EDGE GEOMETRY (replicates CustomEdge.tsx logic)
// ============================================================================

function calculateBestHandles(sourcePos: Position, targetPos: Position): { sourceHandle: string; targetHandle: string } {
  const dx = targetPos.x - sourcePos.x;
  const dy = targetPos.y - sourcePos.y;
  if (Math.abs(dx) > Math.abs(dy)) {
    return dx > 0
      ? { sourceHandle: 'source-right', targetHandle: 'target-left' }
      : { sourceHandle: 'source-left', targetHandle: 'target-right' };
  } else {
    return dy > 0
      ? { sourceHandle: 'source-bottom', targetHandle: 'target-top' }
      : { sourceHandle: 'source-top', targetHandle: 'target-bottom' };
  }
}

function getConnectionPoint(
  pos: Position,
  dims: NodeDimensions,
  handleId: string | null
): Position {
  const cx = pos.x + dims.width / 2;
  const cy = pos.y + dims.height / 2;
  if (!handleId) return { x: cx, y: cy };
  const position = handleId.split('-')[1];
  switch (position) {
    case 'top': return { x: cx, y: pos.y };
    case 'bottom': return { x: cx, y: pos.y + dims.height };
    case 'left': return { x: pos.x, y: cy };
    case 'right': return { x: pos.x + dims.width, y: cy };
    default: return { x: cx, y: cy };
  }
}

function getStrokeDasharray(style: string, thickness: number): string | undefined {
  switch (style) {
    case 'dashed': return `${thickness * 4} ${thickness * 2}`;
    case 'dotted': return `${thickness} ${thickness * 2}`;
    default: return undefined;
  }
}

// ============================================================================
// SVG BUILDING
// ============================================================================

const FONT = `font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"`;
const LEGEND_ROW = 18;
const LEGEND_PAD = 8;
const LEGEND_SWATCH = 24;

function legendSwatchSVG(entry: LegendEntry, x: number, cy: number): string {
  const grey = '#6b6560';
  if (entry.target === 'link') {
    const stroke = entry.color ? resolveColor(entry.color) : grey;
    const dash = entry.style ? getStrokeDasharray(entry.style, 2) : undefined;
    return `<line x1="${x + 2}" y1="${cy}" x2="${x + 22}" y2="${cy}" stroke="${stroke}" stroke-width="2" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  }
  if (entry.target === 'zone') {
    // Same outline as the on-screen swatch, on a 20 x 14 box
    const fill = resolveColor(entry.color ?? '');
    const points = '2,4 9,1.5 18,4 17,11.5 7,12.5 1.5,9'.split(' ')
      .map((p) => { const [px, py] = p.split(',').map(Number); return `${x + 2 + px},${cy - 7 + py}`; }).join(' ');
    return `<polygon points="${points}" fill="${fill}" fill-opacity="0.3" stroke="${fill}" stroke-width="1.5" stroke-linejoin="round"/>`;
  }
  if (!entry.shape) {
    return `<rect x="${x + 6}" y="${cy - 6}" width="12" height="12" rx="2" fill="${resolveColor(entry.color ?? '')}" stroke="#d6d3d1"/>`;
  }
  const c = `fill="${entry.color ? resolveColor(entry.color) : 'none'}" stroke="${grey}" stroke-width="1.25"`;
  const mx = x + 12;
  switch (entry.shape) {
    case 'circle': return `<circle cx="${mx}" cy="${cy}" r="6" ${c}/>`;
    case 'square': return `<rect x="${mx - 6}" y="${cy - 6}" width="12" height="12" ${c}/>`;
    case 'rectangle': return `<rect x="${mx - 7}" y="${cy - 4}" width="14" height="8" ${c}/>`;
    case 'diamond': return `<polygon points="${mx},${cy - 7} ${mx + 7},${cy} ${mx},${cy + 7} ${mx - 7},${cy}" ${c}/>`;
    default: return `<polygon points="${mx - 4},${cy - 6} ${mx + 4},${cy - 6} ${mx + 7},${cy} ${mx + 4},${cy + 6} ${mx - 4},${cy + 6} ${mx - 7},${cy}" ${c}/>`;
  }
}

/** What an export writes above the graph (buildHeaderSVG). */
export interface ExportHeader {
  title?: string;
  date?: string;
  note?: string;
}

const HEADER_TITLE_LINE = 26;
const HEADER_DATE_LINE = 18;
const HEADER_NOTE_LINE = 16;

/** The header, its top-left corner at (x, y), `width` wide; null when it has nothing to write */
export function buildHeaderSVG(header: ExportHeader, x: number, y: number, width: number): { svg: string; height: number } | null {
  const title = header.title?.trim() ?? '';
  const date = header.date?.trim() ?? '';
  const paragraphs = (header.note ?? '').split('\n').map((l) => l.trim());
  while (paragraphs.length > 0 && paragraphs[paragraphs.length - 1] === '') paragraphs.pop();
  while (paragraphs.length > 0 && paragraphs[0] === '') paragraphs.shift();
  if (!title && !date && paragraphs.length === 0) return null;
  const parts = ['  <g id="header">'];
  let at = y;
  if (title) {
    // Wrapped as the note, larger (about 11 px a character at 20 px)
    for (const line of fitLabelLines(title, Math.max(1, Math.floor(width / 11)), Infinity)) {
      parts.push(`    <text x="${x}" y="${at + 20}" font-size="20" font-weight="600" ${FONT} fill="#111827">${escapeXml(line)}</text>`);
      at += HEADER_TITLE_LINE;
    }
  }
  if (date) {
    parts.push(`    <text x="${x}" y="${at + 13}" font-size="12" ${FONT} fill="#6b6560">${escapeXml(date)}</text>`);
    at += HEADER_DATE_LINE;
  }
  if (paragraphs.length > 0) {
    at += 4;
    const maxChars = Math.max(1, Math.floor(width / 6.5));
    for (const p of paragraphs) {
      // An empty line keeps its space between two paragraphs
      for (const line of p === '' ? [''] : fitLabelLines(p, maxChars, Infinity)) {
        if (line) parts.push(`    <text x="${x}" y="${at + 12}" font-size="12" ${FONT} fill="#3d3833">${escapeXml(line)}</text>`);
        at += HEADER_NOTE_LINE;
      }
    }
  }
  parts.push('  </g>');
  return { svg: parts.join('\n'), height: at - y };
}

/** The legend alone as an SVG document (report under the graph image); null when no entry has a label */
export function legendSVGDocument(title: string, entries: LegendEntry[]): string | null {
  if (!entries.some((e) => e.label)) return null;
  const { svg, width, height } = buildLegendSVG(title, entries, 1, 1);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width + 2} ${height + 2}" width="${width + 2}" height="${height + 2}">`,
    svg,
    `</svg>`,
  ].join('\n');
}

/** The legend box, its top-left corner at (x, y) */
export function buildLegendSVG(title: string, entries: LegendEntry[], x: number, y: number): { svg: string; width: number; height: number } {
  const shown = entries.filter((e) => e.label);
  // Label widths estimated: no text measuring outside a browser
  const textWidth = Math.max(title.length * 7, ...shown.map((e) => e.label.length * 6.5));
  const width = Math.ceil(LEGEND_PAD * 2 + LEGEND_SWATCH + 6 + textWidth);
  const height = LEGEND_PAD * 2 + 16 + shown.length * LEGEND_ROW;
  const parts = [
    `  <g id="legend">`,
    `    <rect x="${x}" y="${y}" width="${width}" height="${height}" rx="4" fill="#ffffff" stroke="#e5e7eb"/>`,
    `    <text x="${x + LEGEND_PAD}" y="${y + LEGEND_PAD + 8}" dominant-baseline="middle" font-size="12" font-weight="600" ${FONT} fill="#111827">${escapeXml(title)}</text>`,
  ];
  shown.forEach((entry, i) => {
    const cy = y + LEGEND_PAD + 16 + i * LEGEND_ROW + LEGEND_ROW / 2;
    parts.push(`    ${legendSwatchSVG(entry, x + LEGEND_PAD, cy)}`);
    parts.push(`    <text x="${x + LEGEND_PAD + LEGEND_SWATCH + 6}" y="${cy}" dominant-baseline="middle" font-size="11" ${FONT} fill="#3d3833">${escapeXml(entry.label)}</text>`);
  });
  parts.push(`  </g>`);
  return { svg: parts.join('\n'), width, height };
}

/** The element's shape, filled with its colour */
function shapeOutlineSVG(
  element: Element, pos: Position, dims: NodeDimensions, cx: number, cy: number,
  color: string, borderColor: string, borderWidth: number, dashArray: string,
): string {
  switch (element.visual.shape) {
    case 'circle':
      return `<ellipse cx="${cx}" cy="${cy}" rx="${dims.width / 2}" ry="${dims.height / 2}" fill="${color}" stroke="${borderColor}" stroke-width="${borderWidth}"${dashArray}/>`;
    case 'square':
    case 'rectangle':
      return `<rect x="${pos.x}" y="${pos.y}" width="${dims.width}" height="${dims.height}" rx="3" fill="${color}" stroke="${borderColor}" stroke-width="${borderWidth}"${dashArray}/>`;
    case 'diamond': {
      // Rotated rect (draw as polygon for cleaner SVG)
      const points = `${cx},${pos.y} ${pos.x + dims.width},${cy} ${cx},${pos.y + dims.height} ${pos.x},${cy}`;
      return `<polygon points="${points}" fill="${color}" stroke="${borderColor}" stroke-width="${borderWidth}"${dashArray}/>`;
    }
    case 'hexagon': {
      // Same outline as the canvas clip-path (25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)
      const { x, y } = pos;
      const w = dims.width;
      const h = dims.height;
      const points = [[x + w * 0.25, y], [x + w * 0.75, y], [x + w, cy], [x + w * 0.75, y + h], [x + w * 0.25, y + h], [x, cy]]
        .map(([px, py]) => `${px},${py}`).join(' ');
      return `<polygon points="${points}" fill="${color}" stroke="${borderColor}" stroke-width="${borderWidth}"${dashArray}/>`;
    }
    default:
      return '';
  }
}

/**
 * Name of an element drawn as an image or an icon: in a bar at the foot of a
 * square or a rectangle (clipped to the node when `clipId` is given), else
 * under the shape.
 */
function mediaLabelSVG(element: Element, pos: Position, dims: NodeDimensions, cx: number, borderColor: string, clipId?: string): string[] {
  const label = element.label || 'Sans nom';
  const labelBarHeight = MEDIA_LABEL_BAR_HEIGHT;
  const shape = element.visual.shape;
  const barShape = shape === 'square' || shape === 'rectangle';
  // Under the shape, up to 150% of its width as on the canvas
  const maxChars = Math.floor((barShape ? dims.width : dims.width * 1.5) / 6);
  const displayLabel = label.length > maxChars ? label.slice(0, maxChars - 1) + '\u2026' : label;
  if (barShape) {
    const barY = pos.y + dims.height - labelBarHeight;
    return [
      // Background bar
      `    <rect x="${pos.x}" y="${barY}" width="${dims.width}" height="${labelBarHeight}" fill="#f7f4ef"${clipId ? ` clip-path="url(#${clipId})"` : ''}/>`,
      // Separator line
      `    <line x1="${pos.x}" y1="${barY}" x2="${pos.x + dims.width}" y2="${barY}" stroke="${borderColor}" stroke-width="1"/>`,
      `    <text x="${cx}" y="${pos.y + dims.height - labelBarHeight / 2}" text-anchor="middle" dominant-baseline="middle" font-size="10" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" fill="#3d3833">${escapeXml(displayLabel)}</text>`,
    ];
  }
  // Circle/diamond: label below the shape with stroke for readability
  return [`    <text x="${cx}" y="${pos.y + dims.height + 14}" text-anchor="middle" dominant-baseline="middle" font-size="10" font-weight="500" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" fill="#3d3833" stroke="#faf8f5" stroke-width="3" paint-order="stroke fill">${escapeXml(displayLabel)}</text>`];
}

function buildNodeSVG(element: Element, pos: Position, dims: NodeDimensions, imageDataUrl?: string, iconMarkup?: SVGExportSettings['iconMarkup']): string {
  const color = resolveColor(element.visual.color);
  const borderColor = resolveColor(element.visual.borderColor);
  const borderWidth = element.visual.borderWidth ?? 2;
  const borderStyle = element.visual.borderStyle ?? 'solid';
  const label = element.label || 'Sans nom';
  const textColor = isLightColor(resolveColor(color)) ? '#111827' : '#ffffff';

  let dashArray = '';
  if (borderStyle === 'dashed') dashArray = ` stroke-dasharray="${borderWidth * 4} ${borderWidth * 2}"`;
  else if (borderStyle === 'dotted') dashArray = ` stroke-dasharray="${borderWidth} ${borderWidth * 2}"`;

  const cx = pos.x + dims.width / 2;
  const cy = pos.y + dims.height / 2;

  // Drawn as its icon: before the image, which it replaces
  const shape = element.visual.shape;
  const barShape = shape === 'square' || shape === 'rectangle';
  const iconSize = Math.round(barShape
    ? Math.max(12, Math.min(dims.width, dims.height - MEDIA_LABEL_BAR_HEIGHT) * 0.6)
    : Math.min(dims.width, dims.height) * (shape === 'diamond' ? 0.45 : 0.55));
  const icon = iconMarkup?.(element, iconSize);
  if (icon) {
    const iconCy = barShape ? pos.y + (dims.height - MEDIA_LABEL_BAR_HEIGHT) / 2 : cy;
    const placed = icon.replace(/^\s*<svg\b/i, `<svg x="${cx - iconSize / 2}" y="${iconCy - iconSize / 2}"`);
    return `  <g id="node-${element.id}">\n    ${shapeOutlineSVG(element, pos, dims, cx, cy, color, borderColor, borderWidth, dashArray)}\n    ${placed}\n${mediaLabelSVG(element, pos, dims, cx, borderColor).join('\n')}\n  </g>`;
  }

  // If element has an image, render with embedded media
  if (imageDataUrl) {
    return buildMediaNodeSVG(element, pos, dims, cx, cy, borderColor, borderWidth, dashArray, imageDataUrl);
  }

  const shapeSvg = shapeOutlineSVG(element, pos, dims, cx, cy, color, borderColor, borderWidth, dashArray);

  // Label laid out as on the canvas: as many lines as the body holds
  const fontSize = FONT_SIZE_PX[element.visual.fontSize || 'sm'];
  const lineHeight = Math.round(fontSize * 1.25);
  const isDiamond = element.visual.shape === 'diamond';
  const side = Math.min(dims.width, dims.height) - 2 * borderWidth - 4;
  const boxWidth = isDiamond ? Math.max(0, side * 0.85) : dims.width - 16;
  const maxLines = isDiamond
    ? Math.max(1, Math.floor(Math.max(0, side * Math.SQRT2 - boxWidth) / lineHeight))
    : Math.max(1, Math.floor(dims.height / 16));
  const lines = fitLabelLines(label, Math.floor(boxWidth / (fontSize * 0.52)), maxLines);

  const textSvg = `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="middle" font-size="${fontSize}" font-weight="500" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" fill="${textColor}">${svgLabelTspans(lines, cx, cy, lineHeight, escapeXml)}</text>`;

  return `  <g id="node-${element.id}">\n    ${shapeSvg}\n    ${textSvg}\n  </g>`;
}

/** Height of the label bar under the image of a media node. */
export const MEDIA_LABEL_BAR_HEIGHT = 18;

/** Height of the image of a media node: the node minus its label bar. */
export function mediaImageHeight(nodeHeight: number): number {
  const height = nodeHeight - MEDIA_LABEL_BAR_HEIGHT;
  return height > 0 ? height : nodeHeight;
}

function buildMediaNodeSVG(
  element: Element, pos: Position, dims: NodeDimensions,
  cx: number, cy: number,
  borderColor: string, borderWidth: number, dashArray: string,
  imageDataUrl: string
): string {
  const clipId = `clip-${element.id}`;
  const parts: string[] = [];

  // clipPath matching the shape (for clipping the image)
  let clipShape = '';
  let borderShape = '';
  switch (element.visual.shape) {
    case 'circle': {
      const rx = dims.width / 2;
      const ry = dims.height / 2;
      clipShape = `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"/>`;
      borderShape = `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="#f7f4ef" stroke="${borderColor}" stroke-width="${borderWidth}"${dashArray}/>`;
      break;
    }
    case 'square':
    case 'rectangle': {
      clipShape = `<rect x="${pos.x}" y="${pos.y}" width="${dims.width}" height="${dims.height}" rx="3"/>`;
      borderShape = `<rect x="${pos.x}" y="${pos.y}" width="${dims.width}" height="${dims.height}" rx="3" fill="#f7f4ef" stroke="${borderColor}" stroke-width="${borderWidth}"${dashArray}/>`;
      break;
    }
    case 'diamond': {
      const top = `${cx},${pos.y}`;
      const right = `${pos.x + dims.width},${cy}`;
      const bottom = `${cx},${pos.y + dims.height}`;
      const left = `${pos.x},${cy}`;
      clipShape = `<polygon points="${top} ${right} ${bottom} ${left}"/>`;
      borderShape = `<polygon points="${top} ${right} ${bottom} ${left}" fill="#f7f4ef" stroke="${borderColor}" stroke-width="${borderWidth}"${dashArray}/>`;
      break;
    }
  }

  // ClipPath definition
  parts.push(`    <defs><clipPath id="${clipId}">${clipShape}</clipPath></defs>`);

  // Shape background (light fill for letterbox areas)
  parts.push(`    ${borderShape}`);

  // Embedded image — clipped to shape, preserveAspectRatio for contain
  parts.push(`    <image href="${imageDataUrl}" x="${pos.x}" y="${pos.y}" width="${dims.width}" height="${mediaImageHeight(dims.height)}" preserveAspectRatio="xMidYMid meet" clip-path="url(#${clipId})"/>`);

  parts.push(...mediaLabelSVG(element, pos, dims, cx, borderColor, clipId));

  return `  <g id="node-${element.id}">\n${parts.join('\n')}\n  </g>`;
}

function buildGroupSVG(element: Element, pos: Position, dims: NodeDimensions): string {
  const borderColor = resolveColor(element.visual.borderColor || '#e5e7eb');
  const borderStyle = element.visual.borderStyle || 'dashed';
  const borderWidth = element.visual.borderWidth ?? 1;
  const bgColor = element.visual.color && element.visual.color !== '#ffffff'
    ? resolveColor(element.visual.color)
    : '#f3f4f6';

  // Low opacity fill for groups
  const bgOpacity = GROUP_TINT;

  let dashArray = '';
  if (borderStyle === 'dashed') dashArray = ` stroke-dasharray="4 2"`;
  else if (borderStyle === 'dotted') dashArray = ` stroke-dasharray="1 2"`;

  const label = element.label || 'Groupe';

  const rectSvg = `<rect x="${pos.x}" y="${pos.y}" width="${dims.width}" height="${dims.height}" rx="4" fill="${bgColor}" fill-opacity="${bgOpacity}" stroke="${borderColor}" stroke-width="${borderWidth}"${dashArray}/>`;
  const textSvg = `<text x="${pos.x + 10}" y="${pos.y + 16}" font-size="11" font-weight="500" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" fill="#6b7280">${escapeXml(label)}</text>`;

  return `  <g id="group-${element.id}">\n    ${rectSvg}\n    ${textSvg}\n  </g>`;
}

/**
 * A note's lines as the canvas shows them: each paragraph (markdown marks
 * dropped, a list item as a bullet) wrapped to the note's width, as many
 * lines as its height holds, an ellipsis on the last one when the text runs
 * past it.
 */
export function annotationLines(paragraphs: readonly string[], dims: Pick<NodeDimensions, 'width' | 'height'>): string[] {
  const maxChars = Math.max(1, Math.floor((dims.width - 16) / 6.5));
  const maxLines = Math.max(1, Math.floor((dims.height - 12) / 16));
  const wrapped = paragraphs.flatMap((line) => {
    const bullet = /^[-*]\s+/.test(line);
    const clean = line.replace(/^#{1,3}\s+/, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1').replace(/^[-*]\s+/, '');
    const rows = fitLabelLines(clean, bullet ? maxChars - 4 : maxChars, Infinity);
    return bullet ? rows.map((r, i) => (i === 0 ? `  \u2022 ${r}` : `    ${r}`)) : rows;
  });
  if (wrapped.length <= maxLines) return wrapped;
  const kept = wrapped.slice(0, maxLines);
  const last = kept[maxLines - 1]!;
  kept[maxLines - 1] = (last.length >= maxChars ? last.slice(0, maxChars - 1) : last) + '\u2026';
  return kept;
}

function buildAnnotationSVG(element: Element, pos: Position, dims: NodeDimensions): string {
  const borderColor = resolveColor(element.visual.borderColor || '#e8e3db');
  const borderWidth = element.visual.borderWidth ?? 1;
  const borderStyle = element.visual.borderStyle || 'solid';
  const bgColor = resolveColor(element.visual.color || '#fffdf9');

  let dashArray = '';
  if (borderStyle === 'dashed') dashArray = ` stroke-dasharray="${borderWidth * 4} ${borderWidth * 2}"`;
  else if (borderStyle === 'dotted') dashArray = ` stroke-dasharray="${borderWidth} ${borderWidth * 2}"`;

  const text = element.notes || '';
  const lines = text.split('\n').filter(l => l.trim() !== '');

  const rectSvg = `<rect x="${pos.x}" y="${pos.y}" width="${dims.width}" height="${dims.height}" rx="3" fill="${bgColor}" stroke="${borderColor}" stroke-width="${borderWidth}"${dashArray}/>`;

  let textSvg = '';
  const shown = annotationLines(lines, dims);
  if (shown.length > 0) {
    const tspans = shown.map((line, i) => `<tspan x="${pos.x + 8}" dy="${i === 0 ? 0 : 16}">${escapeXml(line)}</tspan>`).join('\n      ');
    textSvg = `<text x="${pos.x + 8}" y="${pos.y + 16}" font-size="13" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" fill="#6b6560">\n      ${tspans}\n    </text>`;
  }

  return `  <g id="annotation-${element.id}">\n    ${rectSvg}\n    ${textSvg}\n  </g>`;
}

/** Labels of a merged line, one per row around its label anchor, each behind a swatch. */
function bundleLabelsSVG(bundle: LinkBundle, geometry: EdgeRoute): string[] {
  const rows = bundle.links.filter((l) => l.label.trim());
  if (rows.length === 0) return [];
  const lineHeight = 15;
  const swatch = 8;
  const gap = 4;
  // Centred on the anchor, as a single label is: width from the longest label (system font, ~6.5 px a character)
  const width = swatch + gap + Math.max(...rows.map((l) => l.label.length)) * 6.5;
  const left = geometry.labelX - width / 2;
  const top = geometry.labelY - ((rows.length - 1) * lineHeight) / 2;
  const font = `font-size="12" font-weight="500" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"`;
  return rows.flatMap((l, i) => {
    const y = top + i * lineHeight;
    return [
      `    <rect x="${left}" y="${y - swatch / 2}" width="${swatch}" height="${swatch}" rx="1.5" fill="${resolveColor(l.visual.color)}" stroke="#ffffff" stroke-width="1"/>`,
      `    <text x="${left + swatch + gap}" y="${y}" dominant-baseline="middle" ${font} fill="#3d3833" stroke="#ffffff" stroke-width="3" paint-order="stroke fill">${escapeXml(l.label)}</text>`,
    ];
  });
}

function buildEdgeSVG(
  link: Link,
  geometry: EdgeRoute,
  hasStartArrow: boolean,
  hasEndArrow: boolean,
  labelWrap?: number,
  bundle?: LinkBundle,
  datesLanguage?: string
): string {
  const color = resolveColor(link.visual.color);
  const thickness = link.visual.thickness ?? 2;
  const dashArray = getStrokeDasharray(link.visual.style, thickness);

  const parts: string[] = [];

  // Path
  let pathAttrs = `d="${geometry.path}" fill="none" stroke="${color}" stroke-width="${thickness}" stroke-linecap="round"`;
  if (dashArray) pathAttrs += ` stroke-dasharray="${dashArray}"`;
  parts.push(`    <path ${pathAttrs}/>`);

  // Arrows
  if (hasEndArrow) {
    const points = arrowPolygon(geometry.targetPoint.x, geometry.targetPoint.y, geometry.endAngle);
    parts.push(`    <polygon points="${points}" fill="${color}"/>`);
  }
  if (hasStartArrow) {
    const points = arrowPolygon(geometry.sourcePoint.x, geometry.sourcePoint.y, geometry.startAngle + Math.PI);
    parts.push(`    <polygon points="${points}" fill="${color}"/>`);
  }

  // Label
  const labelLines = link.label ? wrapLabelLines(link.label, labelWrap) : [];
  if (link.label) {
    parts.push(`    <text x="${geometry.labelX}" y="${geometry.labelY}" text-anchor="middle" dominant-baseline="middle" font-size="12" font-weight="500" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" fill="#3d3833" stroke="#ffffff" stroke-width="3" paint-order="stroke fill">${svgLabelTspans(labelLines, geometry.labelX, geometry.labelY, 15, escapeXml)}</text>`);
  }

  // Start/end dates under the label, as on the canvas (a merged line has none)
  const dates = datesLanguage && !bundle ? linkDatesLabel(link, datesLanguage) : null;
  if (dates) {
    const datesY = geometry.labelY + (labelLines.length > 0 ? (labelLines.length * 15) / 2 + 6 : 0);
    parts.push(`    <text x="${geometry.labelX}" y="${datesY}" text-anchor="middle" dominant-baseline="middle" font-size="9" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" fill="#6b6560" stroke="#ffffff" stroke-width="3" paint-order="stroke fill">${escapeXml(dates)}</text>`);
  }

  // Merged line: no hover on paper, so the labels of its links are written on it, each behind
  // the colour of its link, as the canvas lists them
  if (bundle) parts.push(...bundleLabelsSVG(bundle, geometry));

  return `  <g id="edge-${link.id}">\n${parts.join('\n')}\n  </g>`;
}

// ============================================================================
// LAYOUT AND LINK ROUTES (shared with the interactive report)
// ============================================================================

export interface NodeLayout {
  /** Absolute top-left corner of every element */
  positions: Map<string, Position>;
  dimensions: Map<string, NodeDimensions>;
}

/**
 * Absolute positions (groups resolved) and drawn sizes of the elements.
 * `drawnAsImage`: the elements drawn as an image or icon, square as on the canvas.
 */
export function computeNodeLayout(elements: Element[], drawnAsImage: (element: Element) => boolean = () => false): NodeLayout {
  const elementsMap = new Map<string, Element>();
  for (const el of elements) elementsMap.set(el.id, el);
  const positions = new Map<string, Position>();
  const dimensions = new Map<string, NodeDimensions>();

  for (const el of elements) {
    positions.set(el.id, resolveAbsolutePosition(el, elementsMap));
    if (el.isGroup) {
      // Groups use customWidth/customHeight or defaults
      dimensions.set(el.id, { width: el.visual.customWidth || 200, height: el.visual.customHeight || 150 });
    } else if (el.isAnnotation) {
      dimensions.set(el.id, { width: el.visual.customWidth || 160, height: el.visual.customHeight || 60 });
    } else {
      dimensions.set(el.id, computeNodeDimensions(el, drawnAsImage(el)));
    }
  }
  return { positions, dimensions };
}

export interface RoutedLink {
  link: Link;
  route: EdgeRoute;
  hasStartArrow: boolean;
  hasEndArrow: boolean;
}

/**
 * Route of every link whose ends are laid out: handles, parallel ranks, slots along shared node
 * sides, then the same routing as the canvas (utils/edgeRouting).
 */
export function computeLinkRoutes(
  links: Link[],
  layout: NodeLayout,
  settings: Pick<SVGExportSettings, 'linkAnchorMode' | 'linkCurveMode' | 'linkMultiplicity' | 'linkJumps'>
): RoutedLink[] {
  const { positions, dimensions } = layout;
  const placed: { link: Link; sourceHandle: string; targetHandle: string; parallelIndex: number; parallelCount: number }[] = [];
  const pairGroups = new Map<string, Link[]>();
  for (const link of links) {
    if (!positions.has(link.fromId) || !positions.has(link.toId)) continue;
    if (!dimensions.has(link.fromId) || !dimensions.has(link.toId)) continue;
    const key = link.fromId < link.toId ? `${link.fromId}-${link.toId}` : `${link.toId}-${link.fromId}`;
    const group = pairGroups.get(key) ?? [];
    group.push(link);
    pairGroups.set(key, group);
  }
  for (const group of pairGroups.values()) {
    group.forEach((link, index) => {
      const sourcePos = positions.get(link.fromId)!;
      const targetPos = positions.get(link.toId)!;
      const sourceDims = dimensions.get(link.fromId)!;
      const targetDims = dimensions.get(link.toId)!;
      let sourceHandle = link.sourceHandle ?? 'source-right';
      let targetHandle = link.targetHandle ?? 'target-left';
      if ((link.anchorMode ?? settings.linkAnchorMode) === 'auto') {
        const best = calculateBestHandles(
          { x: sourcePos.x + sourceDims.width / 2, y: sourcePos.y + sourceDims.height / 2 },
          { x: targetPos.x + targetDims.width / 2, y: targetPos.y + targetDims.height / 2 }
        );
        sourceHandle = best.sourceHandle;
        targetHandle = best.targetHandle;
      }
      placed.push({ link, sourceHandle, targetHandle, parallelIndex: index, parallelCount: group.length });
    });
  }
  // Links merged as in i2 leave a node side from one point (one line out, then branching off)
  const merged = settings.linkMultiplicity === 'single' || settings.linkMultiplicity === 'directed';
  const handleSlots = merged ? new Map<string, HandleSlots>() : computeHandleSlots(
    placed.map(r => ({
      id: r.link.id, fromId: r.link.fromId, toId: r.link.toId,
      sourceHandle: r.sourceHandle, targetHandle: r.targetHandle, tie: r.parallelIndex,
    })),
    positions
  );

  const routed = placed.map(({ link, sourceHandle, targetHandle, parallelIndex, parallelCount }) => {
    const sourcePoint = getConnectionPoint(positions.get(link.fromId)!, dimensions.get(link.fromId)!, sourceHandle);
    const targetPoint = getConnectionPoint(positions.get(link.toId)!, dimensions.get(link.toId)!, targetHandle);
    const direction = linkDirectionOf(link);
    const hasEndArrow = direction === 'forward' || direction === 'both';
    const hasStartArrow = direction === 'backward' || direction === 'both';
    const slots = handleSlots.get(link.id);
    const route = computeEdgeRoute({
      sourceX: sourcePoint.x,
      sourceY: sourcePoint.y,
      targetX: targetPoint.x,
      targetY: targetPoint.y,
      sourceHandleId: sourceHandle,
      targetHandleId: targetHandle,
      curveMode: settings.linkCurveMode,
      parallelIndex,
      parallelCount,
      sourceSlot: slots?.source ?? 0,
      targetSlot: slots?.target ?? 0,
      sourceLane: slots?.sourceLane,
      targetLane: slots?.targetLane,
      laneSpacing: slots?.laneSpacing,
      // Each route style keeps its own manual offset
      offset: (settings.linkCurveMode === 'orthogonal' ? link.orthogonalOffset : link.curveOffset) ?? { x: 0, y: 0 },
      bends: settings.linkCurveMode === 'orthogonal' ? link.orthogonalRoute : null,
      bendPoints: settings.linkCurveMode === 'straight' ? link.bendPoints : null,
      hasStartArrow,
      hasEndArrow,
    });
    return { link, route, hasStartArrow, hasEndArrow };
  });
  return settings.linkJumps && settings.linkCurveMode === 'orthogonal' ? withLineJumps(routed) : routed;
}

// ============================================================================
// MAIN EXPORT FUNCTION
// ============================================================================

export function buildSVGExport(
  elements: Element[],
  links: Link[],
  settings: SVGExportSettings
): string {
  // Separate elements by type, exclude dimmed/hidden (isDimmed handled at canvas level, not in data)
  const groups: Element[] = [];
  const annotations: Element[] = [];
  const normalElements: Element[] = [];

  for (const el of elements) {
    if (el.isGroup) groups.push(el);
    else if (el.isAnnotation) annotations.push(el);
    else normalElements.push(el);
  }

  const drawnAsImage = settings.drawnAsImage ?? ((el: Element) => firstFileDrawn(el, settings.assetDataUrls ?? new Map()));
  const layout = computeNodeLayout(elements, drawnAsImage);
  const positionsMap = layout.positions;
  const dimensionsMap = layout.dimensions;

  // Merged lines as the canvas draws them (no label, arrows of the bundle)
  const { shown, bundles } = bundleLinks(links, settings.linkMultiplicity);
  const drawnLinks = shown.map((l) => { const b = bundles.get(l.id); return b ? bundleLine(b) : l; });
  const edgeSvgs = computeLinkRoutes(drawnLinks, layout, settings)
    .map(({ link, route, hasStartArrow, hasEndArrow }) =>
      buildEdgeSVG(link, route, hasStartArrow, hasEndArrow, settings.linkLabelWrap, bundles.get(link.id), settings.linkDatesLanguage));

  const assetDataUrls = settings.assetDataUrls;
  const groupSvgs = groups.map(g => buildGroupSVG(g, positionsMap.get(g.id)!, dimensionsMap.get(g.id)!));
  const nodeSvgs = normalElements.map(el => {
    const firstAssetId = el.assetIds?.[0];
    // A hidden media is not drawn, as on the canvas
    const imageDataUrl = firstAssetId && assetDataUrls && el.visual.hideMedia !== true ? assetDataUrls.get(firstAssetId) : undefined;
    return buildNodeSVG(el, positionsMap.get(el.id)!, dimensionsMap.get(el.id)!, imageDataUrl, settings.iconMarkup);
  });
  const annotationSvgs = annotations.map(a => buildAnnotationSVG(a, positionsMap.get(a.id)!, dimensionsMap.get(a.id)!));

  const padding = 50;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const el of elements) {
    const pos = positionsMap.get(el.id)!;
    const dims = dimensionsMap.get(el.id)!;
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x + dims.width);
    maxY = Math.max(maxY, pos.y + dims.height);
  }

  // Handle empty canvas
  if (!isFinite(minX)) {
    minX = 0; minY = 0; maxX = 800; maxY = 600;
  }

  minX -= padding;
  minY -= padding;
  let svgWidth = (maxX - minX) + padding;
  let svgHeight = (maxY - minY) + padding;

  // Legend under the graph: the drawing grows to hold it
  const legend = settings.legend && settings.legend.entries.some((e) => e.label)
    ? buildLegendSVG(settings.legend.title, settings.legend.entries, minX + padding, maxY + padding / 2)
    : null;
  if (legend) {
    svgHeight += legend.height + padding / 2;
    svgWidth = Math.max(svgWidth, legend.width + padding * 2);
  }

  // Header above the graph, as wide as the drawing: the drawing grows upwards to hold it
  const headerWidth = Math.max(240, svgWidth - padding * 2);
  const headerDraft = settings.header ? buildHeaderSVG(settings.header, 0, 0, headerWidth) : null;
  let header: { svg: string; height: number } | null = null;
  if (headerDraft) {
    const grow = headerDraft.height + padding / 2;
    minY -= grow;
    svgHeight += grow;
    svgWidth = Math.max(svgWidth, headerWidth + padding * 2);
    header = buildHeaderSVG(settings.header!, minX + padding, minY + padding, headerWidth);
  }

  // Assemble SVG
  const svgParts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minY} ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}">`,
  ];
  const background = settings.background === undefined ? '#faf8f5' : settings.background;
  if (background) {
    svgParts.push(`  <rect x="${minX}" y="${minY}" width="${svgWidth}" height="${svgHeight}" fill="${safeColor(background, '#faf8f5')}"/>`);
  }

  if (groupSvgs.length > 0) {
    svgParts.push(`  <g id="groups">`);
    svgParts.push(...groupSvgs);
    svgParts.push(`  </g>`);
  }

  if (edgeSvgs.length > 0) {
    svgParts.push(`  <g id="edges">`);
    svgParts.push(...edgeSvgs);
    svgParts.push(`  </g>`);
  }

  if (nodeSvgs.length > 0) {
    svgParts.push(`  <g id="nodes">`);
    svgParts.push(...nodeSvgs);
    svgParts.push(`  </g>`);
  }

  if (annotationSvgs.length > 0) {
    svgParts.push(`  <g id="annotations">`);
    svgParts.push(...annotationSvgs);
    svgParts.push(`  </g>`);
  }

  if (legend) svgParts.push(legend.svg);
  if (header) svgParts.push(header.svg);

  svgParts.push(`</svg>`);

  return svgParts.join('\n');
}
