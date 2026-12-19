import { Suspense } from 'react';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { useTranslation } from 'react-i18next';
import { closeLocation, closePdf, settleGeoPick, settleMoveAsk, usePluginUiRequest } from '../../plugins/pluginUi';
import { Button, Modal } from '../common';

// Same lazy loading as the element panel: maplibre-gl is heavy.
const GeoPicker = lazyWithRetry(() => import('../panels/GeoPicker').then((m) => ({ default: m.GeoPicker })));
const LocationPreview = lazyWithRetry(() => import('../panels/LocationPreview').then((m) => ({ default: m.LocationPreview })));
// pdf.js is heavy too
const PdfFilePreview = lazyWithRetry(() => import('./PdfFilePreview').then((m) => ({ default: m.PdfFilePreview })));

/** The question of ImportModal (an archive with a DataLake, the dossier in the former storage), for importDossier. */
function ImportMoveAsk() {
  const { t } = useTranslation('modals');
  return (
    <Modal
      isOpen
      onClose={() => settleMoveAsk(false)}
      title={t('import.title')}
      width="sm"
      footer={
        <>
          <Button variant="secondary" onClick={() => settleMoveAsk(false)} data-testid="plugin-import-move-no">
            {t('import.moveNo')}
          </Button>
          <Button variant="primary" onClick={() => settleMoveAsk(true)} data-testid="plugin-import-move-yes">
            {t('import.moveYes')}
          </Button>
        </>
      }
    >
      <p className="text-sm text-text-secondary">{t('import.moveAsk')}</p>
    </Modal>
  );
}

/** Renders the ZN components that plugins open through pluginAPI.ui (and importDossier's move question). */
export function PluginUiHost() {
  const request = usePluginUiRequest();
  if (!request) return null;
  if (request.kind === 'moveAsk') return <ImportMoveAsk key={request.id} />;
  return (
    <Suspense fallback={null}>
      {request.kind === 'pdf' ? (
        <PdfFilePreview key={request.id} file={request.file} title={request.title} subtitle={request.subtitle} onClose={closePdf} />
      ) : request.kind === 'pick' ? (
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
