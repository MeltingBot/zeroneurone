// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setTagColor, recolorElements } from './TagColorPicker';
import { useDossierStore, useHistoryStore, useTagSetStore } from '../../stores';
import type { Element, TagSet } from '../../types';

const el = (id: string, tags: string[], color = '#888888') => ({
  id, tags, visual: { color, shape: 'circle' }, properties: [],
}) as unknown as Element;

describe('tag colour from its chip', () => {
  let families: TagSet[];
  const create = vi.fn(async (data: Omit<TagSet, 'id' | 'createdAt' | 'updatedAt'>) => {
    const ts = { ...data, id: `ts-${families.length}` } as TagSet;
    families.push(ts);
    return ts;
  });
  const update = vi.fn(async () => {});
  const updateElements = vi.fn(async () => {});

  beforeEach(() => {
    families = [];
    create.mockClear(); update.mockClear(); updateElements.mockClear();
    useTagSetStore.setState({
      create, update,
      getByName: (name: string) => families.find((f) => f.name.toLowerCase() === name.toLowerCase()),
    } as never);
    useDossierStore.setState({
      elements: [el('a', ['Suspect']), el('b', ['Lieu', 'Suspect']), el('c', ['Suspect'], '#ef4444')],
      updateElements,
    } as never);
  });

  it('creates the family of a tag made on the fly, and offers the elements led by it', async () => {
    const ids = await setTagColor('Suspect', '#ef4444');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Suspect', defaultVisual: { color: '#ef4444', shape: null, icon: null } }));
    // b: Suspect is not its main tag; c: already red
    expect(ids).toEqual(['a']);
  });

  it('updates the colour of an existing family, keeping its icon', async () => {
    families.push({ id: 'ts-x', name: 'Suspect', defaultVisual: { color: null, shape: 'square', icon: 'user' } } as TagSet);
    await setTagColor('Suspect', '#2563eb');
    expect(create).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith('ts-x', { defaultVisual: { color: '#2563eb', shape: 'square', icon: 'user' } });
  });

  it('removing the colour of a bare tag creates nothing', async () => {
    expect(await setTagColor('Suspect', null)).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it('recolours in one undoable action', async () => {
    const before = useHistoryStore.getState().undoStack?.length ?? 0;
    const push = vi.spyOn(useHistoryStore.getState(), 'pushAction');
    await recolorElements(['a', 'gone'], '#ef4444');
    expect(updateElements).toHaveBeenCalledWith(['a'], { visual: { color: '#ef4444' } });
    expect(push).toHaveBeenCalledWith(expect.objectContaining({
      type: 'update-bulk',
      undo: { bulkElements: [{ id: 'a', changes: { visual: { color: '#888888' } } }] },
    }));
    expect(before).toBeGreaterThanOrEqual(0);
    push.mockRestore();
  });
});
