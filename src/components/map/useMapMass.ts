import { useEffect, useRef, useState, type RefObject } from 'react';
import * as maplibregl from 'maplibre-gl';

import { onDossierMassEdited } from '../../hooks/useDossierMass';
import { withLakeBase } from '../../db/storageSelect';
import { queryMassHeatOnMap, queryMassOnMap, type MassFrame, type MassHeat, type Rect } from '../../services/massView';
import { useImportedFocus } from '../../services/importedFocus';
import { tagColorOf } from '../../services/dataLakeColors';
import { useDataLakeMenu } from '../../services/dataLakeMenu';
import { lakeTags } from '../../services/dataLakeFields';
import { syncTagIndexes, type TagIndex } from '../../services/dataLakeTagDensity';
import { useDataLakeTagFilter, wantedTags } from '../../services/dataLakeTagFilter';
import { IMPORTED_ELEMENTS } from '../../db/importedData';
import { useTagSetStore } from '../../stores/tagSetStore';
import { useImportedZone } from '../../services/importedZone';
import { useUIStore } from '../../stores';
import { useDataLakePick } from '../../services/dataLakePick';
import { overlaySetSource, useDataLakeOverlay } from '../../services/dataLakeOverlay';
import { withIdSet } from '../../services/dataLakeIdSet';
import { useMassQuery } from '../../services/massQuery';
import { useGuidedQuery } from '../../services/guidedQuery';
import { gapText } from '../../utils/dates';
import { LINK_OUTLINE_LAYER } from './mapLayers';
import type { MapRef } from './mapHookTypes';
import { formatTime } from '../../utils/dayStamp';

/**
 * The dossier's imported mass on the map (importedData.ts), read only: the
 * elements with coordinates in the visible area, read by query from the base
 * (massView.ts), each one when they are few, their density beyond. Drawn by
 * one GeoJSON source and two layers (cells, points) under the links; never in
 * the stores. A point clicked opens its element in the side panel's
 * "Imported data" tab, its label shows on hover; points drawn on top of each
 * other (antennas of one site) open the list of every element at that place.
 *
 * Queried once the map has settled (each move, zoom or style change bumps
 * `version`); a reply overtaken by a later query is dropped. The layers go
 * with a style change and come back with the next query.
 */

export const MASS_SOURCE = 'imported-mass';
export const MASS_CELLS_LAYER = 'imported-mass-cells';
export const MASS_POINTS_LAYER = 'imported-mass-points';
/** The element the side panel shows, ringed in the accent colour. */
export const MASS_CURRENT_LAYER = 'imported-mass-current';
/** The points picked by Ctrl + click (dataLakePick.ts), ringed whatever the mode (points, cells, heat): their own source, read from the base. */
export const MASS_PICKED_LAYER = 'imported-mass-picked';
const MASS_PICKED_HALO_LAYER = 'imported-mass-picked-halo';
const MASS_PICKED_SOURCE = 'imported-mass-picked';
/** The elements active over the window of the DataLake's navigator (dataLakeTemporal.ts), the rest faded. */
const MASS_ACTIVE_SOURCE = 'imported-mass-active';
const MASS_ACTIVE_LAYER = 'imported-mass-active';
const MASS_ACTIVE_CELLS_LAYER = 'imported-mass-active-cells';
/** Opacity of the mass outside the window. */
const FADED = 0.15;
/** Side of a density cell on the screen, in pixels. */
const CELL_PX = 8;
/** Radius of the mass's heatmap, in pixels: two cells, so that neighbouring cells blend without one area summing dozens. */
export const MASS_HEAT_RADIUS = 2 * CELL_PX;
/**
 * Weight of a full cell in the mass's heatmap: about one over what the cells
 * under its radius add up to (the map's kernel fades within the radius: a
 * quarter of a flat disc, set by eye), so that an area full at the fullest
 * cell's count nears the top colour, and a sparse track stays lighter.
 */
export const MASS_HEAT_WEIGHT = 4 / (Math.PI * (MASS_HEAT_RADIUS / CELL_PX) ** 2);
/** Cells per side at most (a very large screen). */
const MAX_CELLS = 400;
/** Wait after the last change before querying, in ms. */
const SETTLE_MS = 150;

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const NO_POINTS: GeoJSON.Feature<GeoJSON.Point>[] = [];

