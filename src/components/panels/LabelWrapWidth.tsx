import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LABEL_WRAP_MAX, LABEL_WRAP_MIN } from '../../utils/wrapLabel';

/**
 * Width of the link labels, in characters. Applied as soon as the field holds
 * a width within bounds (typing, arrows); on blur, an out-of-bounds entry is
 * brought back within them and an empty one restored.
 */
export function LabelWrapWidth({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const { t } = useTranslation('panels');
  const [draft, setDraft] = useState(String(value));
  // Changed elsewhere (collaboration, import): the field follows
  const [prevValue, setPrevValue] = useState(value);
  if (prevValue !== value) {
    setPrevValue(value);
    if (Number(draft) !== value) setDraft(String(value));
  }

  const change = (text: string) => {
    setDraft(text);
    const n = Number(text);
    if (text.trim() !== '' && Number.isInteger(n) && n >= LABEL_WRAP_MIN && n <= LABEL_WRAP_MAX && n !== value) {
      onChange(n);
    }
  };

  const commit = () => {
    const n = Math.round(Number(draft));
    if (!Number.isFinite(n) || draft.trim() === '') {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(LABEL_WRAP_MAX, Math.max(LABEL_WRAP_MIN, n));
    setDraft(String(clamped));
    if (clamped !== value) onChange(clamped);
  };

  return (
    <div className="flex items-center gap-1">
      <input
        type="number"
        min={LABEL_WRAP_MIN}
        max={LABEL_WRAP_MAX}
        value={draft}
        onChange={(e) => change(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        aria-label={t('dossier.labels.linkLabelWrapWidth')}
        title={t('dossier.labels.linkLabelWrapWidth')}
        className="w-12 h-7 px-1 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
      />
    </div>
  );
}
