import { icons, MoreHorizontal, type LucideIcon } from 'lucide-react';
import type { ImportedLinkDoc } from './importedPromotion';
import { referentialOfLake } from '../utils/dataLakeTarget';
import type { DataLakeActionRow, DataLakeRowAction, DataLakeRowActionContext } from '../types/plugins';

/**
 * The plugins' actions on a DataLake row (slot `datalake:rowActions`): the
 * row as api.datalake reads it back, the actions offered on it, and their
 * run, a plugin's failure kept from ZN.
 */

/** A link of the panel as api.datalake reads it back (its date in ms). */
export function actionRowOfLink(l: ImportedLinkDoc): DataLakeActionRow {
  const row: DataLakeActionRow = { id: l.id, fromId: l.fromId, toId: l.toId };
  if (l.at) {
    row.at = l.atRaw ?? l.at.getTime();
    if (l.atDay) (row as { atDay?: true }).atDay = true;
  }
  if (l.type) row.type = l.type;
  if (l.label) row.label = l.label;
  if (l.source) row.source = l.source;
  if (l.notes) row.notes = l.notes;
  if (l.properties) row.properties = l.properties;
  if (l.scope) row.scope = l.scope;
  return row;
}

/** The context of an action on a row of the DataLake `lake` (lakeKey) in the open dossier `dossierId`. */
export function rowActionContext(dossierId: string, lake: string, rowType: 'element' | 'link'): DataLakeRowActionContext {
  const referentialId = referentialOfLake(lake);
  return referentialId === null ? { dossierId, rowType } : { dossierId, rowType, referentialId };
}

/**
 * The actions of `actions` offered on this row: on a referential's, those declaring `referentials` only;
 * then those whose appliesTo is true (a failing one is left out).
 */
export function actionsFor(actions: readonly DataLakeRowAction[], row: DataLakeActionRow, context: DataLakeRowActionContext): DataLakeRowAction[] {
  return actions.filter((a) => {
    if (context.referentialId !== undefined && a.referentials !== true) return false;
    if (!a.appliesTo) return true;
    try {
      return a.appliesTo(row, context) === true;
    } catch (err) {
      console.warn(`[ZN] datalake:rowActions "${a.id}" appliesTo failed`, err);
      return false;
    }
  });
}

/** Runs an action on a row; a plugin's failure never reaches ZN. */
export function runRowAction(action: DataLakeRowAction, row: DataLakeActionRow, context: DataLakeRowActionContext): void {
  try {
    void Promise.resolve(action.run(row, context)).catch((err) => console.warn(`[ZN] datalake:rowActions "${action.id}" failed`, err));
  } catch (err) {
    console.warn(`[ZN] datalake:rowActions "${action.id}" failed`, err);
  }
}

export const rowActionIcon = (name: string): LucideIcon => (icons[name as keyof typeof icons] as LucideIcon | undefined) ?? MoreHorizontal;
