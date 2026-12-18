/**
 * A tag's colour: the one the open dossier gives it (its settings), else its
 * tag family's (shared by every dossier). The dossier's colour is set from the
 * tag's dot, and stays in that dossier.
 */
import type { DossierSettings, TagSet } from '../types';

/** Tags are the same whatever their case: the colours are kept under the name as typed */
export const tagColorKey = (tag: string): string => tag.trim().toLowerCase();

function entryOf(colors: Record<string, string> | undefined, tag: string): [string, string] | undefined {
  const key = tagColorKey(tag);
  return Object.entries(colors ?? {}).find(([name]) => tagColorKey(name) === key);
}

/** The colour the dossier gives a tag, if any */
export function dossierTagColor(settings: Pick<DossierSettings, 'tagColors'> | null | undefined, tag: string): string | null {
  return entryOf(settings?.tagColors, tag)?.[1] ?? null;
}

/** The dossier's colours with one tag set (a colour) or cleared (null) */
export function withDossierTagColor(colors: Record<string, string> | undefined, tag: string, color: string | null): Record<string, string> {
  const key = tagColorKey(tag);
  const next = Object.fromEntries(Object.entries(colors ?? {}).filter(([name]) => tagColorKey(name) !== key));
  if (color) next[tag.trim()] = color;
  return next;
}

/** The dossier's colours with a tag renamed: its colour follows */
export function renamedDossierTagColors(colors: Record<string, string> | undefined, oldName: string, newName: string): Record<string, string> | undefined {
  const entry = entryOf(colors, oldName);
  if (!colors || !entry || entryOf(colors, newName)) return colors;
  return { ...colors, [newName.trim()]: entry[1] };
}

/**
 * The tag families as the dossier shows them: a family's colour replaced by
 * the dossier's, and a family made up for a tag coloured in the dossier only.
 */
export function tagSetsWithDossierColors(tagSets: Iterable<TagSet>, colors: Record<string, string> | undefined): TagSet[] {
  const out: TagSet[] = [];
  const seen = new Set<string>();
  for (const ts of tagSets) {
    seen.add(tagColorKey(ts.name));
    const color = entryOf(colors, ts.name)?.[1];
    out.push(color ? { ...ts, defaultVisual: { ...ts.defaultVisual, color } } : ts);
  }
  for (const [name, color] of Object.entries(colors ?? {})) {
    if (seen.has(tagColorKey(name))) continue;
    seen.add(tagColorKey(name));
    out.push({
      id: `dossier-tag:${name}`, name, description: '', isBuiltIn: false, suggestedProperties: [],
      defaultVisual: { color, shape: null, icon: null }, createdAt: new Date(0), updatedAt: new Date(0),
    } as TagSet);
  }
  return out;
}
