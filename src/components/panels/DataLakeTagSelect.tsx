import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { withLakeBase } from '../../db/storageSelect';
import { dataLakeTags } from '../../services/dataLakeTagDensity';
import { useDataLakeTagFilter } from '../../services/dataLakeTagFilter';
import { useTagSetStore } from '../../stores/tagSetStore';

/** The tags of a dossier's DataLake (from a sample of it), read once per dossier and mass size. */
const known = new Map<string, Promise<string[]>>();
function useDataLakeTagList(dossierId: string | undefined, size: number): string[] {
  const [tags, setTags] = useState<{ key: string; list: string[] } | null>(null);
  const key = `${dossierId}\u0000${size}`;
  useEffect(() => {
    if (!dossierId) return;
    let pending = known.get(key);
    if (!pending) {
      pending = withLakeBase(dossierId, (base) => dataLakeTags(base)).then((l) => (l ?? []).sort((a, b) => a.localeCompare(b)));
      pending.catch(() => known.delete(key));
      known.set(key, pending);
    }
    let cancelled = false;
    void pending.then((list) => !cancelled && setTags({ key, list })).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dossierId, key]);
  return tags?.key === key ? tags.list : [];
}

/** « Every tag » or one: the DataLake's views kept to its elements (useDataLakeTagFilter). Nothing without tags. */
export function DataLakeTagSelect({ dossierId, size, className = '' }: { dossierId: string | undefined; size: number; className?: string }) {
  const { t } = useTranslation('panels');
  const tags = useDataLakeTagList(dossierId, size);
  const tag = useDataLakeTagFilter((s) => s.tag);
  const setTag = useDataLakeTagFilter((s) => s.setTag);
  const color = useTagSetStore((s) => (tag ? s.getByName(tag)?.defaultVisual.color ?? null : null));
  if (tags.length === 0) return null;
  return (
    <label className={`inline-flex items-center gap-1.5 text-xs text-text-secondary ${className}`}>
      {color ? <span className="inline-block w-2 h-2 rounded-full" style={{ backgroundColor: color }} /> : null}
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
