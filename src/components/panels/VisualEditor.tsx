import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ElementVisual, ElementShape, FontSize } from '../../types';
import { DEFAULT_COLORS, FONT_SIZE_PX, ICON_COLORS, LINE_WIDTHS } from '../../types';
import { IconPicker, ColorSwatches } from '../common';
import { useTagSetStore } from '../../stores';
import { NO_ICON, tagIcon } from '../../utils/elementIcon';

interface VisualEditorProps {
  visual: ElementVisual;
  onChange: (visual: Partial<ElementVisual>) => void;
  hideShape?: boolean;
  /** No icon choice (annotations, groups: never drawn as an icon) */
  hideIcon?: boolean;
  /** Tags of the element: their icon is shown while the element has none of its own */
  tags?: readonly string[];
}

const SHAPES: ElementShape[] = ['circle', 'square', 'diamond', 'rectangle', 'hexagon'];

const FONT_SIZES: { value: FontSize; label: string }[] = [
  { value: 'xs', label: 'XS' },
  { value: 'sm', label: 'S' },
  { value: 'md', label: 'M' },
  { value: 'lg', label: 'L' },
  { value: 'xl', label: 'XL' },
];

const BORDER_STYLES = ['solid', 'dashed', 'dotted'] as const;

export function VisualEditor({ visual, onChange, hideShape, hideIcon, tags }: VisualEditorProps) {
  const { t } = useTranslation('panels');
  // The icon the element is drawn as: its own, else its tag's while none is set
  const tagSets = useTagSetStore((state) => state.tagSets);
  const shownIcon = useMemo(
    () => (visual.icon == null ? tagIcon(tags)?.name ?? null : visual.icon || null),
    // tagSets: the tag's icon changes with them
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visual.icon, tags, tagSets],
  );
  const handleColorChange = useCallback(
    (color: string) => {
      onChange({ color });
    },
    [onChange]
  );

  const handleBorderColorChange = useCallback(
    (borderColor: string) => {
      onChange({ borderColor });
    },
    [onChange]
  );

  const handleBorderWidthChange = useCallback(
    (borderWidth: number) => {
      onChange({ borderWidth });
    },
    [onChange]
  );

  const handleBorderStyleChange = useCallback(
    (borderStyle: 'solid' | 'dashed' | 'dotted') => {
      onChange({ borderStyle });
    },
    [onChange]
  );

  const handleFontSizeChange = useCallback(
    (fontSize: FontSize) => {
      onChange({ fontSize });
    },
    [onChange]
  );

  const handleShapeChange = useCallback(
    (shape: ElementShape) => {
      // Reset custom dimensions when changing shape so new shape uses its default dimensions
      onChange({ shape, customWidth: undefined, customHeight: undefined });
    },
    [onChange]
  );

  return (
    <div className="space-y-4">
      {/* Color */}
      <div className="space-y-1.5">
        <label className="text-xs text-text-tertiary">{t('detail.appearance.backgroundColor')}</label>
        <div className="flex flex-wrap gap-1.5">
          {/* White option */}
          <button
            onClick={() => handleColorChange('#ffffff')}
            className={`w-6 h-6 rounded border-2 ${
              visual.color === '#ffffff'
                ? 'border-accent'
                : 'border-border-default'
            }`}
            style={{ backgroundColor: '#ffffff' }}
            aria-label={t('detail.appearance.white')}
          />
          {/* Color palette */}
          {DEFAULT_COLORS.map((color) => (
            <button
              key={color}
              onClick={() => handleColorChange(color)}
              className={`w-6 h-6 rounded border-2 ${
                visual.color === color ? 'border-accent' : 'border-transparent'
              }`}
              style={{ backgroundColor: color }}
              aria-label={`${t('detail.appearance.color')} ${color}`}
            />
          ))}
          {/* Custom color input */}
          <div className="relative">
            <input
              type="color"
              value={visual.color}
              onChange={(e) => handleColorChange(e.target.value)}
              className="w-6 h-6 rounded cursor-pointer border-0 p-0"
              aria-label={t('detail.appearance.customColor')}
            />
          </div>
        </div>
      </div>

      {/* Border color */}
      <div className="space-y-1.5">
        <label className="text-xs text-text-tertiary">{t('detail.appearance.borderColor')}</label>
        <div className="flex flex-wrap gap-1.5">
          {/* Default gray */}
          <button
            onClick={() => handleBorderColorChange('#374151')}
            className={`w-6 h-6 rounded border-2 ${
              visual.borderColor === '#374151'
                ? 'border-accent'
                : 'border-border-default'
            }`}
            style={{ backgroundColor: '#374151' }}
            aria-label={t('detail.appearance.defaultGray')}
          />
          {/* Color palette */}
          {DEFAULT_COLORS.map((color) => (
            <button
              key={color}
              onClick={() => handleBorderColorChange(color)}
              className={`w-6 h-6 rounded border-2 ${
                visual.borderColor === color
                  ? 'border-accent'
                  : 'border-transparent'
              }`}
              style={{ backgroundColor: color }}
              aria-label={`${t('detail.appearance.borderColor')} ${color}`}
            />
          ))}
          {/* Custom color input */}
          <div className="relative">
            <input
              type="color"
              value={visual.borderColor}
              onChange={(e) => handleBorderColorChange(e.target.value)}
              className="w-6 h-6 rounded cursor-pointer border-0 p-0"
              aria-label={t('detail.appearance.customBorder')}
            />
          </div>
        </div>
      </div>

      {/* Border style */}
      <div className="space-y-1.5">
        <label className="text-xs text-text-tertiary">{t('detail.appearance.borderStyle')}</label>
        <div className="flex gap-2">
          {BORDER_STYLES.map((style) => (
            <button
              key={style}
              onClick={() => handleBorderStyleChange(style)}
              className={`flex-1 px-2 py-1.5 text-xs rounded border ${
                (visual.borderStyle ?? 'solid') === style
                  ? 'bg-accent text-white border-accent'
                  : 'bg-bg-secondary text-text-secondary border-border-default hover:border-accent'
              }`}
            >
              {t(`common:linkStyles.${style}`)}
            </button>
          ))}
        </div>
      </div>

      {/* Border width */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label className="text-xs text-text-tertiary">{t('detail.appearance.thickness')}</label>
          <span className="text-xs text-text-tertiary">{visual.borderWidth ?? 2}px</span>
        </div>
        <div className="flex gap-1">
          {LINE_WIDTHS.map((width) => (
            <button
              key={width}
              onClick={() => handleBorderWidthChange(width)}
              className={`flex-1 h-8 rounded border flex items-center justify-center ${
                (visual.borderWidth ?? 2) === width
                  ? 'bg-accent border-accent'
                  : 'bg-bg-secondary border-border-default hover:border-accent'
              }`}
            >
              <div
                className="rounded-full"
                style={{
                  width: '100%',
                  height: width,
                  backgroundColor: (visual.borderWidth ?? 2) === width ? 'white' : visual.borderColor,
                }}
              />
            </button>
          ))}
        </div>
      </div>

      {/* Font size */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label className="text-xs text-text-tertiary">{t('detail.appearance.textSize')}</label>
          <span className="text-xs text-text-tertiary">{FONT_SIZE_PX[visual.fontSize || 'sm']}px</span>
        </div>
        <div className="flex gap-1">
          {FONT_SIZES.map((fs) => (
            <button
              key={fs.value}
              onClick={() => handleFontSizeChange(fs.value)}
              className={`flex-1 h-8 rounded border flex items-center justify-center ${
                (visual.fontSize || 'sm') === fs.value
                  ? 'bg-accent text-white border-accent'
                  : 'bg-bg-secondary text-text-secondary border-border-default hover:border-accent'
              }`}
              style={{ fontSize: FONT_SIZE_PX[fs.value] }}
            >
              {fs.label}
            </button>
          ))}
        </div>
      </div>

      {/* Shape */}
      {!hideShape && (
      <div className="space-y-1.5">
        <label className="text-xs text-text-tertiary">{t('detail.appearance.shape')}</label>
        <select
          value={visual.shape}
          onChange={(e) => handleShapeChange(e.target.value as ElementShape)}
          className="w-full px-2 py-1.5 text-xs bg-bg-secondary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
        >
          {SHAPES.map((shape) => (
            <option key={shape} value={shape}>
              {t(`common:shapes.${shape}`)}
            </option>
          ))}
        </select>
      </div>
      )}

      {/* Icon: copied from the main tag, drawn in place of the label or media when the display option is on */}
      {!hideIcon && (
      <div className="space-y-1.5">
        <label className="text-xs text-text-tertiary">{t('detail.appearance.icon')}</label>
        {/* Cleared: NO_ICON, so that the element no longer takes its tag's */}
        <IconPicker value={shownIcon} onChange={(icon) => onChange({ icon: icon ?? NO_ICON })} />
        {shownIcon && (
          <ColorSwatches
            value={visual.iconColor ?? null}
            onChange={(iconColor) => onChange({ iconColor })}
            colors={ICON_COLORS}
            noneLabel={t('detail.appearance.iconColorAuto')}
            customLabel={t('detail.appearance.iconColor')}
            testId="element-icon-color"
          />
        )}
      </div>
      )}
    </div>
  );
}
