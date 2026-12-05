import type { ElementShape } from '../../types';

const SHAPES: readonly ElementShape[] = ['circle', 'square', 'diamond', 'rectangle', 'hexagon'];

/** The element's shape, circle when unknown (older or hand-made data) */
export function markerShape(shape: unknown): ElementShape {
  return SHAPES.includes(shape as ElementShape) ? shape as ElementShape : 'circle';
}

const r = (v: number) => Math.round(v * 100) / 100;

/**
 * The shape of an element as one SVG element filling the box (x, y, w, h),
 * inset by half the stroke so the outline stays inside. `paint` is the rest
 * of the element's attributes (fill, stroke or a style), already safe.
 */
export function markerShapeSvg(shape: ElementShape, x: number, y: number, w: number, h: number, strokeWidth: number, paint: string): string {
  const i = strokeWidth / 2;
  const left = x + i, top = y + i, right = x + w - i, bottom = y + h - i;
  const cx = x + w / 2, cy = y + h / 2;
  switch (shape) {
    case 'square':
      return `<rect x="${r(left)}" y="${r(top)}" width="${r(right - left)}" height="${r(bottom - top)}" rx="1.5" ${paint}/>`;
    case 'rectangle': {
      // Wider than high, as on the canvas
      const half = (bottom - top) * 0.32;
      return `<rect x="${r(left)}" y="${r(cy - half)}" width="${r(right - left)}" height="${r(half * 2)}" rx="1.5" ${paint}/>`;
    }
    case 'diamond':
      return `<polygon points="${r(cx)},${r(top)} ${r(right)},${r(cy)} ${r(cx)},${r(bottom)} ${r(left)},${r(cy)}" ${paint}/>`;
    case 'hexagon': {
      const q = (right - left) * 0.25;
      return `<polygon points="${r(left + q)},${r(top)} ${r(right - q)},${r(top)} ${r(right)},${r(cy)} ${r(right - q)},${r(bottom)} ${r(left + q)},${r(bottom)} ${r(left)},${r(cy)}" ${paint}/>`;
    }
    default:
      return `<circle cx="${r(cx)}" cy="${r(cy)}" r="${r(Math.min(right - left, bottom - top) / 2)}" ${paint}/>`;
  }
}
