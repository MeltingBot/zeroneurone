import { Tags } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTagSetStore } from '../../stores/tagSetStore';
import { TagSetEditorModal } from '../modals/TagSetEditorModal';
import { useTranslation } from 'react-i18next';
import type { LakeStats } from '../../db/lakeStatsDoc';
import { SideSection } from './SideSection';
import { useTagColor } from '../../hooks/useTagColor';
import { TAGS_SHOWN_MAX } from '../../services/dataLakeTagFilter';

/** Tags listed at most (the rest is counted). */
const TAGS_MAX = 30;

interface DataLakeTagBarsProps {
  /** The stored statistics (none: nothing shown) */
  stats: LakeStats | null;
  /** The tags the table is limited to (none: all) */
  tags: readonly string[];
  onTags: (tags: readonly string[]) => void;
}

/** A tag's colour (its TagSet's, shared by every dossier), as a dot that opens its TagSet to change it (made when missing). */
function TagLook({ tag, onEdit }: { tag: string; onEdit: () => void }) {
  const { t } = useTranslation('modals');
  const color = useTagColor(tag);
  return (
    <button
      type="button"
      onClick={onEdit}
      aria-label={t('dataLakePage.tagLook', { tag })}
      title={t('dataLakePage.tagLook', { tag })}
      className={`w-2.5 h-2.5 rounded-full shrink-0 hover:ring-2 hover:ring-border-strong ${color ? '' : 'border border-text-tertiary'}`}
      style={color ? { backgroundColor: color } : undefined}
      data-testid="datalake-tag-look"
      data-tag={tag}
    />
  );
}

/** The elements per tag, as horizontal bars; a click adds the tag to those the table is limited to, a second takes it out. */
export function DataLakeTagBars({ stats, tags, onTags }: DataLakeTagBarsProps) {
  const { t, i18n } = useTranslation('modals');
  const num = (n: number) => n.toLocaleString(i18n.language);
  const [editing, setEditing] = useState<string | null>(null);
  const editedSet = useTagSetStore((s) => (editing ? s.getByName(editing) : undefined));
  const data = useMemo(() => {
    const all = stats?.tags ?? [];
    const left = all.slice(TAGS_MAX);
    return {
      tags: all.slice(0, TAGS_MAX),
      more: left.length + (stats?.more ?? 0),
      moreCount: left.reduce((n, x) => n + x.count, 0) + (stats?.moreCount ?? 0),
      untagged: stats?.untagged ?? 0,
    };
  }, [stats]);
  if (!stats || (data.tags.length === 0 && data.moreCount === 0 && data.untagged === 0)) return null;
  const peak = Math.max(1, ...data.tags.map((x) => x.count), data.untagged);
  return (
    <SideSection id="tags" title={t('dataLakePage.tags')} icon={<Tags size={12} />}>
    <ul className="space-y-1" data-testid="datalake-tags">
      {data.tags.map((x) => {
        const active = tags.includes(x.tag);
        const full = !active && tags.length >= TAGS_SHOWN_MAX;
        return (
          <li key={x.tag} className="flex items-start gap-1.5">
            <span className="pt-[3px]"><TagLook tag={x.tag} onEdit={() => setEditing(x.tag)} /></span>
            <button
              type="button"
              onClick={() => onTags(active ? tags.filter((y) => y !== x.tag) : [...tags, x.tag])}
              aria-pressed={active}
              disabled={full}
              title={full ? t('panels:imported.tagsMax', { count: TAGS_SHOWN_MAX }) : `${x.tag} (${num(x.count)})`}
              className="block flex-1 min-w-0 text-left text-xs group disabled:opacity-50 disabled:cursor-not-allowed"
              data-testid="datalake-tag-bar"
              data-tag={x.tag}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className={`truncate ${active ? 'text-accent font-semibold' : 'text-text-primary group-hover:text-accent'}`}>{x.tag}</span>
                <span className="tabular-nums text-text-secondary shrink-0" data-testid="datalake-tag-count">{num(x.count)}</span>
              </span>
              <span className="block h-1 mt-0.5 bg-bg-tertiary rounded-sm overflow-hidden">
                <span className={`block h-full ${active ? 'bg-accent' : 'bg-text-tertiary'}`} style={{ width: `${Math.max(1, (x.count / peak) * 100)}%` }} />
              </span>
            </button>
          </li>
        );
      })}
      {data.more > 0 ? (
        <li className="flex items-baseline justify-between gap-2 text-xs text-text-secondary" title={t('dataLakePage.moreTags', { count: data.more, elements: num(data.moreCount) })} data-testid="datalake-tags-more">
          <span className="tabular-nums">+{num(data.more)}</span>
          <span className="tabular-nums">{num(data.moreCount)}</span>
        </li>
      ) : null}
      {data.untagged > 0 ? (
        <li className="flex items-baseline justify-between gap-2 text-xs text-text-secondary" title={t('dataLakePage.untagged')}>
          <span className="italic truncate">{t('dataLakePage.untagged')}</span>
          <span className="tabular-nums">{num(data.untagged)}</span>
        </li>
      ) : null}
    </ul>
    {editing !== null ? (
      <TagSetEditorModal key={editing} isOpen onClose={() => setEditing(null)} tagSet={editedSet} initialName={editing} />
    ) : null}
    </SideSection>
  );
}
