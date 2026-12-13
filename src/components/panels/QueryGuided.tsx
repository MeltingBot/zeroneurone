import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Crosshair, MapPin, Pentagon, Clock, X } from 'lucide-react';
import { withLakeBase } from '../../db/storageSelect';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import { useDebounce } from '../../hooks/useDebounce';
import { lakeTags } from '../../services/dataLakeFields';
import { dataLakeLinkTypes, guidedAst, useGuidedQuery, type GuidedDirection } from '../../services/guidedQuery';
import { searchImported, type ImportedHit } from '../../services/importedPromotion';
import { useImportedFocus } from '../../services/importedFocus';
import { stepWindow, useDataLakeTemporal } from '../../services/dataLakeTemporal';
import { serializeQuery } from '../../services/query/serializer';
import { useQueryStore } from '../../stores/queryStore';
import { useUIStore, useViewStore } from '../../stores';

/**
 * The guided search of the DataLake (guidedQuery.ts), in the query panel:
 * What, Who, Where, When, the ZNQuery they make below (copied as text). Each
 * change runs it on the DataLake (the query store's AST), its answer listed
 * under the panel as any other.
 */

const INPUT = 'px-1.5 py-0.5 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent';
const SEG = (on: boolean) => `px-2 py-0.5 text-xs ${on ? 'bg-bg-tertiary text-text-primary font-medium' : 'text-text-secondary hover:bg-bg-secondary'}`;
const ICON = (on = false) => `p-1 rounded ${on ? 'bg-accent/10 text-accent' : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'} disabled:opacity-40`;

