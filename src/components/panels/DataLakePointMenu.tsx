import { useTranslation } from 'react-i18next';
import { Filter, PanelRight, Plus } from 'lucide-react';
import { ContextMenuShell } from '../canvas/contextMenu/ContextMenuShell';
import { useDataLakeMenu } from '../../services/dataLakeMenu';
import { useImportedFocus } from '../../services/importedFocus';
import { useDataLakeTagFilter } from '../../services/dataLakeTagFilter';
import { rowOf } from '../../services/dataLakeRows';
import { useDossierStore, useUIStore } from '../../stores';
import { importedIdOf } from '../../services/importedPromotion';
import { useLake } from '../../hooks/useLake';
import { targetOfLake } from '../../utils/dataLakeTarget';
import { addImportedRows } from './ImportedRowList';
import { usePlugins } from '../../plugins/usePlugins';
import { elementRowOf } from '../../services/dataLakeReads';
import { actionsFor, rowActionContext, rowActionIcon, runRowAction } from '../../services/dataLakeRowActions';

/** The menu of a DataLake point (canvas or map): open it, add it to the graph, keep the views to its tag. */
export function DataLakePointMenu() {
  const { t } = useTranslation('pages');
  const menu = useDataLakeMenu((s) => s.menu);
  const close = useDataLakeMenu((s) => s.close);
  const dossierId = useDossierStore((s) => s.currentDossier?.id ?? null);
  // The DataLake the point is of: its copies only are « in the graph », an add copies from it
  const lake = useLake(dossierId ?? '');
  const from = targetOfLake(lake.key);
  const inGraph = useDossierStore((s) => (menu ? s.elements.some((e) => importedIdOf(e, from) === String(menu.doc.id)) : false));
  const rowActions = usePlugins('datalake:rowActions');
  if (!menu) return null;
  const d = menu.doc;
  const id = String(d.id);
  const label = typeof d.label === 'string' ? d.label : id;
  const kind = typeof d.kind === 'string' && d.kind !== '' ? d.kind : null;
  // The plugins' actions on this row (slot datalake:rowActions), in a section of their own
  const plugged = () => {
    if (rowActions.length === 0 || !dossierId) return [];
    const row = elementRowOf(d as { id: string; [k: string]: unknown });
    const context = rowActionContext(dossierId, lake.key, 'element');
    return actionsFor(rowActions, row, context).map((a) => ({ id: `plugin:${a.id}`, label: a.label, icon: rowActionIcon(a.icon), onSelect: () => runRowAction(a, row, context) }));
  };
  return (
    <ContextMenuShell
      x={menu.x}
      y={menu.y}
      header={label}
      onClose={close}
      sections={[[
        { id: 'open', label: t('dataLakeMenu.open'), icon: PanelRight, onSelect: () => { useImportedFocus.getState().open({ id, label, kind }); useUIStore.getState().setSidePanelTab('imported'); } },
        // Already in the graph: not offered again
        !inGraph && { id: 'add', label: t('dataLakeMenu.add'), icon: Plus, onSelect: () => void addImportedRows([rowOf(d as never)], lake.key) },
        kind !== null && { id: 'tag', label: t('dataLakeMenu.onlyTag', { tag: kind }), icon: Filter, onSelect: () => useDataLakeTagFilter.getState().setTag(kind) },
      ], plugged()]}
    />
  );
}
