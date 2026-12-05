/**
 * Grading ("cotation") on the phone: the code of an item, and the input of
 * the dossier's evaluation model (a percentage, or the two axes of a grid).
 * A choice applies at once; the caller decides where it is written.
 */

import { useTranslation } from 'react-i18next';
import { Gauge, X } from 'lucide-react';
import type { Evaluation, EvaluationModel } from '../types';
import { EVALUATION_GRIDS, formatEvaluation, getEvaluationBadge, getModelScale, isInModel } from '../utils/evaluation';
import type { GradingPatch } from '../utils/propertyRows';
import { confidenceOptions, confidencePatch, evaluationPatch } from './grading';
import { IconAction } from './IconAction';
import { inputClass } from './ui';

/** The code of a grading in the dossier's model, nothing when ungraded; muted when made in another scale */
export function GradingCode({ confidence, evaluation, model }: {
  confidence?: number | null;
  evaluation?: Evaluation | null;
  model: EvaluationModel;
}) {
  const badge = getEvaluationBadge(confidence, evaluation, model);
  if (!badge) return null;
  return (
    <span
      data-testid="companion-grading-code"
      className={`text-xs flex-shrink-0 ${badge.muted ? 'text-text-tertiary' : 'font-medium text-text-primary'}`}
    >
      {badge.text}
    </span>
  );
}

/** Opens or closes the editor of an item's grading */
export function GradingToggle({ open, onToggle, label }: { open: boolean; onToggle: () => void; label: string }) {
  const { t } = useTranslation('common');
  const title = `${t('evaluation.label')} - ${label}`;
  return (
    <button
      type="button"
      data-testid="companion-grading-toggle"
      className={`w-10 h-10 -my-2 flex items-center justify-center flex-shrink-0 ${open ? 'text-accent' : 'text-text-tertiary'}`}
      onClick={onToggle}
      aria-label={title}
      title={title}
      aria-expanded={open}
    >
      <Gauge size={15} />
    </button>
  );
}

/** Input of the dossier's model; `onChange` gets only the fields it changes (undefined clears) */
export function GradingEditor({ model, confidence, evaluation, onChange }: {
  model: EvaluationModel;
  confidence?: number | null;
  evaluation?: Evaluation | null;
  onChange: (patch: GradingPatch) => void;
}) {
  const { t } = useTranslation('common');
  const scale = getModelScale(model);
  const selectClass = `${inputClass} min-h-11`;

  return (
    <div role="group" aria-label={t('evaluation.label')} className="space-y-2" data-testid="companion-grading-editor">
      {!scale ? (
        <select
          className={selectClass}
          data-testid="companion-grading-confidence"
          aria-label={t('evaluation.label')}
          value={confidence ?? ''}
          onChange={(e) => onChange(confidencePatch(e.target.value))}
        >
          <option value="">{t('evaluation.notGraded')}</option>
          {confidenceOptions(confidence).map((n) => <option key={n} value={n}>{n}%</option>)}
        </select>
      ) : (
        <>
          {evaluation && !isInModel(evaluation, scale) && (
            <div className="flex items-center gap-2 text-xs text-text-tertiary">
              <span className="flex-1">
                {t('evaluation.outOfModel', { scale: t(`evaluation.scales.${evaluation.scale}`), code: formatEvaluation(evaluation) })}
              </span>
              <IconAction icon={X} label={t('evaluation.clear')} onClick={() => onChange({ evaluation: undefined })} />
            </div>
          )}
          {(['source', 'info'] as const).map((axis) => {
            const inModel = isInModel(evaluation, scale);
            const codes = axis === 'source' ? EVALUATION_GRIDS[scale].sources : EVALUATION_GRIDS[scale].infos;
            const label = t(axis === 'source' ? 'evaluation.sourceLabel' : 'evaluation.infoLabel');
            return (
              <select
                key={axis}
                className={selectClass}
                data-testid={`companion-grading-${axis}`}
                aria-label={label}
                value={(inModel && evaluation?.[axis]) || ''}
                onChange={(e) => onChange(evaluationPatch(evaluation, scale, axis, e.target.value))}
              >
                <option value="">{label} - {t('evaluation.notGraded')}</option>
                {codes.map((code) => (
                  <option key={code} value={code}>
                    {code} - {t(`evaluation.${scale}.${axis === 'source' ? 'sources' : 'infos'}.${code}`)}
                  </option>
                ))}
              </select>
            );
          })}
        </>
      )}
    </div>
  );
}
