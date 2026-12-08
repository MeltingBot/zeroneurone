import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { withLakeBase } from '../../db/storageSelect';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import { ADD_LIMIT, addedNote, rowOf } from '../../services/dataLakeRows';
import { useImportedFocus } from '../../services/importedFocus';
import type { ImportedLinkHit } from '../../services/importedPromotion';
import { useUIStore } from '../../stores';
import { addImportedRows } from './ImportedRowList';

/**
 * The links a link query found on the DataLake (massQuery.ts, `type =
 * "link"`), by date, as the panel lists the links its search finds: their
 * ends, date and label; checked, their ends are added to the graph with the
 * links between them; a link clicked opens one end in the DataLake panel,
 * its links with the other unfolded.
 */
export function QueryMassLinks({ dossierId, listKey, links, inGraph }: { dossierId: string; listKey: string; links: readonly ImportedLinkHit[]; inGraph: ReadonlySet<string> }) {
  const { t, i18n } = useTranslation('panels');
  const [checked, setChecked] = useState<Map<string, [string, string]>>(new Map());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Another answer: the checks and the note dropped
  const [seen, setSeen] = useState(listKey);
  if (seen !== listKey) {
    setSeen(listKey);
    setChecked(new Map());
    setNote(null);
    setFailed(null);
  }
  const free = links.filter((h) => !inGraph.has(h.from.id) || !inGraph.has(h.to.id));
  const allChecked = free.length > 0 && free.every((h) => checked.has(h.link.id));
  const toAdd = new Set([...checked.values()].flat().filter((id) => !inGraph.has(id)));
  const toggle = (h: ImportedLinkHit) =>
    setChecked((prev) => {
      const next = new Map(prev);
      if (next.has(h.link.id)) next.delete(h.link.id);
      else next.set(h.link.id, [h.from.id, h.to.id]);
      return next;
    });
  const add = async () => {
    if (toAdd.size === 0 || toAdd.size > ADD_LIMIT) return;
    setBusy(true);
    try {
      const docs = await withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, [...toAdd]));
      const rows = (docs ?? []).filter((d): d is NonNullable<typeof d> => d !== null).map(rowOf);
      setNote(addedNote(t, await addImportedRows(rows, dossierId)));
      setFailed(null);
      setChecked(new Map());
    } catch (err) {
      setFailed(t('imported.readFailed', { message: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };
  const open = (h: ImportedLinkHit) => {
    // « Back » from it reopens the query and its results
    useImportedFocus.getState().open(h.from, h.to.id, { id: h.link.id, otherLabel: h.to.label }, 'query');
    useUIStore.getState().setSidePanelTab('imported');
  };
  const date = (d: Date | null) => (d ? d.toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'medium' }) : null);

  return (
    <>
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-default min-h-9">
        <label className="flex items-center gap-1.5 text-xs text-text-secondary">
          <input
            type="checkbox"
            checked={allChecked}
            disabled={free.length === 0}
            onChange={() => setChecked(allChecked ? new Map() : new Map(free.map((h) => [h.link.id, [h.from.id, h.to.id] as [string, string]])))}
            data-testid="query-mass-links-all"
          />
          {t('imported.selectAll')}
        </label>
        <button
          onClick={() => void add()}
          disabled={busy || toAdd.size === 0 || toAdd.size > ADD_LIMIT}
          className="ml-auto px-2 py-0.5 text-xs font-medium rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40"
          data-testid="query-mass-links-add"
        >
          {t('imported.zoneAdd', { count: toAdd.size })}
        </button>
      </div>
      {toAdd.size > ADD_LIMIT ? <p className="px-3 py-1.5 text-xs text-warning border-b border-border-default">{t('imported.zoneAddLimit', { max: ADD_LIMIT })}</p> : null}
      {note ? <p className="px-3 py-1.5 text-xs text-text-secondary border-b border-border-default" data-testid="query-mass-links-note">{note}</p> : null}
      {failed ? <p className="px-3 py-1.5 text-xs text-error border-b border-border-default">{failed}</p> : null}
      {links.length === 0 ? <p className="text-center py-8 px-4 text-sm text-text-tertiary">{t('query.mass.empty')}</p> : null}
      <ul className="flex-1 overflow-y-auto divide-y divide-border-default" data-testid="query-mass-links">
        {links.map((h) => (
          <li key={h.link.id} className="flex items-start hover:bg-bg-secondary" data-testid="query-mass-link" data-link-id={h.link.id}>
            <input
              type="checkbox"
              checked={checked.has(h.link.id)}
              disabled={inGraph.has(h.from.id) && inGraph.has(h.to.id)}
              onChange={() => toggle(h)}
              aria-label={`${h.from.label} → ${h.to.label}`}
              className="mt-2.5 ml-3"
            />
            <button onClick={() => open(h)} className="flex-1 min-w-0 text-left pl-2 pr-3 py-2">
              <span className="block text-sm text-text-primary truncate">
                {h.from.label} {'→'} {h.to.label}
              </span>
              <span className="block text-xs text-text-tertiary break-words">
                {[date(h.link.at), h.link.label ?? h.link.type].filter(Boolean).join(' · ')}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
