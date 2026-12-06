import { describe, it, expect } from 'vitest';
import type { Element } from '../../types';
import type { TimelineItem } from './timelineItems';
import { groupByElementLanes, orderBySharedItems, type LaneGroup } from './useSwimlaneGrouping';

function element(id: string, tags: string[] = []): Element {
  return { id, label: id.toUpperCase(), tags, properties: [] } as unknown as Element;
}

function item(id: string, sourceId: string, extra: Partial<TimelineItem> = {}): TimelineItem {
  return { id, label: id, start: new Date(2024, 0, 1), color: '#000', type: 'event', sourceId, thumbLetter: 'x', thumbColor: '#000', thumbShape: 'circle', ...extra };
}

describe('groupByElementLanes', () => {
  const meeting = element('e', ['Événement']);
  const people = ['a', 'b', 'c'].map((id) => element(id, ['Personne']));
  const elements = new Map([meeting, ...people].map((el) => [el.id, el]));
  const lanesOf = (lanes: ReturnType<typeof groupByElementLanes>) =>
    Object.fromEntries(lanes.map((l) => [l.key, l.items.map((i) => i.id)]));

  it('with lane tags, shows a dated element in the lane of each linked element of these tags', () => {
    const transmar = element('o', ['Organisation']);
    const all = new Map([...elements, ['o', transmar], ['f', element('f', ['Événement'])]]);
    const items = [
      item('ev-e', 'e', { relatedElementIds: ['a', 'b', 'c'] }),
      item('birth-a', 'a', { type: 'property', relatedElementIds: ['e', 'b'] }),
      item('ev-o', 'o', { relatedElementIds: ['a'] }),
      item('fire', 'f'),
    ];
    const lanes = groupByElementLanes(items, all, new Set(['Personne']), '?', 'Autres');
    expect(lanesOf(lanes)).toEqual({ a: ['ev-e', 'birth-a', 'ev-o'], b: ['ev-e'], c: ['ev-e'], __fallback__: ['fire'] });
    expect(lanes.map((l) => l.label)).toEqual(['A', 'B', 'C', 'Autres']);
  });

  it('without lane tags, gives each dated element its own lane', () => {
    const items = [item('ev-e', 'e', { relatedElementIds: ['a'] }), item('birth-a', 'a', { relatedElementIds: ['e'] })];
    expect(lanesOf(groupByElementLanes(items, elements, new Set(), '?', '-'))).toEqual({ e: ['ev-e'], a: ['birth-a'] });
  });

  it('puts a dated link in the lanes of its ends that have one', () => {
    const items = [item('link-1', 'l1', { type: 'link', parentElementIds: ['a', 'e'] })];
    expect(lanesOf(groupByElementLanes(items, elements, new Set(), '?', '-'))).toEqual({ a: ['link-1'], e: ['link-1'] });
    expect(lanesOf(groupByElementLanes(items, elements, new Set(['Personne']), '?', '-'))).toEqual({ a: ['link-1'] });
  });

  it('orders the lanes so that those sharing items sit side by side', () => {
    const lane = (key: string, ids: string[]): LaneGroup => ({ key, label: key, items: ids.map((id) => item(id, key)) });
    const lanes = [
      lane('anna', ['meeting', 'call']),
      lane('bob', ['trip']),
      lane('carl', ['solo']),
      lane('dora', ['meeting', 'trip']),
      lane('eve', ['meeting', 'call']),
    ];
    expect(orderBySharedItems(lanes).map((l) => l.key)).toEqual(['anna', 'eve', 'dora', 'bob', 'carl']);
  });
});
