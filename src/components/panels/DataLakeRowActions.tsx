import { createElement, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MoreHorizontal } from 'lucide-react';
import { actionsFor, rowActionContext, rowActionIcon, runRowAction } from '../../services/dataLakeRowActions';
import { usePlugins } from '../../plugins/usePlugins';
import { withLakeBase } from '../../db/storageSelect';
import { useDossierStore } from '../../stores';
import { referentialOfLake } from '../../utils/dataLakeTarget';
import { IMPORTED_ELEMENTS, IMPORTED_LINKS } from '../../db/importedData';
import { elementRowOf, linkRowOf } from '../../services/dataLakeReads';
import type { DataLakeActionRow, DataLakeRowAction, DataLakeRowActionContext } from '../../types/plugins';

/**
 * The plugins' actions on one row of the DataLake `lake` (its lakeKey: the
 * dossier's own or a referential's; slot `datalake:rowActions`): nothing when
 * no plugin offers one. The row is given (`row`) or read by its id when a
 * plugin offers actions. One action: its button; more: a menu.
 */
export function DataLakeRowActions({ lake, rowType, row, id }: {
  lake: string;
  rowType: 'element' | 'link';
  row?: DataLakeActionRow;
  id?: string;
}) {
  const plugged = usePlugins('datalake:rowActions');
  // On a referential's rows, those declaring it only: none, and its row is not read for nothing
  const shared = referentialOfLake(lake) !== null;
  const actions = useMemo(() => (shared ? plugged.filter((a) => a.referentials === true) : plugged), [plugged, shared]);
  const dossierId = useDossierStore((s) => s.currentDossier?.id ?? null);
  const [read, setRead] = useState<{ id: string; row: DataLakeActionRow | null } | null>(null);
  const want = row ? null : id ?? null;
  useEffect(() => {
    if (actions.length === 0 || want === null) return;
    let cancelled = false;
    void withLakeBase(lake, async (base) => {
      const [d] = await base.getMany(rowType === 'element' ? IMPORTED_ELEMENTS : IMPORTED_LINKS, [want]);
      if (!d) return null;
      const doc = d as { id: string; [k: string]: unknown };
      return rowType === 'element' ? elementRowOf(doc) : linkRowOf(doc);
    })
      .then((r) => {
        if (!cancelled) setRead({ id: want, row: r ?? null });
      })
      .catch((err) => console.warn('[ZN] datalake:rowActions: row not read', err));
    return () => {
      cancelled = true;
    };
  }, [actions.length, lake, rowType, want]);
  if (actions.length === 0 || dossierId === null) return null;
  const shown = row ?? (read && read.id === want ? read.row : null);
  if (!shown) return null;
  const context = rowActionContext(dossierId, lake, rowType);
  const offered = actionsFor(actions, shown, context);
  if (offered.length === 0) return null;
  return <RowActionButtons actions={offered} row={shown} context={context} />;
}

function RowActionButtons({ actions, row, context }: { actions: DataLakeRowAction[]; row: DataLakeActionRow; context: DataLakeRowActionContext }) {
  const { t } = useTranslation('panels');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  if (actions.length === 1) {
    const a = actions[0]!;
    return (
      <button
        onClick={(e) => {
          stop(e);
          runRowAction(a, row, context);
        }}
        className="shrink-0 p-0.5 rounded text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
        title={a.label}
        aria-label={a.label}
        data-testid="datalake-row-action"
        data-action-id={a.id}
      >
        {createElement(rowActionIcon(a.icon), { size: 12 })}
      </button>
    );
  }
  return (
    <span ref={box} className="relative shrink-0" onClick={stop}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="p-0.5 rounded text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
        title={t('imported.rowActions')}
        aria-label={t('imported.rowActions')}
        aria-expanded={open}
        data-testid="datalake-row-actions-menu"
      >
        <MoreHorizontal size={12} />
      </button>
      {open ? (
        <ul className="absolute right-0 z-20 mt-1 min-w-40 py-1 rounded border border-border-default bg-bg-primary shadow-sm text-xs" role="menu">
          {actions.map((a) => {
            return (
              <li key={a.id}>
                <button
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    runRowAction(a, row, context);
                  }}
                  className="flex items-center gap-2 w-full px-2 py-1 text-left text-text-primary hover:bg-bg-secondary"
                  data-testid="datalake-row-action"
                  data-action-id={a.id}
                >
                  {createElement(rowActionIcon(a.icon), { size: 12, className: 'text-text-secondary' })}
                  {a.label}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </span>
  );
}
