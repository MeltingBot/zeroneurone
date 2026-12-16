import { lazy, Suspense } from 'react';
import { closeLocation, settleGeoPick, usePluginUiRequest } from '../../plugins/pluginUi';

// Same lazy loading as the element panel: maplibre-gl is heavy.
const GeoPicker = lazy(() => import('../panels/GeoPicker').then((m) => ({ default: m.GeoPicker })));
const LocationPreview = lazy(() => import('../panels/LocationPreview').then((m) => ({ default: m.LocationPreview })));

/** Renders the ZN components that plugins open through pluginAPI.ui. */
export function PluginUiHost() {
  const request = usePluginUiRequest();
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      {request.kind === 'pick' ? (
        <GeoPicker
          key={request.id}
          initialLat={request.initial?.lat}
          initialLng={request.initial?.lng}
          initialQuery={request.query}
          onConfirm={(lat, lng) => settleGeoPick({ lat, lng })}
          onCancel={() => settleGeoPick(null)}
        />
      ) : (
        <LocationPreview
          key={request.id}
          lat={request.point.lat}
          lng={request.point.lng}
          title={request.title}
          subtitle={request.subtitle}
          onClose={closeLocation}
        />
      )}
    </Suspense>
  );
}
