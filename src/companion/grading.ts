/** Pure helpers of the grading inputs: what a pick changes, in the shape the writers expect */

import type { Confidence, Element, Evaluation, EvaluationModel, EvaluationScale } from '../types';
import { getEvaluationBadge, isInModel } from '../utils/evaluation';
import type { GradingPatch } from '../utils/propertyRows';

const STEPS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

/** The offered percentages: steps of 10, plus the current one when it is not a step (set elsewhere) */
export function confidenceOptions(current: number | null | undefined): number[] {
  if (current == null || STEPS.includes(current)) return STEPS;
  return [...STEPS, current].sort((a, b) => a - b);
}

/** Patch of a picked percentage; empty clears it */
export function confidencePatch(value: string): GradingPatch {
  if (value === '') return { confidence: undefined };
  const n = Number(value);
  return Number.isFinite(n) ? { confidence: Math.min(100, Math.max(0, Math.round(n))) } : {};
}

/**
 * Patch of a code picked on one axis of a grid. A grading of another scale is
 * replaced; both axes empty clears the grading.
 */
export function evaluationPatch(
  current: Evaluation | null | undefined,
  scale: EvaluationScale,
  axis: 'source' | 'info',
  code: string,
): GradingPatch {
  const base = isInModel(current, scale) ? current : null;
  const next: Evaluation = {
    scale,
    source: base?.source ?? null,
    info: base?.info ?? null,
    [axis]: code || null,
  };
  return { evaluation: next.source === null && next.info === null ? undefined : next };
}

/** Element and link writers: a cleared field is stored as null */
export function nullableGrading(patch: GradingPatch): { confidence?: Confidence | null; evaluation?: Evaluation | null } {
  const changes: { confidence?: Confidence | null; evaluation?: Evaluation | null } = {};
  if ('confidence' in patch) changes.confidence = (patch.confidence ?? null) as Confidence | null;
  if ('evaluation' in patch) changes.evaluation = patch.evaluation ?? null;
  return changes;
}

/** Whether the element carries a grading shown in the dossier's model */
export function isElementGraded(element: Pick<Element, 'confidence' | 'evaluation'>, model: EvaluationModel): boolean {
  return getEvaluationBadge(element.confidence, element.evaluation, model) !== null;
}
