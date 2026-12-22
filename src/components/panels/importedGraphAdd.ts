import { placeInGraph } from '../../utils/graphPlacement';
import { useDossierStore, useTabStore, useViewStore } from '../../stores';
import { useHistoryStore } from '../../stores/historyStore';
import { addTargetTabId } from '../../stores/tabStore';
import { useSelectionStore } from '../../stores/selectionStore';
import { useTagSetStore } from '../../stores/tagSetStore';
import { addRowsToGraph, rowOf, type RowsAdded } from '../../services/dataLakeRows';
import { copiedIds, groupLinkFields, importedIdOf, linkGroupId, type ImportedLinkDoc } from '../../services/importedPromotion';
import type { DataLakeTarget } from '../../utils/dataLakeTarget';
import { recordCopies } from '../../services/referentialCopies';
import { targetOfLake } from '../../utils/dataLakeTarget';
import { withLakeBase } from '../../db/storageSelect';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import type { Element, Position } from '../../types';

/* Copies of DataLake rows into the working graph, shared by the panel's lists. */

/** Centre of the canvas on screen, in canvas units. */
export function viewCentre(): Position {
  const { x, y, zoom } = useViewStore.getState().viewport;
  const box = document.querySelector('.react-flow')?.getBoundingClientRect();
  const w = box?.width ?? window.innerWidth / 2;
  const h = box?.height ?? window.innerHeight / 2;
  return { x: Math.round((w / 2 - x) / zoom), y: Math.round((h / 2 - y) / zoom) };
}

/** The look a tag gives a copied element (its set's default visual). */
export function lookOfTag(tag: string): Partial<Element['visual']> {
  const dv = useTagSetStore.getState().getByName(tag)?.defaultVisual;
  return { ...(dv?.color ? { color: dv.color } : {}), ...(dv?.shape ? { shape: dv.shape } : {}), ...(dv?.icon ? { icon: dv.icon } : {}) };
}

/**
 * The DataLake links in the working graph: the graph's links copied from it
 * (alone, or a group's), and the events naming a link of it (a plugin adding
 * a message to its peer's element).
 */
export function linksInGraphOf(links: readonly Pick<Element, 'properties'>[], elements: readonly Pick<Element, 'events'>[], from: DataLakeTarget): Set<string> {
  const out = copiedIds(links, from);
  for (const el of elements) {
    for (const ev of el.events ?? []) {
      const id = importedIdOf({ properties: ev.properties ?? [] }, from);
      if (id !== null) out.add(id);
    }
  }
  return out;
}

/** Whether a DataLake link is in the working graph: copied on its own, or within its group's link. */
export function linkInGraph(link: Pick<ImportedLinkDoc, 'id' | 'fromId' | 'toId' | 'type'>, copiedLinks: ReadonlySet<string>): boolean {
  return copiedLinks.has(link.id) || copiedLinks.has(linkGroupId(link.fromId, link.toId, link.type));
}

/**
 * Copies one DataLake link into the working graph, alone: its two ends when
 * missing (without their other links), then a link of its own, its fields
 * and date (a link copied on its own: a group added later leaves it out).
 * One undo step; the link is selected. Nothing when it is there already.
 */
export async function addImportedLink(link: ImportedLinkDoc, lake: string): Promise<RowsAdded> {
  const from = targetOfLake(lake);
  const store = useDossierStore.getState();
  const dossierId = store.currentDossier?.id;
  const copiedLinks = linksInGraphOf(store.links, store.elements, from);
  if (!dossierId || linkInGraph(link, copiedLinks)) return { elements: 0, links: 0, linksTotal: 0 };
  const copiedOf = () => {
    const out = new Map<string, Element>();
    for (const el of useDossierStore.getState().elements) {
      const id = importedIdOf(el, from);
      if (id !== null) out.set(id, el);
    }
    return out;
  };
  const missing = [link.fromId, link.toId].filter((id) => !copiedOf().has(id));
  let made: Element[] = [];
  if (missing.length > 0) {
    const docs = await withLakeBase(lake, (base) => base.getMany(IMPORTED_ELEMENTS, missing));
    const rows = (docs ?? []).filter((d): d is NonNullable<typeof d> => d !== null).map(rowOf);
    made = addRowsToGraph(useDossierStore.getState(), from, rows, placeInGraph(useDossierStore.getState().elements, viewCentre()), lookOfTag);
    if (from.kind === 'referential' && made.length > 0) {
      await recordCopies(dossierId, from.id, made.map((el) => importedIdOf(el, from)).filter((id): id is string => id !== null)).catch((err) => console.warn('[ZN] Referential copies not recorded', err));
    }
  }
  const copied = copiedOf();
  const fromEl = copied.get(link.fromId);
  const toEl = copied.get(link.toId);
  const links = fromEl && toEl
    ? useDossierStore.getState().createLinks([{
        fromId: fromEl.id,
        toId: toEl.id,
        options: { direction: 'forward' as const, ...groupLinkFields({ id: link.id, fromId: link.fromId, toId: link.toId, type: link.type, rows: [link] }, from) },
      }])
    : [];
  if (made.length > 0 || links.length > 0) {
    // Both ends in the tab, those already in the graph too: else the link stays out of sight
    const tabId = addTargetTabId();
    if (tabId) await useTabStore.getState().addMembers(tabId, [fromEl, toEl].flatMap((e) => (e ? [e.id] : [])));
    useHistoryStore.getState().pushAction({
      type: 'create-elements',
      undo: {},
      redo: { elements: made, links, elementIds: made.map((e) => e.id), linkIds: links.map((l) => l.id) },
    });
    if (links.length > 0) useSelectionStore.getState().selectLinks(links.map((l) => l.id));
  }
  return { elements: made.length, links: links.length, linksTotal: links.length };
}
