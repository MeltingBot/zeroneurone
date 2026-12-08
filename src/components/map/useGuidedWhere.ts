import { useEffect } from 'react';
import type * as maplibregl from 'maplibre-gl';
import { useGuidedQuery, type GuidedWhere } from '../../services/guidedQuery';
import { useQueryStore } from '../../stores/queryStore';
import type { MapRef } from './mapHookTypes';
import { circleRing } from '../../utils/geo';

/**
 * The place of the guided search (guidedQuery.ts) drawn on the map while the
 * query panel is in its guided mode: a point with its radius (a circle and
 * its centre), or a zone; a crosshair cursor while a click is awaited to
 * place the point. Drawn again after a style reload (`version`).
 */

const SOURCE = 'guided-where';
const FILL = 'guided-where-fill';
const LINE = 'guided-where-line';
const CENTRE = 'guided-where-centre';
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function featuresOf(where: GuidedWhere | null): GeoJSON.FeatureCollection {
  if (!where) return EMPTY;
  if (where.kind === 'point') {
    return {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circleRing(where.lat, where.lng, where.radiusM)] } },
        { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [where.lng, where.lat] } },
      ],
    };
  }
  const ring = where.ring.map(([lat, lng]) => [lng, lat] as [number, number]);
  return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]!]] } }] };
}

function accent(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim() || '#c2410c';
}

function ensure(map: maplibregl.Map) {
  if (map.getSource(SOURCE)) return;
  const c = accent();
  map.addSource(SOURCE, { type: 'geojson', data: EMPTY });
  map.addLayer({ id: FILL, type: 'fill', source: SOURCE, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': c, 'fill-opacity': 0.08 } });
  map.addLayer({ id: LINE, type: 'line', source: SOURCE, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'line-color': c, 'line-width': 2, 'line-dasharray': [2, 1] } });
  map.addLayer({ id: CENTRE, type: 'circle', source: SOURCE, filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 5, 'circle-color': c, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
}

export function useGuidedWhere(mapRef: MapRef, mapLoadedRef: { current: boolean }, version: number): void {
  const where = useGuidedQuery((s) => s.where);
  const picking = useGuidedQuery((s) => s.picking);
  const guided = useQueryStore((s) => s.editorMode === 'guided');

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;
    ensure(map);
    const shown = guided ? featuresOf(where) : EMPTY;
    (map.getSource(SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(shown);
    map.getContainer().dataset.guidedWhere = guided && where ? where.kind : ''; // read by the e2e test
  }, [mapRef, mapLoadedRef, version, where, guided]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = picking ? 'crosshair' : '';
    return () => {
      map.getCanvas().style.cursor = '';
    };
  }, [mapRef, picking]);
}
