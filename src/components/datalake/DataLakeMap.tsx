import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useUIStore } from '../../stores';
import { withLakeBase } from '../../db/storageSelect';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import { dataLakeGeoBounds } from '../../services/massView';
import { DATALAKE_MIN_ZOOM } from '../../services/massGeoLayout';
import { useDataLakeTagFilter } from '../../services/dataLakeTagFilter';
import { buildMapStyle, resolveLayerId } from '../map/mapStyles';
import { useMapMass } from '../map/useMapMass';
import { useMapSelectionZone } from '../map/useMapSelectionZone';

/** The zoom the map opens at on a row open in the panel: a street's scale */
const FOCUS_ZOOM = 16;

/**
 * The map of a shared DataLake's page: the DataLake's layer of a dossier's map (useMapMass: the rows one by one when
 * they are few, their density beyond, coloured by tag), without what belongs to a dossier (drawing, zones, links,
 * playback). `lake`: its key (lakeKey); `tag`: kept to this tag; the answer of a query on the DataLake (massQuery.ts) keeps
 * the layer to the rows found. A point
 * clicked is asked of the page through the focus store (importedFocus.ts), as in a dossier.
 */
export function DataLakeMap({ lake, geoCount, tag, focus = null }: { lake: string; geoCount: number; tag: string | null; focus?: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const loaded = useRef(false);
  const [version, setVersion] = useState(0);
  const themeMode = useUIStore((s) => s.themeMode);
  const baseLayer = useUIStore((s) => s.mapBaseLayer);
  const variant = useUIStore((s) => s.mapOfmVariant);
  const style = () => buildMapStyle(resolveLayerId(baseLayer, themeMode === 'dark', variant), false);

  useEffect(() => {
    const el = box.current;
    if (!el || mapRef.current) return;
    const map = new maplibregl.Map({
      container: el,
      style: style(),
      center: [1.888334, 46.603354],
      zoom: 4,
      renderWorldCopies: false,
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('moveend', () => setVersion((v) => v + 1));
    map.on('load', () => {
      loaded.current = true;
      setVersion((v) => v + 1);
    });
    mapRef.current = map;
    // The side panel's width changes the map's: the map follows it
    const watch = new ResizeObserver(() => map.resize());
    watch.observe(el);
    return () => {
      watch.disconnect();
      loaded.current = false;
      map.remove();
      mapRef.current = null;
    };
    // The style is the one of the first render: later ones go through the effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Base map or theme changed: the style replaced (the layers come back with the next query)
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const map = mapRef.current;
    if (!map) return;
    map.setStyle(style());
    map.once('styledata', () => {
      loaded.current = true;
      setVersion((v) => v + 1);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseLayer, themeMode, variant]);

  // Framed on the rows placed, once the map is there; on the row open in the panel when the map opens
  const framed = useRef(false);
  const openedOn = useRef(focus);
  useEffect(() => {
    const map = mapRef.current;
    if (framed.current || !map || !loaded.current || geoCount === 0) return;
    framed.current = true;
    const size = map.getContainer().getBoundingClientRect();
    // A row open in the panel: the map on it, at a street's scale (its points one by one, clickable); else on them all
    void withLakeBase(lake, async (base) => {
      const doc = openedOn.current ? ((await base.getMany(IMPORTED_ELEMENTS, [openedOn.current]))[0] as { geo?: { lat: number; lng: number } } | null | undefined) : null;
      return { at: doc?.geo ?? null, bounds: doc?.geo ? null : await dataLakeGeoBounds(base, size.width, size.height, DATALAKE_MIN_ZOOM) };
    })
      .then((read) => {
        if (!read || mapRef.current !== map) return;
        if (read.at) map.jumpTo({ center: [read.at.lng, read.at.lat], zoom: FOCUS_ZOOM });
        else if (read.bounds) map.fitBounds([[read.bounds.minX, read.bounds.minY], [read.bounds.maxX, read.bounds.maxY]], { padding: 50, maxZoom: 16, duration: 0 });
      })
      .catch((err) => console.warn('[ZN] DataLake map not framed', err));
  }, [lake, geoCount, version]);

  // The tag chosen on the page keeps the layer to its rows
  useEffect(() => {
    useDataLakeTagFilter.getState().setTag(tag);
    return () => useDataLakeTagFilter.getState().setTag(null);
  }, [tag]);

  useMapMass({ mapRef, mapLoadedRef: loaded, version, dossierId: lake, geoCount, themeMode, filter: true });
  // The place clicked whose rows are listed: its point and its disc, as on a dossier's map
  useMapSelectionZone({ mapRef, mapLoadedRef: loaded, version, active: true, themeMode });

  return <div ref={box} className="w-full h-full" data-testid="datalake-map" />;
}
