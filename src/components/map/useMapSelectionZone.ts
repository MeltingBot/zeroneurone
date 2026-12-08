import { useEffect, useRef, type RefObject } from 'react';
import * as maplibregl from 'maplibre-gl';
import { useImportedZone } from '../../services/importedZone';
import { zoneBounds } from '../../services/dataLakeZone';
import type { MapRef } from './mapHookTypes';

/**
 * The DataLake's zone of selection on the map (importedZone.ts): its outline,
 * dashed, and a light fill, in the accent colour; for a place clicked, its
 * disc drawn the same way and its point ringed as the element shown in the panel (the zones of the working
 * graph are drawn in their own colours, solid). One GeoJSON source and two
 * layers above the others, without any click of their own: the points of the
 * mass under it still open. Redrawn on each style change (`version`), emptied
 * when the zone closes; a zone opened from another view frames the map once.
 */

export const SELECTION_SOURCE = 'datalake-zone';
export const SELECTION_FILL_LAYER = 'datalake-zone-fill';
export const SELECTION_LINE_LAYER = 'datalake-zone-line';
const SELECTION_PLACE_HALO_LAYER = 'datalake-zone-place-halo';
export const SELECTION_PLACE_LAYER = 'datalake-zone-place';

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function accent(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim() || '#c4704b';
}

function background(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--color-bg-primary').trim() || '#ffffff';
}

const POLYGON: maplibregl.FilterSpecification = ['==', ['geometry-type'], 'Polygon'];
const POINT: maplibregl.FilterSpecification = ['==', ['geometry-type'], 'Point'];

function ensureLayers(map: maplibregl.Map) {
  const color = accent();
  const ring = background();
  if (!map.getSource(SELECTION_SOURCE)) {
    map.addSource(SELECTION_SOURCE, { type: 'geojson', data: EMPTY });
    map.addLayer({ id: SELECTION_FILL_LAYER, type: 'fill', source: SELECTION_SOURCE, filter: POLYGON, paint: { 'fill-color': color, 'fill-opacity': 0.08 } });
    map.addLayer({ id: SELECTION_LINE_LAYER, type: 'line', source: SELECTION_SOURCE, filter: POLYGON, paint: { 'line-color': color, 'line-width': 2, 'line-dasharray': [3, 2] } });
    // The point clicked of a place: ringed as the element shown in the panel
    map.addLayer({ id: SELECTION_PLACE_HALO_LAYER, type: 'circle', source: SELECTION_SOURCE, filter: POINT, paint: { 'circle-radius': 10, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': ring, 'circle-stroke-width': 5 } });
    map.addLayer({ id: SELECTION_PLACE_LAYER, type: 'circle', source: SELECTION_SOURCE, filter: POINT, paint: { 'circle-radius': 10, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': color, 'circle-stroke-width': 2.5 } });
  } else {
    map.setPaintProperty(SELECTION_FILL_LAYER, 'fill-color', color);
    map.setPaintProperty(SELECTION_LINE_LAYER, 'line-color', color);
    map.setPaintProperty(SELECTION_PLACE_HALO_LAYER, 'circle-stroke-color', ring);
    map.setPaintProperty(SELECTION_PLACE_LAYER, 'circle-stroke-color', color);
  }
}

export interface MapSelectionZoneParams {
  mapRef: MapRef;
  mapLoadedRef: RefObject<boolean>;
  /** Bumped by the map view on each move, zoom and style change. */
  version: number;
  /** The DataLake is open (the zone is drawn there only). */
  active: boolean;
  themeMode: string;
}

export function useMapSelectionZone({ mapRef, mapLoadedRef, version, active, themeMode }: MapSelectionZoneParams) {
  const zone = useImportedZone((s) => s.zone);
  const framed = useRef<number | null>(null);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;
    // A zone, or the place clicked (its point and its disc); a rectangle drawn on the canvas: listed, not drawn
    const place = active && zone && zone.kind === 'place' && zone.center ? zone.center : null;
    const ring = active && zone && (zone.kind === 'zone' || place) ? zone.ring : null;
    const box = map.getContainer().dataset;
    if (!ring) {
      (map.getSource(SELECTION_SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY);
      delete box.selectionZone;
      delete box.selectionPlace;
      return;
    }
    try {
      ensureLayers(map);
    } catch {
      // The style is being replaced: drawn again on its next version
      return;
    }
    (map.getSource(SELECTION_SOURCE) as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]!]] } },
        ...(place ? [{ type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates: [place.lng, place.lat] } }] : []),
      ],
    });
    // Read by the e2e tests
    if (place) {
      box.selectionPlace = String(zone!.radiusM ?? '');
      delete box.selectionZone;
    } else {
      box.selectionZone = String(zone!.id);
      delete box.selectionPlace;
    }
    // themeMode: the accent colour
  }, [mapRef, mapLoadedRef, version, active, zone, themeMode]);

  // A zone opened from another view: the map framed on it, once
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !active || !zone || zone.kind !== 'zone' || !zone.fit || framed.current === zone.id) return;
    const box = zoneBounds(zone.ring);
    if (!box) return;
    framed.current = zone.id;
    map.fitBounds([[box.minX, box.minY], [box.maxX, box.maxY]], { padding: 60, maxZoom: 16, duration: 0 });
  }, [mapRef, active, zone, version]);
}
