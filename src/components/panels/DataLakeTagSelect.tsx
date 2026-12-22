import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { lakeTags } from '../../services/dataLakeFields';
import { onDossierMassEdited } from '../../hooks/useDossierMass';
import { TAGS_SHOWN_MAX, useDataLakeTagFilter } from '../../services/dataLakeTagFilter';
import { DropdownPortal } from '../common/DropdownPortal';
import { useTagColor } from '../../hooks/useTagColor';

/** The tags of a dossier's DataLake (lakeTags: read once, again when its mass changes or is corrected). */
function useDataLakeTagList(dossierId: string | undefined, size: number): string[] {
  const [tags, setTags] = useState<{ key: string; list: string[] } | null>(null);
  // A correction may give a row a new tag: read again (lakeTags was forgotten with it)
  const [edits, setEdits] = useState(0);
  useEffect(() => (dossierId ? onDossierMassEdited(dossierId, () => setEdits((n) => n + 1)) : undefined), [dossierId]);
  const key = `${dossierId}\u0000${size}\u0000${edits}`;
  useEffect(() => {
    if (!dossierId) return;
    let cancelled = false;
    void lakeTags(dossierId)
      .then((list) => !cancelled && setTags({ key, list: [...list].sort((a, b) => a.localeCompare(b)) }))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dossierId, key]);
  return tags?.key === key ? tags.list : [];
}

/** A tag's colour (its TagSet), a dot; nothing without one. */
function TagColorDot({ tag }: { tag: string | null }) {
  const color = useTagColor(tag);
  return color ? <span className="inline-block w-2 h-2 shrink-0 rounded-full" style={{ backgroundColor: color }} /> : null;
}

/**
 * The tags the DataLake's views are kept to (useDataLakeTagFilter): « Every tag », or those checked
 * (TAGS_SHOWN_MAX at most). `single`: one tag or every tag (the DataLake's page, whose table takes one).
 * Nothing without tags.
 */
export function DataLakeTagSelect({ dossierId, size, className = '', single = false }: { dossierId: string | undefined; size: number; className?: string; single?: boolean }) {
  const { t } = useTranslation('panels');
  const tags = useDataLakeTagList(dossierId, size);
  const chosen = useDataLakeTagFilter((s) => s.tags);
  const setTag = useDataLakeTagFilter((s) => s.setTag);
  const toggleTag = useDataLakeTagFilter((s) => s.toggleTag);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  if (tags.length === 0) return null;
  if (single) {
    const tag = chosen[0] ?? null;
    return (
      <label className={`inline-flex items-center gap-1.5 text-xs text-text-secondary ${className}`}>
        <TagColorDot tag={tag} />
        <select
          value={tag ?? ''}
          onChange={(e) => setTag(e.target.value || null)}
          aria-label={t('imported.tagFilter')}
          className="px-1.5 py-0.5 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
          data-testid="datalake-tag-filter"
        >
          <option value="">{t('imported.tagAll')}</option>
          {tags.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
      </label>
    );
  }
  const full = chosen.length >= TAGS_SHOWN_MAX;
  return (
    <div className={`inline-flex ${className}`}>
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={t('imported.tagFilter')}
        aria-expanded={open}
        className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 text-xs rounded border bg-bg-primary focus:outline-none focus:border-accent ${chosen.length > 0 ? 'border-accent text-accent' : 'border-border-default text-text-primary'}`}
        data-testid="datalake-tag-filter"
      >
        {chosen.length === 1 ? <TagColorDot tag={chosen[0]!} /> : null}
        <span className="truncate max-w-40">{chosen.length === 0 ? t('imported.tagAll') : chosen.length === 1 ? chosen[0] : t('imported.tagsCount', { count: chosen.length })}</span>
        <ChevronDown size={12} />
      </button>
      <DropdownPortal anchorRef={anchor} isOpen={open} onClose={() => setOpen(false)} className="min-w-44 max-h-80 overflow-y-auto py-1">
        <button
          type="button"
          onClick={() => setTag(null)}
          className={`w-full px-3 py-1 text-left text-xs flex items-center gap-2 hover:bg-bg-secondary ${chosen.length === 0 ? 'text-accent' : 'text-text-primary'}`}
          data-testid="datalake-tag-all"
        >
          <span className="w-3 shrink-0">{chosen.length === 0 ? <Check size={12} /> : null}</span>
          {t('imported.tagAll')}
        </button>
        {tags.map((x) => {
          const on = chosen.includes(x);
          const off = !on && full;
          return (
            <button
              key={x}
              type="button"
              role="menuitemcheckbox"
              aria-checked={on}
              disabled={off}
              onClick={() => toggleTag(x)}
              title={off ? t('imported.tagsMax', { count: TAGS_SHOWN_MAX }) : undefined}
              className={`w-full px-3 py-1 text-left text-xs flex items-center gap-2 ${off ? 'text-text-tertiary cursor-not-allowed' : 'hover:bg-bg-secondary'} ${on ? 'text-accent' : 'text-text-primary'}`}
              data-testid="datalake-tag-option"
              data-tag={x}
            >
              <span className="w-3 shrink-0">{on ? <Check size={12} /> : null}</span>
              <TagColorDot tag={x} />
              <span className="truncate">{x}</span>
            </button>
          );
        })}
      </DropdownPortal>
    </div>
  );
}