/** The frame as GeoJSON: a square per non-empty cell (its shade in `a`), or a point per element. */
export function massFeatures(frame: MassFrame): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  if (frame.kind === 'density') {
    const { rect: r, cols, rows, counts, max } = frame;
    const cw = (r.maxX - r.minX) / cols;
    const ch = (r.maxY - r.minY) / rows;
    // Shades by steps on a log scale, as on the canvas: 2 and 3 look the same, 2 and 200 do not
    const top = Math.max(1, Math.ceil(Math.log2(max + 1)));
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const n = counts[j * cols + i]!;
        if (n === 0) continue;
        const x0 = r.minX + i * cw;
        const y0 = r.minY + j * ch;
        features.push({
          type: 'Feature',
          properties: { a: 0.12 + (0.5 * Math.ceil(Math.log2(n + 1))) / top, n, ...(frame.colors?.[j * cols + i] ? { color: frame.colors[j * cols + i] } : {}) },
          geometry: { type: 'Polygon', coordinates: [[[x0, y0], [x0 + cw, y0], [x0 + cw, y0 + ch], [x0, y0 + ch], [x0, y0]]] },
        });
      }
    }
  } else {
    for (let i = 0; i < frame.ids.length; i++) {
      if (!Number.isFinite(frame.x[i]!) || !Number.isFinite(frame.y[i]!)) continue;
      const color = tagColorOf(frame.tags[i]);
      const t = frame.times[i];
      features.push({ type: 'Feature', properties: { id: frame.ids[i], label: frame.labels[i], ...(t !== null && t !== undefined ? { t, ...(frame.days?.[i] ? { day: true } : {}) } : {}), ...(color ? { color } : {}) }, geometry: { type: 'Point', coordinates: [frame.x[i]!, frame.y[i]!] } });
    }
  }
  return { type: 'FeatureCollection', features };
}

/**
 * The heatmap points of the mass: one per non-empty cell, at its centre,
 * weighed by the square root of its share of the fullest cell (a track seen
 * a few times stays visible beside a place seen thousands of times).
 */
export function massHeatPoints(heat: MassHeat): GeoJSON.Feature<GeoJSON.Point>[] {
  const { rect: r, cols, rows, counts } = heat;
  let max = 0;
  for (const n of counts) if (n > max) max = n;
  if (max === 0) return [];
  const cw = (r.maxX - r.minX) / cols;
  const ch = (r.maxY - r.minY) / rows;
  const points: GeoJSON.Feature<GeoJSON.Point>[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const n = counts[j * cols + i]!;
      if (n === 0) continue;
      points.push({ type: 'Feature', properties: { w: Math.sqrt(n / max), n }, geometry: { type: 'Point', coordinates: [r.minX + (i + 0.5) * cw, r.minY + (j + 0.5) * ch] } });
    }
  }
  return points;
}

/** The visible area, within the bounds of WGS 84 (a world seen whole spans more than once). */
export function visibleRect(b: { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number }): Rect {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  return { minX: clamp(b.getWest(), -180, 180), minY: clamp(b.getSouth(), -90, 90), maxX: clamp(b.getEast(), -180, 180), maxY: clamp(b.getNorth(), -90, 90) };
}

function colors(): { dot: string; ring: string; accent: string } {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return { dot: v('--color-text-secondary', '#6b6b6b'), ring: v('--color-bg-primary', '#ffffff'), accent: v('--color-accent', '#c2410c') };
}

/** The points of the element shown in the panel (none when null). */
function currentFilter(id: string | null): maplibregl.FilterSpecification {
  return ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'id'], id ?? '\u0000none']];
}

/** The places of the points picked, as last read (set again on the source after a style reload). */
let pickedData: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
/** The places of the elements active over the navigator's window, and whether it is on (the rest faded). */
let activeData: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
let temporalOn = false;

