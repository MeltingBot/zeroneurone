import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { IconButton } from './IconButton';
import { DialogFrame } from './DialogFrame';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'sm' | 'md' | 'lg';
  /** Fixed height (80vh) so filtering the content does not resize the modal */
  fixedHeight?: boolean;
}

const widthStyles = {
  sm: 'w-[360px]',
  md: 'w-[480px]',
  lg: 'w-[640px]',
};

export function Modal({
  isOpen,
  onClose,
  title,
  children,
  footer,
  width = 'md',
  fixedHeight = false,
}: ModalProps) {
  const { t } = useTranslation('common');
  const titleId = useId();
  if (!isOpen) return null;

  return (
    <DialogFrame
      onClose={onClose}
      layer="z-50"
      backdrop="bg-text-primary/40"
      labelledBy={titleId}
      className={`bg-bg-primary sketchy-border-soft modal-shadow ${fixedHeight ? 'h-[80vh]' : 'max-h-[80vh]'} overflow-hidden flex flex-col ${widthStyles[width]}`}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
        <h2 id={titleId} className="text-sm font-semibold text-text-primary">{title}</h2>
        <IconButton onClick={onClose} size="sm" aria-label={t('actions.close')}>
          <X size={16} />
        </IconButton>
      </div>

      <div className="p-4 overflow-y-auto flex-1">
        {children}
      </div>

      {footer && (
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-border-default bg-bg-secondary">
          {footer}
        </div>
      )}
    </DialogFrame>
  );
}
