import { memo, useCallback, useMemo } from 'react';
import { useDossierStore, useHistoryStore, useSelectionStore, useUIStore } from '../../stores';
import { usePlugins } from '../../plugins/usePlugins';
import { LinkContextMenu } from '../canvas/LinkContextMenu';

interface MapLinkMenuProps {
  x: number;
  y: number;
  linkId: string;
  onClose: () => void;
}

/**
 * Menu of a link line on the map: the canvas link menu, without what only the
 * canvas has (its clipboard, the route drawn by hand). The label is edited in
 * the detail panel.
 */
function MapLinkMenuComponent({ x, y, linkId, onClose }: MapLinkMenuProps) {
  const link = useDossierStore((s) => s.links.find((l) => l.id === linkId));
  const elements = useDossierStore((s) => s.elements);
  const dossierId = useDossierStore((s) => s.currentDossier?.id ?? '');
  const writable = useDossierStore((s) => !s.isReadOnly && !s.isShareReadOnly && !s.currentDossier?.closedAt);
  const linkPlugins = usePlugins('contextMenu:link');
  const from = useMemo(() => elements.find((el) => el.id === link?.fromId), [elements, link?.fromId]);
  const to = useMemo(() => elements.find((el) => el.id === link?.toId), [elements, link?.toId]);

  const openDetail = useCallback(() => {
    useSelectionStore.getState().selectLink(linkId);
    useUIStore.getState().setSidePanelTab('detail');
  }, [linkId]);

  const onReverse = useMemo(() => {
    if (!link || !writable) return undefined;
    // Turns the arrow round, as the Direction setting of the detail panel
    const direction = link.direction || (link.directed ? 'forward' : 'none');
    if (direction !== 'forward' && direction !== 'backward') return undefined;
    const reversed = direction === 'forward' ? 'backward' : 'forward';
    return () => {
      useDossierStore.getState().updateLink(link.id, { direction: reversed, directed: true });
      useHistoryStore.getState().pushAction({
        type: 'update-link',
        undo: { linkId: link.id, linkChanges: { direction: link.direction, directed: link.directed } },
        redo: { linkId: link.id, linkChanges: { direction: reversed, directed: true } },
      });
    };
  }, [link, writable]);

  const onDelete = useCallback(() => {
    if (!link) return;
    useHistoryStore.getState().pushAction({ type: 'delete-link', undo: { links: [link] }, redo: { linkIds: [link.id] } });
    useDossierStore.getState().deleteLinks([link.id]);
    onClose();
  }, [link, onClose]);

  if (!link) return null;

  return (
    <LinkContextMenu
      x={x}
      y={y}
      link={link}
      from={from}
      to={to}
      onOpenDetail={openDetail}
      onEditLabel={writable ? openDetail : undefined}
      onReverse={onReverse}
      onSelectEnds={() => useSelectionStore.getState().selectElements([link.fromId, link.toId])}
      onDelete={writable ? onDelete : undefined}
      onClose={onClose}
      pluginExtensions={linkPlugins}
      menuContext={{ elementIds: [], linkIds: [link.id], dossierId, hasTextAssets: false }}
    />
  );
}

export const MapLinkMenu = memo(MapLinkMenuComponent);
