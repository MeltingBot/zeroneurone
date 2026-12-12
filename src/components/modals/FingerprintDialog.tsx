import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Check } from 'lucide-react';
import type { ExportedFile } from '../../services/exportService';
import { useDialogA11y } from '../../hooks/useDialogA11y';

/** SHA-256 of a file just downloaded by an export, to be noted apart from it. */
export function FingerprintDialog({ file, onClose }: { file: ExportedFile; onClose: () => void }) {
  const { t } = useTranslation('modals');
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [copied, setCopied] = useState(false);
  useDialogA11y(true, ref, onClose);

  const copy = () => {
    navigator.clipboard.writeText(file.sha256).then(() => setCopied(true), () => {});
  };

  return (
    <>
      <div className="fixed inset-0 z-[1001] bg-black/40" onClick={onClose} aria-hidden="true" />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="fixed z-[1001] top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100vw-2rem)] max-w-md bg-bg-primary sketchy-border-soft modal-shadow flex flex-col"
      >
        <div className="px-4 py-3 border-b border-border-default">
          <h2 id={titleId} className="text-sm font-semibold text-text-primary">
            {t('export.fingerprint.title')}
          </h2>
          <p className="text-xs text-text-secondary break-all">{file.filename}</p>
        </div>
        <div className="flex items-start gap-2 px-4 py-3">
          <code data-testid="export-fingerprint" className="flex-1 text-xs font-mono text-text-primary break-all select-all">
            {file.sha256}
          </code>
          <button
            type="button"
            onClick={copy}
            title={t('export.fingerprint.copy')}
            aria-label={t('export.fingerprint.copy')}
            className="p-1 rounded text-text-secondary hover:bg-bg-secondary hover:text-text-primary"
          >
            {copied ? <Check size={16} /> : <Copy size={16} />}
          </button>
        </div>
        <div className="flex justify-end px-4 py-3 border-t border-border-default bg-bg-secondary">
          <button
            onClick={onClose}
            className="border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary px-3 py-1.5 text-sm font-medium rounded sketchy-border"
          >
            {t('common:actions.close')}
          </button>
        </div>
      </div>
    </>
  );
}