/** The mass faded while the navigator is on, as drawn otherwise when off. */
function applyFade(map: maplibregl.Map) {
  if (!map.getLayer(MASS_POINTS_LAYER)) return;
  map.setPaintProperty(MASS_POINTS_LAYER, 'circle-opacity', temporalOn ? FADED : 1);
  map.setPaintProperty(MASS_POINTS_LAYER, 'circle-stroke-opacity', temporalOn ? FADED : 1);
  map.setPaintProperty(MASS_CELLS_LAYER, 'fill-opacity', temporalOn ? ['*', ['get', 'a'], FADED] : ['get', 'a']);
}

function ensureLayers(map: maplibregl.Map) {
  const c = colors();
  if (!map.getSource(MASS_SOURCE)) {
    map.addSource(MASS_SOURCE, { type: 'geojson', data: EMPTY });
    const before = map.getLayer(LINK_OUTLINE_LAYER) ? LINK_OUTLINE_LAYER : undefined;
    map.addLayer({
      id: MASS_CELLS_LAYER,
      type: 'fill',
      source: MASS_SOURCE,
      filter: ['==', ['geometry-type'], 'Polygon'],
      // The colour of the tag holding most of the cell, grey otherwise
      paint: { 'fill-color': ['coalesce', ['get', 'color'], c.dot], 'fill-opacity': ['get', 'a'], 'fill-antialias': false },
    }, before);
    map.addLayer({
      id: MASS_POINTS_LAYER,
      type: 'circle',
      source: MASS_SOURCE,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3, 14, 6],
        // The tag's colour (its TagSet), grey without
        'circle-color': ['coalesce', ['get', 'color'], c.dot],
        'circle-stroke-color': c.ring,
        'circle-stroke-width': 1,
      },
    }, before);
    map.addLayer({
      id: MASS_CURRENT_LAYER,
      type: 'circle',
      source: MASS_SOURCE,
      filter: currentFilter(useImportedFocus.getState().current),
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 7, 14, 11],
        'circle-color': 'rgba(0,0,0,0)',
        'circle-stroke-color': c.accent,
        'circle-stroke-width': 2.5,
      },
    }, before);
  } else {
    map.setPaintProperty(MASS_CURRENT_LAYER, 'circle-stroke-color', c.accent);
    // The theme may have changed without a style reload
    map.setPaintProperty(MASS_CELLS_LAYER, 'fill-color', ['coalesce', ['get', 'color'], c.dot]);
    map.setPaintProperty(MASS_POINTS_LAYER, 'circle-color', ['coalesce', ['get', 'color'], c.dot]);
    map.setPaintProperty(MASS_POINTS_LAYER, 'circle-stroke-color', c.ring);
  }
  // The elements active over the navigator's window: under the picked ones
  if (!map.getSource(MASS_ACTIVE_SOURCE)) {
    map.addSource(MASS_ACTIVE_SOURCE, { type: 'geojson', data: activeData });
    map.addLayer({
      id: MASS_ACTIVE_CELLS_LAYER,
      type: 'fill',
      source: MASS_ACTIVE_SOURCE,
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': c.dot, 'fill-opacity': ['get', 'a'], 'fill-antialias': false },
    });
    map.addLayer({
      id: MASS_ACTIVE_LAYER,
      type: 'circle',
      source: MASS_ACTIVE_SOURCE,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3, 14, 6],
        'circle-color': ['coalesce', ['get', 'color'], c.dot],
        'circle-stroke-color': c.ring,
        'circle-stroke-width': 1,
      },
    });
  } else {
    map.setPaintProperty(MASS_ACTIVE_CELLS_LAYER, 'fill-color', c.dot);
    map.setPaintProperty(MASS_ACTIVE_LAYER, 'circle-color', ['coalesce', ['get', 'color'], c.dot]);
    map.setPaintProperty(MASS_ACTIVE_LAYER, 'circle-stroke-color', c.ring);
  }
  applyFade(map);
  // The points picked: on top of every layer, an accent ring haloed in the background's colour
  if (!map.getSource(MASS_PICKED_SOURCE)) {
    map.addSource(MASS_PICKED_SOURCE, { type: 'geojson', data: pickedData });
    map.addLayer({ id: MASS_PICKED_HALO_LAYER, type: 'circle', source: MASS_PICKED_SOURCE, paint: { 'circle-radius': 10, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': c.ring, 'circle-stroke-width': 5 } });
    map.addLayer({ id: MASS_PICKED_LAYER, type: 'circle', source: MASS_PICKED_SOURCE, paint: { 'circle-radius': 10, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': c.accent, 'circle-stroke-width': 2.5 } });
  } else {
    map.setPaintProperty(MASS_PICKED_HALO_LAYER, 'circle-stroke-color', c.ring);
    map.setPaintProperty(MASS_PICKED_LAYER, 'circle-stroke-color', c.accent);
  }
}

/** Half side, in pixels, of the square around a click whose elements are listed (a point's radius and its ring). */
const STACK_PX = 8;

/**
 * The points under a click, when there are several: the square of the
 * screen around the click, as a ring of [lng, lat] (every element there, read
 * from the base: the points drawn have rounded coordinates), null for one.
 */
function stackOf(map: maplibregl.Map, e: maplibregl.MapLayerMouseEvent): [number, number][] | null {
  const ids = new Set((e.features ?? []).map((f) => f.properties?.id));
  if (ids.size < 2) return null;
  const { x, y } = e.point;
  const corner = (dx: number, dy: number): [number, number] => {
    const p = map.unproject([x + dx, y + dy]);
    return [p.lng, p.lat];
  };
  return [corner(-STACK_PX, STACK_PX), corner(STACK_PX, STACK_PX), corner(STACK_PX, -STACK_PX), corner(-STACK_PX, -STACK_PX)];
}

export interface MapMassParams {
  mapRef: MapRef;
  mapLoadedRef: RefObject<boolean>;
  /** Bumped by the map view on each move, zoom and style change. */
  version: number;
  dossierId: string | undefined;
  /** Elements of the mass placed on the map (0: nothing to draw). */
  geoCount: number;
  themeMode: string;
  /** True while a zone is drawn: a click places a vertex, it does not open a point. */
  suspendedRef?: RefObject<boolean>;
  /** The map's density on: the mass as heatmap points (returned), instead of its cells and points. */
  heat?: boolean;
  /**
   * What the DataLake puts forward (a query's answer) filters the mass instead of fading it: only these elements are
   * drawn, one by one or by density, coloured by tag, and clickable. The page of a shared DataLake.
   */
  filter?: boolean;
}

export function useMapMass({ mapRef, mapLoadedRef, version, dossierId, geoCount, themeMode, suspendedRef, heat = false, filter = false }: MapMassParams): GeoJSON.Feature<GeoJSON.Point>[] {
  // The heatmap points of the visible area, when the density is on
  const [heatPoints, setHeatPoints] = useState<GeoJSON.Feature<GeoJSON.Point>[]>([]);
  // The coloured tags of the DataLake, each with an index of its own coordinates, for the colour of the
  // density cells (built the first time, once per tag: a read of the whole DataLake)
  const tagColorsKey = useTagSetStore((s) => [...s.tagSets.values()].map((x) => `${x.name}\u0000${x.defaultVisual.color ?? ''}`).sort().join('\u0001'));
  const [tagIndexes, setTagIndexes] = useState<TagIndex[]>([]);
  const filterTag = useDataLakeTagFilter((s) => s.tag);
  useEffect(() => {
    if (!dossierId || geoCount === 0) return;
    let cancelled = false;
    void lakeTags(dossierId).then((tags) => withLakeBase(dossierId, (base) => {
      // The tag chosen and the last ones first, then the coloured ones (TAG_INDEX_MAX in all)
      const wanted = wantedTags(tags, tagColorOf);
      return syncTagIndexes(base, 'geo', wanted);
    }))
      .then((found) => {
        if (!cancelled && found) setTagIndexes((prev) => (JSON.stringify(prev) === JSON.stringify(found) ? prev : found));
      })
      .catch((err) => console.warn('[ZN] DataLake tag colours not indexed', err));
    return () => {
      cancelled = true;
    };
  }, [dossierId, geoCount, tagColorsKey, filterTag]);

  const seqRef = useRef(0);
  // Rows corrected by hand (label, tag, place): the view read again
  const [edited, setEdited] = useState(0);
  useEffect(() => (dossierId ? onDossierMassEdited(dossierId, () => setEdited((n) => n + 1)) : undefined), [dossierId]);

  // A tag's colour changed: the points drawn again with it
  const lastFrameRef = useRef<MassFrame | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    return useTagSetStore.subscribe(() => {
      const frame = lastFrameRef.current;
      const source = map.getSource(MASS_SOURCE) as maplibregl.GeoJSONSource | undefined;
      if (frame && source) source.setData(massFeatures(frame));
    });
  }, [mapRef]);

  // The points picked by Ctrl + click: their places read from the base, ringed whatever the mode
  const picked = useDataLakePick((st) => (st.dossierId === dossierId ? st.points : null));
  const pickedKey = picked?.map((pt) => pt.id).join('\u0000') ?? '';
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !dossierId) return;
    let cancelled = false;
    const ids = pickedKey === '' ? [] : pickedKey.split('\u0000');
    void withLakeBase(dossierId, (base) => (ids.length > 0 ? base.getMany(IMPORTED_ELEMENTS, ids) : Promise.resolve([])))
      .then((docs) => {
        if (cancelled || !docs || mapRef.current !== map) return;
        pickedData = {
          type: 'FeatureCollection',
          features: docs.flatMap((d) => {
            const g = (d as { geo?: { lat?: unknown; lng?: unknown } } | null)?.geo;
            return d && typeof g?.lat === 'number' && typeof g.lng === 'number'
              ? [{ type: 'Feature' as const, properties: { id: d.id }, geometry: { type: 'Point' as const, coordinates: [g.lng, g.lat] } }]
              : [];
          }),
        };
        (map.getSource(MASS_PICKED_SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(pickedData);
        map.getContainer().dataset.massPicked = String(pickedData.features.length); // read by the e2e test
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mapRef, dossierId, pickedKey]);

  // What is put forward (a query's answer, the navigator's window, or both): the mass faded, these elements on top,
  // read per view as the mass is (one by one up to DETAIL_LIMIT in the area, their density beyond), through a
  // set of their ids kept in the base: however many they are, nothing else is read
  const overlay = useDataLakeOverlay(dossierId);
  const overlaySeqRef = useRef(0);
  // The answer that filters the mass (a filter on, a query answered): null for none
  const answer = filter && overlay.on ? overlay : null;
  // A query of this DataLake on its way (typed, its indexes built, then run): what is drawn stays until its answer,
  // without the whole mass drawn in between (a read that would delay the query itself)
  const queryPending = useMassQuery((s) => s.dossierId === dossierId && (s.phase === 'planning' || s.phase === 'needsIndex' || s.phase === 'building' || s.phase === 'running'));
  useEffect(() => {
    const map = mapRef.current;
    // A filter draws the answer itself (below): nothing faded, nothing on top
    const putForward = overlay.on && !filter;
    temporalOn = putForward;
    if (!map) return;
    const box = map.getContainer();
    const show = (data: GeoJSON.FeatureCollection, total: number | null) => {
      activeData = data;
      (map.getSource(MASS_ACTIVE_SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(activeData);
      applyFade(map);
      // Read by the e2e test
      box.dataset.massActive = putForward && total !== null ? String(total) : putForward ? '0' : '';
      box.dataset.massActiveMode = putForward && data.features[0]?.geometry.type === 'Polygon' ? 'density' : 'detail';
    };
    const ids = overlay.ids;
    if (!dossierId || !putForward || !ids || ids.length === 0) {
      show(EMPTY, null);
      return;
    }
    const mine = ++overlaySeqRef.current;
    const timer = setTimeout(() => {
      const rect = visibleRect(map.getBounds());
      const side = (px: number) => Math.max(1, Math.min(MAX_CELLS, Math.ceil(px / CELL_PX)));
      const grid = { cols: side(box.clientWidth), rows: side(box.clientHeight) };
      if (rect.maxX <= rect.minX || rect.maxY <= rect.minY) return;
      void withLakeBase(dossierId, (base) => withIdSet(base, overlay.key, overlaySetSource(base, overlay), (set) => queryMassOnMap(base, rect, grid, [], undefined, set)))
        .then((frame) => {
          if (!frame || mine !== overlaySeqRef.current || mapRef.current !== map) return;
          show(massFeatures(frame), frame.kind === 'density' ? frame.total : frame.ids.length);
        })
        .catch((err) => console.warn('[ZN] DataLake answer not read on the map', err));
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [mapRef, dossierId, overlay, filter, version, edited]);

  // A link shown (a plugin locating a message): the map at its place, a tip there with its label and hour
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let tip: maplibregl.Popup | null = null;
    // Its place estimated: the area where its device was around it (not a point), drawn as the guided search's zone
    const AREA = 'imported-mass-link-area';
    // The area, and the positions it was made of (ringed)
    let shownFixes: [number, number][] = [];
    const areaData = (ring: [number, number][] | null): GeoJSON.FeatureCollection => ({
      type: 'FeatureCollection',
      features: ring
        ? [
          { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } },
          ...shownFixes.map((p) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates: p } })),
        ]
        : [],
    });
    let shownRing: [number, number][] | null = null;
    const setArea = (ring: [number, number][] | null) => {
      shownRing = ring;
      if (map.getSource(AREA)) {
        (map.getSource(AREA) as maplibregl.GeoJSONSource).setData(areaData(ring));
        return;
      }
      if (!ring) return;
      try {
        const c = colors().accent;
        map.addSource(AREA, { type: 'geojson', data: areaData(ring) });
        map.addLayer({ id: `${AREA}-fill`, type: 'fill', source: AREA, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': c, 'fill-opacity': 0.1 } });
        map.addLayer({ id: `${AREA}-line`, type: 'line', source: AREA, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'line-color': c, 'line-width': 2, 'line-dasharray': [2, 1] } });
        map.addLayer({ id: `${AREA}-fixes`, type: 'circle', source: AREA, filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 6, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': c, 'circle-stroke-width': 2 } });
      } catch {
        // The style not ready yet: once the map is idle, the area still wanted
        map.once('idle', () => {
          if (shownRing && !map.getSource(AREA)) setArea(shownRing);
        });
      }
    };
    const show = (link: ReturnType<typeof useImportedFocus.getState>['currentLink']) => {
      tip?.remove();
      tip = null;
      setArea(null);
      delete map.getContainer().dataset.massCurrentLink;
      delete map.getContainer().dataset.massCurrentLinkArea;
      if (!link?.place) return;
      const when = link.at !== null ? formatTime(link.at, link.atDay) : '';
      tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 8, className: 'imported-mass-popup' })
        .setLngLat([link.place.lng, link.place.lat])
        .setText([link.label, when, link.area && link.gapMs !== null ? `GPS ${gapText(link.gapMs)}` : ''].filter(Boolean).join(' · '))
        .addTo(map);
      if (link.area) {
        shownFixes = link.fixes;
        setArea(link.area);
        map.getContainer().dataset.massCurrentLinkFixes = String(link.fixes.length); // read by the e2e test
        const lngs = link.area.map(([lng]) => lng);
        const lats = link.area.map(([, lat]) => lat);
        map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 80, maxZoom: 17, duration: 600 });
        map.getContainer().dataset.massCurrentLinkArea = '1'; // read by the e2e test
      } else {
        map.flyTo({ center: [link.place.lng, link.place.lat], zoom: Math.max(map.getZoom(), 16), duration: 600 });
      }
      map.getContainer().dataset.massCurrentLink = link.id; // read by the e2e test
    };
    show(useImportedFocus.getState().currentLink);
    const stop = useImportedFocus.subscribe((st, prev) => {
      if (st.currentLink !== prev.currentLink) show(st.currentLink);
    });
    // A style reloaded (base map, theme) drops the layers: the area drawn again
    const onStyle = () => {
      if (shownRing && !map.getSource(AREA)) setArea(shownRing);
    };
    map.on('styledata', onStyle);
    return () => {
      stop();
      map.off('styledata', onStyle);
      tip?.remove();
    };
  }, [mapRef]);

  // A place asked (a plugin locating a position): the map moves to it at the zoom it has
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const fly = (p: { lat: number; lng: number }) => {
      useImportedFocus.getState().pointFlown();
      map.easeTo({ center: [p.lng, p.lat], duration: 600 });
      map.getContainer().dataset.massFlownToPoint = `${p.lat},${p.lng}`; // read by the e2e test
    };
    const asked = useImportedFocus.getState().flyToPoint;
    if (asked) fly(asked);
    return useImportedFocus.subscribe((st, prev) => {
      if (st.flyToPoint && st.flyToPoint !== prev.flyToPoint) fly(st.flyToPoint);
    });
  }, [mapRef]);

  // The element shown in the panel: its ring follows it, the map moves to it at the zoom it has
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    return useImportedFocus.subscribe((st, prev) => {
      if (st.current === prev.current) return;
      if (map.getLayer(MASS_CURRENT_LAYER)) map.setFilter(MASS_CURRENT_LAYER, currentFilter(st.current));
      const id = st.current;
      if (!id || !dossierId) return;
      void withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, [id])).then((docs) => {
        const g = (docs?.[0] as { geo?: { lat: number; lng: number } } | null | undefined)?.geo;
        if (!g || useImportedFocus.getState().current !== id || mapRef.current !== map) return;
        map.easeTo({ center: [g.lng, g.lat], duration: 600 });
        map.getContainer().dataset.massFlownTo = id; // read by the e2e test
      }).catch(() => {});
    });
  }, [mapRef, dossierId]);

  // Click and hover on the points: registered by layer id, valid across style reloads
  useEffect(() => {
    const map = mapRef.current;
    if (!map || geoCount === 0) return;
    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 8, className: 'imported-mass-popup' });
    const label = (e: maplibregl.MapLayerMouseEvent) => {
      const p = e.features?.[0]?.properties as { id?: unknown; label?: unknown } | undefined;
      return typeof p?.id === 'string' ? { id: p.id, label: typeof p.label === 'string' ? p.label : p.id } : null;
    };
    const onClick = (e: maplibregl.MapLayerMouseEvent) => {
      if (suspendedRef?.current) return;
      // The guided search waiting for its point: the map's own click places it
      if (useGuidedQuery.getState().picking) return;
      const hit = label(e);
      if (!hit) return;
      e.preventDefault();
      const stacked = stackOf(map, e);
      // The point clicked, as drawn: the centre of a place
      const at = (e.features?.[0]?.geometry as GeoJSON.Point | undefined)?.coordinates;
      if (dossierId && (e.originalEvent.ctrlKey || e.originalEvent.metaKey)) {
        // Ctrl / Cmd + click: picked (or taken out), to add several at once from the panel
        useDataLakePick.getState().toggle(dossierId, hit);
      } else if (stacked !== null && dossierId) {
        // Several under the click: those within a few metres of the point clicked (its support), the radius set in the panel
        if (at) useImportedZone.getState().openPlace(dossierId, { lat: at[1]!, lng: at[0]! });
        else useImportedZone.getState().open(dossierId, stacked, { kind: 'place' });
      } else {
        useImportedFocus.getState().open({ ...hit, kind: null });
      }
      useUIStore.getState().setSidePanelTab('imported');
    };
    const onEnter = (e: maplibregl.MapLayerMouseEvent) => {
      map.getCanvas().style.cursor = 'pointer';
      const hit = label(e);
      const more = new Set((e.features ?? []).map((f) => f.properties?.id)).size - 1;
      // A dated point: its date and hour to the second, in ZN's time (as the links' list), to read them together
      const props = e.features?.[0]?.properties;
      const t = props?.t;
      const when = typeof t === 'number' ? ` · ${formatTime(t, props?.day === true)}` : '';
      if (hit) popup.setLngLat(e.lngLat).setText(`${hit.label}${when}${more > 0 ? ` (+${more})` : ''}`).addTo(map);
    };
    const onLeave = () => {
      map.getCanvas().style.cursor = '';
      popup.remove();
    };
    // Right-click on a point: the DataLake's menu (the element under it)
    const onMenu = (e: maplibregl.MapLayerMouseEvent) => {
      const hit = label(e);
      if (!hit || !dossierId) return;
      e.preventDefault();
      e.originalEvent.preventDefault();
      const at = { x: e.originalEvent.clientX, y: e.originalEvent.clientY };
      void withLakeBase(dossierId, (base) => base.getMany(IMPORTED_ELEMENTS, [hit.id])).then((docs) => {
        const doc = docs?.[0];
        if (doc) useDataLakeMenu.getState().open(at.x, at.y, doc as unknown as Record<string, unknown>);
      }).catch(() => {});
    };
    map.on('contextmenu', MASS_POINTS_LAYER, onMenu);
    map.on('click', MASS_POINTS_LAYER, onClick);
    map.on('mouseenter', MASS_POINTS_LAYER, onEnter);
    map.on('mouseleave', MASS_POINTS_LAYER, onLeave);
    return () => {
      map.off('contextmenu', MASS_POINTS_LAYER, onMenu);
      map.off('click', MASS_POINTS_LAYER, onClick);
      map.off('mouseenter', MASS_POINTS_LAYER, onEnter);
      map.off('mouseleave', MASS_POINTS_LAYER, onLeave);
      popup.remove();
    };
  }, [mapRef, geoCount, suspendedRef, dossierId]);

  // The visible area, queried once the map has settled
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;
    if (!dossierId || geoCount === 0) {
      (map.getSource(MASS_SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY);
      return;
    }
    const timer = setTimeout(() => {
      const mine = ++seqRef.current;
      const rect = visibleRect(map.getBounds());
      const box = map.getContainer();
      const side = (px: number) => Math.max(1, Math.min(MAX_CELLS, Math.ceil(px / CELL_PX)));
      const grid = { cols: side(box.clientWidth), rows: side(box.clientHeight) };
      if (rect.maxX <= rect.minX || rect.maxY <= rect.minY) return;
      // Kept to one tag: its own index, once built (nothing drawn before)
      const only = filterTag ? tagIndexes.find((x) => x.tag === filterTag) : undefined;
      if (filterTag && !only) return;
      if (filter && queryPending) return;
      if (answer && answer.ids === null) return;
      if (answer && answer.ids!.length === 0) {
        // An answer without element: nothing drawn
        lastFrameRef.current = null;
        (map.getSource(MASS_SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY);
        box.dataset.massTotal = '0';
        return;
      }
      if (heat) {
        // The density: counts per cell only, drawn as a heatmap by the map view; no cells nor points
        void withLakeBase(dossierId, (base) => queryMassHeatOnMap(base, rect, grid, only))
          .then((counted) => {
            if (!counted || mine !== seqRef.current || mapRef.current !== map) return;
            ensureLayers(map);
            lastFrameRef.current = null;
            (map.getSource(MASS_SOURCE) as maplibregl.GeoJSONSource).setData(EMPTY);
            setHeatPoints(massHeatPoints(counted));
            // Read by the e2e test
            box.dataset.massMode = 'heat';
            box.dataset.massTotal = String(counted.total);
          })
          .catch((err) => console.warn('[ZN] Imported data not read on the map', err));
        return;
      }
      setHeatPoints((prev) => (prev.length === 0 ? prev : []));
      void withLakeBase(dossierId, (base) => (
        answer ? withIdSet(base, answer.key, overlaySetSource(base, answer), (set) => queryMassOnMap(base, rect, grid, tagIndexes, only, set)) : queryMassOnMap(base, rect, grid, tagIndexes, only)
      ))
        .then((frame) => {
          if (!frame || mine !== seqRef.current || mapRef.current !== map) return;
          ensureLayers(map);
          lastFrameRef.current = frame;
          (map.getSource(MASS_SOURCE) as maplibregl.GeoJSONSource).setData(massFeatures(frame));
          // Read by the e2e test
          box.dataset.massMode = frame.kind;
          box.dataset.massTotal = String(frame.kind === 'density' ? frame.total : frame.ids.length);
        })
        .catch((err) => console.warn('[ZN] Imported data not read on the map', err));
    }, SETTLE_MS);
    return () => clearTimeout(timer);
    // themeMode: the colours of the layers
  }, [mapRef, mapLoadedRef, version, dossierId, geoCount, themeMode, tagIndexes, filterTag, heat, answer, edited, filter, queryPending]);

  // Nothing to show: no points, whatever the last query left
  return heat && dossierId && geoCount > 0 ? heatPoints : NO_POINTS;
}
