import { tagColorNow } from '../hooks/useTagColor';

/**
 * The colour of a DataLake element's tag (its imported `kind`): the one its
 * TagSet gives (« Manage tags »), null when the tag has none or no TagSet.
 * Read at drawing time; the views draw again when the TagSets change.
 */
export function tagColorOf(tag: string | null | undefined): string | null {
  // The dossier's colour for the tag wins over its family's
  return tagColorNow(tag);
}
