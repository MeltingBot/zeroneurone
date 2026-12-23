import { useEffect } from 'react';
import type * as maplibregl from 'maplibre-gl';
import { useDataLakeEditPick } from '../../services/dataLakeEditPick';
import type { MapRef } from './mapHookTypes';

/**
 * The place of a DataLake element being corrected (dataLakeEditPick.ts) on
 * the map while its editor is open: its place as stored (a grey ring) and
 * the one in the editor (an accent point); a crosshair cursor while a click
 * is awaited. Drawn again after a style reload (`version`).
 */

const SOURCE = 'datalake-edit-point';
const LAYER = 'datalake-edit-point';
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function css(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function ensure(map: maplibregl.Map) {
  if (map.getSource(SOURCE)) return;
  map.addSource(SOURCE, { type: 'geojson', data: EMPTY });
  map.addLayer({
    id: LAYER,
    type: 'circle',
    source: SOURCE,
    paint: {
      'circle-radius': ['case', ['==', ['get', 'role'], 'to'], 6, 9],
      'circle-color': ['case', ['==', ['get', 'role'], 'to'], css('--color-accent', '#c2410c'), 'rgba(0,0,0,0)'],
      'circle-stroke-color': ['case', ['==', ['get', 'role'], 'to'], '#ffffff', css('--color-text-secondary', '#6b6b6b')],
      'circle-stroke-width': 2,
    },
  });
}

export function useEditPoint(mapRef: MapRef, mapLoadedRef: { current: boolean }, version: number): void {
  const open = useDataLakeEditPick((s) => s.open);
  const from = useDataLakeEditPick((s) => s.from);
  const to = useDataLakeEditPick((s) => s.to);
  const picking = useDataLakeEditPick((s) => s.picking);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;
    ensure(map);
    const point = (p: { lat: number; lng: number }, role: string): GeoJSON.Feature => ({ type: 'Feature', properties: { role }, geometry: { type: 'Point', coordinates: [p.lng, p.lat] } });
    const shown: GeoJSON.FeatureCollection = open ? { type: 'FeatureCollection', features: [...(from ? [point(from, 'from')] : []), ...(to ? [point(to, 'to')] : [])] } : EMPTY;
    (map.getSource(SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(shown);
    map.getContainer().dataset.editPoint = open && to ? `${to.lat},${to.lng}` : ''; // read by the e2e test
  }, [mapRef, mapLoadedRef, version, open, from, to]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !picking) return;
    map.getCanvas().style.cursor = 'crosshair';
    return () => {
      map.getCanvas().style.cursor = '';
    };
  }, [mapRef, picking]);
}
