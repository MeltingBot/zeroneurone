/** A PDF in ZN's viewer: the dialog plugins open with ui.showPdf */

import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { DialogFrame } from '../common/DialogFrame';
import { PdfPreview } from '../common/PdfPreview';

interface PdfFilePreviewProps {
  file: Blob;
  title?: string;
  subtitle?: string;
  onClose: () => void;
}

export function PdfFilePreview({ file, title, subtitle, onClose }: PdfFilePreviewProps) {
  const { t } = useTranslation('common');
  const heading = title || 'PDF';
  return (
    <DialogFrame
      onClose={onClose}
      layer="z-[1100]"
      label={heading}
      className="bg-bg-primary border border-border-default sketchy-border-soft modal-shadow w-[90vw] h-[90vh] flex flex-col"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border-default">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-text-primary truncate">{heading}</h2>
          {subtitle && <p className="text-xs text-text-tertiary truncate">{subtitle}</p>}
        </div>
        <button
          onClick={onClose}
          aria-label={t('actions.close')}
          className="p-1 hover:bg-bg-tertiary rounded transition-colors shrink-0"
        >
          <X size={18} className="text-text-secondary" />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-hidden">
        <PdfPreview file={file} />
      </div>
    </DialogFrame>
  );
}
