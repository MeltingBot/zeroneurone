import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { lakeTags } from '../../services/dataLakeFields';
import { onDossierMassEdited } from '../../hooks/useDossierMass';
import { TAGS_SHOWN_MAX, useDataLakeTagFilter } from '../../services/dataLakeTagFilter';
import { DropdownPortal } from '../common/DropdownPortal';
import { tagColorNow, useTagColor } from '../../hooks/useTagColor';
import { useDossierStore } from '../../stores/dossierStore';
import { renameLakeTag } from '../../services/dataLakeEditHistory';
import { TagColorPicker } from './TagColorPicker';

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

/** A tag's colour (its TagSet), a dot; nothing without one, or a dashed ring when `ring`. */
function TagColorDot({ tag, ring = false }: { tag: string | null; ring?: boolean }) {
  const color = useTagColor(tag);
  if (color) return <span className="inline-block w-2 h-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />;
  return ring ? <span aria-hidden="true" className="inline-block w-2 h-2 shrink-0 rounded-full border border-dashed border-text-tertiary" /> : null;
}

/**
 * The tags the DataLake's views are kept to (useDataLakeTagFilter): « Every tag », or those checked
 * (TAGS_SHOWN_MAX at most). Nothing without tags.
 */
export function DataLakeTagSelect({ dossierId, size, className = '' }: { dossierId: string | undefined; size: number; className?: string }) {
  const { t } = useTranslation('panels');
  const tags = useDataLakeTagList(dossierId, size);
  const chosen = useDataLakeTagFilter((s) => s.tags);
  const setTag = useDataLakeTagFilter((s) => s.setTag);
  const toggleTag = useDataLakeTagFilter((s) => s.toggleTag);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const writable = useDossierStore((s) => !s.isReadOnly && !s.isShareReadOnly && !s.currentDossier?.closedAt);
  // The tag whose colour is chosen (its picker anchored on the button: the list closes, a portal of its own)
  const [coloring, setColoring] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ tag: string; value: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Enter then the blur of the field it removes: one rename
  const committing = useRef(false);
  const rename = async (from: string, to: string) => {
    if (committing.current) return;
    setRenaming(null);
    const name = to.trim();
    if (!dossierId || name === '' || name === from) return;
    committing.current = true;
    setBusy(from);
    setFailed(null);
    try {
      const color = tagColorNow(from);
      if (await renameLakeTag(dossierId, from, name) > 0) {
        // Its colour and its place among the tags shown follow it
        if (color && !tagColorNow(name)) await useDossierStore.getState().setDossierTagColor(name, color);
        const shown = useDataLakeTagFilter.getState().tags;
        if (shown.includes(from)) useDataLakeTagFilter.getState().setTags(shown.map((x) => (x === from ? name : x)));
      }
    } catch (err) {
      console.error('[datalake] tag not renamed:', err);
      setFailed(from);
    } finally {
      committing.current = false;
      setBusy(null);
    }
  };
  if (tags.length === 0) return null;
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
          if (renaming?.tag === x) {
            return (
              <div key={x} className="px-3 py-1 flex items-center gap-2">
                <span className="w-3 shrink-0" />
                <input
                  autoFocus
                  value={renaming.value}
                  onChange={(e) => setRenaming({ tag: x, value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void rename(x, renaming.value);
                    else if (e.key === 'Escape') {
                      e.preventDefault();
                      setRenaming(null);
                    }
                  }}
                  onBlur={() => void rename(x, renaming.value)}
                  aria-label={t('imported.tagRename', { tag: x })}
                  className="flex-1 min-w-0 px-1 py-0 text-xs bg-bg-primary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary"
                  data-testid="datalake-tag-rename-input"
                />
              </div>
            );
          }
          return (
            <div key={x} className={`group flex items-center ${busy === x ? 'opacity-50' : ''}`}>
              {writable ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setColoring(x);
                  }}
                  title={t('imported.tagColor')}
                  aria-label={t('imported.tagColor')}
                  className="pl-3 py-1 focus:outline-none"
                  data-testid="datalake-tag-color"
                >
                  <TagColorDot tag={x} ring />
                </button>
              ) : null}
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                disabled={off || busy === x}
                onClick={() => toggleTag(x)}
                title={off ? t('imported.tagsMax', { count: TAGS_SHOWN_MAX }) : failed === x ? t('imported.tagRenameFailed') : undefined}
                className={`flex-1 min-w-0 ${writable ? 'pl-2' : 'pl-3'} py-1 text-left text-xs flex items-center gap-2 ${off ? 'text-text-tertiary cursor-not-allowed' : 'hover:bg-bg-secondary'} ${failed === x ? 'text-error' : on ? 'text-accent' : 'text-text-primary'}`}
                data-testid="datalake-tag-option"
                data-tag={x}
              >
                <span className="w-3 shrink-0">{on ? <Check size={12} /> : null}</span>
                {writable ? null : <TagColorDot tag={x} />}
                <span className="truncate">{x}</span>
              </button>
              {writable ? (
                <>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => setRenaming({ tag: x, value: x })}
                    title={t('imported.tagRename', { tag: x })}
                    aria-label={t('imported.tagRename', { tag: x })}
                    className="px-2 py-1 text-text-tertiary hover:text-text-primary opacity-0 group-hover:opacity-100 focus:opacity-100 focus:outline-none"
                    data-testid="datalake-tag-rename"
                  >
                    <Pencil size={11} />
                  </button>
                </>
              ) : null}
            </div>
          );
        })}
      </DropdownPortal>
      {coloring ? <TagColorPicker tag={coloring} anchorRef={anchor} onClose={() => setColoring(null)} /> : null}
    </div>
  );
}
