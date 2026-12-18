import { useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ColorSwatches, DropdownPortal } from '../common';
import { ICON_COLORS } from '../../types';
import { recolorElements, setTagColor } from '../../services/tagColorActions';
import { useTagColor } from '../../hooks/useTagColor';

interface TagColorPickerProps {
  tag: string;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

export function TagColorPicker({ tag, anchorRef, onClose }: TagColorPickerProps) {
  const { t } = useTranslation('panels');
  const color = useTagColor(tag);
  // After a colour is chosen: the elements that could take it
  const [recolor, setRecolor] = useState<{ color: string; ids: string[] } | null>(null);

  // One change after the other: the free colour input fires while dragged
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
        <p className="text-xs text-text-secondary">{t('detail.tags.colorOf', { tag })}</p>
        <p className="text-[11px] text-text-tertiary mb-1.5">{t('detail.tags.colorDossierOnly')}</p>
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
