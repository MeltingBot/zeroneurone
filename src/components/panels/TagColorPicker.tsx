import { useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ColorSwatches, DropdownPortal } from '../common';
import { useDossierStore, useHistoryStore, useTagSetStore } from '../../stores';
import { planTagSetApply } from '../../services/tagSetApply';
import { ICON_COLORS } from '../../types';

/**
 * Set a tag's colour from its chip: the colour of its family, created when the
 * tag has none yet (a tag created on the fly). The elements whose main tag it
 * is can then take it, in one undoable action.
 */
export async function setTagColor(tag: string, color: string | null): Promise<string[]> {
  const tagSets = useTagSetStore.getState();
  const existing = tagSets.getByName(tag);
  if (existing) {
    await tagSets.update(existing.id, { defaultVisual: { ...existing.defaultVisual, color } });
  } else if (color) {
    await tagSets.create({
      name: tag,
      description: '',
      defaultVisual: { color, shape: null, icon: null },
      suggestedProperties: [],
      isBuiltIn: false,
    });
  }
  if (!color) return [];
  return planTagSetApply(useDossierStore.getState().elements, tag, { color, shape: null, icon: null }, []).visualIds;
}

/** Give the elements the colour, undoable as one action */
export async function recolorElements(ids: string[], color: string): Promise<void> {
  const store = useDossierStore.getState();
  const byId = new Map(store.elements.map((el) => [el.id, el]));
  const kept = ids.filter((id) => byId.has(id));
  if (kept.length === 0) return;
  const undo = kept.map((id) => ({ id, changes: { visual: { color: byId.get(id)!.visual.color } } as never }));
  await store.updateElements(kept, { visual: { color } } as never);
  useHistoryStore.getState().pushAction({
    type: 'update-bulk',
    undo: { bulkElements: undo },
    redo: { bulkCalls: [{ kind: 'elements' as const, ids: kept, changes: { visual: { color } } as never }] },
  });
}

interface TagColorPickerProps {
  tag: string;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

export function TagColorPicker({ tag, anchorRef, onClose }: TagColorPickerProps) {
  const { t } = useTranslation('panels');
  const color = useTagSetStore((s) => s.getByName(tag)?.defaultVisual.color ?? null);
  // After a colour is chosen: the elements that could take it
  const [recolor, setRecolor] = useState<{ color: string; ids: string[] } | null>(null);

  // One change after the other: the free colour input fires while dragged,
  // and the first change may be creating the family
  const queue = useRef<Promise<void>>(Promise.resolve());
  const choose = (next: string | null, close: boolean) => {
    queue.current = queue.current.then(async () => {
      const ids = await setTagColor(tag, next);
      if (next && ids.length > 0) setRecolor({ color: next, ids });
      else if (close) onClose();
    }).catch((err) => console.error('[tags] colour not saved:', err));
  };

  return (
    <DropdownPortal anchorRef={anchorRef} isOpen onClose={onClose} className="p-2 w-56">
      <div data-testid="tag-color-picker">
        <p className="text-xs text-text-secondary mb-1.5">{t('detail.tags.colorOf', { tag })}</p>
        <ColorSwatches
          value={color}
          // The free colour keeps the picker open while it is being dragged
          onChange={(c) => choose(c, c === null || ICON_COLORS.includes(c))}
          colors={ICON_COLORS}
          noneLabel={t('detail.tags.noColor')}
          customLabel={t('tagSetEditor.customColor', { ns: 'modals' })}
        />
        {recolor && (
          <div className="mt-2 pt-2 border-t border-border-default flex gap-1.5">
            <button
              type="button"
              onClick={() => void recolorElements(recolor.ids, recolor.color).then(onClose)}
              className="flex-1 px-2 py-1 text-xs rounded bg-accent text-white hover:opacity-90"
              title={t('detail.tags.recolorHint')}
              data-testid="tag-color-apply"
            >
              {t('detail.tags.recolor', { count: recolor.ids.length })}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-2 py-1 text-xs rounded text-text-secondary hover:bg-bg-secondary"
            >
              {t('detail.tags.keepColors')}
            </button>
          </div>
        )}
      </div>
    </DropdownPortal>
  );
}