const day = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function QueryGuided({ dossierId }: { dossierId: string }) {
  const { t } = useTranslation('panels');
  const g = useGuidedQuery();
  const links = g.what.kind === 'links';
  const ast = useMemo(() => guidedAst(g), [g]);
  const text = ast ? serializeQuery(ast) : '';

  // Each change: the query of the blocks, run on the DataLake
  useEffect(() => {
    useQueryStore.getState().setAst(ast);
  }, [ast]);

  // The tags and the link types of the DataLake, for What
  const [choices, setChoices] = useState<{ tags: string[]; types: string[] }>({ tags: [], types: [] });
  useEffect(() => {
    let cancelled = false;
    void Promise.all([lakeTags(dossierId), withLakeBase(dossierId, (base) => dataLakeLinkTypes(base))])
      .then(([tags, types]) => (types === null ? null : { tags: [...tags].sort((a, b) => a.localeCompare(b)), types }))
      .then((r) => {
        if (!cancelled && r) setChoices(r);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dossierId]);

  // Who: elements found by the words typed, or the element open in the DataLake panel
  const [words, setWords] = useState('');
  const typed = useDebounce(words.trim(), 200);
  const [hits, setHits] = useState<{ words: string; list: ImportedHit[] } | null>(null);
  useEffect(() => {
    if (typed === '') return;
    let cancelled = false;
    void withLakeBase(dossierId, (base) => searchImported(base, typed, 8))
      .then((list) => {
        if (!cancelled && list) setHits({ words: typed, list });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dossierId, typed]);
  const shownHits = typed !== '' && hits?.words === typed ? hits.list : [];
  const openId = useImportedFocus((s) => s.current);
  const takeOpen = () => {
    if (!openId) return;
    void withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, [openId])).then((docs) => {
      const label = (docs?.[0] as { label?: unknown } | null | undefined)?.label;
      g.set({ who: typeof label === 'string' ? label : openId });
    }).catch(() => {});
  };

  // Where: a point clicked on the map, or a zone drawn on it (the map's own drawing, opened at once;
  // a zone already chosen opened to be edited)
  const pickPoint = () => {
    g.set({ picking: !g.picking });
    if (!g.picking) useViewStore.getState().setDisplayMode('map');
  };
  // The point typed by hand (latitude, longitude), or the one clicked shown in the fields
  const pointShown = g.where?.kind === 'point' ? `${g.where.lat}|${g.where.lng}` : '';
  const [handPoint, setHandPoint] = useState<{ for: string; lat: string; lng: string }>({ for: '', lat: '', lng: '' });
  if (handPoint.for !== pointShown && g.where?.kind === 'point') {
    setHandPoint({ for: pointShown, lat: String(Math.round(g.where.lat * 1e6) / 1e6), lng: String(Math.round(g.where.lng * 1e6) / 1e6) });
  }
  const typePoint = (part: 'lat' | 'lng', value: string) => {
    const next = { ...handPoint, [part]: value };
    const lat = Number(next.lat.replace(',', '.'));
    const lng = Number(next.lng.replace(',', '.'));
    if (next.lat.trim() !== '' && next.lng.trim() !== '' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      const where = { kind: 'point' as const, lat, lng, radiusM: g.where?.kind === 'point' ? g.where.radiusM : 500 };
      next.for = `${lat}|${lng}`;
      g.set({ where, picking: false });
    }
    setHandPoint(next);
  };
  const drawZone = () => {
    g.set({ picking: false });
    useViewStore.getState().setDisplayMode('map');
    const current = g.where?.kind === 'zone' ? g.where.ring : null;
    useUIStore.getState().requestZoneDraw(
      (geo) => {
        if (geo.type !== 'polygon') return;
        useGuidedQuery.getState().set({ where: { kind: 'zone', ring: geo.coordinates.map(([lng, lat]) => [lat, lng] as [number, number]) } });
      },
      current
        ? {
          type: 'polygon',
          coordinates: current.map(([lat, lng]) => [lng, lat] as [number, number]),
          center: { lat: current.reduce((a, [lat]) => a + lat, 0) / current.length, lng: current.reduce((a, [, lng]) => a + lng, 0) / current.length },
        }
        : undefined,
    );
  };

  // When: the days, or the window of the DataLake's temporal bar
  const temporal = useDataLakeTemporal((s) => (s.active && s.date !== null && s.steps?.value ? stepWindow(s.steps.value, s.date, s.periodEnd) : null));
  const takeWindow = () => {
    if (temporal) g.set({ from: day(temporal[0]), to: day(temporal[1]) });
  };

  const row = 'grid items-start gap-x-2 gap-y-1 px-3 py-1.5 border-b border-border-default';
  const cols = { gridTemplateColumns: '3.5rem minmax(0, 1fr)' };
  const head = 'pt-0.5 text-xs font-medium text-text-secondary';

  return (
    <div data-testid="query-guided">
      {/* What */}
      <div className={row} style={cols}>
        <span className={head}>{t('query.guided.what')}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex rounded border border-border-default overflow-hidden" role="radiogroup">
            <button role="radio" aria-checked={links} className={SEG(links)} onClick={() => g.set({ what: { kind: 'links', type: null } })} data-testid="guided-what-links">{t('query.guided.links')}</button>
            <button role="radio" aria-checked={!links} className={SEG(!links)} onClick={() => g.set({ what: { kind: 'elements', tag: null } })} data-testid="guided-what-elements">{t('query.guided.elements')}</button>
          </div>
          <select
            className={INPUT}
            value={g.what.kind === 'links' ? g.what.type ?? '' : g.what.tag ?? ''}
            onChange={(e) => g.set({ what: links ? { kind: 'links', type: e.target.value || null } : { kind: 'elements', tag: e.target.value || null } })}
            data-testid="guided-what-kind"
          >
            <option value="">{t('query.guided.all')}</option>
            {(links ? choices.types : choices.tags).map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </div>
      </div>

      {/* Who */}
      <div className={row} style={cols}>
        <span className={head}>{t('query.guided.who')}</span>
        <div className="space-y-1 min-w-0">
          {g.who ? (
            <div className="flex items-center gap-1 min-w-0">
              <span className="text-xs text-text-primary truncate" data-testid="guided-who">{g.who}</span>
              <button className={ICON()} onClick={() => g.set({ who: null })} title={t('query.guided.remove')} aria-label={t('query.guided.remove')}><X size={12} /></button>
            </div>
          ) : (
            <div className="relative flex items-center gap-1">
              <input className={`${INPUT} flex-1 min-w-0`} value={words} onChange={(e) => setWords(e.target.value)} placeholder={t('query.guided.search')} data-testid="guided-who-search" />
              <button className={ICON()} onClick={takeOpen} disabled={!openId} title={t('query.guided.openElement')} aria-label={t('query.guided.openElement')} data-testid="guided-who-open"><Crosshair size={12} /></button>
              {shownHits.length > 0 ? (
                <ul className="absolute left-0 right-6 top-full z-20 mt-0.5 max-h-48 overflow-y-auto rounded border border-border-default bg-bg-primary shadow-sm">
                  {shownHits.map((h) => (
                    <li key={h.id}>
                      <button className="w-full text-left px-2 py-1 text-xs text-text-primary hover:bg-bg-secondary truncate" onClick={() => { g.set({ who: h.label }); setWords(''); }} data-testid="guided-who-hit">
                        {h.label}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
          {links && g.who ? (
            <div className="flex rounded border border-border-default overflow-hidden w-fit" role="radiogroup">
              {(['out', 'in', 'both'] as GuidedDirection[]).map((d) => (
                <button key={d} role="radio" aria-checked={g.direction === d} className={SEG(g.direction === d)} onClick={() => g.set({ direction: d })} data-testid={`guided-direction-${d}`}>
                  {t(`query.guided.${d === 'out' ? 'sent' : d === 'in' ? 'received' : 'both'}`)}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {/* Where */}
      <div className={row} style={cols}>
        <span className={head}>{t('query.guided.where')}</span>
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-1 min-w-0">
            {g.where ? (
              <>
                <span className="text-xs text-text-primary truncate" data-testid="guided-where">
                  {g.where.kind === 'point' ? `${g.where.lat.toFixed(5)}, ${g.where.lng.toFixed(5)}` : t('query.guided.zone', { count: g.where.ring.length })}
                </span>
                <button className={ICON()} onClick={() => g.set({ where: null })} title={t('query.guided.remove')} aria-label={t('query.guided.remove')}><X size={12} /></button>
              </>
            ) : null}
            <div className="ml-auto flex rounded border border-border-default overflow-hidden shrink-0">
              <button className={`${SEG(g.picking || g.where?.kind === 'point')} flex items-center gap-1`} onClick={pickPoint} aria-pressed={g.picking} data-testid="guided-where-pick">
                <MapPin size={12} />{t('query.guided.pickPoint')}
              </button>
              <button className={`${SEG(g.where?.kind === 'zone')} flex items-center gap-1 border-l border-border-default`} onClick={drawZone} data-testid="guided-where-zone">
                <Pentagon size={12} />{t('query.guided.drawnZone')}
              </button>
            </div>
          </div>
          {g.picking || g.where?.kind === 'point' ? (
            <div className="flex items-center gap-1">
              <input className={`${INPUT} w-24`} inputMode="decimal" placeholder="lat" aria-label="lat" value={handPoint.lat} onChange={(e) => typePoint('lat', e.target.value)} data-testid="guided-where-lat" />
              <input className={`${INPUT} w-24`} inputMode="decimal" placeholder="lng" aria-label="lng" value={handPoint.lng} onChange={(e) => typePoint('lng', e.target.value)} data-testid="guided-where-lng" />
            </div>
          ) : null}
          {g.where ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
              {g.where.kind === 'point' ? (
                <label className="flex items-center gap-1">
                  {t('query.guided.radius')}
                  <input type="number" min={1} className={`${INPUT} w-20`} value={g.where.radiusM}
                    onChange={(e) => g.where?.kind === 'point' && g.set({ where: { ...g.where, radiusM: Math.max(1, Number(e.target.value) || 1) } })}
                    data-testid="guided-where-radius" />
                </label>
              ) : null}
              {links ? (
                <label className="flex items-center gap-1">
                  {t('query.guided.margin')}
                  <input type="number" min={0} className={`${INPUT} w-16`} value={g.marginMin} onChange={(e) => g.set({ marginMin: Math.max(0, Number(e.target.value) || 0) })} data-testid="guided-where-margin" />
                </label>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* When */}
      <div className={row} style={cols}>
        <span className={head}>{t('query.guided.when')}</span>
        <div className="flex flex-wrap items-center gap-1">
          <input type="date" className={INPUT} value={g.from ?? ''} onChange={(e) => g.set({ from: e.target.value || null })} aria-label={t('query.guided.from')} data-testid="guided-when-from" />
          <span className="text-xs text-text-tertiary">–</span>
          <input type="date" className={INPUT} value={g.to ?? ''} onChange={(e) => g.set({ to: e.target.value || null })} aria-label={t('query.guided.to')} data-testid="guided-when-to" />
          <button className={ICON()} onClick={takeWindow} disabled={!temporal} title={t('query.guided.timeBar')} aria-label={t('query.guided.timeBar')} data-testid="guided-when-bar"><Clock size={12} /></button>
        </div>
      </div>

      {/* The ZNQuery they make */}
      {text ? (
        <div className="flex items-start gap-1 px-3 py-1.5 border-b border-border-default bg-bg-secondary">
          <code className="flex-1 min-w-0 text-[11px] font-mono text-text-secondary break-words" data-testid="guided-text">{text}</code>
          <button className={ICON()} onClick={() => void navigator.clipboard?.writeText(text)} title={t('query.guided.copy')} aria-label={t('query.guided.copy')} data-testid="guided-copy"><Copy size={12} /></button>
        </div>
      ) : null}
    </div>
  );
}
