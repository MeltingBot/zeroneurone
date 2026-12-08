import { useTagSetStore } from '../stores/tagSetStore';

/**
 * The colour of a DataLake element's tag (its imported `kind`): the one its
 * TagSet gives (« Manage tags »), null when the tag has none or no TagSet.
 * Read at drawing time; the views draw again when the TagSets change.
 */
export function tagColorOf(tag: string | null | undefined): string | null {
  if (!tag) return null;
  return useTagSetStore.getState().getByName(tag)?.defaultVisual.color ?? null;
}
