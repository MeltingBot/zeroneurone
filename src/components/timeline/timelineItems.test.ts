import { describe, it, expect } from 'vitest';
import type { Element, Link } from '../../types';
import { buildTimelineItems, type TimelineItemsInput } from './timelineItems';

function element(id: string, events: { id: string; date: Date; label?: string }[] = []): Element {
  return {
    id, label: id, tags: [], properties: [], events,
    visual: { color: '#fcd34d', shape: 'circle' }, createdAt: new Date(2024, 0, 1),
  } as unknown as Element;
}

function input(overrides: Partial<TimelineItemsInput> = {}): TimelineItemsInput {
  return {
    elements: [], links: [], comments: [],
    viewHiddenIds: new Set(), dimmedElementIds: new Set(),
    activeTabId: null, tabMemberSet: new Set(),
    queryFilterActive: false, queryMatchLinkIds: new Set(),
    showCreatedAt: false,
    includedDateProperties: undefined, excludedDateProperties: undefined, dateRangeProperties: undefined,
    t: (key) => key, language: 'fr',
    ...overrides,
  } as TimelineItemsInput;
}

describe('buildTimelineItems', () => {
  const a = element('a', [{ id: 'ev1', date: new Date(2024, 2, 15), label: 'Rencontre' }]);
  const b = element('b', [{ id: 'ev2', date: new Date(2024, 5, 1) }]);
  const link = { id: 'l1', fromId: 'a', toId: 'b', label: 'appel', dateRange: { start: new Date(2024, 3, 10) }, visual: { color: '#999' } } as unknown as Link;

  it('turns element events and dated links into items, within the time bounds', () => {
    const { items, timeBounds } = buildTimelineItems(input({ elements: [a, b], links: [link] }));
    expect(items.map((i) => i.type).sort()).toEqual(['event', 'event', 'link']);
    for (const item of items) {
      expect(item.start.getTime()).toBeGreaterThanOrEqual(timeBounds.min.getTime());
      expect(item.start.getTime()).toBeLessThanOrEqual(timeBounds.max.getTime());
    }
  });

  it('a link with a date alone is an instant; with a period, the period wins', () => {
    const dated = { ...link, id: 'l2', dateRange: null, date: new Date(2024, 4, 2, 14, 30) } as unknown as Link;
    const both = { ...link, id: 'l3', date: new Date(2020, 0, 1) } as unknown as Link;
    const undated = { ...link, id: 'l4', dateRange: null, date: null } as unknown as Link;
    const { items } = buildTimelineItems(input({ elements: [a, b], links: [dated, both, undated] }));
    const byId = new Map(items.map((i) => [i.sourceId + ':' + i.type, i]));
    expect(byId.get('l2:link')?.start).toEqual(new Date(2024, 4, 2, 14, 30));
    expect(byId.get('l2:link')?.end).toBeUndefined();
    expect(byId.get('l3:link')?.start).toEqual(new Date(2024, 3, 10));
    expect(byId.has('l4:link')).toBe(false);
  });

  it('counts the position fixes and leaves them out on request', () => {
    const gps = { kind: 'gps' };
    const dev = element('dev', [
      { id: 'g1', date: new Date(2024, 1, 1), label: 'GPS', properties: [{ key: 'kind', value: gps.kind, type: 'text' }] },
      { id: 'e1', date: new Date(2024, 1, 2), label: 'Appel' },
    ] as never);
    const shown = buildTimelineItems(input({ elements: [dev] }));
    expect(shown.positionCount).toBe(1);
    expect(shown.items).toHaveLength(2);
    const hidden = buildTimelineItems(input({ elements: [dev], hidePositions: true }));
    expect(hidden.positionCount).toBe(1);
    expect(hidden.items.map((i) => i.eventId)).toEqual(['e1']);
  });

  it('in a tab, links between members only', () => {
    const c = element('c');
    const out = { ...link, id: 'l5', toId: 'c' } as unknown as Link;
    const { items } = buildTimelineItems(input({ elements: [a, b, c], links: [link, out], activeTabId: 't', tabMemberSet: new Set(['a', 'b']) }));
    expect(items.filter((i) => i.type === 'link').map((i) => i.sourceId)).toEqual(['l1']);
  });

  it('leaves out hidden elements and what lies outside the open tab', () => {
    expect(buildTimelineItems(input({ elements: [a, b], viewHiddenIds: new Set(['a']) })).items.map((i) => i.sourceId)).toEqual(['b']);
    expect(buildTimelineItems(input({ elements: [a, b], activeTabId: 't', tabMemberSet: new Set(['b']) })).items.map((i) => i.sourceId)).toEqual(['b']);
  });

  it('hides graded events outside the grading filters, ungraded ones follow their element', () => {
    const el = element('g', [
      { id: 'low', date: new Date(2024, 1, 1), confidence: 20 },
      { id: 'high', date: new Date(2024, 2, 1), confidence: 80 },
      { id: 'none', date: new Date(2024, 3, 1) },
    ] as never);
    const ids = (gradingFilters: TimelineItemsInput['gradingFilters'], evaluationModel?: TimelineItemsInput['evaluationModel']) =>
      buildTimelineItems(input({ elements: [el], gradingFilters, evaluationModel })).items.map((i) => i.eventId);
    const none = { minConfidence: null, evaluationSources: null, evaluationInfos: null };
    expect(ids(none)).toEqual(['low', 'high', 'none']);
    expect(ids({ ...none, minConfidence: 50 })).toEqual(['high', 'none']);

    const graded = element('e', [
      { id: 'a1', date: new Date(2024, 1, 1), evaluation: { scale: 'europol', source: 'A', info: '1' } },
      { id: 'c3', date: new Date(2024, 2, 1), evaluation: { scale: 'europol', source: 'C', info: '3' } },
      { id: 'none', date: new Date(2024, 3, 1) },
    ] as never);
    const res = buildTimelineItems(input({
      elements: [graded], evaluationModel: 'europol',
      gradingFilters: { ...none, evaluationSources: ['A', 'B'] },
    })).items.map((i) => i.eventId);
    expect(res).toEqual(['a1', 'none']);
  });

  it('lists the shown elements linked to an element, for swimlanes by element', () => {
    const c = element('c');
    const links = [
      { id: 'l2', fromId: 'a', toId: 'b', visual: {} },
      { id: 'l3', fromId: 'c', toId: 'a', visual: {} },
    ] as unknown as Link[];
    const items = buildTimelineItems(input({ elements: [a, b, c], links })).items;
    expect(items.find((i) => i.sourceId === 'a')?.relatedElementIds?.sort()).toEqual(['b', 'c']);
    const hidden = buildTimelineItems(input({ elements: [a, b, c], links, viewHiddenIds: new Set(['c']) })).items;
    expect(hidden.find((i) => i.sourceId === 'a')?.relatedElementIds).toEqual(['b']);
  });
});
