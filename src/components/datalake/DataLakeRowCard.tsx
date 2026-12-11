import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { IconButton } from '../common';
import { TagDot } from '../panels/TagDot';
import { withLakeBase } from '../../db/storageSelect';
import { importedDetails, type ImportedDetails, type ImportedHit } from '../../services/importedPromotion';
import { formatTime } from '../../utils/dayStamp';

/**
 * A row of a DataLake read only, on the page of a shared DataLake (a point of its map): its label and tag, its
 * date, place, source, notes and properties, read from its base. `onClose`: back to what the panel showed before.
 */
export function DataLakeRowCard({ lake, hit, onClose }: { lake: string; hit: ImportedHit; onClose: () => void }) {
  const { t, i18n } = useTranslation('panels');
  const { t: common } = useTranslation('common');
  const [read, setRead] = useState<{ id: string; d: ImportedDetails } | null>(null);
  useEffect(() => {
    let alive = true;
    withLakeBase(lake, (base) => importedDetails(base, hit.id)).then(
      (d) => {
        if (alive && d) setRead({ id: hit.id, d });
      },
      (err: unknown) => console.warn('[ZN] DataLake row not read', err),
    );
    return () => {
      alive = false;
    };
  }, [lake, hit.id]);
  const d = read?.id === hit.id ? read.d : null;
  const kind = d?.kind ?? hit.kind;
  const fields: [string, string][] = [];
  if (d) {
    if (d.t !== null) fields.push([t('imported.date'), formatTime(d.t, d.tDay, i18n.language)]);
    if (d.geo) fields.push([t('imported.position'), `${d.geo.lat.toFixed(5)}, ${d.geo.lng.toFixed(5)}`]);
    if (d.source) fields.push([t('imported.source'), d.source]);
    if (d.notes) fields.push([t('imported.notes'), d.notes]);
    for (const [k, v] of Object.entries(d.properties ?? {})) fields.push([k, typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)]);
  }
  return (
    <section className="border-b border-border-default" data-testid="datalake-row-card">
      <div className="flex items-start gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-text-primary break-words" data-testid="datalake-row-card-label">{hit.label}</h2>
          {kind ? (
            <p className="text-xs text-text-secondary mt-0.5" data-testid="datalake-row-card-tag">
              <TagDot tag={kind} />
              {kind}
            </p>
          ) : null}
        </div>
        <IconButton size="sm" onClick={onClose} aria-label={common('actions.close')} title={common('actions.close')} data-testid="datalake-row-card-close">
          <X size={14} />
        </IconButton>
      </div>
      {fields.length > 0 ? (
        <dl className="px-3 pb-2 grid gap-x-3 gap-y-1 text-xs content-start" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)' }} data-testid="datalake-row-card-fields">
          {fields.map(([k, v], i) => (
            <div key={`${i}:${k}`} className="contents">
              <dt className="text-text-tertiary truncate" title={k}>{k}</dt>
              <dd className="text-text-primary break-words whitespace-pre-line">{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}
