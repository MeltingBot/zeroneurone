import type { ElementShape, LegendEntry } from '../../types';

const DASH: Record<string, string | undefined> = { dashed: '5 3', dotted: '1.5 2.5' };

function ShapePath({ shape, fill }: { shape: ElementShape; fill: string }) {
  const common = { fill, stroke: 'currentColor', strokeWidth: 1.25 };
  if (shape === 'circle') return <circle cx="7" cy="7" r="5.5" {...common} />;
  if (shape === 'square') return <rect x="1.5" y="1.5" width="11" height="11" {...common} />;
  if (shape === 'rectangle') return <rect x="0.75" y="3.5" width="12.5" height="7" {...common} />;
  if (shape === 'diamond') return <polygon points="7,1 13,7 7,13 1,7" {...common} />;
  return <polygon points="3.5,1.5 10.5,1.5 13,7 10.5,12.5 3.5,12.5 1,7" {...common} />;
}

/** The outline of a zone in the legend, on a 20 x 14 box */
const ZONE_SWATCH_POINTS = '2,4 9,1.5 18,4 17,11.5 7,12.5 1.5,9';

/** The visual of a legend entry, drawn as on the canvas or the map: a shape filled with its colour, a colour alone, a zone, a line */
export function LegendSwatch({ entry }: { entry: Pick<LegendEntry, 'target' | 'color' | 'shape' | 'style'> }) {
  if (entry.target === 'link') {
    return (
      <svg width="20" height="8" className="shrink-0 text-text-secondary" aria-hidden>
        <line x1="1" y1="4" x2="19" y2="4" strokeWidth="2" strokeLinecap="round"
          stroke={entry.color ?? 'currentColor'} strokeDasharray={entry.style ? DASH[entry.style] : undefined} />
      </svg>
    );
  }
  if (entry.target === 'zone') {
    return (
      <svg width="20" height="14" viewBox="0 0 20 14" className="shrink-0" aria-hidden>
        <polygon points={ZONE_SWATCH_POINTS} fill={entry.color} fillOpacity="0.3" stroke={entry.color} strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" className="shrink-0 text-text-secondary" aria-hidden>
      {entry.shape
        ? <ShapePath shape={entry.shape} fill={entry.color ?? 'none'} />
        : <rect x="2" y="2" width="10" height="10" rx="2" fill={entry.color} stroke="currentColor" strokeOpacity="0.25" />}
    </svg>
  );
}
