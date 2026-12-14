import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MapPin, Pentagon, SquareDashed, X } from 'lucide-react';
import { withLakeBase } from '../../db/storageSelect';
import { zonePage, zoneSearchPage, type ZoneCursor } from '../../services/dataLakeZone';
import { propertiesLine, rowOf, varyingKeys, type DataLakeRow } from '../../services/dataLakeRows';
import { useImportedZone, type ImportedZone } from '../../services/importedZone';
import type { FacetFilter, ImportedHit } from '../../services/importedPromotion';
import { ImportedRowList } from './ImportedRowList';

/**
 * The elements of the imported mass inside the DataLake's zone of selection
 * (importedZone.ts), in the side panel: how many there are, then their list
 * read page by page from the base (dataLakeZone.ts), kept to the words of the
 * panel's search when it holds some, in an ImportedRowList (checked rows added
 * to the working graph).
 */

const PAGE_ROWS = 200;
/** Radii a place clicked may take (metres). */
const PLACE_RADII = [25, 100, 500, 1000];
const NO_ROWS: DataLakeRow[] = [];

type Next = { kind: 'zone'; cursor: ZoneCursor } | { kind: 'search'; cursor: string } | null;

interface Loaded {
  key: string;
  rows: DataLakeRow[];
  next: Next;
  filters: FacetFilter[];
}

/** What was loaded and checked for the last zone shown: found again when the panel comes back from an element. */
let kept: { loaded: Loaded; checked: Set<string> } | null = null;

async function readPage(dossierId: string, zone: ImportedZone, query: string, next: Next): Promise<{ rows: DataLakeRow[]; next: Next; filters: FacetFilter[] } | null> {
  return withLakeBase(dossierId, async (base) => {
    if (query !== '') {
      const page = await zoneSearchPage(base, zone.ring, query, next?.kind === 'search' ? next.cursor : null, PAGE_ROWS);
      return { rows: page.docs.map(rowOf), next: page.next === null ? null : { kind: 'search' as const, cursor: page.next }, filters: page.filters };
    }
    const page = await zonePage(base, zone.ring, next?.kind === 'zone' ? next.cursor : null, PAGE_ROWS, zone.space);
    return { rows: page.docs.map(rowOf), next: page.next === null ? null : { kind: 'zone' as const, cursor: page.next }, filters: [] };
  });
}

