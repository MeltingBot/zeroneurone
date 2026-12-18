// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { useViewStore, toViewCanvasTemporal, fromViewCanvasTemporal } from './viewStore';
import { DEFAULT_FILTERS } from '../types';
import type { View } from '../types';

const view = (extra: Partial<View>): View => ({
  id: 'v', dossierId: 'd', name: 'v', viewport: { x: 0, y: 0, zoom: 1 },
  filters: { ...DEFAULT_FILTERS }, hiddenElementIds: [], displayMode: 'canvas',
  createdAt: new Date(), updatedAt: new Date(),
  ...extra,
}) as View;

const T0 = Date.UTC(2026, 2, 1, 8, 0);
const T1 = Date.UTC(2026, 2, 1, 12, 0);

describe('view temporal navigator', () => {
  beforeEach(() => {
    useViewStore.getState().setCanvasTemporal({ active: false, date: null, periodEnd: null, showUndated: true });
  });

  it('keeps a period in ms and gives it back as dates', () => {
    const saved = toViewCanvasTemporal({ active: true, date: new Date(T0), periodEnd: new Date(T1), showUndated: false });
    expect(saved).toEqual({ active: true, dateMs: T0, periodEndMs: T1, showUndated: false });
    // Survives a JSON round trip (remote storage)
    const back = fromViewCanvasTemporal(JSON.parse(JSON.stringify(saved)));
    expect(back.active).toBe(true);
    expect(back.date?.getTime()).toBe(T0);
    expect(back.periodEnd?.getTime()).toBe(T1);
    expect(back.showUndated).toBe(false);
  });

  it('saves an inactive navigator as off', () => {
    expect(toViewCanvasTemporal({ active: false, date: new Date(T0), periodEnd: null, showUndated: true }))
      .toEqual({ active: false, dateMs: null, periodEndMs: null, showUndated: true });
  });

  it('drops a period end that is not after its start', () => {
    const back = fromViewCanvasTemporal({ active: true, dateMs: T1, periodEndMs: T0, showUndated: true });
    expect(back.date?.getTime()).toBe(T1);
    expect(back.periodEnd).toBeNull();
  });

  it('loadView restores the period', () => {
    useViewStore.getState().loadView(view({
      canvasTemporal: { active: true, dateMs: T0, periodEndMs: T1, showUndated: false },
    }));
    const t = useViewStore.getState().canvasTemporal;
    expect(t.active).toBe(true);
    expect(t.date?.getTime()).toBe(T0);
    expect(t.periodEnd?.getTime()).toBe(T1);
    expect(t.showUndated).toBe(false);
  });

  it('loadView turns the navigator off for a view saved with it off', () => {
    useViewStore.getState().setCanvasTemporal({ active: true, date: new Date(T0), periodEnd: null });
    useViewStore.getState().loadView(view({
      canvasTemporal: { active: false, dateMs: null, periodEndMs: null, showUndated: true },
    }));
    expect(useViewStore.getState().canvasTemporal.active).toBe(false);
  });

  it('loadView leaves the navigator alone for a view saved before it', () => {
    useViewStore.getState().setCanvasTemporal({ active: true, date: new Date(T0), periodEnd: null });
    useViewStore.getState().loadView(view({}));
    const t = useViewStore.getState().canvasTemporal;
    expect(t.active).toBe(true);
    expect(t.date?.getTime()).toBe(T0);
  });
});
