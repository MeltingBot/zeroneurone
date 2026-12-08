import { useTagSetStore } from '../../stores/tagSetStore';

/** The colour of a DataLake element's tag, as a dot before its label (nothing when the tag has no colour). */
export function TagDot({ tag }: { tag: string | null | undefined }) {
  const color = useTagSetStore((s) => (tag ? s.getByName(tag)?.defaultVisual.color ?? null : null));
  if (!color) return null;
  return <span className="inline-block w-2 h-2 rounded-full shrink-0 mr-1.5 align-middle" style={{ backgroundColor: color }} title={tag ?? undefined} data-testid="imported-tag-dot" />;
}
