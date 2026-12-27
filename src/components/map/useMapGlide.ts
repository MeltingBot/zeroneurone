import { useCallback, useEffect, useRef, type RefObject } from 'react';

import { getGeoCenter } from '../../utils/geo';
import { glidePoint, glideStarts, type LngLatPair, type MarkerPlace } from './mapGeometry';
import type { ClusterState, MapGeoElement, MarkerMapRef } from './mapHookTypes';

/** Under the 800 ms of a playback step: the marker arrives before it leaves again */
const GLIDE_MS = 650;
/** With the follow camera, whose flights are longer */
const GLIDE_FOLLOW_MS = 1500;

interface Place extends MarkerPlace {
  markerKey: string;
  clustered: boolean;
}

interface Glide {
  from: LngLatPair;
  /** Where the marker was last drawn: a step reached meanwhile leaves from there */
  at: LngLatPair;
  start: number;
  duration: number;
}

export interface MapGlideParams {
  markersRef: MarkerMapRef<string>;
  offMapMarkersRef: MarkerMapRef<string>;
  clusterStateRef: RefObject<Map<string, ClusterState>>;
  linkDragPreviewRef: RefObject<(shifts: ReadonlyMap<string, LngLatPair>) => void>;
  effectiveGeoElements: MapGeoElement[];
  clusteringVersion: number;
  showDensity: boolean;
  temporalMode: boolean;
  selectedDate: Date | null;
  periodEnd: Date | null;
  temporalFollowCamera: boolean;
}

/**
 * Temporal mode: from one step to the next, the elements glide to their new
 * position instead of jumping there, their links with them.
 *
 * To be called after useMapMarkers and useMapLinkLayers: their effects put
 * everything at its final place (a moved element even gets a new marker, its
 * key holds the event), and this one, in the same pass, draws it back to
 * where it was and moves it from there. Only a change of date starts a glide:
 * a drag, an undo or a zoom do not.
 */
export function useMapGlide({
  markersRef,
  offMapMarkersRef,
  clusterStateRef,
  linkDragPreviewRef,
  effectiveGeoElements,
  clusteringVersion,
  showDensity,
  temporalMode,
  selectedDate,
  periodEnd,
  temporalFollowCamera,
}: MapGlideParams) {
  const placesRef = useRef<Map<string, Place>>(new Map());
  const glidesRef = useRef<Map<string, Glide>>(new Map());
  const stepRef = useRef<string | null>(null);
  const frameRef = useRef(0);
  // Captures under way: no glide starts meanwhile
  const heldRef = useRef(0);

  const drawGlides = useCallback(() => {
    const glides = glidesRef.current;
    const drawFrame = () => {
      if (glides.size === 0) return;
      const now = performance.now();
      const shifts = new Map<string, LngLatPair>();
      for (const [id, glide] of glides) {
        const place = placesRef.current.get(id);
        if (!place) { glides.delete(id); continue; }
        const progress = (now - glide.start) / glide.duration;
        glide.at = glidePoint(glide.from, place.shown, progress);
        const marker = markersRef.current.get(place.markerKey);
        marker?.setLngLat(glide.at);
        // Joining a cluster: shown on the way, gathered on arrival
        if (marker && place.clustered) marker.getElement().style.display = progress < 1 ? '' : 'none';
        offMapMarkersRef.current.get(id)?.setLngLat(glide.at);
        shifts.set(id, [glide.at[0] - place.shown[0], glide.at[1] - place.shown[1]]);
        if (progress >= 1) glides.delete(id);
      }
      linkDragPreviewRef.current(shifts);
      if (glides.size > 0) frameRef.current = requestAnimationFrame(drawFrame);
    };
    cancelAnimationFrame(frameRef.current);
    drawFrame();
  }, [markersRef, offMapMarkersRef, linkDragPreviewRef]);

  const step = temporalMode && selectedDate ? `${selectedDate.getTime()}/${periodEnd?.getTime() ?? ''}` : null;

  useEffect(() => {
    const glides = glidesRef.current;
    const places = new Map<string, Place>();
    for (const el of effectiveGeoElements) {
      if (el._clusterExclude || places.has(el.id)) continue;
      const { lng, lat } = getGeoCenter(el.geo);
      const state = clusterStateRef.current.get(el._markerKey);
      const clustered = !!state?.clustered && !!state.clusterCenter;
      places.set(el.id, { own: [lng, lat], shown: clustered ? state.clusterCenter! : [lng, lat], markerKey: el._markerKey, clustered });
    }
    const before = placesRef.current;
    const stepped = step !== null && stepRef.current !== null && step !== stepRef.current;
    placesRef.current = places;
    stepRef.current = step;

    if (step === null || showDensity) {
      glides.clear();
      return;
    }
    const from = new Map<string, MarkerPlace>();
    for (const [id, place] of before) from.set(id, { own: place.own, shown: glides.get(id)?.at ?? place.shown });
    // Positions changed: the glides under way towards the former ones stop
    for (const id of glides.keys()) {
      const was = before.get(id)?.own;
      const now = places.get(id)?.own;
      if (!was || !now || was[0] !== now[0] || was[1] !== now[1]) glides.delete(id);
    }
    if (stepped && heldRef.current === 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const start = performance.now();
      const duration = temporalFollowCamera ? GLIDE_FOLLOW_MS : GLIDE_MS;
      for (const [id, point] of glideStarts(from, places)) glides.set(id, { from: point, at: point, start, duration });
    }
    drawGlides();
  }, [effectiveGeoElements, clusteringVersion, step, showDensity, temporalFollowCamera, clusterStateRef, drawGlides]);

  useEffect(() => {
    const glides = glidesRef.current;
    return () => {
      cancelAnimationFrame(frameRef.current);
      glides.clear();
    };
  }, []);

  /**
   * Run a capture of the map with every element at its true position: the
   * capture reads the markers where they are drawn, and one read on its way
   * would be shown where the element was never seen.
   */
  return useCallback(async <T,>(capture: () => Promise<T>): Promise<T> => {
    heldRef.current++;
    for (const glide of glidesRef.current.values()) glide.start = -Infinity;
    drawGlides();
    try {
      return await capture();
    } finally {
      heldRef.current--;
    }
  }, [drawGlides]);
}
