import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Gauge } from 'lucide-react';
import type { Evaluation } from '../../types';
import { DropdownPortal } from '../common/DropdownPortal';
import { EvaluationInput } from './EvaluationInput';
import { useEvaluationModel } from '../../hooks/useEvaluationModel';
import { getEvaluationBadge, getModelScale } from '../../utils/evaluation';
import type { GradingPatch } from '../../utils/propertyRows';

interface GradingBadgeProps {
  confidence?: number;
  evaluation?: Evaluation;
  /** Receives only the field of the active model; undefined clears it */
  onChange: (patch: GradingPatch) => void;
  /** Distinguishes the buttons of a list in tests and screen readers */
  label?: string;
  /** Ungraded, the icon only shows while the row (a `group/grading`) is hovered or focused */
  revealOnRowHover?: boolean;
}

/**
 * Optional grading of a property or an event: an icon until graded, then the
 * code (muted when graded in another scale). The popover holds the input of
 * the dossier's model.
 */
export function GradingBadge({ confidence, evaluation, onChange, label, revealOnRowHover }: GradingBadgeProps) {
  const { t } = useTranslation('common');
  const model = useEvaluationModel();
  const scale = getModelScale(model);
  const badge = getEvaluationBadge(confidence, evaluation, model);
  const [open, setOpen] = useState(false);
  // The % typed, applied once on closing: one write and one undo step, not one per digit
  const [draft, setDraft] = useState('');
  const anchorRef = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    anchorRef.current?.focus();
    if (scale) return;
    const n = draft.trim() === '' ? undefined : Math.min(100, Math.max(0, Math.round(Number(draft))));
    if (n !== undefined && Number.isNaN(n)) return;
    if (n !== confidence) onChange({ confidence: n });
  }, [scale, draft, confidence, onChange]);

  const toggle = () => {
    if (open) return close();
    setDraft(confidence !== undefined ? String(confidence) : '');
    setOpen(true);
  };

  const title = label ? `${t('evaluation.label')} - ${label}` : t('evaluation.label');

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        data-testid="grading-badge"
        onClick={toggle}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={badge ? `${title}: ${badge.text}` : title}
        className={`px-0.5 rounded text-[11px] leading-4 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent hover:bg-bg-secondary ${
          badge ? (badge.muted ? 'text-text-tertiary' : 'text-text-primary font-medium') : 'text-text-tertiary hover:text-text-secondary'
        } ${
          !badge && revealOnRowHover && !open
            ? 'opacity-0 group-hover/grading:opacity-100 group-focus-within/grading:opacity-100 focus-visible:opacity-100'
            : ''
        }`}
      >
        {badge ? <span data-testid="grading-badge-text">{badge.text}</span> : <Gauge size={12} />}
      </button>
      <DropdownPortal anchorRef={anchorRef} isOpen={open} onClose={close} className="w-56 p-2">
        <div role="dialog" aria-label={title} data-testid="grading-popover">
          {scale ? (
            <EvaluationInput
              value={evaluation}
              scale={scale}
              onChange={(next) => onChange({ evaluation: next ?? undefined })}
            />
          ) : (
            <div className="flex items-center gap-2">
              <label htmlFor="grading-confidence" className="text-xs font-medium text-text-secondary">
                {t('evaluation.label')}
              </label>
              <input
                id="grading-confidence"
                data-testid="grading-confidence"
                type="number"
                min={0}
                max={100}
                step={10}
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') close();
                }}
                className="w-16 px-2 py-1 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
              />
              <span className="text-xs text-text-tertiary">%</span>
            </div>
          )}
        </div>
      </DropdownPortal>
    </>
  );
}
