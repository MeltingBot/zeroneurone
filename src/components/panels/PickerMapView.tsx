/** The map of a position dialog, with the zoom and reset buttons of the DataLake's map */

import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { IconButton } from '../common';

export interface PickerMapViewProps {
  containerRef: RefObject<HTMLDivElement | null>;
  zoomBy: (by: 1 | -1) => void;
  resetView: () => void;
}

export function PickerMapView({ containerRef, zoomBy, resetView }: PickerMapViewProps) {
  const { t } = useTranslation('pages');
  return (
    <div className="relative flex-1 min-h-0">
      <div ref={containerRef} className="w-full h-full" />
      <div className="absolute top-2 right-2 z-10 flex flex-col rounded border border-border-default bg-bg-primary" data-testid="picker-map-zoom">
        <IconButton size="sm" onClick={() => zoomBy(1)} aria-label={t('dossier.toolbar.zoomIn')} title={t('dossier.toolbar.zoomIn')} data-testid="picker-map-zoom-in">
          <ZoomIn size={14} />
        </IconButton>
        <IconButton size="sm" onClick={() => zoomBy(-1)} aria-label={t('dossier.toolbar.zoomOut')} title={t('dossier.toolbar.zoomOut')} data-testid="picker-map-zoom-out">
          <ZoomOut size={14} />
        </IconButton>
        <IconButton size="sm" onClick={resetView} aria-label={t('dossier.toolbar.resetView')} title={t('dossier.toolbar.resetView')} data-testid="picker-map-reset">
          <RotateCcw size={14} />
        </IconButton>
      </div>
    </div>
  );
}
