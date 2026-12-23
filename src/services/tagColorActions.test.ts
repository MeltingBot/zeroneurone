// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setTagColor, recolorElements } from './tagColorActions';
import { useDossierStore, useHistoryStore, useTagSetStore } from '../stores';
import type { Element } from '../types';

const el = (id: string, tags: string[], color = '#888888') => ({
  id, tags, visual: { color, shape: 'circle' }, properties: [],
}) as unknown as Element;

describe('tag colour from its chip', () => {
  const create = vi.fn();
  const update = vi.fn();
  const setDossierTagColor = vi.fn(async () => {});
  const updateElements = vi.fn(async () => {});

  beforeEach(() => {
    create.mockClear(); update.mockClear(); setDossierTagColor.mockClear(); updateElements.mockClear();
    useTagSetStore.setState({ create, update } as never);
    useDossierStore.setState({
      elements: [el('a', ['Suspect']), el('b', ['Lieu', 'Suspect']), el('c', ['Suspect'], '#ef4444')],
      setDossierTagColor,
      updateElements,
    } as never);
  });

  it('keeps the colour in the dossier, never in the shared family, and offers the elements led by the tag', async () => {
    const ids = await setTagColor('Suspect', '#ef4444');
    expect(setDossierTagColor).toHaveBeenCalledWith('Suspect', '#ef4444');
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    // b: Suspect is not its main tag; c: already red
    expect(ids).toEqual(['a']);
  });

  it('clearing gives the tag back its family colour and offers nothing', async () => {
    expect(await setTagColor('Suspect', null)).toEqual([]);
    expect(setDossierTagColor).toHaveBeenCalledWith('Suspect', null);
  });

  it('recolours in one undoable action', async () => {
    const push = vi.spyOn(useHistoryStore.getState(), 'pushAction');
    await recolorElements(['a', 'gone'], '#ef4444');
    expect(updateElements).toHaveBeenCalledWith(['a'], { visual: { color: '#ef4444' } });
    expect(push).toHaveBeenCalledWith(expect.objectContaining({
      type: 'update-bulk',
      undo: { bulkElements: [{ id: 'a', changes: { visual: { color: '#888888' } } }] },
    }));
    push.mockRestore();
  });
});
