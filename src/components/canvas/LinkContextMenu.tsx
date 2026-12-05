import { memo } from 'react';
import { ArrowLeftRight, Copy, MousePointerClick, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ContextMenuExtension, MenuContext } from '../../types/plugins';
import type { Element, Link } from '../../types';
import { LinkEndsSummary } from './LinkEndsSummary';
import { ContextMenuShell } from './contextMenu/ContextMenuShell';
import { usePluginMenuItems } from './contextMenu/usePluginMenuItems';

interface LinkContextMenuProps {
  x: number;
  y: number;
  link: Link;
  from: Element | undefined;
  to: Element | undefined;
  /** Selects the link and opens its detail panel */
  onOpenDetail: () => void;
  /** Absent: no label edit offered (read-only) */
  onEditLabel?: () => void;
  /** Present only when the link has a manual route offset in the current route style */
  onResetRoute?: () => void;
  /** Turn the arrow round; present only on a one-way link */
  onReverse?: () => void;
  /** Select the two elements the link joins */
  onSelectEnds?: () => void;
  /** Copy the link as a reference for the report; absent where there is no clipboard of the canvas */
  onCopy?: () => void;
  /** Absent: no delete offered (read-only) */
  onDelete?: () => void;
  onClose: () => void;
  pluginExtensions?: readonly ContextMenuExtension[];
  menuContext?: MenuContext;
}

function LinkContextMenuComponent({
  x,
  y,
  link,
  from,
  to,
  onOpenDetail,
  onEditLabel,
  onResetRoute,
  onReverse,
  onSelectEnds,
  onCopy,
  onDelete,
  onClose,
  pluginExtensions,
  menuContext,
}: LinkContextMenuProps) {
  const { t } = useTranslation('pages');
  const cm = (key: string) => t(`dossier.contextMenu.${key}`);
  const pluginItems = usePluginMenuItems(pluginExtensions, menuContext);

  return (
    <ContextMenuShell
      x={x}
      y={y}
      minWidthClass="min-w-44"
      onClose={onClose}
      header={<LinkEndsSummary link={link} from={from} to={to} />}
      onHeaderClick={onOpenDetail}
      headerTitle={cm('openDetail')}
      sections={[
        [
          onEditLabel && { id: 'edit-label', label: cm('editLinkLabel'), icon: Pencil, onSelect: onEditLabel },
          ...(onResetRoute
            ? [{ id: 'reset-route', label: cm('resetLinkRoute'), icon: RotateCcw, onSelect: onResetRoute }]
            : []),
          onReverse && { id: 'reverse', label: cm('reverseLink'), icon: ArrowLeftRight, onSelect: onReverse },
        ],
        [onCopy && { id: 'copy', label: cm('copy'), icon: Copy, shortcut: 'Ctrl+C', onSelect: onCopy }],
        [onSelectEnds && { id: 'select-ends', label: cm('selectLinkEnds'), icon: MousePointerClick, onSelect: onSelectEnds }],
        pluginItems,
        [onDelete && { id: 'delete', label: cm('deleteLink'), icon: Trash2, danger: true, onSelect: onDelete }],
      ]}
    />
  );
}

export const LinkContextMenu = memo(LinkContextMenuComponent);
