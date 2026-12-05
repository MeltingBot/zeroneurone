import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GripHorizontal, Pencil, X } from 'lucide-react';
import { useDossierStore } from '../../stores';
import { legendKey } from '../../utils/legend';
import { LegendSwatch } from './LegendSwatch';
import { openLegendEditor } from '../panels/legendEditor';

const INITIAL_MARGIN = 12;

/** Distance from the nearest corner's two edges, as for the minimap */
interface LegendAnchor {
  h: 'left' | 'right';
  x: number;
  v: 'top' | 'bottom';
  y: number;
}

/**
 * The dossier legend, a box the user moves on the canvas or the map; it is
 * edited in the dossier detail. Exported with the canvas (PNG, report capture): only its
 * handle and button are left out.
 */
export function CanvasLegend() {
  const { t } = useTranslation('pages');
  const containerRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<LegendAnchor>({ h: 'left', x: INITIAL_MARGIN, v: 'top', y: INITIAL_MARGIN });
  const isDraggingRef = useRef(false);
  const dragOffsetRef = useRef({ x: 0, y: 0 });

  const showLegend = useDossierStore((s) => s.currentDossier?.options?.showLegend === true);
  const legend = useDossierStore((s) => s.currentDossier?.legend);
  const updateDossier = useDossierStore((s) => s.updateDossier);
  const writable = useDossierStore((s) => !s.isReadOnly && !s.isShareReadOnly && !s.currentDossier?.closedAt);

  const hide = useCallback(() => {
    const dossier = useDossierStore.getState().currentDossier;
    if (!dossier) return;
    // A refused write is already notified
    updateDossier(dossier.id, { options: { ...dossier.options, showLegend: false } }).catch(() => {});
  }, [updateDossier]);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    isDraggingRef.current = true;
    const el = containerRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const parentRect = el.parentElement!.getBoundingClientRect();
      dragOffsetRef.current = {
        x: e.clientX - (rect.left - parentRect.left),
        y: e.clientY - (rect.top - parentRect.top),
      };
    }
  }, []);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const el = containerRef.current;
      if (!isDraggingRef.current || !el?.parentElement) return;
      const parentRect = el.parentElement.getBoundingClientRect();
      const { width, height } = el.getBoundingClientRect();
      const left = Math.max(0, Math.min(e.clientX - dragOffsetRef.current.x, parentRect.width - width));
      const top = Math.max(0, Math.min(e.clientY - dragOffsetRef.current.y, parentRect.height - height));
      const right = parentRect.width - left - width;
      const bottom = parentRect.height - top - height;
      setAnchor({
        h: right < left ? 'right' : 'left',
        x: right < left ? right : left,
        v: bottom < top ? 'bottom' : 'top',
        y: bottom < top ? bottom : top,
      });
    };
    const handleMouseUp = () => { isDraggingRef.current = false; };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  // A line without meaning says nothing; nothing to say, no box
  const shown = (legend ?? []).filter((e) => e.label);
  if (!showLegend || shown.length === 0) return null;

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <div
      ref={containerRef}
      data-legend-box
      style={{ position: 'absolute', [anchor.h]: anchor.x, [anchor.v]: anchor.y }}
      className="min-w-[120px] max-w-[260px] border border-border-default rounded bg-bg-primary/95 z-40 text-xs"
      onMouseDown={stop}
      onDoubleClick={stop}
      onWheel={stop}
    >
      <div className="flex items-center gap-1 px-2 py-1 border-b border-border-default">
        <span
          data-export-ignore
          onMouseDown={handleMouseDown}
          className="cursor-grab active:cursor-grabbing text-text-tertiary"
        >
          <GripHorizontal size={12} />
        </span>
        <span className="flex-1 font-semibold text-text-primary">{t('dossier.legend.title')}</span>
        {writable && (
          <button
            data-export-ignore
            onClick={openLegendEditor}
            className="p-0.5 text-text-tertiary hover:text-text-secondary rounded"
            title={t('dossier.legend.edit')}
          >
            <Pencil size={12} />
          </button>
        )}
        {writable && (
          <button
            data-export-ignore
            onClick={hide}
            className="p-0.5 text-text-tertiary hover:text-text-secondary rounded"
            title={t('dossier.legend.hide')}
          >
            <X size={12} />
          </button>
        )}
      </div>
      <div className="px-2 py-1.5 space-y-1">
        {shown.map((entry) => (
          <div key={legendKey(entry)} className="flex items-center gap-2 min-h-[18px]">
            <span className="w-5 flex justify-center"><LegendSwatch entry={entry} /></span>
            <span className="text-text-primary break-words min-w-0">{entry.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
