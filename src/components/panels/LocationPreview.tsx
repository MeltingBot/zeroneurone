/** One point on the map, read only: the dialog plugins open with ui.showLocation */

import { useTranslation } from 'react-i18next';
import { X, ExternalLink } from 'lucide-react';
import { DialogFrame } from '../common/DialogFrame';
import { PickerMapView } from './PickerMapView';
import { usePickerMap } from '../../hooks/usePickerMap';

interface LocationPreviewProps {
  lat: number;
  lng: number;
  title?: string;
  subtitle?: string;
  onClose: () => void;
}

export function LocationPreview({ lat, lng, title, subtitle, onClose }: LocationPreviewProps) {
  const { t } = useTranslation('common');
  const { containerRef, zoomBy, resetView } = usePickerMap({ initialLat: lat, initialLng: lng, initialZoom: 15, readOnly: true });

  const coordinates = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  const heading = title || coordinates;
  const osmHref = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`;

  return (
    <DialogFrame
      onClose={onClose}
      layer="z-[1100]"
      label={heading}
      className="bg-bg-primary border border-border-default sketchy-border-soft modal-shadow w-[90vw] max-w-2xl h-[70vh] max-h-[560px] flex flex-col"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border-default">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-text-primary truncate">{heading}</h2>
          {title && (
            <p className="text-xs text-text-tertiary font-mono truncate">
              {subtitle ? `${subtitle} · ${coordinates}` : coordinates}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <a
            href={osmHref}
            target="_blank"
            rel="noopener noreferrer"
            title="OpenStreetMap"
            aria-label="OpenStreetMap"
            className="p-1 hover:bg-bg-tertiary rounded transition-colors"
          >
            <ExternalLink size={16} className="text-text-secondary" />
          </a>
          <button
            onClick={onClose}
            aria-label={t('actions.close')}
            className="p-1 hover:bg-bg-tertiary rounded transition-colors"
          >
            <X size={18} className="text-text-secondary" />
          </button>
        </div>
      </div>
      <PickerMapView containerRef={containerRef} zoomBy={zoomBy} resetView={resetView} />
    </DialogFrame>
  );
}
