import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { lakeTags } from '../../services/dataLakeFields';
import { onDossierMassEdited } from '../../hooks/useDossierMass';
import { useDataLakeTagFilter } from '../../services/dataLakeTagFilter';
import { useTagSetStore } from '../../stores/tagSetStore';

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
