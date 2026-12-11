import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MapPin, X } from 'lucide-react';
import { IconButton } from '../common';
import { TagDot } from '../panels/TagDot';
import { withLakeBase } from '../../db/storageSelect';
import { zonePage } from '../../services/dataLakeZone';
import { rowOf, type DataLakeRow } from '../../services/dataLakeRows';
import type { ImportedZone } from '../../services/importedZone';
import type { ImportedHit } from '../../services/importedPromotion';

const LISTED = 200;

/**
 * The rows under a click of the map when several are drawn on top of each other (the zone of kind 'place' the map
 * opens, importedZone.ts), listed in the Detail tab of the page of a shared DataLake: one is chosen to open its card.
 */
export function DataLakePlaceList({ lake, zone, onOpen, onClose }: { lake: string; zone: ImportedZone; onOpen: (hit: ImportedHit) => void; onClose: () => void }) {
  const { t } = useTranslation('panels');
  const [read, setRead] = useState<{ zone: number; rows: DataLakeRow[] } | null>(null);
  useEffect(() => {
    let alive = true;
    withLakeBase(lake, (base) => zonePage(base, zone.ring, null, LISTED, zone.space)).then(
      (page) => {
        if (alive && page) setRead({ zone: zone.id, rows: page.docs.map(rowOf) });
      },
      (err: unknown) => console.warn('[ZN] DataLake place not read', err),
    );
    return () => {
      alive = false;
    };
  }, [lake, zone]);
  const rows = read?.zone === zone.id ? read.rows : [];
  return (
    <section className="border-b border-border-default" data-testid="datalake-place">
      <div className="flex items-center gap-2 px-3 py-1.5 bg-bg-secondary border-b border-border-default">
        <MapPin size={12} className="shrink-0 text-accent" aria-hidden="true" />
        <span className="text-xs font-medium text-text-primary">{t('imported.place')}</span>
        <span className="text-xs text-text-tertiary tabular-nums">{rows.length}</span>
        <IconButton size="sm" className="ml-auto" onClick={onClose} aria-label={t('imported.zoneClose')} title={t('imported.zoneClose')} data-testid="datalake-place-close">
          <X size={14} />
        </IconButton>
      </div>
      <ul className="max-h-64 overflow-y-auto">
        {rows.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => onOpen({ id: r.id, label: r.label, kind: r.kind })}
              className="w-full text-left px-3 py-1 text-xs text-text-primary hover:bg-bg-secondary truncate"
              data-testid="datalake-place-row"
            >
              <TagDot tag={r.kind} />
              {r.label}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