export function ImportedZoneSection({ dossierId, zone, query: searched, inGraph, onOpen }: {
  dossierId: string;
  zone: ImportedZone;
  /** The panel's search, debounced and trimmed ('' for none) */
  query: string;
  inGraph: ReadonlySet<string>;
  onOpen: (hit: ImportedHit) => void;
}) {
  const { t, i18n } = useTranslation('panels');
  // Points under a click, a rectangle drawn: all of them, whatever the panel's search holds
  const query = zone.kind === 'zone' ? searched : '';
  const key = `${zone.id}|${query}`;
  const count = useImportedZone((s) => (s.count?.id === zone.id ? s.count : null));
  const [loaded, setLoaded] = useState<Loaded | null>(() => (kept?.loaded.key === key ? kept.loaded : null));
  const [initialChecked] = useState(() => (kept?.loaded.key === key ? kept.checked : undefined));
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const fail = useCallback((err: unknown) => setFailed(t('imported.readFailed', { message: err instanceof Error ? err.message : String(err) })), [t]);

  const shown = loaded !== null && loaded.key === key ? loaded : null;
  // A new zone, or new words: the first page read
  useEffect(() => {
    if (kept?.loaded.key === key) return;
    let cancelled = false;
    void readPage(dossierId, zone, query, null)
      .then((page) => {
        if (cancelled || !page) return;
        setLoaded({ key, ...page });
        setFailed(null);
      })
      .catch((err) => {
        if (!cancelled) fail(err);
      });
    return () => {
      cancelled = true;
    };
  }, [dossierId, zone, query, key, fail]);

  useEffect(() => {
    if (shown) kept = { loaded: shown, checked: kept?.loaded.key === shown.key ? kept.checked : new Set() };
  }, [shown]);
  const keepChecked = (checked: Set<string>) => {
    if (kept && kept.loaded.key === key) kept = { ...kept, checked };
  };

  const more = async () => {
    if (!shown || shown.next === null) return;
    const from = shown.next;
    setReading(true);
    try {
      const page = await readPage(dossierId, zone, query, from);
      if (!page) return;
      // Added only where the list ends: a page asked twice (a click again, « select all » before the
      // list rendered) is not listed twice
      setLoaded((prev) => (prev && prev.key === key && prev.next === from ? { key, rows: [...prev.rows, ...page.rows], next: page.next, filters: page.filters } : prev));
      setFailed(null);
    } catch (err) {
      fail(err);
    } finally {
      setReading(false);
    }
  };

  const total = count?.value ?? null;
  // Points stacked at one place (antennas of a site): told apart by what differs between them
  const rowsShown = shown?.rows ?? NO_ROWS;
  const varying = useMemo(() => (zone.kind === 'place' ? varyingKeys(rowsShown) : []), [zone.kind, rowsShown]);
  return (
    <div className="flex flex-col flex-1 min-h-0" data-testid="imported-zone">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-default bg-bg-secondary min-h-9">
        {zone.kind === 'place' ? <MapPin size={12} className="shrink-0 text-accent" /> : zone.kind === 'box' ? <SquareDashed size={12} className="shrink-0 text-accent" /> : <Pentagon size={12} className="shrink-0 text-accent" />}
        <span className="text-xs font-medium text-text-primary truncate">
          {zone.kind === 'place' ? t('imported.place') : zone.kind === 'box' ? t('imported.box') : zone.label ? t('imported.zoneOf', { label: zone.label }) : t('imported.zone')}
        </span>
        {/* A place clicked: its radius, to take its support alone or what is around */}
        {zone.kind === 'place' && zone.radiusM !== undefined ? (
          <select
            value={zone.radiusM}
            onChange={(e) => useImportedZone.getState().setPlaceRadius(Number(e.target.value))}
            aria-label={t('query.guided.radius')}
            className="px-1 py-0.5 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
            data-testid="imported-zone-radius"
          >
            {PLACE_RADII.map((r) => <option key={r} value={r}>{r < 1000 ? `${r} m` : `${r / 1000} km`}</option>)}
          </select>
        ) : null}
        <span className="ml-auto shrink-0 text-xs text-text-tertiary" data-testid="imported-zone-count">
          {total !== null
            ? zone.kind !== 'zone'
              ? total.toLocaleString(i18n.language)
              : t('imported.zoneCount', { formatted: total.toLocaleString(i18n.language) })
            : count?.failed
              ? t('imported.zoneCountFailed')
              : t('imported.zoneCounting')}
        </span>
        <button
          onClick={() => useImportedZone.getState().close()}
          className="p-1 rounded text-text-secondary hover:bg-bg-tertiary"
          title={t('imported.zoneClose')}
          aria-label={t('imported.zoneClose')}
          data-testid="imported-zone-close"
        >
          <X size={14} />
        </button>
      </div>
      {query !== '' && shown && shown.filters.length > 0 ? (
        <p className="px-3 py-1.5 text-xs text-text-secondary border-b border-border-default" data-testid="imported-zone-searched">
          {t('imported.filtered', { filters: shown.filters.map((f) => t('imported.filter', { word: f.word, fields: f.fields.join(', ') })).join(' ; ') })}
        </p>
      ) : null}
      {failed ? <p className="px-3 py-1.5 text-xs text-error border-b border-border-default" data-testid="imported-failed">{failed}</p> : null}
      <ImportedRowList
        testId="imported-zone"
        listKey={key}
        rows={rowsShown}
        loaded={shown !== null || failed !== null}
        more={shown && shown.next !== null ? more : null}
        reading={reading}
        empty={failed ? null : t(query !== '' ? 'imported.zoneNoResult' : 'imported.zoneEmpty')}
        inGraph={inGraph}
        onOpen={onOpen}
        initialChecked={initialChecked}
        onCheckedChange={keepChecked}
        lake={dossierId}
        {...(zone.kind === 'place' ? { detail: (r: DataLakeRow) => propertiesLine(r, varying) } : {})}
      />
    </div>
  );
}
