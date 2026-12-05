import { useRef, type ReactNode } from 'react';
import { useDialogA11y } from '../../hooks/useDialogA11y';

interface DialogFrameProps {
  /** Escape, and a click on the backdrop unless `closeOnBackdrop` is false */
  onClose: () => void;
  /** Whether the dialog reacts to the keyboard (Escape, Tab kept inside); default true */
  active?: boolean;
  /** Stacking class (z-50, z-[1000]…): a dialog opened over another needs a higher one */
  layer: string;
  /** Backdrop colour class */
  backdrop?: string;
  closeOnBackdrop?: boolean;
  /** Where the panel sits on the screen */
  placement?: string;
  /** Size and look of the panel, as each dialog draws it */
  className: string;
  /** Id of the title, or `label` when the dialog has no visible title */
  labelledBy?: string;
  label?: string;
  /** False when the dialog focuses a field itself */
  autoFocus?: boolean;
  /** aria-busy: the dialog is working (a generation under way) */
  busy?: boolean;
  testId?: string;
  children: ReactNode;
}

/**
 * What every dialog is drawn in: a backdrop over the page, a panel announced
 * as a modal dialog, Escape and focus kept inside (useDialogA11y). The panel
 * keeps the look its dialog gives it; common/Modal adds a standard header.
 */
export function DialogFrame({
  onClose,
  active = true,
  layer,
  backdrop = 'bg-black/50',
  closeOnBackdrop = true,
  placement = 'items-center',
  className,
  labelledBy,
  label,
  autoFocus,
  busy,
  testId,
  children,
}: DialogFrameProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogA11y(active, panelRef, onClose, { autoFocus });

  return (
    <div className={`fixed inset-0 ${layer} flex ${placement} justify-center`}>
      <div
        className={`absolute inset-0 ${backdrop}`}
        onClick={closeOnBackdrop ? onClose : undefined}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={label}
        aria-busy={busy}
        data-testid={testId}
        className={`relative ${className}`}
      >
        {children}
      </div>
    </div>
  );
}
