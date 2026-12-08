import type { DossierId } from '../types';
import { storage } from '../db/storage';
import { emptyRecoveredBase, keepRecoveredBase } from '../db/storageSelect';
import { readClosedDossierYDoc } from './dossierSnapshot';

/**
 * Whether the closed dossier's Y.Doc holds its graph (at least one element): an empty base can then be
 * filled from it. False, an empty base would give an empty dossier (docs/corrupt-recuperation-v1.md §5.2).
 */
export async function canRebuildFromYDoc(dossierId: DossierId): Promise<boolean> {
  return (await readClosedDossierYDoc(dossierId)) !== null;
}

/**
 * A dossier whose base cannot be read (CORRUPT), closed, started again on an empty base (S6, §5): its
 * raw copy kept, the empty base kept in place of the broken one, then its graph written from its Y.Doc
 * (elements, links, comments, tabs, report). Its DataLake, saved queries and views, kept in the base
 * only, are lost.
 */
export async function rebuildFromYDoc(dossierId: DossierId): Promise<void> {
  const graph = await readClosedDossierYDoc(dossierId);
  if (graph === null) throw new Error(`No graph in the Y.Doc of ${dossierId}`);
  await emptyRecoveredBase(dossierId);
  await keepRecoveredBase(dossierId);
  await storage().insertByDossier({
    elements: graph.elements,
    links: graph.links,
    comments: graph.comments,
    canvasTabs: graph.tabs,
    reports: graph.report ? [graph.report] : [],
  });
}
