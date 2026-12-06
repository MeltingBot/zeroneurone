import type { Element, EvaluationModel, ViewFilters } from '../../types';
import { eventMatchesGradingFilters } from '../../utils/filterUtils';

/**
 * Elements without the graded events the view's grading filters leave out, so
 * every map computation (markers, trajectories, temporal steps, popovers)
 * sees only the events to show. Ungraded events follow their element. An
 * element with nothing to drop keeps its reference, and so does the array.
 */
export function withGradedEvents(
  elements: Element[],
  filters: Pick<ViewFilters, 'minConfidence' | 'evaluationSources' | 'evaluationInfos'>,
  evaluationModel: EvaluationModel,
): Element[] {
  let changed = false;
  const result = elements.map((el) => {
    if (!el.events || el.events.length === 0) return el;
    const events = el.events.filter((ev) => eventMatchesGradingFilters(ev, filters, evaluationModel));
    if (events.length === el.events.length) return el;
    changed = true;
    return { ...el, events };
  });
  return changed ? result : elements;
}
