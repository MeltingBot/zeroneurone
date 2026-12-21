/**
 * Actions on the files of an element, outside the files panel: a file joined
 * as if dropped there (undo, metadata offered), a file taken out into an
 * element of its own (as a property is).
 */
import { useDossierStore, useHistoryStore } from '../../stores';
import { useUIStore } from '../../stores/uiStore';
import { metadataService } from '../../services/metadataService';
import { withDossierLinkDefaults } from '../../utils/dossierOptions';
import type { Asset, Element, ElementId, LinkId } from '../../types';

export type AssetOwner = { kind: 'element'; id: ElementId } | { kind: 'link'; id: LinkId };

/** Elements and links that hold a file */
export function ownersOf(assetId: string): AssetOwner[] {
  const { elements, links } = useDossierStore.getState();
  return [
    ...elements.filter((el) => el.assetIds?.includes(assetId)).map((el) => ({ kind: 'element' as const, id: el.id })),
    ...links.filter((l) => l.assetIds?.includes(assetId)).map((l) => ({ kind: 'link' as const, id: l.id })),
  ];
}

function ownerAssetIds(owner: AssetOwner): string[] {
  const { elements, links } = useDossierStore.getState();
  const item = owner.kind === 'element' ? elements.find((el) => el.id === owner.id) : links.find((l) => l.id === owner.id);
  return item?.assetIds ?? [];
}

/**
 * Join a file to an element or a link as the files panel does: undoable, and
 * for an element its metadata offered for import. A file the owner already
 * holds (same content) is left as is: no history step whose undo would take it away.
 */
export async function attachFile(owner: AssetOwner, file: File): Promise<Asset> {
  const store = useDossierStore.getState();
  const before = ownerAssetIds(owner);
  const asset = owner.kind === 'element' ? await store.addAsset(owner.id, file) : await store.addLinkAsset(owner.id, file);
  if (before.includes(asset.id)) return asset;
  const snapshot = owner.kind === 'element' ? { elementId: owner.id } : { linkId: owner.id };
  useHistoryStore.getState().pushAction({
    type: 'add-asset',
    undo: { snapshot: { ...snapshot, assetId: asset.id } },
    redo: { snapshot: { ...snapshot, file } },
  });
  if (owner.kind === 'element') {
    const element = useDossierStore.getState().elements.find((el) => el.id === owner.id);
    try {
      const metadata = await metadataService.extractMetadata(file, await file.arrayBuffer());
      if (element && metadata && (metadata.properties.length > 0 || metadata.geo)) {
        useUIStore.getState().pushMetadataImport({ elementId: element.id, elementLabel: element.label, filename: file.name, metadata });
      }
    } catch (error) {
      console.error('Metadata extraction failed:', error);
    }
  }
  return asset;
}

/**
 * Take a file out of an element into a new element beside it, linked to it,
 * which keeps the source of the original. The file moves (it is not copied):
 * the new element holds it before the original lets it go, so it is never
 * without an owner. One undo puts it back.
 */
export async function extractFileToElement(element: Element, asset: Asset): Promise<Element> {
  const store = useDossierStore.getState();
  const label = asset.filename.replace(/\.[^/.]+$/, '') || asset.filename;
  const newElement = await store.createElement(
    label,
    { x: element.position.x + 200, y: element.position.y },
    { assetIds: [asset.id], source: element.source ?? '' },
  );
  const newLink = await store.createLink(element.id, newElement.id, withDossierLinkDefaults(store.currentDossier));

  const before = element.assetIds ?? [];
  const remaining = before.filter((id) => id !== asset.id);
  await store.updateElement(element.id, { assetIds: remaining });

  useHistoryStore.getState().pushAction({
    type: 'extract-to-element',
    undo: { elementId: element.id, changes: { assetIds: before } },
    redo: {
      elements: [newElement],
      links: [newLink],
      elementIds: [newElement.id],
      elementId: element.id,
      changes: { assetIds: remaining },
    },
  });
  return newElement;
}
