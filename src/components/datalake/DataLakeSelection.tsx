import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IconButton } from '../common';
import { TagDot } from '../panels/TagDot';
import { withLakeBase } from '../../db/storageSelect';
import { zoneCount, zonePage } from '../../services/dataLakeZone';
import { rowOf } from '../../services/dataLakeRows';
import { ELEMENT_DAY_FIELD, formatTime } from '../../utils/dayStamp';
import type { ImportedZone } from '../../services/importedZone';
import type { ImportedHit } from '../../services/importedPromotion';
import { DataLakeRowCard } from './DataLakeRowCard';

/** Rows read and sorted for a place: beyond, the trail shows how many there are in all */
const LISTED = 2000;

interface PlaceRow extends ImportedHit {
  t: number | null;
  day: boolean;
}

/** The rows under a click of the map (a zone of kind 'place', importedZone.ts) or in a rectangle drawn on the graph (kind 'box'), oldest first, undated last, and their number in all. */
function usePlaceRows(lake: string, zone: ImportedZone | null): { rows: PlaceRow[]; total: number } {
  const [read, setRead] = useState<{ zone: number; rows: PlaceRow[]; total: number } | null>(null);
  useEffect(() => {
    if (!zone) return;
    let alive = true;
    withLakeBase(lake, async (base) => {
      const page = await zonePage(base, zone.ring, null, LISTED, zone.space);
      return { page, total: page.next ? await zoneCount(base, zone.ring, zone.space) : page.docs.length };
    }).then(
      (read) => {
        if (!alive || !read) return;
        const { page, total } = read;
        const rows = page.docs.map((doc) => {
          const r = rowOf(doc);
          const t = typeof doc.t === 'number' && Number.isFinite(doc.t) ? doc.t : null;
          return { id: r.id, label: r.label, kind: r.kind, t, day: doc[ELEMENT_DAY_FIELD] === true };
        });
        rows.sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity));
        setRead({ zone: zone.id, rows, total });
      },
      (err: unknown) => console.warn('[ZN] DataLake place not read', err),
    );
    return () => {
      alive = false;
    };
  }, [lake, zone]);
  return zone && read?.zone === zone.id ? read : { rows: [], total: 0 };
}

/**
 * What a click of the map or a rectangle of the graph selected, in place of the DataLake's figures in the Detail tab: the rows of a place, or
 * the card of one row. A trail on top leads back (to the DataLake, to the place), arrows go through the place's rows.
 */
export function DataLakeSelection({ lake, name, place, card, onCard, onClose }: {
  lake: string;
  name: string;
  place: ImportedZone | null;
  card: ImportedHit | null;
  onCard: (hit: ImportedHit | null) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation('panels');
  const { rows, total } = usePlaceRows(lake, place);
  const num = (n: number) => n.toLocaleString(i18n.language);
  const count = total > rows.length ? `${num(rows.length)} / ${num(total)}` : num(rows.length);
  const at = card ? rows.findIndex((r) => r.id === card.id) : -1;
  const crumb = 'flex items-center gap-1 min-w-0 hover:text-text-primary';
  return (
    <section className="flex flex-col" data-testid="datalake-selection">
      <nav className="flex items-center gap-1 px-3 py-1.5 bg-bg-secondary border-b border-border-default text-xs text-text-secondary">
        <button type="button" onClick={onClose} className={crumb} data-testid="datalake-selection-back">
          <ChevronLeft size={14} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{name}</span>
        </button>
        {place ? (
          <>
            <ChevronRight size={12} className="shrink-0 text-text-tertiary" aria-hidden="true" />
            {card ? (
              <button type="button" onClick={() => onCard(null)} className={`${crumb} shrink-0`} data-testid="datalake-place-back">
                {t(place.kind === 'box' ? 'imported.zone' : 'imported.place')} <span className="tabular-nums text-text-tertiary" data-testid="datalake-place-count">{count}</span>
              </button>
            ) : (
              <span className="shrink-0 font-medium text-text-primary" data-testid="datalake-place">
                {t(place.kind === 'box' ? 'imported.zone' : 'imported.place')} <span className="tabular-nums text-text-tertiary" data-testid="datalake-place-count">{count}</span>
              </span>
            )}
          </>
        ) : null}
        {at >= 0 && rows.length > 1 ? (
          <span className="ml-auto flex items-center gap-0.5 shrink-0">
            <span className="tabular-nums text-text-tertiary mr-1" data-testid="datalake-row-position">{at + 1}/{num(rows.length)}</span>
            <IconButton size="sm" disabled={at === 0} onClick={() => onCard(rows[at - 1])} aria-label={t('imported.prevRow')} title={t('imported.prevRow')} data-testid="datalake-row-prev">
              <ChevronLeft size={14} />
            </IconButton>
            <IconButton size="sm" disabled={at === rows.length - 1} onClick={() => onCard(rows[at + 1])} aria-label={t('imported.nextRow')} title={t('imported.nextRow')} data-testid="datalake-row-next">
              <ChevronRight size={14} />
            </IconButton>
          </span>
        ) : null}
      </nav>
      {card ? (
        <DataLakeRowCard lake={lake} hit={card} />
      ) : (
        <ul>
          {rows.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => onCard(r)}
                className="w-full flex items-baseline gap-2 text-left px-3 py-1 text-xs text-text-primary hover:bg-bg-secondary"
                data-testid="datalake-place-row"
              >
                <span className="truncate">
                  <TagDot tag={r.kind} />
                  {r.label}
                </span>
                {r.t !== null ? <span className="ml-auto shrink-0 tabular-nums text-text-tertiary">{formatTime(r.t, r.day, i18n.language)}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
